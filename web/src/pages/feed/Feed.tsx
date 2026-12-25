import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { queries } from '../../api/queries';
import { Button, buttonClass } from '../../ui/Button';
import { SubscriptionsIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { EmptyState, ErrorState } from '../../ui/States';
import { VIDEO_GRID, VideoCard, VideoCardSkeleton } from '../../ui/VideoCard';

/**
 * The new videos of the channels the viewer follows, newest first: Community decides which and in what order, Catalog
 * draws each card (`queries.feed()` joins the two). Load more asks for the next page by Community's cursor, and is gone
 * after the last.
 *
 * A failure of either service before any card is in shows `feed-error` with Try again in the list's place. A next page
 * that fails, or a refetch that fails (opening the page again reads every page again), keeps the cards and puts the
 * notice where Load more was. Never the route's error page. A refetch on its way leaves the query in error until it
 * ends, and no longer says which page failed, so the notice waits for its outcome. Meanwhile Load more shows, disabled,
 * when there is a next page, and nothing shows when there is none. So Try again after a failed refresh hides the
 * notice instead of turning busy, which bends ARCHITECTURE.md's Busy rule; the notice comes back if the retry fails.
 *
 * Load more waits while the query reads anything: a next page asked during a refetch could overwrite it (TanStack
 * Query's guide to infinite queries).
 */
export function Feed() {
  const feed = useInfiniteQuery(queries.feed());
  // Nothing in the contract says two pages never share an id (the mock's offset cursor repeats one when a video is
  // published between them). A Map keeps one card per id, where it was first seen, as React's keys need.
  const cards = [...new Map(feed.data?.pages.flatMap((page) => page.items.map((v) => [v.id, v] as const))).values()];

  if (feed.isPending) {
    return (
      <div role="status" aria-label="Loading your subscriptions" className={VIDEO_GRID}>
        {Array.from({ length: 8 }, (_, i) => (
          <VideoCardSkeleton key={i} />
        ))}
      </div>
    );
  }
  if (!feed.data) {
    return (
      <div data-testid="feed-error">
        <ErrorState
          title="Could not load your subscriptions."
          description="The new videos of your channels did not arrive. They are usually back in a moment."
          onRetry={() => void feed.refetch()}
          retrying={feed.isFetching}
        />
      </div>
    );
  }
  if (cards.length === 0 && !feed.hasNextPage) {
    return (
      <div data-testid="feed-empty">
        <EmptyState
          icon={<SubscriptionsIcon className="size-6" />}
          title="No videos from your subscriptions yet."
          description="Subscribe to a channel on its page or one of its videos, and what it publishes shows here."
          action={
            <Link to="/" className={buttonClass()}>
              Browse videos
            </Link>
          }
        />
      </div>
    );
  }
  return (
    <>
      <ul data-testid="feed" className={VIDEO_GRID}>
        {cards.map((video) => (
          <VideoCard key={video.id} video={video} />
        ))}
      </ul>
      {feed.isError && !feed.isRefetching ? (
        <Notice
          data-testid="feed-error"
          tone="danger"
          className="mt-12"
          action={
            // Busy only while a failed next page is asked again: a refetch hides this notice until it answers.
            <Button
              loading={feed.isFetching}
              onClick={() => void (feed.isFetchNextPageError ? feed.fetchNextPage() : feed.refetch())}
            >
              Try again
            </Button>
          }
        >
          {feed.isFetchNextPageError
            ? 'Could not load more videos.'
            : 'Could not refresh your subscriptions. These videos may be out of date.'}
        </Notice>
      ) : (
        feed.hasNextPage && (
          <div className="mt-12 flex justify-center">
            <Button
              data-testid="load-more"
              loading={feed.isFetchingNextPage}
              disabled={feed.isFetching}
              onClick={() => void feed.fetchNextPage()}
            >
              Load more
            </Button>
          </div>
        )
      )}
    </>
  );
}
