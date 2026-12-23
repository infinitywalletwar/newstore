import { Link, useSearchParams } from 'react-router';
import { VIDEO_CATEGORIES, type VideoCategory } from '../../api/models';
import { cx } from '../../ui/cx';

/** The address's `category` when it is one of Catalog's; an unknown one (an old link, a typo) means All. */
export function categoryOf(params: URLSearchParams): VideoCategory | undefined {
  const value = params.get('category');
  return VIDEO_CATEGORIES.find((category) => category === value);
}

/**
 * All, then Catalog's ten categories. Each chip is a link to the home page's address for that category, so it can be
 * opened in a new tab, shared and reached with Back. The search text stays; the rest of the address does not.
 * The row scrolls sideways when it does not fit; its padding keeps the focus ring inside the scrolling box.
 */
export function CategoryChips() {
  const [params] = useSearchParams();
  const chosen = categoryOf(params);
  const q = params.get('q');

  const addressOf = (category: VideoCategory | undefined) => {
    const next = new URLSearchParams();
    if (q) {
      next.set('q', q);
    }
    if (category) {
      next.set('category', category);
    }
    const search = next.toString();
    return { pathname: '/', search: search ? `?${search}` : '' };
  };

  return (
    <nav aria-label="Categories" className="-mx-1 flex gap-2 overflow-x-auto p-1">
      {[undefined, ...VIDEO_CATEGORIES].map((category) => (
        <Link
          key={category ?? 'All'}
          to={addressOf(category)}
          data-testid="category-chip"
          data-category={category ?? ''}
          aria-current={category === chosen ? 'true' : undefined}
          className={cx(
            'inline-flex h-10 shrink-0 items-center rounded-full border px-3.5 text-sm font-semibold whitespace-nowrap',
            'transition-[background-color,border-color,color] duration-(--duration-fast) ease-out',
            category === chosen
              ? 'border-ink bg-ink text-canvas'
              : 'border-line text-ink-muted hover:bg-raised hover:text-ink',
          )}
        >
          {category ?? 'All'}
        </Link>
      ))}
    </nav>
  );
}
