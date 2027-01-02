import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import type { CommentSort } from '../../api/models';
import { queries } from '../../api/queries';
import { cx } from '../../ui/cx';
import { formatCount } from '../../ui/format';
import { CommentsTab } from './comments/CommentsTab';
import { ReviewsTab } from './reviews/ReviewsTab';

const TABS = [
  { id: 'comments', label: 'Comments' },
  { id: 'reviews', label: 'Reviews' },
] as const;

/**
 * Comments and Reviews: under the description from `lg`, after the editions and "Up next" below it (the page places
 * them with `className`). Each tab is a link to its address, as a channel's tabs are (no `tab` for Comments, and an
 * unknown one is Comments), so reload, share and Back keep it. The comments' order is in the address too:
 * `?sort=newest`, none for "top".
 *
 * The comments are read under either tab, because the Comments tab's label carries their `total`. Their last answer
 * stays on screen while another order loads. Both links keep the scroll where it is: the tabs are in the middle of the
 * page, and React Router's `ScrollRestoration` (in the shell) would otherwise scroll a new address to the top.
 */
export function VideoTabs({ videoId, className }: { videoId: string; className?: string }) {
  const [params] = useSearchParams();
  const current = TABS.find((t) => t.id === params.get('tab'))?.id ?? 'comments';
  const sort: CommentSort = params.get('sort') === 'newest' ? 'newest' : 'top';
  const comments = useInfiniteQuery({ ...queries.comments(videoId, sort), placeholderData: keepPreviousData });
  // The latest page has Community's latest count. With comments off there is nothing to count.
  const latest = comments.data?.pages.at(-1);
  const total = latest?.commentsEnabled ? latest.total : undefined;

  return (
    <div className={className}>
      <div className="relative mb-6">
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px bg-line" />
        <nav aria-label="Comments and reviews" className="relative flex gap-1">
          {TABS.map((tab) => (
            <Link
              key={tab.id}
              to={tab.id === 'comments' ? `/videos/${videoId}` : `/videos/${videoId}?tab=${tab.id}`}
              preventScrollReset
              data-testid="video-tab"
              data-tab={tab.id}
              aria-current={tab.id === current ? 'true' : undefined}
              className={cx(
                // 44 px high with its bar, as a channel's tabs: a touch target of at least 40 px.
                'inline-flex h-11 items-center gap-2 border-b-2 px-4 text-sm font-semibold whitespace-nowrap',
                'transition-colors duration-(--duration-fast)',
                tab.id === current ? 'border-ink text-ink' : 'border-transparent text-ink-muted hover:text-ink',
              )}
            >
              {tab.label}
              {tab.id === 'comments' && total !== undefined && (
                <span data-testid="comments-count" className="tabular font-medium text-ink-faint">
                  {formatCount(total)}
                </span>
              )}
            </Link>
          ))}
        </nav>
      </div>
      {current === 'comments' ? <CommentsTab sort={sort} comments={comments} /> : <ReviewsTab />}
    </div>
  );
}
