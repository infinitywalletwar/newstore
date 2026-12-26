import type { ReactNode } from 'react';
import type { Order } from '../../api/models';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { formatDateTime, formatLabel } from '../../ui/format';
import { NARROW_PAGE } from '../../ui/layout';
import { Notice } from '../../ui/Notice';
import { PageHeader } from '../../ui/PageHeader';
import { Price } from '../../ui/Price';
import { ORDER_STATUS, StatusChip } from '../../ui/StatusChip';
import { OrderSteps } from './OrderSteps';
import { PayAction, PayError, usePay, type Pay } from './PayAction';
import { movesByItself } from './polling';
import { ShipmentLine } from './ShipmentLine';
import { TextLink } from './TextLink';

/** The two columns of the page from `lg` up: the order's status, and its summary. The skeleton uses the same. */
export const ORDER_GRID = 'grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]';

export interface OrderDetailsProps {
  order: Order;
  /** The last read failed (a poll, or the read after a refused Pay): the status shown is the last one that arrived. */
  refreshFailed: boolean;
  /** Reads the order again: the Try again of a failed read that no poll will repeat. */
  onRefresh: () => void;
  /** The order is being read. */
  refreshing: boolean;
  /** The page stopped asking (two minutes) while the status still moves by itself. */
  timedOut: boolean;
}

/** An order that loaded: what happens now on the left, what was bought on the right. */
export function OrderDetails({ order, refreshFailed, onRefresh, refreshing, timedOut }: OrderDetailsProps) {
  const { tone, live } = ORDER_STATUS[order.status];
  // Held here, not in `PayAction`, so a failed Pay's title outlives the button (PayAction.tsx says why).
  const pay = usePay(order.id);
  return (
    <div className={NARROW_PAGE}>
      <PageHeader back={{ to: `/videos/${order.videoId}`, label: 'Back to the video' }} title="Your order" />
      <div className={ORDER_GRID}>
        <Card padding="lg" className="flex flex-col gap-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <StatusChip data-testid="order-status" tone={tone} live={live} className="self-start">
              {order.status}
            </StatusChip>
            <OrderSteps status={order.status} />
          </div>
          <StatusBody order={order} pay={pay} />
          {refreshFailed && (
            <RefreshFailed
              polled={movesByItself(order.status) && !timedOut}
              onRetry={onRefresh}
              retrying={refreshing}
            />
          )}
          {timedOut && <Notice data-testid="poll-timeout">Still processing, refresh later.</Notice>}
        </Card>

        <Card>
          <h2 className="eyebrow">Summary</h2>
          <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 text-sm">
            <dt className="text-ink-muted">Edition</dt>
            <dd className="justify-self-end">
              <Badge>{formatLabel(order.format)}</Badge>
            </dd>
            <dt className="text-ink-muted">Price</dt>
            <dd className="justify-self-end">
              <Price value={order.price} />
            </dd>
            <dt className="text-ink-muted">Order</dt>
            <dd className="truncate text-right font-mono text-xs text-ink-muted" title={order.id}>
              {order.id}
            </dd>
          </dl>
        </Card>
      </div>
    </div>
  );
}

/** What the status means for the buyer, and what they can do about it. */
function StatusBody({ order, pay }: { order: Order; pay: Pay }) {
  switch (order.status) {
    case 'Reserved':
      return (
        <div className="flex flex-col gap-6">
          <Headline title="Your copy is on hold.">
            Held for you until <HeldUntil order={order} />. Pay before then and the copy number is yours.
          </Headline>
          <PayAction pay={pay} price={order.price} />
        </div>
      );
    case 'Paying':
      return (
        <Headline title="Waiting for the payment.">
          Held until <HeldUntil order={order} />.
        </Headline>
      );
    case 'Completed':
      return (
        <>
          <div className="flex animate-rise-in flex-col gap-2">
            <p className="eyebrow">Your copy number</p>
            <p className="flex items-baseline gap-1 font-bold tracking-tight text-accent">
              <span aria-hidden="true" className="text-2xl text-accent/60">
                #
              </span>
              <span data-testid="copy-number" className="tabular text-4xl">
                {order.copyNumber}
              </span>
            </p>
            <p className="text-sm text-ink-muted">
              {order.format === 'Dvd' ? (
                'Numbered for you. It goes to the address you gave.'
              ) : (
                <>
                  Numbered for you. Download it from <TextLink to="/me/copies">My copies</TextLink>.
                </>
              )}
            </p>
          </div>
          {order.format === 'Dvd' && <ShipmentLine orderId={order.id} />}
        </>
      );
    // A Pay that Orders refused with a 409 closes the order as one of these two; that title stays under the headline.
    case 'Expired':
      return (
        <>
          <Headline title="The hold ended before the payment arrived.">
            Start again from <TextLink to={`/videos/${order.videoId}`}>the video&apos;s page</TextLink>.
          </Headline>
          <PayError pay={pay} closed />
        </>
      );
    case 'Failed':
      return (
        <>
          <Headline title="The payment failed.">
            Start again from <TextLink to={`/videos/${order.videoId}`}>the video&apos;s page</TextLink>.
          </Headline>
          <PayError pay={pay} closed />
        </>
      );
    case 'Refunding':
      return <Headline title="Your payment is being refunded.">{REFUND_REASON}</Headline>;
    case 'Refunded':
      return <Headline title="Your payment was refunded.">{REFUND_REASON}</Headline>;
  }
}

/**
 * Why money goes back, in words true of every refund. Lateness alone no longer causes one: a payment that arrives after
 * the hold still gets the copy when it is on the shelf (ADR 0013, "Amendment, 2026-12"). The refund comes when the copy
 * could not be given (another buyer has it, the sale ended, the buyer already has one of the edition, or the order had
 * closed), and the order carries no reason (`Order` in api/models.ts), so the page names none.
 */
const REFUND_REASON = 'It arrived after the hold had ended, and the copy could not be given to you.';

/**
 * A read after the first one failed, so the status shown may be old. While the page polls (a status that moves by
 * itself, inside the two-minute limit) it asks again every second, so it says it is trying again. Otherwise nothing will:
 * an order is then read again only after a refused Pay, on this Try again, or when the network reconnects (TanStack
 * Query's `refetchOnReconnect`, which the app leaves on). So the page offers the read itself, as a failed read does
 * elsewhere ("Try again").
 */
function RefreshFailed({ polled, onRetry, retrying }: { polled: boolean; onRetry: () => void; retrying: boolean }) {
  if (polled) {
    return (
      <Notice tone="warning" data-testid="refresh-failed">
        Couldn&apos;t refresh the status; trying again.
      </Notice>
    );
  }
  return (
    <Notice
      tone="warning"
      data-testid="refresh-failed"
      action={
        <Button size="sm" variant="ghost" onClick={onRetry} loading={retrying}>
          Try again
        </Button>
      }
    >
      Couldn&apos;t refresh the status.
    </Notice>
  );
}

function Headline({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">{title}</h2>
      <p className="text-base text-ink-muted">{children}</p>
    </div>
  );
}

function HeldUntil({ order }: { order: Order }) {
  return (
    <time data-testid="reserved-until" dateTime={order.reservedUntil} className="font-medium text-ink">
      {formatDateTime(order.reservedUntil)}
    </time>
  );
}
