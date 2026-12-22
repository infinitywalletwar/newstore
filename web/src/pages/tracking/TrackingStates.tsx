import { Link } from 'react-router';
import { session, useSession } from '../../auth/session';
import { Button, buttonClass } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { TruckIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { PageHeader } from '../../ui/PageHeader';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState } from '../../ui/States';

// The states the page shows instead of the shipment, or above it. Two of them can come from either the first read or
// the hub (not found, signed out), so each is drawn here once.

/** Where the tracking page hangs from: the header's link back, in every state that has a header. */
export const MY_COPIES = { to: '/me/copies', label: 'My copies' };

/** Under the title until the DVD is delivered, and while the shipment loads: the same line, so nothing jumps. */
export const LIVE_DESCRIPTION = 'Follow the courier live, from the warehouse to your door.';

/** A 404 from the read, or `not-found` from the hub: missing, or not this buyer's. */
export function ShipmentNotFound() {
  return (
    <div data-testid="tracking-not-found">
      <title>No such shipment · newstore</title>
      <EmptyState
        icon={<TruckIcon className="size-6" />}
        title="No such shipment."
        titleAs="h1"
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

/**
 * A 401 from the first read: there is no shipment to show, only why, as on the order page and on My copies. When the
 * gateway said the session ended, the shell's notice says so and has its own Sign in (src/app/AppShell.tsx); the page
 * repeats neither. The sign-in comes back to this page.
 */
export function SignedOut() {
  const { notice } = useSession();
  return (
    <div data-testid="tracking-signed-out">
      <EmptyState
        icon={<TruckIcon className="size-6" />}
        title="Sign in to follow this delivery."
        description="A delivery is shown to the account that bought the DVD."
        action={
          notice ? undefined : (
            <Button data-testid="tracking-sign-in" onClick={() => session.signIn()}>
              Sign in
            </Button>
          )
        }
      />
    </div>
  );
}

/**
 * A 401 while the page was tracking: tracking has stopped, and what was loaded stays on the page. Nothing when the
 * shell's notice already says that the session ended: two banners with the same words and two Sign in buttons, one
 * under the other, say it no better. The sign-in comes back to this page.
 */
export function SignedOutNotice({ className }: { className?: string }) {
  const { notice } = useSession();
  if (notice) {
    return null;
  }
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

/**
 * The shape of the page while the shipment loads, and the notice while the read is being retried. The header is the
 * real one, without the copy number: the read can be retried for a long time (a stopped Delivery instance), and the
 * page has its heading and its way back meanwhile.
 */
export function TrackingSkeleton({ retrying }: { retrying: boolean }) {
  return (
    <>
      <title>Tracking · newstore</title>
      {retrying && (
        <Notice tone="warning" role="alert" data-testid="tracking-load-error" className="mb-6">
          The shipment didn't load. Trying again…
        </Notice>
      )}
      <PageHeader
        back={MY_COPIES}
        title="Tracking your DVD"
        description={LIVE_DESCRIPTION}
        actions={<Skeleton shape="full" className="h-6 w-24" />}
      />
      <div role="status" aria-label="Loading the shipment">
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
