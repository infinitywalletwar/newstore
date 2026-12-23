import { Link } from 'react-router';
import type { VideoSummary } from '../api/models';
import { Avatar } from './Avatar';
import { formatCount, formatDate, formatLabel, formatRelative } from './format';
import { Price } from './Price';
import { Skeleton } from './Skeleton';
import { VideoCover } from './VideoCover';

/** The grid every list of video cards uses: 1, 2, 3 and 4 columns. */
export const VIDEO_GRID = 'grid grid-cols-1 gap-x-5 gap-y-9 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4';

export interface VideoCardProps {
  video: VideoSummary;
  /** The channel's name is a link to `/channels/{slug}`. False on the channel's own page, where it would lead nowhere new. */
  channelLink?: boolean;
  /**
   * The card's own id, `video-card` unless given. tests/e2e finds a video by `video-card` and its title, and refuses a
   * match of two elements, so a card that may repeat one of the grid's (a shelf's) takes another id.
   */
  'data-testid'?: string;
}

/**
 * One video of a grid (the home page, a channel's page). The whole card is clickable through one link, on the title:
 * its `::after` covers the card. So a screen reader hears the title once and the focus ring goes around the card.
 * tests/e2e finds a video by that link's name, so no other link of the card may contain the title.
 *
 * The channel's name is a second, smaller link. It sits above the title link's `::after` (`relative z-1`), or the
 * cover-all would take its clicks. Under it: the views and the age, then the shop's line when an edition is on sale,
 * the lowest price and the copies left of that edition.
 */
export function VideoCard({ video, channelLink = true, 'data-testid': testId = 'video-card' }: VideoCardProps) {
  // Absent until Catalog sends Phase 8a's fields (models.ts): no count and no price then, never a zero that was not sent.
  const { views, cheapestEdition: edition } = video;
  return (
    <li data-testid={testId} className="group relative flex flex-col gap-3">
      <VideoCover
        src={video.thumbnailUrl}
        seed={video.id}
        durationSeconds={video.durationSeconds}
        imageTestId="video-thumbnail"
        className="transition-shadow duration-(--duration-base) ease-out group-hover:ring-white/20"
      />
      <div className="flex gap-3">
        <Avatar name={video.channel.name} />
        <div className="min-w-0">
          <h3 className="line-clamp-2 text-base leading-snug font-semibold text-ink">
            <Link
              to={`/videos/${video.id}`}
              className="outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-accent"
            >
              {video.title}
            </Link>
          </h3>
          <p className="mt-1 truncate text-sm text-ink-muted">
            {channelLink ? (
              <Link
                to={`/channels/${video.channel.slug}`}
                data-testid="channel-link"
                className="relative z-1 rounded-sm transition-colors duration-(--duration-fast) hover:text-ink hover:underline"
              >
                {video.channel.name}
              </Link>
            ) : (
              video.channel.name
            )}
          </p>
          <p className="tabular truncate text-sm text-ink-muted">
            {views !== undefined && (
              <>
                <span data-testid="card-views">
                  {formatCount(views)} {views === 1 ? 'view' : 'views'}
                </span>
                <span aria-hidden="true"> · </span>
              </>
            )}
            <time dateTime={video.publishedAt} title={formatDate(video.publishedAt)}>
              {formatRelative(video.publishedAt)}
            </time>
          </p>
          {edition && (
            <p className="mt-1.5 truncate text-sm">
              <span data-testid="card-price" className="text-ink">
                {formatLabel(edition.format)} from <Price value={edition.price} />
              </span>
              <span aria-hidden="true" className="text-ink-faint">
                {' '}
                ·{' '}
              </span>
              {/* The copies counter: one of the accent's few uses (ARCHITECTURE.md, the tokens). */}
              <span data-testid="card-copies-left" className="tabular font-semibold text-accent">
                {edition.copiesLeft} left
              </span>
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

/** The shape of a `VideoCard`, so the page does not jump when the videos arrive. */
export function VideoCardSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <Skeleton shape="lg" className="aspect-video" />
      <div className="flex gap-3">
        <Skeleton shape="full" className="size-9" />
        <div className="flex flex-1 flex-col gap-2 pt-1">
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-3 w-2/5" />
          <Skeleton className="h-3 w-3/5" />
        </div>
      </div>
    </div>
  );
}
