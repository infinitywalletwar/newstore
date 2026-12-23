import type { CreatorEdition } from '../api/models';

/**
 * Where an edition is in its life, as its creator sees it. It is read off Inventory's answer, never stored:
 *
 * - `Open`: on sale and nobody has reserved a copy yet, so the price and the number of copies can still change.
 * - `Locked`: on sale, and the first copy was reserved (`lockedAt`): the price and the copies are fixed for good.
 * - `SoldOut`: every copy is held or sold. Not final: a reservation that expires puts its copy back (`Locked` again).
 * - `Ended`: the creator ended the sale (`endedAt`). Final.
 */
export type EditionState = 'Open' | 'Locked' | 'SoldOut' | 'Ended';

export const EDITION_STATE_LABELS: Record<EditionState, string> = {
  Open: 'On sale',
  Locked: 'On sale',
  SoldOut: 'Sold out',
  Ended: 'Sale ended',
};

type StateFields = Pick<CreatorEdition, 'copiesLeft' | 'lockedAt' | 'endedAt'>;

export function editionState(edition: StateFields): EditionState {
  if (edition.endedAt !== null) {
    return 'Ended';
  }
  if (edition.copiesLeft <= 0) {
    return 'SoldOut';
  }
  return edition.lockedAt === null ? 'Open' : 'Locked';
}

/** The price and the number of copies can change: Inventory's PATCH matches only `locked_at IS NULL AND ended_at IS NULL`. */
export const canEdit = (edition: StateFields): boolean => edition.lockedAt === null && edition.endedAt === null;

/** The sale can be ended: any edition that has not ended, a sold-out one included (a held copy may still come back). */
export const canEndSale = (edition: StateFields): boolean => edition.endedAt === null;

/**
 * Copies that are reserved and not paid for yet. Only while the sale runs: ending it sets `copiesLeft` to 0, and from
 * then on the difference is the withdrawn copies too, so there is nothing to say (null).
 */
export function copiesHeld(edition: Pick<CreatorEdition, 'copiesTotal' | 'copiesLeft' | 'copiesSold' | 'endedAt'>) {
  return edition.endedAt === null ? Math.max(0, edition.copiesTotal - edition.copiesLeft - edition.copiesSold) : null;
}
