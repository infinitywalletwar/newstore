import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/endpoints';
import { queries } from '../../api/queries';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { formatLabel } from '../../ui/format';
import { useToast } from '../../ui/Toast';
import type { EditionDialogProps } from './ChangeEditionDialog';
import { writeErrorMessage } from './messages';

/** Buyers who reserved before the end still pay and get their number: "Pending reservations made earlier stay valid". */
const PAYING = 'Buyers who are already paying keep their copy.';

/** What ending the sale does, with the edition's own figure. */
function consequences(copiesLeft: number): string {
  if (copiesLeft === 0) {
    return `No copy is free to withdraw: each one is sold or held by a buyer. The sale cannot be reopened. ${PAYING}`;
  }
  const withdrawn =
    copiesLeft === 1 ? 'Its 1 unsold copy is withdrawn' : `Its ${copiesLeft} unsold copies are withdrawn`;
  return `${withdrawn}, and the sale cannot be reopened. ${PAYING}`;
}

/**
 * The question before the sale ends. Ending is final: Inventory sets `endedAt` and `copiesLeft = 0`, and no call reopens
 * a sale (`EditionEndpoints.EndSaleAsync`). On 200 the list is read again and the dialog closes once it is back, so the
 * row shows the ended sale; a failure stays in the dialog.
 */
export function EndSaleDialog({ edition, onClose, fallbackFocus }: EditionDialogProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const label = formatLabel(edition.format);

  const end = useMutation({
    mutationFn: () => api.editions.endSale(edition.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queries.myEditions(edition.videoId).queryKey });
      toast({ title: 'Sale ended', description: `The ${label} edition is no longer on sale.`, tone: 'success' });
      onClose();
    },
  });

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={`End the sale of the ${label} edition?`}
      description={consequences(edition.copiesLeft)}
      confirmLabel="End sale"
      onConfirm={() => end.mutate()}
      loading={end.isPending}
      error={end.isError ? writeErrorMessage(end.error, 'Could not end the sale. Try again.') : null}
      confirmTestId="confirm-end-sale"
      cancelTestId="cancel-end-sale"
      errorTestId="end-sale-error"
      fallbackFocus={fallbackFocus}
    />
  );
}
