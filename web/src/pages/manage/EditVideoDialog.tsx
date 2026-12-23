import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api } from '../../api/endpoints';
import { VIDEO_DESCRIPTION_MAX, VIDEO_TITLE_MAX, type MyVideoDetails, type VideoChange } from '../../api/models';
import { fieldErrors } from '../../api/problem';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { Field, Input, Textarea } from '../../ui/Field';
import { Notice } from '../../ui/Notice';
import { useToast } from '../../ui/Toast';
import { videoErrorMessage } from './messages';

/**
 * Catalog keeps a published video's page and its channel's pages for 60 seconds in each copy's memory, and an edit
 * drops only the copy it reached (ADR 0009; `CachingTests`, the copy that already holds the pages). Said once, here.
 */
const PUBLIC_LAG = 'Your studio shows the change at once. The public page can show the old text for up to a minute.';

type TextField = 'title' | 'description';

/**
 * A video's title and description, with Catalog's limits for creating a video (`VideoEndpoints.Validate`): a title of 1
 * to 120 characters once trimmed, a description of at most 5,000. Only what differs from the video is sent, so Save
 * stays disabled until something does, and while the title is blank.
 *
 * Catalog answers the video as it is now, read straight from its database, and the page shows that answer: its own
 * read (`GET /api/me/videos/{id}`) is not cached on the server, so the creator sees the edit at once.
 */
export function EditVideoDialog({
  video,
  published,
  onClose,
}: {
  video: MyVideoDetails;
  /** The video has a public page, which can lag behind the edit. */
  published: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const formId = useId();
  const [draft, setDraft] = useState({ title: video.title, description: video.description });
  // A message from Catalog stays at its field until that field changes.
  const [serverErrors, setServerErrors] = useState<Partial<Record<TextField, string>>>({});

  const title = draft.title.trim();
  const description = draft.description.trim();
  // Catalog stores a description as it was sent, spaces around it included (it trims only a title). So the two are
  // compared without the spaces around them: a stored description with a trailing line break is no change, and a
  // changed one is sent trimmed, as the create form sends it.
  const descriptionChanged = description !== video.description.trim();
  const change: VideoChange = {
    ...(title !== video.title && { title }),
    ...(descriptionChanged && { description }),
  };
  const canSave = title !== '' && Object.keys(change).length > 0;

  const save = useMutation({
    mutationFn: (sent: VideoChange) => api.videos.update(video.id, sent),
    onSuccess: (saved) => {
      queryClient.setQueryData(queries.myVideo(video.id).queryKey, saved);
      toast({ title: 'Video saved', description: `“${saved.title}” has its new text.`, tone: 'success' });
      onClose();
    },
    onError: (error) => {
      const { title: titleError, description: descriptionError } = fieldErrors(error);
      setServerErrors({ title: titleError, description: descriptionError });
    },
  });
  const busy = save.isPending;
  const error = save.isError ? videoErrorMessage(save.error) : null;

  const edit = (field: TextField, text: string) => {
    setDraft((current) => ({ ...current, [field]: text }));
    setServerErrors((current) => ({ ...current, [field]: undefined }));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose();
        }
      }}
      title="Edit the video"
      description={published ? PUBLIC_LAG : 'Only you see a draft until it is published.'}
      footer={
        <>
          <Button variant="ghost" data-testid="cancel-edit-video" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            data-testid="save-video"
            disabled={!canSave}
            loading={busy}
          >
            Save
          </Button>
        </>
      }
    >
      <form
        id={formId}
        data-testid="edit-video-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave && !busy) {
            save.mutate(change);
          }
        }}
        className="flex flex-col gap-5"
      >
        <Field
          label="Title"
          hint={`1 to ${VIDEO_TITLE_MAX} characters.`}
          // A video's title is never blank, so this shows only once the creator has emptied it.
          error={serverErrors.title ?? (title === '' ? 'A video needs a title.' : undefined)}
        >
          {(control) => (
            <Input
              {...control}
              data-testid="edit-video-title"
              value={draft.title}
              onChange={(event) => edit('title', event.target.value)}
              maxLength={VIDEO_TITLE_MAX}
              readOnly={busy}
              autoComplete="off"
            />
          )}
        </Field>
        <Field
          label="Description"
          hint={`Optional. Up to ${VIDEO_DESCRIPTION_MAX.toLocaleString('en-US')} characters.`}
          error={serverErrors.description}
        >
          {(control) => (
            <Textarea
              {...control}
              data-testid="edit-video-description"
              value={draft.description}
              onChange={(event) => edit('description', event.target.value)}
              maxLength={VIDEO_DESCRIPTION_MAX}
              readOnly={busy}
              rows={6}
            />
          )}
        </Field>
        {error && (
          <Notice tone="danger" data-testid="edit-video-error">
            {error}
          </Notice>
        )}
      </form>
    </Dialog>
  );
}
