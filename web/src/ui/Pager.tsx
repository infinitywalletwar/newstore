import { Button } from './Button';
import { cx } from './cx';
import { ChevronLeftIcon, ChevronRightIcon } from './icons';

/** How many pages a paged answer has: at least one, so "Page 1 of 1" is never "of 0". */
export const pageCountOf = ({ total, pageSize }: { total: number; pageSize: number }): number =>
  Math.max(1, Math.ceil(total / pageSize));

export interface PagerProps {
  /** The page shown, from 1. */
  page: number;
  pageCount: number;
  /** Called with the page to go to. The page puts it in the address (`useSearchParams`). */
  onPage: (page: number) => void;
  className?: string;
}

/** Previous, "Page 2 of 3", Next: under a list the API pages. Nothing at all when there is one page. */
export function Pager({ page, pageCount, onPage, className }: PagerProps) {
  if (pageCount <= 1) {
    return null;
  }
  return (
    <nav aria-label="Pages" className={cx('flex items-center justify-center gap-4', className)}>
      <Button onClick={() => onPage(page - 1)} disabled={page <= 1} leading={<ChevronLeftIcon className="size-4" />}>
        Previous
      </Button>
      <p className="tabular text-sm text-ink-muted">
        Page {page} of {pageCount}
      </p>
      <Button onClick={() => onPage(page + 1)} disabled={page >= pageCount}>
        Next
        <ChevronRightIcon className="size-4" />
      </Button>
    </nav>
  );
}
