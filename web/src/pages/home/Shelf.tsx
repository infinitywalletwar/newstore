import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import type { VideoListParams } from '../../api/models';
import { queries } from '../../api/queries';
import { VideoCard, type VideoCardEdition } from '../../ui/VideoCard';

export interface ShelfSpec {
  /** `data-shelf`. */
  id: string;
  title: string;
  /** Which of Catalog's lists fills it. */
  params: VideoListParams;
  /** Which edition its cards name: the cheapest unless given. */
  edition?: VideoCardEdition;
}

/** The home page's shelves, in their order. */
export const SHELVES = [
  // Fewer than 10 copies left, and the card names that scarcest edition (the owner's decision, 2026-12-24).
  {
    id: 'scarce',
    title: 'Almost sold out',
    params: { onSale: true, sort: 'scarce', copiesLeftUnder: 10 },
    edition: 'scarcest',
  },
  { id: 'new-editions', title: 'New editions', params: { onSale: true, sort: 'new' } },
  { id: 'popular', title: 'Popular this week', params: { sort: 'popular' } },
] as const satisfies readonly ShelfSpec[];

const SHELF_SIZE = 12;

/**
 * One row of up to 12 cards from one of Catalog's lists, which scrolls sideways.
 *
 * It shows when its answer has cards, and leaves nothing otherwise: not while it loads (a placeholder for a shelf that
 * may turn out absent would only collapse), not for an empty answer, and not for a failed call, which is no error of
 * the page. Catalog refuses a sort it does not have yet with a 400 (`popular`, until it sorts by views), so that shelf
 * stays away until Catalog answers it, with no rule of its own here.
 *
 * Its cards are `shelf-card`, not `video-card`: a shelf can show a video the grid shows too, and tests/e2e finds a
 * video by `video-card` and its title, which must match one element.
 */
export function Shelf({ shelf }: { shelf: ShelfSpec }) {
  const headingId = useId();
  const { data } = useQuery(queries.videos({ ...shelf.params, pageSize: SHELF_SIZE }));
  if (!data?.items.length) {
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
          <VideoCard key={video.id} video={video} edition={shelf.edition} data-testid="shelf-card" />
        ))}
      </ul>
    </section>
  );
}
