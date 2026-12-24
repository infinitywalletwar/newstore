import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { FilmIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { EmptyState, ErrorState } from '../../ui/States';
import { VIDEO_GRID, VideoCard, VideoCardSkeleton } from '../../ui/VideoCard';
import { CategoryChips, categoryOf } from './CategoryChips';
import { SHELVES, Shelf } from './Shelf';

/**
 * The home page: the category chips, three shelves, and every published video in a grid that grows as the viewer
 * scrolls, searched by Catalog.
 *
 * The address is the state: `/?q=bread&category=Music` is a search anyone can reload, share or come back to with the
 * back button. The search box is the shell's (src/app/SearchBox.tsx): it writes `q`, the chips write `category`, and
 * this page reads both. The shelves show only without either.
 */
export function HomePage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const addressed = categoryOf(params);

  // The box and the chips follow the address, so emptying it empties them too.
  const clearSearch = () => setParams({}, { replace: true });

  // The last answer stays on screen while the next search's first page loads, so the grid never blinks to skeletons.
  const videos = useInfiniteQuery({
    ...queries.videosGrid({ q, ...(addressed && { category: addressed }) }),
    placeholderData: keepPreviousData,
  });
  // The latest page has Catalog's latest total.
  const result = videos.data?.pages.at(-1);
  // Pages by offset can overlap: a video published between two calls pushes one page's last card onto the next. A Map
  // keeps one card per id, where it was first seen, so React's keys and tests/e2e's "one card per title" still hold.
  const cards = [...new Map(videos.data?.pages.flatMap((page) => page.items.map((v) => [v.id, v] as const))).values()];
  // Decided from the answer, as the shelves are (Shelf.tsx): Catalog sends `category` only from Phase 8a's A9 on, and
  // until then it ignores the parameter too (api/models.ts). The latest answer with cards says which Catalog this is;
  // an empty one (a search, an empty category) changes nothing. Until an answer says yes, the page claims no filter:
  // no chips (a section that may turn out absent shows nothing while it loads) and no category in the heading. While
  // it is not known, the address's category still keeps the shelves away. This rule and the shelves' go once the
  // fields are required (A9).
  const [sendsCategories, setSendsCategories] = useState<boolean>();
  const answered = cards.length > 0 ? cards.some((v) => v.category !== undefined) : sendsCategories;
  if (answered !== sendsCategories) {
    setSendsCategories(answered);
  }
  const category = sendsCategories === false ? undefined : addressed;
  const hasMore = videos.hasNextPage && !videos.isPlaceholderData;
  const loadMore = useAutoPress(
    hasMore && !videos.isFetching && !videos.isFetchNextPageError,
    cards.length,
    videos.fetchNextPage,
  );

  return (
    <>
      <title>newstore</title>
      <section className="mb-10 animate-rise-in">
        <p className="eyebrow mb-3">Limited runs · Numbered copies</p>
        <h1 className="text-3xl font-bold tracking-tight text-ink sm:text-4xl">Watch free. Own a numbered copy.</h1>
        <p className="mt-3 max-w-xl text-lg text-ink-muted">
          Every video is free to watch. Creators sell a limited run of numbered copies: on DVD, on USB or as a download.
        </p>
      </section>

      {sendsCategories && (
        <div className="mb-8">
          <CategoryChips />
        </div>
      )}

      {!q && !category && SHELVES.map((shelf) => <Shelf key={shelf.id} shelf={shelf} />)}

      <section aria-labelledby="videos-heading">
        <div className="mb-5 flex items-baseline justify-between gap-4">
          <h2 id="videos-heading" className="text-xl font-semibold text-ink">
            {q ? `Results for “${q}”` : (sendsCategories && category) || 'All videos'}
          </h2>
          {result && (
            <p className="tabular text-sm text-ink-muted">
              {result.total} {result.total === 1 ? 'video' : 'videos'}
            </p>
          )}
        </div>

        {videos.isPending ? (
          <div role="status" aria-label="Loading videos" className={VIDEO_GRID}>
            {Array.from({ length: 8 }, (_, i) => (
              <VideoCardSkeleton key={i} />
            ))}
          </div>
        ) : !videos.data ? (
          // Failed before any page came. A next page that fails keeps the cards on screen: see Load more.
          <ErrorState
            title="Could not load videos."
            description="The catalog did not answer. It is usually back in a moment."
            onRetry={() => void videos.refetch()}
            retrying={videos.isFetching}
          />
        ) : cards.length === 0 ? (
          <EmptyState
            icon={<FilmIcon className="size-6" />}
            title="No videos found."
            description={
              q
                ? `Nothing matches “${q}”. Try another word, or see everything.`
                : category
                  ? `Nothing in ${category} yet.`
                  : 'Creators have not published anything yet.'
            }
            action={(q || category) && <Button onClick={clearSearch}>See all videos</Button>}
          />
        ) : (
          <>
            <ul
              aria-busy={videos.isPlaceholderData || undefined}
              className={cx(
                VIDEO_GRID,
                'transition-opacity duration-(--duration-base)',
                videos.isPlaceholderData && 'opacity-50',
              )}
            >
              {cards.map((video) => (
                <VideoCard key={video.id} video={video} />
              ))}
            </ul>
            {hasMore && (
              <div className="mt-12 flex flex-col items-center gap-4">
                {videos.isFetchNextPageError && <Notice tone="danger">Could not load more videos.</Notice>}
                <Button
                  ref={loadMore}
                  data-testid="load-more"
                  loading={videos.isFetchingNextPage}
                  onClick={() => void videos.fetchNextPage()}
                >
                  {videos.isFetchNextPageError ? 'Try again' : 'Load more'}
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

/**
 * Presses Load more for the viewer when it is in view, while `armed`. A browser's IntersectionObserver tells a new
 * observer at once whether its element is in view, and after that only when that changes. So the observer is made again
 * after every page (`count` changed): a button still in view below a short page loads the next one too. `armed` is
 * false while a call is on its way (a second `fetchNextPage` would cancel it) and after a page failed, so a failure is
 * not asked again in a loop; the button still works. Without IntersectionObserver (jsdom) it is only a button.
 */
function useAutoPress(armed: boolean, count: number, press: () => unknown) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const target = button.current;
    if (!armed || !target || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        void press();
      }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [armed, count, press]);
  return button;
}
