import { describe, expect, it } from 'vitest';
import type { CreatorEdition } from '../api/models';
import { canEdit, canEndSale, copiesHeld, editionState } from './edition-state';

const edition = (over: Partial<CreatorEdition> = {}): CreatorEdition => ({
  id: 'e1',
  videoId: 'v1',
  creatorId: 'u1',
  format: 'Dvd',
  price: 19.99,
  copiesTotal: 10,
  copiesLeft: 10,
  copiesSold: 0,
  lockedAt: null,
  endedAt: null,
  ...over,
});
const AT = '2026-12-20T10:00:00Z';

describe('edition state', () => {
  it('An_edition_nobody_reserved_is_open_and_can_change', () => {
    const open = edition();

    expect(editionState(open)).toBe('Open');
    expect(canEdit(open)).toBe(true);
    expect(canEndSale(open)).toBe(true);
  });

  it('The_first_reserve_locks_the_price_and_the_copies_for_good', () => {
    const locked = edition({ copiesLeft: 9, lockedAt: AT });
    // The reservation expired and the copy came back: still locked, because lockedAt is never cleared.
    const released = edition({ copiesLeft: 10, lockedAt: AT });

    expect(editionState(locked)).toBe('Locked');
    expect(canEdit(locked)).toBe(false);
    expect(editionState(released)).toBe('Locked');
    expect(canEdit(released)).toBe(false);
    expect(canEndSale(locked)).toBe(true);
  });

  it('Sold_out_is_no_copies_left_while_the_sale_runs_and_can_still_be_ended', () => {
    const soldOut = edition({ copiesLeft: 0, copiesSold: 8, lockedAt: AT });

    expect(editionState(soldOut)).toBe('SoldOut');
    expect(canEdit(soldOut)).toBe(false);
    expect(canEndSale(soldOut)).toBe(true);
  });

  it('An_ended_sale_is_final_whatever_else_is_set', () => {
    const ended = edition({ copiesLeft: 0, copiesSold: 3, lockedAt: AT, endedAt: AT });
    const endedUnsold = edition({ copiesLeft: 0, endedAt: AT });

    expect(editionState(ended)).toBe('Ended');
    expect(editionState(endedUnsold)).toBe('Ended');
    expect(canEdit(endedUnsold)).toBe(false);
    expect(canEndSale(ended)).toBe(false);
  });

  it('Held_copies_are_counted_only_while_the_sale_runs', () => {
    expect(copiesHeld(edition({ copiesTotal: 10, copiesLeft: 6, copiesSold: 3, lockedAt: AT }))).toBe(1);
    expect(copiesHeld(edition())).toBe(0);
    // After the end the unsold copies are withdrawn (copiesLeft 0): the difference is no longer "held".
    expect(
      copiesHeld(edition({ copiesTotal: 10, copiesLeft: 0, copiesSold: 3, lockedAt: AT, endedAt: AT })),
    ).toBeNull();
  });
});
