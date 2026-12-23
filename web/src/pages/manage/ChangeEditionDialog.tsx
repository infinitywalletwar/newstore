import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/endpoints';
import type { EditionChange, MyEdition } from '../../api/models';
import { queries } from '../../api/queries';
import { formatLabel, formatPrice } from '../../ui/format';
import { useToast } from '../../ui/Toast';
import { formFieldErrors, useEditionDraft } from './edition-form';
import { EditionFormDialog } from './EditionFormDialog';
import { changeErrorMessage, copiesCount, editionMovedOn } from './messages';

export interface EditionDialogProps {
  edition: MyEdition;
  onClose: () => void;
  /** Where the focus goes after closing when the button that opened the dialog is gone (`Dialog`'s `fallbackFocus`). */
  fallbackFocus?: () => HTMLElement | null | undefined;
}

/**
 * A new price, a new number of copies or both, for an edition nobody has reserved a copy of. Only what differs from the
 * edition is sent, so Save stays disabled until something does.
 *
 * Inventory checks the lock in the same UPDATE that writes (ADR 0010), so a buyer can still win the race between the
 * page's read and this write: the answer is 409 `edition-locked` (or `sale-ended`). The form then says so, freezes, and
 * the list behind it is read again, so the row shows the edition as it is now. After a save the list is read again too,
 * and the dialog closes once it is back.
 */
export function ChangeEditionDialog({ edition, onClose, fallbackFocus }: EditionDialogProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  // The edition as the dialog opened: what "changed" means, also while the row behind it is read again.
  const [before] = useState(edition);
  const form = useEditionDraft({ price: before.price.toFixed(2), copies: String(before.copiesTotal) });
  const label = formatLabel(before.format);

  // A value that cannot be read differs from the edition's: Save is enabled, and pressing it says what is wrong.
  const priceChanged = !form.price.ok || form.price.value !== before.price;
  const copiesChanged = !form.copies.ok || form.copies.value !== before.copiesTotal;

  const list = queries.myEditions(before.videoId).queryKey;

  const update = useMutation({
    mutationFn: (change: EditionChange) => api.editions.update(before.id, change),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: list });
      toast({
        title: 'Edition saved',
        description: `The ${label} edition sells ${copiesCount(saved.copiesTotal)} at ${formatPrice(saved.price)}.`,
        tone: 'success',
      });
      onClose();
    },
    onError: (error) => {
      if (editionMovedOn(error)) {
        void queryClient.invalidateQueries({ queryKey: list });
      }
      form.setServerErrors(formFieldErrors(error));
    },
  });
  const frozen = update.isError && editionMovedOn(update.error);

  const submit = () => {
    if (update.isPending || frozen || !(priceChanged || copiesChanged)) {
      return;
    }
    const values = form.read();
    if (values) {
      update.mutate({
        ...(values.price !== before.price && { price: values.price }),
        ...(values.copies !== before.copiesTotal && { copies: values.copies }),
      });
    }
  };

  return (
    <EditionFormDialog
      title={`Change the ${label} edition`}
      description="Until the first copy is reserved, the price and the number of copies can change. The format stays as it is."
      form={form}
      error={update.isError ? changeErrorMessage(update.error) : null}
      busy={update.isPending}
      frozen={frozen}
      canSave={priceChanged || copiesChanged}
      saveLabel="Save"
      onSubmit={submit}
      onClose={onClose}
      fallbackFocus={fallbackFocus}
    />
  );
}
