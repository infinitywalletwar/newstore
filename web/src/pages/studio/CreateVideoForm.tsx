import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../../api/endpoints';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Field, Input, Textarea } from '../../ui/Field';
import { Notice } from '../../ui/Notice';
import { useToast } from '../../ui/Toast';
import { createVideoErrorMessage } from './messages';

/**
 * A new video: a title and a description, posted as a draft. Its file is uploaded from its row in the list.
 */
export function CreateVideoForm({ className }: { className?: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: (video: { title: string; description: string }) => api.videos.create(video),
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
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (title.trim() && !create.isPending) {
      create.mutate({ title: title.trim(), description: description.trim() });
    }
  };

  return (
    <Card padding="lg" className={className}>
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
              readOnly={create.isPending}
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
              readOnly={create.isPending}
              rows={4}
            />
          )}
        </Field>
        {create.isError && <Notice tone="danger">{createVideoErrorMessage(create.error)}</Notice>}
        <Button
          type="submit"
          variant="primary"
          block
          data-testid="create-video"
          disabled={!title.trim()}
          loading={create.isPending}
        >
          Create video
        </Button>
      </form>
    </Card>
  );
}
