import { useQueries, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { isStatus } from '../../api/http';
import type { MyVideo } from '../../api/models';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { DiscIcon, RefreshIcon } from '../../ui/icons';
import { EmptyState, ErrorState } from '../../ui/States';
import { ChangeEditionDialog } from './ChangeEditionDialog';
import { CreateEditionDialog } from './CreateEditionDialog';
import { EditionRow, EditionRowFailed, EditionRowSkeleton } from './EditionRow';
import { EndSaleDialog } from './EndSaleDialog';
import { SignedOut } from './SignedOut';
import { SoldCopiesDialog } from './SoldCopiesDialog';

/** The dialog that is open, if any. Each is mounted only while open, so it starts fresh every time. */
type OpenDialog = { kind: 'create' } | { kind: 'change' | 'end-sale' | 'copies'; editionId: string };

/**
 * The editions of a published video, for its creator.
 *
 * Two services answer (`docs/creator-tools.md`, "Two services answer for one edition"): Catalog says which editions the
 * video has (Inventory has no list call), and Inventory says what each one is now, one read per row. Catalog's copy
 * lags Inventory by about two seconds, so an edition created here is kept on the page from Inventory's answer until
 * Catalog's list has it, even when a refresh comes first.
 */
export function Editions({ video }: { video: MyVideo }) {
  const list = useQuery(queries.editions(video.id));
  // Created on this page; Catalog's list may not have them yet.
  const [created, setCreated] = useState<string[]>([]);
  const listed = list.data?.map((e) => e.id) ?? [];
  const ids = list.data ? [...listed, ...created.filter((id) => !listed.includes(id))] : [];
  const rows = useQueries({ queries: ids.map((id) => queries.creatorEdition(id)) });
  const editionOf = (id: string) => rows[ids.indexOf(id)]?.data;
  // The session ended since the page was entered: one sign-in state for the section, whichever read met the 401.
  const signedOut = isStatus(list.error, 401) || rows.some((row) => isStatus(row.error, 401));

  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const close = () => setDialog(null);
  // Where the focus goes when a dialog closes and the button that opened it is gone (`Dialog`'s `fallbackFocus`): the
  // edition's row after a sale ended or a change was refused, the header's New edition after the first edition replaced
  // the empty state's.
  const rowElements = useRef(new Map<string, HTMLLIElement>());
  const newEditionButton = useRef<HTMLButtonElement>(null);
  const rowOfDialog = () => (dialog && dialog.kind !== 'create' ? rowElements.current.get(dialog.editionId) : null);
  const dialogEdition = dialog && dialog.kind !== 'create' ? editionOf(dialog.editionId) : undefined;

  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      // `refetch` never throws: a read that fails shows in its own place (the list, or its row).
      await Promise.all([list.refetch(), ...rows.map((row) => row.refetch())]);
    } finally {
      setRefreshing(false);
    }
  };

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
              onClick={() => void refresh()}
            >
              Refresh
            </Button>
            {/* With no edition yet, the empty state below has the one New edition. */}
            {ids.length > 0 && newEdition}
          </div>
        )}
      </div>

      {signedOut ? (
        <SignedOut />
      ) : list.isPending ? (
        <div role="status" aria-label="Loading the editions" className="flex flex-col gap-3">
          <EditionRowSkeleton />
          <EditionRowSkeleton />
        </div>
      ) : list.data === undefined ? (
        <ErrorState
          title="Could not load the editions."
          description="The catalog did not answer. It is usually back in a moment."
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      ) : ids.length === 0 ? (
        <EmptyState
          icon={<DiscIcon className="size-6" />}
          title="Not for sale yet."
          description="This video has no edition, so nobody can buy a copy of it. Create the first one: choose a format, a price and how many numbered copies to sell."
          action={newEdition}
        />
      ) : (
        <ul
          aria-busy={refreshing || undefined}
          className={cx(
            'flex flex-col gap-3 transition-opacity duration-(--duration-base)',
            refreshing && 'opacity-50',
          )}
        >
          {ids.map((id, i) => {
            const row = rows[i];
            if (row?.data) {
              const open = (kind: 'change' | 'end-sale' | 'copies') => () => setDialog({ kind, editionId: id });
              return (
                <EditionRow
                  key={id}
                  ref={(element) => {
                    if (element) {
                      rowElements.current.set(id, element);
                    } else {
                      rowElements.current.delete(id);
                    }
                  }}
                  edition={row.data}
                  onEdit={open('change')}
                  onEndSale={open('end-sale')}
                  onShowCopies={open('copies')}
                />
              );
            }
            return (
              <li key={id}>
                {row?.isError ? (
                  <EditionRowFailed onRetry={() => void row.refetch()} retrying={row.isFetching} />
                ) : (
                  <div role="status" aria-label="Loading an edition">
                    <EditionRowSkeleton />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {dialog?.kind === 'create' && (
        <CreateEditionDialog
          video={video}
          onCreated={(edition) => setCreated((ids) => [...ids, edition.id])}
          onClose={close}
          fallbackFocus={() => newEditionButton.current}
        />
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
