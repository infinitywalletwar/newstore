import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { isStatus } from '../../api/http';
import { problemTitle } from '../../api/problem';
import { answeredAt, queries } from '../../api/queries';
import { session, useSession } from '../../auth/session';
import { Button, buttonClass } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { FilmIcon } from '../../ui/icons';
import { NARROW_PAGE } from '../../ui/layout';
import { PageHeader } from '../../ui/PageHeader';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../ui/States';
import { ORDER_GRID, OrderDetails } from './OrderDetails';
import { POLL_INTERVAL_MS, POLL_LIMIT_MS, movesByItself } from './polling';

/**
 * One order, from the hold to the copy number. Pay sends the browser to the payment provider, which sends it back
 * here; the page then follows the order until its status settles.
 *
 * Polling is the query's `refetchInterval`, as a function of the query: TanStack Query calls it again whenever the
 * query's state changes, so it decides after every answer. It asks again a second later while the status moves by
 * itself (Paying, Refunding), and stops two minutes after the page opened. A failed poll keeps the last status (the
 * query keeps its last data) and does not stop the polling. Leaving the page stops everything: the query loses its
 * only observer, which clears the timer and aborts a request still on its way.
 */
export function OrderPage() {
  const { id = '' } = useParams();
  // The page's own clock for the two-minute limit. A lazy initial state, so it is read once, at the mount.
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const order = useQuery({
    ...queries.order(id),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status !== undefined && movesByItself(status) && answeredAt(query.state) - startedAt < POLL_LIMIT_MS
        ? POLL_INTERVAL_MS
        : false;
    },
    // In a hidden tab too: the buyer may be looking at another one while the payment settles. Two minutes at most.
    refetchIntervalInBackground: true,
  });

  if (order.isPending) {
    return <OrderSkeleton />;
  }

  // The first read failed: there is nothing to show but why. (A failed poll after the first answer keeps `data`.)
  if (order.data === undefined) {
    return (
      <div className={NARROW_PAGE}>
        <PageHeader title="Your order" />
        <FirstLoadFailed
          error={order.error}
          onRetry={() => {
            // Trying again starts the page over, two-minute limit included.
            setStartedAt(Date.now());
            void order.refetch();
          }}
          retrying={order.isFetching}
        />
      </div>
    );
  }

  const timedOut = movesByItself(order.data.status) && answeredAt(order) - startedAt >= POLL_LIMIT_MS;
  return (
    <>
      <title>Your order · newstore</title>
      <OrderDetails
        order={order.data}
        refreshFailed={order.isRefetchError}
        onRefresh={() => void order.refetch()}
        refreshing={order.isFetching}
        timedOut={timedOut}
      />
    </>
  );
}

/** Why there is no order to show: it does not exist, the visitor is not signed in, or the read failed. */
function FirstLoadFailed({ error, onRetry, retrying }: { error: Error; onRetry: () => void; retrying: boolean }) {
  const { notice } = useSession();
  if (isStatus(error, 404)) {
    return (
      <>
        <title>No such order · newstore</title>
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title="No such order."
          description="Check the address you followed, or find what you bought in My copies."
          action={
            <Link to="/" className={buttonClass()}>
              Browse videos
            </Link>
          }
        />
      </>
    );
  }
  if (isStatus(error, 401)) {
    return (
      <>
        <title>Your order · newstore</title>
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title="Sign in to see this order."
          description="An order is shown to the account that placed it."
          // When the session ended, the shell's notice says so and has its own Sign in; the page adds neither.
          action={notice ? undefined : <Button onClick={() => session.signIn()}>Sign in</Button>}
        />
      </>
    );
  }
  return (
    <>
      <title>Your order · newstore</title>
      <ErrorState
        title="Could not load the order."
        description={problemTitle(error)}
        onRetry={onRetry}
        retrying={retrying}
      />
    </>
  );
}

/** The shape of `OrderDetails`, so the page does not jump when the order arrives. */
function OrderSkeleton() {
  return (
    <div role="status" aria-label="Loading the order" className={NARROW_PAGE}>
      <title>Your order · newstore</title>
      <div className="mb-8 flex flex-col gap-4">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-9 w-48" />
      </div>
      <div className={ORDER_GRID}>
        <Card padding="lg" className="flex flex-col gap-6">
          <Skeleton shape="full" className="h-6 w-24" />
          <div className="flex flex-col gap-3">
            <Skeleton className="h-7 w-3/4" />
            <Skeleton className="h-5 w-1/2" />
          </div>
          <Skeleton className="h-12 w-40" />
        </Card>
        <Card className="flex flex-col gap-4">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
        </Card>
      </div>
    </div>
  );
}
