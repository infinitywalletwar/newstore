import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import type { VideoListParams, VideoSummary } from '../../api/models';
import { queries } from '../../api/queries';
import { VideoCard } from '../../ui/VideoCard';

export interface ShelfSpec {
  /** `data-shelf`. */
  id: string;
  title: string;
  /** Which of Catalog's lists fills it. */
  params: VideoListParams;
  /** Whether a card carries what the shelf is about. */
  about: (video: VideoSummary) => boolean;
}

// These tests and the chips' rule (HomePage.tsx) go once the fields are required: after A9, and A8's Catalog part for
// `views` (api/models.ts).
const onSale = (video: VideoSummary) => video.cheapestEdition != null;
// No views and zero views alike: sorted by a count that is zero everywhere, the shelf is the grid's newest cards.
const viewed = (video: VideoSummary) => (video.views ?? 0) > 0;

/** The home page's shelves, in their order. */
export const SHELVES = [
  { id: 'scarce', title: 'Almost sold out', params: { onSale: true, sort: 'scarce' }, about: onSale },
  { id: 'new-editions', title: 'New editions', params: { onSale: true, sort: 'new' }, about: onSale },
  { id: 'popular', title: 'Popular this week', params: { sort: 'popular' }, about: viewed },
] as const satisfies readonly ShelfSpec[];

const SHELF_SIZE = 12;

/**
 * One row of up to 12 cards from one of Catalog's lists, which scrolls sideways.
 *
 * It shows only when its answer can differ from the grid: an empty answer, a failed call and an answer whose cards
 * carry none of what the shelf is about leave nothing, not an error. The last is today's Catalog, which sends no edition
 * and no views and ignores `onSale` and `sort` (api/models.ts), so every shelf would repeat the grid's newest cards.
 * Nothing is shown while it loads either: a placeholder for a shelf that may turn out absent would only collapse.
 *
 * Its cards are `shelf-card`, not `video-card`: a shelf can show a video the grid shows too, and tests/e2e finds a
 * video by `video-card` and its title, which must match one element.
 */
export function Shelf({ shelf }: { shelf: ShelfSpec }) {
  const headingId = useId();
  const { data } = useQuery(queries.videos({ ...shelf.params, pageSize: SHELF_SIZE }));
  if (!data?.items.some(shelf.about)) {
    return null;
  }
  return (
    <section data-testid="shelf" data-shelf={shelf.id} aria-labelledby={headingId} className="mb-10 animate-fade-in">
      <h2 id={headingId} className="mb-4 text-xl font-semibold text-ink">
        {shelf.title}
      </h2>
      {/* The padding keeps a card's focus ring (outside the card) inside the scrolling box, which clips the rest; the
          scroll padding as wide snaps a card to the heading's edge, not to the padding's. */}
      <ul className="-m-2 grid snap-x scroll-px-2 auto-cols-[16rem] grid-flow-col gap-x-5 overflow-x-auto p-2 sm:auto-cols-[18rem] *:snap-start">
        {data.items.map((video) => (
          <VideoCard key={video.id} video={video} data-testid="shelf-card" />
        ))}
      </ul>
    </section>
  );
}
