import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { isStatus } from '../../api/http';
import { queries } from '../../api/queries';
import { buttonClass } from '../../ui/Button';
import { FilmIcon } from '../../ui/icons';
import { BackLink } from '../../ui/PageHeader';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../ui/States';
import { VIDEO_GRID, VideoCardSkeleton } from '../../ui/VideoCard';
import { ChannelHeader, ChannelHeaderSkeleton } from './ChannelHeader';
import { ChannelVideos } from './ChannelVideos';

/**
 * A channel and its published videos, newest first, paged as Catalog pages them (20 to a page). Public: anyone can
 * open it, signed in or not.
 *
 * The page number is in the address (`/channels/long-take?page=2`), absent for the first page, so a page can be
 * reloaded, shared and reached again with the back button. Keep the exported name: src/app/routes.tsx imports it.
 */
export function ChannelPage() {
  const { slug = '' } = useParams();
  const [params, setParams] = useSearchParams();
  // A whole number from 1, as the home page reads it: Catalog answers 400 to a page below 1.
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  // Adds an entry to the history, so Back returns to the page before.
  const goTo = (next: number) => setParams(next > 1 ? { page: String(next) } : {});

  // Another page of the same channel keeps the last one on screen, dimmed, so the header does not blink. Another
  // channel's address starts from skeletons: it must never show the last channel's name and videos. The last answer's
  // slug is the one its address asked for: Catalog finds a channel by its exact slug (ChannelEndpoints.cs, LoadAsync).
  const channel = useQuery({
    ...queries.channel({ slug, page }),
    placeholderData: (previous) => (previous?.slug === slug ? previous : undefined),
  });

  if (isStatus(channel.error, 404)) {
    return (
      <div data-testid="channel-not-found">
        <title>No such channel · newstore</title>
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title="No such channel."
          titleAs="h1"
          description="There is no channel at this address. Check the link, or find its videos among all videos."
          action={
            <Link to="/" className={buttonClass()}>
              See all videos
            </Link>
          }
        />
      </div>
    );
  }
  if (channel.isError) {
    return (
      <>
        <title>newstore</title>
        <ErrorState
          title="Could not load this channel."
          titleAs="h1"
          description="The catalog did not answer. It is usually back in a moment."
          onRetry={() => void channel.refetch()}
          retrying={channel.isFetching}
        />
      </>
    );
  }

  return (
    <>
      <title>{channel.data ? `${channel.data.name} · newstore` : 'newstore'}</title>
      <BackLink to="/" label="Videos" className="mb-6" />
      {channel.isPending ? (
        <ChannelSkeleton />
      ) : (
        <>
          <ChannelHeader channel={channel.data} />
          <ChannelVideos slug={slug} videos={channel.data.videos} stale={channel.isPlaceholderData} onPage={goTo} />
        </>
      )}
    </>
  );
}

/** The shape of the whole channel while it loads: its header, the grid's heading and a grid of cards. */
function ChannelSkeleton() {
  return (
    <div role="status" aria-label="Loading the channel">
      <ChannelHeaderSkeleton />
      <Skeleton className="mb-5 h-7 w-24" />
      <div className={VIDEO_GRID}>
        {Array.from({ length: 8 }, (_, i) => (
          <VideoCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}
