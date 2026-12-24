import type { UseQueryResult } from '@tanstack/react-query';
import type { VideoSummary } from '../../api/models';
import { VideoCard } from '../../ui/VideoCard';

/**
 * "Up next": Catalog's related videos, the first of which the player opens when this one ends. A section that may turn
 * out absent (ARCHITECTURE.md, "Optional"): nothing while it loads, since a placeholder would only collapse, and
 * nothing after a failure (a 404 until Catalog has the endpoint) or an empty answer. It appears once it has videos.
 */
export function UpNext({ query }: { query: UseQueryResult<VideoSummary[]> }) {
  if (!query.isSuccess || query.data.length === 0) {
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
