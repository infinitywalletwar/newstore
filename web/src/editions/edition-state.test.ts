import { describe, expect, it } from 'vitest';
import type { MyEdition } from '../api/models';
import { canEdit, canEndSale, editionState } from './edition-state';

const edition = (over: Partial<MyEdition> = {}): MyEdition => ({
  id: 'e1',
  videoId: 'v1',
  format: 'Dvd',
  price: 19.99,
  copiesTotal: 10,
  copiesLeft: 10,
  copiesHeld: 0,
  copiesSold: 0,
  revenue: 0,
  state: 'OnSale',
  canChange: true,
  createdAt: '2026-12-18T10:00:00Z',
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
    // Inventory says OnSale and no longer canChange: a copy was reserved once (lockedAt).
    const locked = edition({ copiesLeft: 9, copiesHeld: 1, canChange: false, lockedAt: AT });
    // The reservation expired and the copy came back: still locked, because Inventory never clears lockedAt.
    const released = edition({ copiesLeft: 10, canChange: false, lockedAt: AT });

    expect(editionState(locked)).toBe('Locked');
    expect(canEdit(locked)).toBe(false);
    expect(editionState(released)).toBe('Locked');
    expect(canEdit(released)).toBe(false);
    expect(canEndSale(locked)).toBe(true);
  });

  it('Sold_out_is_inventorys_state_and_can_still_be_ended', () => {
    const soldOut = edition({ copiesLeft: 0, copiesSold: 8, state: 'SoldOut', canChange: false, lockedAt: AT });

    expect(editionState(soldOut)).toBe('SoldOut');
    expect(canEdit(soldOut)).toBe(false);
    expect(canEndSale(soldOut)).toBe(true);
  });

  it('An_ended_sale_is_final_whatever_else_is_set', () => {
    const ended = edition({ copiesLeft: 0, copiesSold: 3, state: 'SaleEnded', canChange: false, endedAt: AT });

    expect(editionState(ended)).toBe('Ended');
    expect(canEdit(ended)).toBe(false);
    expect(canEndSale(ended)).toBe(false);
  });

  it('What_can_change_is_inventorys_answer_not_a_rule_of_the_page', () => {
    // canChange is the same condition as the WHERE of Inventory's PATCH (MyEditionResponse.From): the page follows it.
    const refusedByInventory = edition({ canChange: false });

    expect(canEdit(refusedByInventory)).toBe(false);
    expect(editionState(refusedByInventory)).toBe('Locked');
  });
});
