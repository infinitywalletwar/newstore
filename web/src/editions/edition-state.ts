import type { MyEdition } from '../api/models';

/**
 * Where an edition is in its life, as its creator sees it. Inventory says it (`GET /api/me/editions`): `state` is
 * OnSale, SoldOut or SaleEnded, and `canChange` splits OnSale in two. Nothing here works it out from the figures.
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

type StateFields = Pick<MyEdition, 'state' | 'canChange'>;

export function editionState(edition: StateFields): EditionState {
  switch (edition.state) {
    case 'SaleEnded':
      return 'Ended';
    case 'SoldOut':
      return 'SoldOut';
    case 'OnSale':
      return edition.canChange ? 'Open' : 'Locked';
  }
}

/**
 * The price and the number of copies can change. Inventory's `canChange` is the condition of its PATCH's `UPDATE … WHERE
 * locked_at IS NULL AND ended_at IS NULL` (`MyEditionResponse.From`), so the page offers Edit exactly when the write
 * could succeed, as of the list's answer.
 */
export const canEdit = (edition: StateFields): boolean => edition.canChange;

/** The sale can be ended: any edition that has not ended, a sold-out one included (a held copy may still come back). */
export const canEndSale = (edition: StateFields): boolean => edition.state !== 'SaleEnded';
