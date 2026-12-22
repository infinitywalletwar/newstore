import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { isStatus } from '../../api/http';
import { queries } from '../../api/queries';
import { PageHeader } from '../../ui/PageHeader';
import { TrackedShipment } from './TrackedShipment';
import { nextRetryDelay } from './tracking-client';
import { ShipmentNotFound, SignedOutNotice, TrackingSkeleton } from './TrackingStates';

/** A missing (or someone else's) shipment, or no session: asking again gives the same answer. */
const isFinal = (error: unknown) => isStatus(error, 404) || isStatus(error, 401);

/**
 * A DVD's delivery, live: the shipment is read once, then the hub keeps it current (`TrackedShipment`).
 *
 * The read retries with the hub's own backoff (0, 1, 2, then every 5 s): a stopped Delivery instance answers 502 for a
 * few seconds (ADR 0023), and a 500 may pass. A 404 or a 401 is final. TanStack Query calls `retryDelay` with the
 * number of failures before this one, which is the hub policy's `previousRetryCount`. Leaving the page cancels the read
 * and the retry it was waiting for.
 */
export function TrackingPage() {
  const { id = '' } = useParams();
  const shipment = useQuery({
    ...queries.shipment(id),
    retry: (_failureCount, error) => !isFinal(error),
    retryDelay: (failureCount) => nextRetryDelay(failureCount),
  });

  if (shipment.data) {
    // The key starts a new live state (and a new connection) for another shipment.
    return <TrackedShipment key={id} shipment={shipment.data} />;
  }
  if (isStatus(shipment.error, 404)) {
    return <ShipmentNotFound />;
  }
  if (isStatus(shipment.error, 401)) {
    // The session store has heard the 401 too (src/api/http.ts), so the header already offers "Sign in".
    return (
      <>
        <title>Tracking · newstore</title>
        <PageHeader back={{ to: '/me/copies', label: 'My copies' }} title="Tracking your DVD" />
        <SignedOutNotice />
      </>
    );
  }
  return <TrackingSkeleton retrying={shipment.failureCount > 0} />;
}
