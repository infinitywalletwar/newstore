import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../../api/endpoints';
import type { NewChannel } from '../../api/models';
import { isProblem } from '../../api/problem';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cx } from '../../ui/cx';
import { Field, Input, Textarea } from '../../ui/Field';
import { Notice } from '../../ui/Notice';
import { useToast } from '../../ui/Toast';
import { channelErrors, suggestSlug } from './channel';
import { ChannelStep, EMPTY_CHANNEL, type ChannelDraft } from './ChannelStep';
import { createVideoErrorMessage } from './messages';

interface NewVideo {
  title: string;
  description: string;
}

/**
 * A new video: a title and a description, posted as a draft. Its file is uploaded from its row in the list.
 *
 * A video belongs to its creator's channel, and a new account has none. The studio asks Catalog first
 * (`GET /api/me/channel`): a creator without one sees the channel step in the form from the start. Catalog can still
 * refuse the video with `no-channel` (the first read failed, or the answer changed in between), and the form then shows
 * the step in place of an error. Its button opens the channel (`POST /api/channels`) and then creates the video with
 * what the creator typed. `channel-exists` (opened meanwhile, in another tab) is as good as a new channel: the video is
 * created all the same.
 */
export function CreateVideoForm({ className }: { className?: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const myChannel = useQuery(queries.myChannel());
  // What the creator's last action decided; until one, Catalog's first answer does. While that answer is on its way,
  // and when it failed, the video form is ready: a refused create still leads to the step.
  const [chosen, setChosen] = useState<'video' | 'channel' | null>(null);
  // `null`: Catalog answered that there is no channel (`queries.myChannel()`).
  const step = chosen ?? (myChannel.data === null ? 'channel' : 'video');
  const [channel, setChannel] = useState<ChannelDraft>(EMPTY_CHANNEL);

  const create = useMutation({
    mutationFn: (video: NewVideo) => api.videos.create(video),
    onSuccess: () => {
      setTitle('');
      setDescription('');
      toast({ title: 'Video created', description: 'Upload its file from your videos.', tone: 'success' });
      // Returned, so the mutation stays pending until both lists are read again: the button is busy until the new
      // row is there.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: queries.myVideos().queryKey }),
        queryClient.invalidateQueries({ queryKey: queries.myUploads().queryKey }),
      ]);
    },
    onError: (error) => {
      if (isProblem(error, 'no-channel')) {
        setChosen('channel');
      }
    },
  });

  const openChannel = useMutation({
    // The video goes along as a variable: it is created with what was typed when the creator pressed the button.
    mutationFn: async ({ channel: request }: { channel: NewChannel; video: NewVideo }) => {
      try {
        return await api.channels.create(request);
      } catch (error) {
        if (isProblem(error, 'channel-exists')) {
          return null;
        }
        throw error;
      }
    },
    onSuccess: (opened, { video }) => {
      if (opened) {
        toast({ title: 'Channel opened', description: `Your videos go on ${opened.name}.`, tone: 'success' });
      }
      setChosen('video');
      setChannel(EMPTY_CHANNEL);
      // The channel exists now: the studio, the account menu and the channel's page learn it from Catalog.
      void queryClient.invalidateQueries({ queryKey: queries.myChannel().queryKey });
      create.mutate(video);
    },
  });

  const busy = create.isPending || openChannel.isPending;
  const video: NewVideo = { title: title.trim(), description: description.trim() };
  const channelReady = channel.name.trim() !== '' && channel.slug.trim() !== '';

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!video.title || busy) {
      return;
    }
    if (step === 'video') {
      create.mutate(video);
    } else if (channelReady) {
      const request = { name: channel.name.trim(), slug: channel.slug.trim(), description: channel.description.trim() };
      openChannel.mutate({ channel: { ...request, description: request.description || null }, video });
    }
  };

  // What the last attempt said stays until the creator changes what it was about.
  const editChannel = (change: (draft: ChannelDraft) => ChannelDraft) => {
    setChannel(change);
    if (openChannel.isError) {
      openChannel.reset();
    }
  };

  return (
    // Sticky beside the list, except while the channel step makes the card taller than a screen.
    <Card padding="lg" className={cx(step === 'video' && 'lg:sticky lg:top-24', className)}>
      <form onSubmit={submit} aria-labelledby="new-video-heading" className="flex flex-col gap-5">
        <div>
          <h2 id="new-video-heading" className="text-lg font-semibold text-ink">
            New video
          </h2>
          <p className="mt-1 text-sm text-ink-muted">It starts as a draft. Upload its file next.</p>
        </div>
        <Field label="Title">
          {(control) => (
            <Input
              {...control}
              data-testid="new-video-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              // While the video is being created the text stays as it was sent; the form is cleared after.
              readOnly={busy}
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="Description" hint="Optional.">
          {(control) => (
            <Textarea
              {...control}
              data-testid="new-video-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              readOnly={busy}
              rows={4}
            />
          )}
        </Field>
        {step === 'channel' ? (
          <>
            <ChannelStep
              draft={channel}
              onName={(name) =>
                editChannel((draft) => ({ ...draft, name, slug: draft.slugEdited ? draft.slug : suggestSlug(name) }))
              }
              // An emptied slug follows the name again.
              onSlug={(slug) => editChannel((draft) => ({ ...draft, slug, slugEdited: slug !== '' }))}
              onDescription={(text) => editChannel((draft) => ({ ...draft, description: text }))}
              errors={openChannel.isError ? channelErrors(openChannel.error) : {}}
              busy={busy}
              focusName={chosen === 'channel'}
            />
            <div className="flex flex-col gap-2">
              <Button
                type="submit"
                variant="primary"
                block
                data-testid="open-channel"
                disabled={!video.title || !channelReady}
                loading={busy}
              >
                Open channel and create video
              </Button>
              <Button
                variant="ghost"
                block
                data-testid="cancel-channel"
                disabled={busy}
                onClick={() => {
                  setChosen('video');
                  openChannel.reset();
                }}
              >
                Not now
              </Button>
            </div>
          </>
        ) : (
          <>
            {create.isError && <Notice tone="danger">{createVideoErrorMessage(create.error)}</Notice>}
            <Button
              type="submit"
              variant="primary"
              block
              data-testid="create-video"
              disabled={!video.title}
              loading={create.isPending}
            >
              Create video
            </Button>
          </>
        )}
      </form>
    </Card>
  );
}
