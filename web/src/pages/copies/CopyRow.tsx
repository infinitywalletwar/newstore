import { Link } from 'react-router';
import type { MyCopy, ShipmentSummary } from '../../api/models';
import { STATUS_LABELS } from '../../shipments/shipment-status';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cx } from '../../ui/cx';
import { formatDateTime, formatLabel } from '../../ui/format';
import { ArrowRightIcon, DownloadIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { Price } from '../../ui/Price';
import { Skeleton } from '../../ui/Skeleton';
import { SHIPMENT_STATUS, StatusChip } from '../../ui/StatusChip';

/**
 * A row's columns. On a phone, two: the number and the format, then the price and the date, then a footer with the
 * delivery and the action. From `md` up, one line of six, the same widths in every row, so the rows of the list line
 * up like a table's. The header above the list (`CopyColumns`) uses the same template. No `display` here: the row is
 * always a grid, the header only from `md` up, and two `display` classes on one element do not override by order.
 */
const COLUMNS =
  'grid-cols-2 items-center gap-x-4 gap-y-4 md:grid-cols-[6rem_7rem_6rem_minmax(0,1fr)_minmax(0,1.25fr)_8.5rem] md:gap-x-6';
const ROW_GRID = cx('grid', COLUMNS);

/** Each cell's label: shown above the value on a phone; from `md` up only for a screen reader, the header shows it. */
const LABEL = 'eyebrow mb-1 md:sr-only';

/** A DVD's shipment: still being looked up, found, or none (no shipment yet, or the call failed). */
export type Delivery = { state: 'loading' } | { state: 'found'; shipment: ShipmentSummary } | { state: 'none' };

export interface CopyRowProps {
  copy: MyCopy;
  delivery: Delivery;
  /** This copy's download link is on its way. */
  downloading: boolean;
  /** Why this copy's last download failed, or null. */
  downloadError: string | null;
  onDownload: () => void;
}

/**
 * One copy the buyer owns. It leads with the number, large and in the accent, because the number is what makes the
 * copy theirs; then what it is, what it cost and when; then where it is and what to do with it.
 *
 * One structure for every width (`copy-row` is once per copy): the phone's three blocks become one line of columns
 * from `md` up. The footer's `md:contents` hands its two cells to the row's grid there.
 */
export function CopyRow({ copy, delivery, downloading, downloadError, onDownload }: CopyRowProps) {
  const label = formatLabel(copy.format);
  return (
    <li data-testid="copy-row">
      <Card className={ROW_GRID}>
        <h2 className="flex items-baseline font-bold tracking-tight text-accent">
          <span className="sr-only">Copy </span>
          <span aria-hidden="true" className="text-xl text-accent/60">
            #
          </span>
          <span className="tabular text-3xl">{copy.copyNumber}</span>
        </h2>

        <div className="justify-self-end md:justify-self-start">
          <Link
            to={`/videos/${copy.videoId}`}
            className="group inline-flex items-center gap-1 rounded-full text-ink-muted transition-colors duration-(--duration-fast) hover:text-ink"
          >
            <Badge>{label}</Badge>
            <span className="sr-only">, see the video</span>
            <ArrowRightIcon className="size-3.5 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5" />
          </Link>
        </div>

        <div>
          <p className={LABEL}>Price</p>
          <Price value={copy.price} className="text-base" />
        </div>

        <div>
          <p className={LABEL}>Bought</p>
          <time dateTime={copy.completedAt} className="tabular text-sm text-ink-muted">
            {formatDateTime(copy.completedAt)}
          </time>
        </div>

        <div className="col-span-2 flex items-end justify-between gap-4 border-t border-line pt-4 md:contents">
          <div className="min-w-0">
            <p className={LABEL}>Delivery</p>
            <DeliveryStatus copy={copy} delivery={delivery} />
          </div>
          <div className="shrink-0 md:justify-self-end">
            {copy.format === 'Digital' && (
              <Button
                data-testid="download"
                loading={downloading}
                leading={<DownloadIcon className="size-4" />}
                onClick={onDownload}
              >
                Download<span className="sr-only"> copy {copy.copyNumber}</span>
              </Button>
            )}
          </div>
        </div>

        {downloadError && (
          <Notice tone="danger" data-testid="download-error" className="col-span-full">
            {downloadError}
          </Notice>
        )}
      </Card>
    </li>
  );
}

/**
 * The delivery cell. A DVD whose order has a shipment: its status and a link to follow it. Anything else, a dash: a
 * digital or USB copy is not shipped, and a DVD whose shipment is not listed (or whose shipments call failed) has
 * nothing to track. While the shipments load, a DVD's cell holds a placeholder instead of a dash that would flip.
 */
function DeliveryStatus({ copy, delivery }: { copy: MyCopy; delivery: Delivery }) {
  if (copy.format === 'Dvd' && delivery.state === 'loading') {
    return (
      <div data-testid="delivery-status" className="flex h-6 items-center">
        <Skeleton shape="full" className="h-6 w-24" />
      </div>
    );
  }
  if (copy.format === 'Dvd' && delivery.state === 'found') {
    const { id, status } = delivery.shipment;
    const { tone, live } = SHIPMENT_STATUS[status];
    return (
      <div data-testid="delivery-status" className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusChip tone={tone} live={live}>
          {STATUS_LABELS[status]}
        </StatusChip>
        <Link
          data-testid="track-link"
          to={`/shipments/${id}`}
          className="group inline-flex items-center gap-1 rounded-sm text-sm font-semibold text-ink underline decoration-line-strong underline-offset-4 transition-colors duration-(--duration-fast) hover:decoration-ink"
        >
          Track<span className="sr-only"> copy {copy.copyNumber}</span>
          <ArrowRightIcon className="size-3.5 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5" />
        </Link>
      </div>
    );
  }
  return (
    <div data-testid="delivery-status" className="text-ink-faint">
      —
    </div>
  );
}

/** The column names above the list, from `md` up. Hidden from a screen reader: each cell carries its own label. */
export function CopyColumns() {
  return (
    <div aria-hidden="true" className={cx('hidden md:grid', COLUMNS, 'eyebrow mb-2 px-5')}>
      <span>Copy</span>
      <span>Edition</span>
      <span>Price</span>
      <span>Bought</span>
      <span>Delivery</span>
    </div>
  );
}

/** The shape of a `CopyRow`, so the list does not jump when the copies arrive. */
export function CopyRowSkeleton() {
  return (
    <li>
      <Card className={ROW_GRID}>
        <Skeleton className="h-8 w-16" />
        <Skeleton shape="full" className="h-5.5 w-14 justify-self-end md:justify-self-start" />
        <div className="flex flex-col gap-2 md:block">
          <Skeleton className="h-3 w-10 md:hidden" />
          <Skeleton className="h-5 w-14" />
        </div>
        <div className="flex flex-col gap-2 md:block">
          <Skeleton className="h-3 w-12 md:hidden" />
          <Skeleton className="h-4 w-36" />
        </div>
        <div className="col-span-2 flex items-end justify-between gap-4 border-t border-line pt-4 md:contents">
          <div className="flex flex-col gap-2 md:block">
            <Skeleton className="h-3 w-14 md:hidden" />
            <Skeleton shape="full" className="h-6 w-24" />
          </div>
          <Skeleton className="h-10 w-28 md:justify-self-end" />
        </div>
      </Card>
    </li>
  );
}
