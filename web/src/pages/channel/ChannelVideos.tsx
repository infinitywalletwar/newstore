import { Link } from 'react-router';
import type { PagedResult, VideoSummary } from '../../api/models';
import { buttonClass } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { FilmIcon } from '../../ui/icons';
import { Pager, pageCountOf } from '../../ui/Pager';
import { EmptyState } from '../../ui/States';
import { VIDEO_GRID, VideoCard } from '../../ui/VideoCard';

export interface ChannelVideosProps {
  slug: string;
  /** One page of the channel's published videos, newest first, as Catalog sent it. */
  videos: PagedResult<VideoSummary>;
  /** The page shown is the last one, kept while the next loads: dim it. */
  stale: boolean;
  onPage: (page: number) => void;
}

/**
 * The channel's videos: a grid of cards and the pager under it, as on the home page. On its own page a card's channel
 * name is plain text (`channelLink={false}`): it would lead back here.
 *
 * Two answers have no items. A channel that has published nothing has a `total` of 0. A page number past the last one
 * has a `total` above 0: Catalog answers it with a 200 and the real total, so the page offers the first page instead
 * of a pager that would read "Page 9 of 2".
 */
export function ChannelVideos({ slug, videos, stale, onPage }: ChannelVideosProps) {
  const pageCount = pageCountOf(videos);
  return (
    <section aria-labelledby="channel-videos-heading">
      {/* Between the channel's <h1> and the cards' <h3> titles. */}
      <h2 id="channel-videos-heading" className="mb-5 text-xl font-semibold text-ink">
        Videos
      </h2>
      {videos.total === 0 ? (
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title="This channel has not published anything yet."
          description="Its videos are listed here once they are published."
          action={
            <Link to="/" className={buttonClass()}>
              See all videos
            </Link>
          }
        />
      ) : videos.items.length === 0 ? (
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title={`There is no page ${videos.page}.`}
          description={`This channel has ${pageCount} ${pageCount === 1 ? 'page' : 'pages'} of videos.`}
          action={
            <Link to={`/channels/${slug}`} data-testid="channel-first-page" className={buttonClass()}>
              Go to the first page
            </Link>
          }
        />
      ) : (
        <>
          <ul
            aria-busy={stale || undefined}
            className={cx(VIDEO_GRID, 'transition-opacity duration-(--duration-base)', stale && 'opacity-50')}
          >
            {videos.items.map((video) => (
              <VideoCard key={video.id} video={video} channelLink={false} />
            ))}
          </ul>
          <Pager page={videos.page} pageCount={pageCount} onPage={onPage} className="mt-12" />
        </>
      )}
    </section>
  );
}
