import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { isStatus } from '../../api/http';
import type { MyEditions, MyVideo } from '../../api/models';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { formatPrice } from '../../ui/format';
import { DiscIcon, RefreshIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { Skeleton } from '../../ui/Skeleton';
import { StatTile } from '../../ui/StatTile';
import { EmptyState, ErrorState } from '../../ui/States';
import { ChangeEditionDialog } from './ChangeEditionDialog';
import { CreateEditionDialog } from './CreateEditionDialog';
import { EditionRow, EditionRowSkeleton } from './EditionRow';
import { EndSaleDialog } from './EndSaleDialog';
import { SignedOut } from './SignedOut';
import { SoldCopiesDialog } from './SoldCopiesDialog';

/** The dialog that is open, if any. Each is mounted only while open, so it starts fresh every time. */
type OpenDialog = { kind: 'create' } | { kind: 'change' | 'end-sale' | 'copies'; editionId: string };

/** The video's two sums, two to a line on every screen. */
const TOTALS = 'grid grid-cols-2 gap-2 sm:max-w-md sm:gap-3';

/**
 * The editions of a published video with their sales, for its creator: one read of Inventory's
 * `GET /api/me/editions?videoId=` (ADR 0038), which has every edition with its state and figures, and the video's
 * totals. Every write goes to Inventory too, so after one the page reads the list again and the change is already in
 * it: no copy that lags, and nothing the page must remember between two reads.
 */
export function Editions({ video }: { video: MyVideo }) {
  const list = useQuery(queries.myEditions(video.id));
  const editions = list.data?.editions ?? [];
  const editionOf = (id: string) => editions.find((e) => e.id === id);
  // The session ended since the page was entered: the sign-in state for the section, never a retry that fails again.
  const signedOut = isStatus(list.error, 401);
  // A read after the first one failed: the editions shown are the last that loaded, and the page says so.
  const refreshFailed = list.isError && list.data !== undefined && !signedOut;
  // Refresh, or the read again after a write: what is shown stays, dimmed, until the answer.
  const refreshing = list.isRefetching;

  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const close = () => setDialog(null);
  // Where the focus goes when a dialog closes and the button that opened it is gone (`Dialog`'s `fallbackFocus`): the
  // edition's row after a sale ended or a change was refused, the header's New edition after the first edition replaced
  // the empty state's.
  const rowElements = useRef(new Map<string, HTMLLIElement>());
  const newEditionButton = useRef<HTMLButtonElement>(null);
  const rowOfDialog = () => (dialog && dialog.kind !== 'create' ? rowElements.current.get(dialog.editionId) : null);
  const dialogEdition = dialog && dialog.kind !== 'create' ? editionOf(dialog.editionId) : undefined;

  // One of the two is on the page at a time: the empty state's while there is no edition, the header's after.
  const newEdition = (
    <Button
      ref={newEditionButton}
      variant="primary"
      data-testid="new-edition"
      onClick={() => setDialog({ kind: 'create' })}
    >
      New edition
    </Button>
  );

  return (
    <section aria-labelledby="editions-heading" className="mt-10">
      <div className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 id="editions-heading" className="text-xl font-semibold text-ink">
            Editions
          </h2>
          <p className="mt-1 max-w-xl text-sm text-ink-muted">
            The numbered copies of this video you sell. Each edition has one format, a price and a fixed number of
            copies.
          </p>
        </div>
        {list.data && !signedOut && (
          <div className="flex shrink-0 gap-2">
            <Button
              variant="ghost"
              data-testid="refresh-editions"
              loading={refreshing}
              leading={<RefreshIcon className="size-4" />}
              onClick={() => void list.refetch()}
            >
              Refresh
            </Button>
            {/* With no edition yet, the empty state below has the one New edition. */}
            {editions.length > 0 && newEdition}
          </div>
        )}
      </div>

      {signedOut ? (
        <SignedOut />
      ) : list.isPending ? (
        <div role="status" aria-label="Loading the editions" className="flex flex-col gap-3">
          <div className={cx(TOTALS, 'mb-3')}>
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
          <EditionRowSkeleton />
          <EditionRowSkeleton />
        </div>
      ) : list.data === undefined ? (
        <ErrorState
          title="Could not load the editions."
          description="Inventory did not answer. It is usually back in a moment."
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      ) : editions.length === 0 ? (
        <EmptyState
          icon={<DiscIcon className="size-6" />}
          title="Not for sale yet."
          description="This video has no edition, so nobody can buy a copy of it. Create the first one: choose a format, a price and how many numbered copies to sell."
          action={newEdition}
        />
      ) : (
        <>
          {refreshFailed && (
            <Notice tone="danger" data-testid="editions-refresh-error" className="mb-4">
              <p className="font-semibold">Could not refresh the editions.</p>
              <p className="mt-0.5 text-ink-muted">
                Inventory did not answer. The figures below are from the last time it did.
              </p>
            </Notice>
          )}
          <div
            aria-busy={refreshing || undefined}
            className={cx('transition-opacity duration-(--duration-base)', refreshing && 'opacity-50')}
          >
            <SalesTotals totals={list.data.totals} />
            <ul className="flex flex-col gap-3">
              {editions.map((edition) => {
                const open = (kind: 'change' | 'end-sale' | 'copies') => () =>
                  setDialog({ kind, editionId: edition.id });
                return (
                  <EditionRow
                    key={edition.id}
                    ref={(element) => {
                      if (element) {
                        rowElements.current.set(edition.id, element);
                      } else {
                        rowElements.current.delete(edition.id);
                      }
                    }}
                    edition={edition}
                    onEdit={open('change')}
                    onEndSale={open('end-sale')}
                    onShowCopies={open('copies')}
                  />
                );
              })}
            </ul>
          </div>
        </>
      )}

      {dialog?.kind === 'create' && (
        <CreateEditionDialog video={video} onClose={close} fallbackFocus={() => newEditionButton.current} />
      )}
      {dialog?.kind === 'change' && dialogEdition && (
        <ChangeEditionDialog edition={dialogEdition} onClose={close} fallbackFocus={rowOfDialog} />
      )}
      {dialog?.kind === 'end-sale' && dialogEdition && (
        <EndSaleDialog edition={dialogEdition} onClose={close} fallbackFocus={rowOfDialog} />
      )}
      {dialog?.kind === 'copies' && dialogEdition && (
        <SoldCopiesDialog edition={dialogEdition} onClose={close} fallbackFocus={rowOfDialog} />
      )}
    </section>
  );
}

/**
 * The video's sales: Inventory's `totals`, never a sum the page makes, and what "test revenue" means, in the words of
 * the API's own description (ADR 0038).
 */
function SalesTotals({ totals }: { totals: MyEditions['totals'] }) {
  return (
    <div className="mb-5">
      <dl className={TOTALS}>
        <StatTile data-testid="sales-total-sold" label="Copies sold" value={totals.copiesSold} />
        <StatTile data-testid="sales-total-revenue" label="Test revenue" value={formatPrice(totals.revenue)} />
      </dl>
      <p data-testid="sales-revenue-note" className="mt-2 max-w-2xl text-xs text-ink-muted">
        Test revenue is copies sold × price, as Inventory counts it: a copy is sold once its reservation is confirmed
        after the buyer’s payment succeeded.
      </p>
    </div>
  );
}
