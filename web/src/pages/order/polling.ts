import { FINAL_STATUSES, type OrderStatus } from '../../api/models';

/** The order is asked for again this long after each answer, while its status still moves by itself. */
export const POLL_INTERVAL_MS = 1000;
/** Polling stops this long after the page opened; the page then says to refresh later. */
export const POLL_LIMIT_MS = 2 * 60 * 1000;

// A DVD's shipment is created by an event after the order completes, so it appears a moment later.
export const SHIPMENT_POLL_INTERVAL_MS = 2000;
export const SHIPMENT_POLL_LIMIT_MS = 60 * 1000;

/**
 * True while the status changes without the buyer: Paying and Refunding. `Reserved` waits for the buyer to pay, and a
 * final status (`FINAL_STATUSES`) never changes again; neither is asked for again.
 */
export function movesByItself(status: OrderStatus): boolean {
  return status !== 'Reserved' && !FINAL_STATUSES.includes(status);
}

/**
 * When a query last got an answer, good or bad. TanStack Query stamps a success with `dataUpdatedAt` and a failure
 * with `errorUpdatedAt` (both `Date.now()` when the answer arrived), so the larger one is the latest answer. A query
 * that has never been answered has both at 0.
 */
export function answeredAt(state: { dataUpdatedAt: number; errorUpdatedAt: number }): number {
  return Math.max(state.dataUpdatedAt, state.errorUpdatedAt);
}
