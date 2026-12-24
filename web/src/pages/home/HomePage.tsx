import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { FilmIcon } from '../../ui/icons';
import { Pager, pageCountOf } from '../../ui/Pager';
import { EmptyState, ErrorState } from '../../ui/States';
import { VIDEO_GRID, VideoCard, VideoCardSkeleton } from '../../ui/VideoCard';

/**
 * The home page: every published video, searched and paged by Catalog.
 *
 * The address is the state: `/?q=bread&page=2` is a search anyone can reload, share or come back to with the back
 * button. The search box is the shell's (src/app/SearchBox.tsx): it writes `q`, and this page reads it.
 */
export function HomePage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);

  const goTo = (next: number) => setParams({ ...(q && { q }), ...(next > 1 && { page: String(next) }) });
  // The box follows the address, so emptying `q` empties it too.
  const clearSearch = () => setParams({}, { replace: true });

  // The last page stays on screen while the next one loads, so the grid never blinks to skeletons between two searches.
  const videos = useQuery({ ...queries.videos({ q, page }), placeholderData: keepPreviousData });
  const result = videos.data;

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

      <section aria-labelledby="videos-heading">
        <div className="mb-5 flex items-baseline justify-between gap-4">
          <h2 id="videos-heading" className="text-xl font-semibold text-ink">
            {q ? `Results for “${q}”` : 'All videos'}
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
        ) : videos.isError ? (
          <ErrorState
            title="Could not load videos."
            description="The catalog did not answer. It is usually back in a moment."
            onRetry={() => void videos.refetch()}
            retrying={videos.isFetching}
          />
        ) : videos.data.items.length === 0 ? (
          <EmptyState
            icon={<FilmIcon className="size-6" />}
            title="No videos found."
            description={
              q
                ? `Nothing matches “${q}”. Try another word, or see everything.`
                : 'Creators have not published anything yet.'
            }
            action={q && <Button onClick={clearSearch}>See all videos</Button>}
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
              {videos.data.items.map((video) => (
                <VideoCard key={video.id} video={video} />
              ))}
            </ul>
            <Pager page={videos.data.page} pageCount={pageCountOf(videos.data)} onPage={goTo} className="mt-12" />
          </>
        )}
      </section>
    </>
  );
}
