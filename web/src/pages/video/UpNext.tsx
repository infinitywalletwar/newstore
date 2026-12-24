import type { UseQueryResult } from '@tanstack/react-query';
import type { VideoSummary } from '../../api/models';
import { VideoCard, VideoCardSkeleton } from '../../ui/VideoCard';

/**
 * "Up next": Catalog's related videos, the first of which the player opens when this one ends. Any failure means none
 * (a 404 until Catalog has the endpoint), and so does an empty answer: the section is simply not there.
 */
export function UpNext({ query }: { query: UseQueryResult<VideoSummary[]> }) {
  if (query.isPending) {
    return (
      <div role="status" aria-label="Loading up next" className="flex flex-col gap-9 lg:gap-3">
        <VideoCardSkeleton layout="side" />
        <VideoCardSkeleton layout="side" />
      </div>
    );
  }
  if (query.isError || query.data.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="up-next-heading" data-testid="up-next" className="min-w-0">
      <h2 id="up-next-heading" className="text-xl font-semibold text-ink">
        Up next
      </h2>
      {/* Rows beside the player from `lg`; below it, where the page is one column, cards in one or two columns. */}
      <ul className="mt-5 grid grid-cols-1 gap-x-5 gap-y-9 sm:grid-cols-2 lg:grid-cols-1 lg:gap-y-3">
        {query.data.map((video) => (
          <VideoCard key={video.id} video={video} layout="side" />
        ))}
      </ul>
    </section>
  );
}
