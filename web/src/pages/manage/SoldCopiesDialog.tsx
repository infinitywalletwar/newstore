import { useQuery } from '@tanstack/react-query';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { formatDateTime, formatLabel } from '../../ui/format';
import { RefreshIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { Skeleton } from '../../ui/Skeleton';
import type { EditionDialogProps } from './ChangeEditionDialog';
import { copiesErrorMessage, copiesCount } from './messages';

const COPY = 'flex items-baseline justify-between gap-3 rounded-md bg-raised px-3.5 py-2.5';

/**
 * The copies of an edition sold so far, by number, with when each was sold. Read when the dialog opens (its content is
 * mounted only while it is open), never before. The buyer is not shown: Inventory sends a bare user id, and no API
 * turns it into a name.
 */
export function SoldCopiesDialog({ edition, onClose, fallbackFocus }: EditionDialogProps) {
  const copies = useQuery(queries.editionCopies(edition.id));

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title="Sold copies"
      fallbackFocus={fallbackFocus}
      description={`The ${formatLabel(edition.format)} edition: ${copiesCount(edition.copiesSold)} sold, each with its number.`}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {copies.isPending ? (
        <div role="status" aria-label="Loading the sold copies" className="grid gap-2 sm:grid-cols-2">
          {Array.from({ length: Math.max(1, Math.min(edition.copiesSold, 6)) }, (_, i) => (
            <Skeleton key={i} className="h-11" />
          ))}
        </div>
      ) : copies.isError ? (
        <Notice
          tone="danger"
          data-testid="copies-error"
          action={
            <Button
              loading={copies.isFetching}
              leading={<RefreshIcon className="size-4" />}
              onClick={() => void copies.refetch()}
            >
              Try again
            </Button>
          }
        >
          {copiesErrorMessage(copies.error)}
        </Notice>
      ) : copies.data.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-muted">No copy of this edition has been sold yet.</p>
      ) : (
        <ol className="grid gap-2 sm:grid-cols-2">
          {copies.data.map((copy) => (
            <li key={copy.number} data-testid="edition-copy" className={COPY}>
              <span className="tabular font-semibold text-ink">#{copy.number}</span>
              <time dateTime={copy.assignedAt} className="tabular text-sm text-ink-muted">
                {formatDateTime(copy.assignedAt)}
              </time>
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
