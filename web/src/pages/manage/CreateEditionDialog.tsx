import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/endpoints';
import type { EditionFormat, MyVideo, NewEdition } from '../../api/models';
import { queries } from '../../api/queries';
import { formatLabel, formatPrice } from '../../ui/format';
import { useToast } from '../../ui/Toast';
import { formFieldErrors, useEditionDraft } from './edition-form';
import { EditionFormDialog } from './EditionFormDialog';
import { copiesCount, createErrorMessage } from './messages';

/**
 * A new edition of the video: a format, a price and a number of copies, posted to Inventory.
 *
 * Inventory has the edition from the moment it answers, so the page reads Inventory's list again and the row comes from
 * that answer, with Inventory's own figures. The dialog stays busy until the list is back: when it closes, the row is
 * there (`docs/creator-tools.md`, "Reads, writes and cache keys").
 */
export function CreateEditionDialog({
  video,
  onClose,
  fallbackFocus,
}: {
  video: MyVideo;
  onClose: () => void;
  /** Where the focus goes after closing when the button that opened the dialog is gone (`Dialog`'s `fallbackFocus`). */
  fallbackFocus?: () => HTMLElement | null | undefined;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [format, setFormat] = useState<EditionFormat>('Digital');
  const form = useEditionDraft({ price: '', copies: '' });

  const create = useMutation({
    mutationFn: (edition: NewEdition) => api.editions.create(edition),
    // Async, so the mutation stays pending until the list has been read again.
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: queries.myEditions(video.id).queryKey });
      toast({
        title: 'Edition created',
        description: `The ${formatLabel(created.format)} edition is on sale: ${copiesCount(created.copiesTotal)} at ${formatPrice(created.price)}.`,
        tone: 'success',
      });
      onClose();
    },
    onError: (error) => form.setServerErrors(formFieldErrors(error)),
  });

  const submit = () => {
    if (create.isPending) {
      return;
    }
    const values = form.read();
    if (values) {
      create.mutate({ videoId: video.id, format, ...values });
    }
  };

  return (
    <EditionFormDialog
      title="New edition"
      description={`Numbered copies of “${video.title}” for sale. The format is fixed once the edition exists; the price and the copies can change until the first copy is reserved.`}
      form={form}
      format={{
        value: format,
        onChange: (chosen) => {
          setFormat(chosen);
          form.clearServerError('format');
        },
      }}
      error={create.isError ? createErrorMessage(create.error) : null}
      busy={create.isPending}
      saveLabel="Create edition"
      onSubmit={submit}
      onClose={onClose}
      fallbackFocus={fallbackFocus}
    />
  );
}
