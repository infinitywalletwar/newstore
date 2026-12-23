import type { ReactNode, Ref } from 'react';
import type { CreatorEdition } from '../../api/models';
import {
  canEdit,
  canEndSale,
  copiesHeld,
  EDITION_STATE_LABELS,
  editionState,
  type EditionState,
} from '../../editions/edition-state';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { formatDate, formatLabel, formatPrice } from '../../ui/format';
import { RefreshIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { Price } from '../../ui/Price';
import { Skeleton } from '../../ui/Skeleton';
import { StatTile } from '../../ui/StatTile';
import { EDITION_STATE, StatusChip } from '../../ui/StatusChip';

/**
 * The figures: two to a line on a phone (a tile a third as wide would cut "1000 of 1000"), three from `sm` up, in
 * columns of the same width in every row, so Sold, Left and Held line up down the list.
 */
const FIGURES = 'grid grid-cols-2 gap-2 sm:max-w-2xl sm:grid-cols-3 sm:gap-3';
/** The footer: why the edition is as it is, then the actions; one above the other on a phone. */
const FOOTER =
  'flex flex-col gap-3 border-t border-line px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5';
/** An ended row has no card of its own: a dashed outline on the page's background, quieter than a sale that runs. */
const ENDED_SURFACE = 'rounded-lg border border-dashed border-line';
const NOTE = 'text-sm text-ink-muted';

export interface EditionRowProps {
  edition: CreatorEdition;
  onEdit: () => void;
  onEndSale: () => void;
  onShowCopies: () => void;
  /** The row's element: the page moves the focus here when a dialog closes and the button that opened it is gone. */
  ref?: Ref<HTMLLIElement>;
}

/**
 * One edition, as its creator sees it, from Inventory's answer only. The format and the state lead, the price is the
 * large figure, then what was sold, what is left and what buyers hold, and at the end what the state allows: Edit
 * while nobody reserved a copy, End sale until it ended, Sold copies once one was sold.
 */
export function EditionRow({ edition, onEdit, onEndSale, onShowCopies, ref }: EditionRowProps) {
  const state = editionState(edition);
  const held = copiesHeld(edition);
  const label = formatLabel(edition.format);
  const ended = state === 'Ended';
  // After each button's words, which edition it acts on, for a screen reader: two DVD editions differ by their price.
  const which = (words: string) => (
    <span className="sr-only">{` ${words} ${label} edition at ${formatPrice(edition.price)}`}</span>
  );

  const content = (
    <>
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{label}</Badge>
            <StatusChip data-testid="edition-state" {...EDITION_STATE[state]}>
              {EDITION_STATE_LABELS[state]}
            </StatusChip>
          </div>
          <p className="leading-none">
            <span className="sr-only">Price </span>
            <Price data-testid="edition-price" value={edition.price} className={ended ? 'text-xl' : 'text-3xl'} />
          </p>
        </div>
        <dl className={FIGURES}>
          <StatTile data-testid="edition-sold" label="Sold" value={edition.copiesSold} />
          <StatTile
            data-testid="edition-left"
            label="Left"
            value={edition.copiesLeft}
            hint={`of ${edition.copiesTotal}`}
          />
          {held !== null && held > 0 && (
            <StatTile data-testid="edition-held" label="Held" value={held} hint="in checkout" />
          )}
        </dl>
      </div>
      <div className={FOOTER}>
        <StateNote edition={edition} state={state} />
        <div className="flex flex-wrap gap-2 sm:shrink-0 sm:flex-nowrap">
          {canEdit(edition) && (
            <Button data-testid="edit-edition" className="flex-1 sm:flex-none" onClick={onEdit}>
              Edit{which('the')}
            </Button>
          )}
          {edition.copiesSold > 0 && (
            <Button data-testid="show-copies" className="flex-1 sm:flex-none" onClick={onShowCopies}>
              Sold copies{which('of the')}
            </Button>
          )}
          {canEndSale(edition) && (
            <Button variant="danger" data-testid="end-sale" className="flex-1 sm:flex-none" onClick={onEndSale}>
              End sale{which('of the')}
            </Button>
          )}
        </div>
      </div>
    </>
  );

  return (
    <li
      ref={ref}
      // Not a Tab stop, but it can be given the focus: after End sale the button that asked is gone, and the focus
      // comes here instead of falling to the top of the page. The radius is the focus ring's.
      tabIndex={-1}
      data-testid="creator-edition"
      data-edition-id={edition.id}
      data-format={edition.format}
      data-state={state}
      className="animate-fade-in rounded-lg"
    >
      {ended ? <div className={ENDED_SURFACE}>{content}</div> : <Card padding="none">{content}</Card>}
    </li>
  );
}

/** Why the edition is as it is: what can still change, since when it is fixed, or when the sale ended. */
function StateNote({ edition, state }: { edition: CreatorEdition; state: EditionState }) {
  const date = (iso: string): ReactNode => (
    <time dateTime={iso} className="text-ink">
      {formatDate(iso)}
    </time>
  );
  if (state === 'Ended' && edition.endedAt) {
    return <p className={NOTE}>The sale ended on {date(edition.endedAt)}.</p>;
  }
  if (edition.lockedAt) {
    return (
      <p data-testid="edition-locked-note" className={NOTE}>
        The price and the number of copies are fixed: the first copy was reserved on {date(edition.lockedAt)}.
      </p>
    );
  }
  return <p className={NOTE}>The price and the copies can change until the first copy is reserved.</p>;
}

/** A row whose edition did not load. The other rows stay; this one can be read again by itself. */
export function EditionRowFailed({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  return (
    <Notice
      tone="danger"
      data-testid="edition-load-error"
      action={
        <Button loading={retrying} leading={<RefreshIcon className="size-4" />} onClick={onRetry}>
          Try again
        </Button>
      }
    >
      <p className="font-semibold">This edition did not load.</p>
      <p className="mt-0.5 text-ink-muted">Inventory did not answer for it. The other editions are as listed.</p>
    </Notice>
  );
}

/** The shape of an `EditionRow`, so the list does not jump when an edition arrives. */
export function EditionRowSkeleton() {
  return (
    <Card padding="none">
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <Skeleton shape="full" className="h-5.5 w-12" />
            <Skeleton shape="full" className="h-6 w-20" />
          </div>
          <Skeleton className="h-8 w-24" />
        </div>
        <div className={FIGURES}>
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      </div>
      <div className={FOOTER}>
        <Skeleton className="h-4 w-full max-w-sm" />
        <Skeleton className="h-10 w-full sm:w-44" />
      </div>
    </Card>
  );
}
