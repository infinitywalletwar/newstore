import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/endpoints';
import type { CreatorEdition, Edition, EditionFormat, MyVideo, NewEdition } from '../../api/models';
import { queries } from '../../api/queries';
import { formatLabel, formatPrice } from '../../ui/format';
import { useToast } from '../../ui/Toast';
import { formFieldErrors, useEditionDraft } from './edition-form';
import { EditionFormDialog } from './EditionFormDialog';
import { copiesCount, createErrorMessage } from './messages';

/** Catalog's copy of a new edition (`EditionView`), as it will list it once its event has arrived. */
const catalogCopy = (edition: CreatorEdition): Edition => ({
  id: edition.id,
  format: edition.format,
  price: edition.price,
  copiesTotal: edition.copiesTotal,
  copiesLeft: edition.copiesLeft,
  onSale: edition.endedAt === null && edition.copiesLeft > 0,
});

/**
 * A new edition of the video: a format, a price and a number of copies, posted to Inventory.
 *
 * Inventory answers with the edition, and the page shows it from that answer. Catalog's list of the video's editions
 * gets it about two seconds later (ADR 0011), so the list is not asked again: Inventory's answer goes into the cache
 * of the edition, and its Catalog shape is appended to the cached list (`docs/creator-tools.md`, "Two services answer
 * for one edition"). `onCreated` tells the page, which keeps the row until Catalog's list has it.
 */
export function CreateEditionDialog({
  video,
  onCreated,
  onClose,
  fallbackFocus,
}: {
  video: MyVideo;
  onCreated: (edition: CreatorEdition) => void;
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
    onSuccess: (created) => {
      queryClient.setQueryData(queries.creatorEdition(created.id).queryKey, created);
      queryClient.setQueryData(queries.editions(video.id).queryKey, (list) =>
        list && !list.some((e) => e.id === created.id) ? [...list, catalogCopy(created)] : list,
      );
      onCreated(created);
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
