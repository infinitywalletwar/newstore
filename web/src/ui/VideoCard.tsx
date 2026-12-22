import { Link } from 'react-router';
import type { VideoSummary } from '../../api/models';
import { Avatar } from '../../ui/Avatar';
import { formatDate, formatRelative } from '../../ui/format';
import { VideoCover } from '../../ui/VideoCover';

/**
 * One video of the grid. The whole card is clickable, but it holds exactly one link, on the title: its `::after`
 * covers the card. So a screen reader hears the title once, the keyboard stops once, and the focus ring goes around
 * the card. tests/e2e finds a video by that link's name.
 */
export function VideoCard({ video }: { video: VideoSummary }) {
  return (
    <li data-testid="video-card" className="group relative flex flex-col gap-3">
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
            {video.channel.name}
            <span aria-hidden="true"> · </span>
            <time dateTime={video.publishedAt} title={formatDate(video.publishedAt)}>
              {formatRelative(video.publishedAt)}
            </time>
          </p>
        </div>
      </div>
    </li>
  );
}
