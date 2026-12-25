import { Link } from 'react-router';
import type { MyCopy, ShipmentSummary, VideoDetails } from '../../api/models';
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
import { VideoCover } from '../../ui/VideoCover';

/**
 * A row's columns. Under `lg`, one column of three blocks: the copy (number and format), the video (cover, title, price
 * and date), then a footer with the delivery and the action. From `lg` up, one line of four columns, the same widths in
 * every row, so the rows of the list line up; under `lg` the video would be too narrow beside the others. The header
 * above the list (`CopyColumns`) uses the same template. No `display` here: the row is always a grid, the header only
 * from `lg` up, and two `display` classes on one element do not override by their order.
 */
const COLUMNS = 'grid-cols-1 gap-4 lg:grid-cols-[6rem_minmax(0,1fr)_13rem_8.5rem] lg:items-center lg:gap-x-6';
const ROW_GRID = cx('grid', COLUMNS);

/** A footer cell's label: shown above the value under `lg`; from `lg` up only for a screen reader, the header shows it. */
const LABEL = 'eyebrow mb-1 lg:sr-only';

/** The cover's width: the same in a row and in its skeleton. */
const COVER = 'w-28 shrink-0 sm:w-36 lg:w-32';

/** A DVD's shipment: still being looked up, found, or none (no shipment yet, or the call failed). */
export type Delivery = { state: 'loading' } | { state: 'found'; shipment: ShipmentSummary } | { state: 'none' };

/** The copy's video, from the catalog: still loading, found, or unavailable (the read failed, or the video is gone). */
export type CopyVideo = { state: 'loading' } | { state: 'found'; video: VideoDetails } | { state: 'unavailable' };

export interface CopyRowProps {
  copy: MyCopy;
  video: CopyVideo;
  delivery: Delivery;
  /** This copy's download link is on its way. */
  downloading: boolean;
  /** Another copy's download link is on its way: this one waits its turn. */
  downloadBlocked: boolean;
  /** Why this copy's last download failed, or null. */
  downloadError: string | null;
  onDownload: () => void;
}

/**
 * One copy the buyer owns. It leads with the number, large and in the accent, because the number is what makes the
 * copy theirs; then which video it is, what it cost and when; then where it is and what to do with it.
 *
 * One structure for every width (`copy-row` is once per copy): the three blocks stack under `lg` and become one line
 * of columns from there. The footer's `lg:contents` hands its two cells to the row's grid.
 */
export function CopyRow({
  copy,
  video,
  delivery,
  downloading,
  downloadBlocked,
  downloadError,
  onDownload,
}: CopyRowProps) {
  return (
    <li data-testid="copy-row">
      <Card className={ROW_GRID}>
        <div className="flex items-center justify-between gap-3 lg:flex-col lg:items-start lg:justify-center lg:gap-2">
          <h2 className="flex items-baseline font-bold tracking-tight text-accent">
            <span className="sr-only">Copy </span>
            <span aria-hidden="true" className="text-xl text-accent/60">
              #
            </span>
            <span className="tabular text-3xl">{copy.copyNumber}</span>
          </h2>
          <Badge>{formatLabel(copy.format)}</Badge>
        </div>

        <VideoBlock copy={copy} video={video} />

        <div className="flex items-end justify-between gap-4 border-t border-line pt-4 lg:contents">
          <div className="min-w-0">
            <p className={LABEL}>Delivery</p>
            <DeliveryStatus copy={copy} delivery={delivery} />
          </div>
          <div className="shrink-0 lg:justify-self-end">
            {copy.format === 'Digital' && (
              <Button
                data-testid="download"
                loading={downloading}
                disabled={downloadBlocked}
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
 * Which video the copy is of: its cover and its title, both leading to the video, and its channel's name, leading to
 * the channel. The title is the link a keyboard and a screen reader meet; the cover is the same link again for the
 * mouse only, so neither hears it twice. The channel comes with the video's read, so it needs no call of its own.
 * While the video loads, placeholders; when it cannot be read, a plain cover and "Video unavailable", with no channel,
 * and the rest of the row works as before. The price and the date are the copy's own, so they never wait for the
 * catalog.
 */
function VideoBlock({ copy, video }: { copy: MyCopy; video: CopyVideo }) {
  const to = `/videos/${copy.videoId}`;
  return (
    <div className="group flex min-w-0 items-start gap-3 sm:gap-4">
      <div className={COVER}>
        {video.state === 'loading' ? (
          <Skeleton shape="lg" className="aspect-video" />
        ) : video.state === 'found' ? (
          <Link to={to} tabIndex={-1} aria-hidden="true" className="block rounded-lg">
            <VideoCover src={video.video.thumbnailUrl} seed={copy.videoId} />
          </Link>
        ) : (
          <VideoCover src={null} seed={copy.videoId} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {video.state === 'loading' ? (
          <Skeleton className="my-0.5 h-5 w-3/4" />
        ) : video.state === 'found' ? (
          <Link
            to={to}
            className="line-clamp-2 text-base leading-snug font-semibold text-ink decoration-line-strong underline-offset-2 hover:underline"
          >
            {video.video.title}
          </Link>
        ) : (
          <p className="text-base leading-snug text-ink-faint">Video unavailable</p>
        )}
        {video.state === 'loading' ? (
          <Skeleton className="mt-1 mb-0.5 h-4 w-1/3" />
        ) : video.state === 'found' ? (
          <p className="mt-0.5 truncate text-sm text-ink-muted">
            <Link
              to={`/channels/${video.video.channel.slug}`}
              data-testid="channel-link"
              className="rounded-sm transition-colors duration-(--duration-fast) hover:text-ink hover:underline"
            >
              {video.video.channel.name}
            </Link>
          </p>
        ) : null}
        <p className="mt-1.5 flex flex-col gap-0.5 text-sm text-ink-muted sm:flex-row sm:items-baseline sm:gap-2">
          <span>
            <span className="sr-only">Price </span>
            <Price value={copy.price} />
          </span>
          <span aria-hidden="true" className="hidden text-ink-faint sm:inline">
            ·
          </span>
          <span>
            Bought{' '}
            <time dateTime={copy.completedAt} className="tabular">
              {formatDateTime(copy.completedAt)}
            </time>
          </span>
        </p>
      </div>
    </div>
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

/** The column names above the list, from `lg` up. Hidden from a screen reader: each cell carries its own label. */
export function CopyColumns() {
  return (
    <div aria-hidden="true" className={cx('hidden lg:grid', COLUMNS, 'eyebrow mb-2 px-5')}>
      <span>Copy</span>
      <span>Video</span>
      <span>Delivery</span>
    </div>
  );
}

/** The shape of a `CopyRow`, so the list does not jump when the copies arrive. */
export function CopyRowSkeleton() {
  return (
    <li>
      <Card className={ROW_GRID}>
        <div className="flex items-center justify-between gap-3 lg:flex-col lg:items-start lg:gap-2">
          <Skeleton className="h-8 w-16" />
          <Skeleton shape="full" className="h-5.5 w-12" />
        </div>
        <div className="flex items-start gap-3 sm:gap-4">
          <Skeleton shape="lg" className={cx(COVER, 'aspect-video')} />
          <div className="flex flex-1 flex-col gap-2 pt-0.5">
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        </div>
        <div className="flex items-end justify-between gap-4 border-t border-line pt-4 lg:contents">
          <div className="flex flex-col gap-2 lg:block">
            <Skeleton className="h-3 w-14 lg:hidden" />
            <Skeleton shape="full" className="h-6 w-24" />
          </div>
          <Skeleton className="h-10 w-28 lg:justify-self-end" />
        </div>
      </Card>
    </li>
  );
}
