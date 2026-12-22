import { Link } from 'react-router';
import { session } from '../../auth/session';
import { Button, buttonClass } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { TruckIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState } from '../../ui/States';

// The states the page shows instead of the shipment, or above it. Two of them can come from either the first read or
// the hub (not found, signed out), so each is drawn here once.

/** A 404 from the read, or `not-found` from the hub: missing, or not this buyer's. */
export function ShipmentNotFound() {
  return (
    <div data-testid="tracking-not-found">
      <title>No such shipment · newstore</title>
      <EmptyState
        icon={<TruckIcon className="size-6" />}
        title="No such shipment."
        description="There is no shipment at this address, or it isn't one of yours. Your DVDs and their deliveries are in My copies."
        action={
          <Link to="/me/copies" className={buttonClass()}>
            See my copies
          </Link>
        }
      />
    </div>
  );
}

/** A 401: tracking has stopped. The sign-in comes back to this page. */
export function SignedOutNotice({ className }: { className?: string }) {
  return (
    <Notice
      tone="warning"
      role="alert"
      data-testid="tracking-signed-out"
      className={className}
      action={
        <Button variant="primary" size="sm" data-testid="tracking-sign-in" onClick={() => session.signIn()}>
          Sign in
        </Button>
      }
    >
      Your session ended. Sign in to keep tracking.
    </Notice>
  );
}

/** The shape of the page while the shipment loads, and the notice while the read is being retried. */
export function TrackingSkeleton({ retrying }: { retrying: boolean }) {
  return (
    <>
      <title>Tracking · newstore</title>
      {retrying && (
        <Notice tone="warning" role="alert" data-testid="tracking-load-error" className="mb-6">
          The shipment didn't load. Trying again…
        </Notice>
      )}
      <div role="status" aria-label="Loading the shipment">
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-64 sm:w-96" />
          </div>
          <Skeleton shape="full" className="h-6 w-24" />
        </div>
        <Card padding="lg">
          <div className="grid gap-7 sm:grid-cols-4 sm:gap-6">
            {[1, 2, 3, 4].map((step) => (
              <div key={step} className="flex gap-4 sm:flex-col sm:gap-3">
                <Skeleton shape="full" className="size-8 shrink-0" />
                <div className="flex flex-col gap-2 pt-1.5 sm:pt-0">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-3 w-32" />
                </div>
              </div>
            ))}
          </div>
        </Card>
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <Skeleton shape="lg" className="h-96 lg:h-140" />
          <Card padding="lg" className="flex flex-col gap-6">
            {[1, 2, 3].map((row) => (
              <div key={row} className="flex flex-col gap-2">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-4 w-full" />
              </div>
            ))}
          </Card>
        </div>
      </div>
    </>
  );
}
