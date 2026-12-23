import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api } from '../../api/endpoints';
import { ApiError, isStatus } from '../../api/http';
import { CHANNEL_DESCRIPTION_MAX, CHANNEL_NAME_MAX, type ChannelChange, type MyChannel } from '../../api/models';
import { fieldErrors, isProblem } from '../../api/problem';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { Field, Input, Textarea } from '../../ui/Field';
import { Notice } from '../../ui/Notice';
import { useToast } from '../../ui/Toast';

type TextField = 'name' | 'description';

/**
 * Catalog keeps a channel's pages and its videos' pages for 60 seconds in each copy's memory, and an edit drops only
 * the copy it reached (ADR 0009). The owner's header reads `GET /api/me/channel`, which is not cached; the cards under
 * it come from the channel's page, which can be. Said once, here.
 */
const LAG =
  'Your channel’s header shows the change at once. Elsewhere, and for visitors, the old name and description can show for up to a minute.';

/**
 * What `edit-channel-error` says after a failed edit, or null when the fields say it all. A 4xx says what was wrong
 * with this request, so its title is shown (`no-channel`); a 401 says nothing (the shell's notice does); anything else
 * gets the page's own sentence.
 */
function editErrorMessage(error: unknown): string | null {
  if (isProblem(error, 'validation')) {
    const others = Object.entries(fieldErrors(error)).filter(([field]) => field !== 'name' && field !== 'description');
    return others.length > 0 ? others.map(([, message]) => message).join(' ') : null;
  }
  if (isStatus(error, 401)) {
    return null;
  }
  const ownFault = error instanceof ApiError && error.status >= 400 && error.status < 500;
  return (ownFault && error.problem?.title) || 'Could not save the channel. Try again.';
}

/**
 * The owner's channel: its name and description, with Catalog's limits for opening one (`ChannelEndpoints.Validate`): a
 * name of 1 to 80 characters once trimmed, a description of at most 1,000. The slug is not here: Catalog never changes
 * a channel's address. Only what differs is sent, so Save stays disabled until something does, and while the name is
 * blank.
 *
 * Catalog answers the channel as it is now, and it goes into `queries.myChannel()`'s cache, which the page's header
 * reads for its owner. The channel's own page is read again too, for its cards.
 */
export function EditChannelDialog({ channel, onClose }: { channel: MyChannel; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const formId = useId();
  const [draft, setDraft] = useState({ name: channel.name, description: channel.description });
  // A message from Catalog stays at its field until that field changes.
  const [serverErrors, setServerErrors] = useState<Partial<Record<TextField, string>>>({});

  const name = draft.name.trim();
  const description = draft.description.trim();
  // Catalog stores a description as it was sent, spaces around it included (it trims only a name). So the two are
  // compared without the spaces around them: a stored description with a trailing line break is no change, and a
  // changed one is sent trimmed, as the channel step sends it.
  const descriptionChanged = description !== channel.description.trim();
  const change: ChannelChange = {
    ...(name !== channel.name && { name }),
    ...(descriptionChanged && { description }),
  };
  const canSave = name !== '' && Object.keys(change).length > 0;

  const save = useMutation({
    mutationFn: (sent: ChannelChange) => api.me.updateChannel(sent),
    onSuccess: (saved) => {
      queryClient.setQueryData(queries.myChannel().queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['channels', saved.slug] });
      toast({ title: 'Channel saved', description: `${saved.name} has its new text.`, tone: 'success' });
      onClose();
    },
    onError: (error) => {
      const { name: nameError, description: descriptionError } = fieldErrors(error);
      setServerErrors({ name: nameError, description: descriptionError });
    },
  });
  const busy = save.isPending;
  const error = save.isError ? editErrorMessage(save.error) : null;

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
      title="Edit your channel"
      description={LAG}
      footer={
        <>
          <Button variant="ghost" data-testid="cancel-edit-channel" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            data-testid="save-channel"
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
        data-testid="edit-channel-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave && !busy) {
            save.mutate(change);
          }
        }}
        className="flex flex-col gap-5"
      >
        <Field
          label="Name"
          hint={`1 to ${CHANNEL_NAME_MAX} characters. The address stays /channels/${channel.slug}.`}
          // A channel's name is never blank, so this shows only once the owner has emptied it.
          error={serverErrors.name ?? (name === '' ? 'A channel needs a name.' : undefined)}
        >
          {(control) => (
            <Input
              {...control}
              data-testid="edit-channel-name"
              value={draft.name}
              onChange={(event) => edit('name', event.target.value)}
              maxLength={CHANNEL_NAME_MAX}
              readOnly={busy}
              autoComplete="off"
            />
          )}
        </Field>
        <Field
          label="Description"
          hint={`Optional. Up to ${CHANNEL_DESCRIPTION_MAX.toLocaleString('en-US')} characters.`}
          error={serverErrors.description}
        >
          {(control) => (
            <Textarea
              {...control}
              data-testid="edit-channel-description"
              value={draft.description}
              onChange={(event) => edit('description', event.target.value)}
              maxLength={CHANNEL_DESCRIPTION_MAX}
              readOnly={busy}
              rows={4}
            />
          )}
        </Field>
        {error && (
          <Notice tone="danger" data-testid="edit-channel-error">
            {error}
          </Notice>
        )}
      </form>
    </Dialog>
  );
}
