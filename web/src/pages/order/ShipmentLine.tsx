import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import type { ShipmentSummary } from '../../api/models';
import { answeredAt, queries } from '../../api/queries';
import { buttonClass } from '../../ui/Button';
import { ArrowRightIcon, Spinner, TruckIcon } from '../../ui/icons';
import { SHIPMENT_POLL_INTERVAL_MS, SHIPMENT_POLL_LIMIT_MS } from './polling';
import { TextLink } from './TextLink';

const shipmentOf = (shipments: ShipmentSummary[] | undefined, orderId: string) =>
  shipments?.find((s) => s.orderId === orderId);

/**
 * Where a completed DVD order's shipment is: a link to its tracking page once Delivery lists it.
 *
 * The page renders this only for a completed DVD order, so a Digital order never asks. Mounting it starts the search:
 * `GET /api/me/shipments` at once, then every 2 s until the shipment is there, for at most a minute from the mount.
 * A failed call is "not yet": its answer only moves the clock. Unmounting stops it (the query loses its observer).
 */
export function ShipmentLine({ orderId }: { orderId: string }) {
  // The search's own clock. A lazy initial state, so it is read once, at the mount.
  const [startedAt] = useState(() => Date.now());
  const shipments = useQuery({
    ...queries.myShipments(),
    refetchInterval: (query) =>
      shipmentOf(query.state.data, orderId) === undefined &&
      answeredAt(query.state) - startedAt < SHIPMENT_POLL_LIMIT_MS
        ? SHIPMENT_POLL_INTERVAL_MS
        : false,
    // The Angular page asked on a timer whatever the tab's visibility; so does this one, for its one minute.
    refetchIntervalInBackground: true,
  });

  const shipment = shipmentOf(shipments.data, orderId);
  const gaveUp = shipment === undefined && answeredAt(shipments) - startedAt >= SHIPMENT_POLL_LIMIT_MS;

  return (
    <section aria-labelledby="delivery-heading" className="flex flex-col gap-3 border-t border-line pt-5">
      <h2 id="delivery-heading" className="flex items-center gap-2 text-sm font-semibold text-ink">
        <TruckIcon className="size-4 text-ink-muted" />
        Delivery
      </h2>
      {shipment ? (
        <div className="animate-fade-in">
          <Link data-testid="track-link" to={`/shipments/${shipment.id}`} className={buttonClass()}>
            Track your delivery
            <ArrowRightIcon className="size-4" />
          </Link>
        </div>
      ) : gaveUp ? (
        <p data-testid="shipment-late" className="text-sm text-ink-muted">
          Your shipment isn&apos;t listed yet. Look in <TextLink to="/me/copies">My copies</TextLink> later.
        </p>
      ) : (
        <p data-testid="shipment-pending" className="flex items-center gap-2 text-sm text-ink-muted">
          <Spinner className="size-4 shrink-0" />
          Preparing your shipment…
        </p>
      )}
    </section>
  );
}
