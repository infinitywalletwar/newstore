import type { InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query';
import { useId } from 'react';
import { useSearchParams } from 'react-router';
import type { CommentSort, CommentsPage } from '../../../api/models';
import { Button } from '../../../ui/Button';
import { cx } from '../../../ui/cx';
import { Select } from '../../../ui/Field';
import { InfoIcon } from '../../../ui/icons';
import { Notice } from '../../../ui/Notice';
import { Skeleton } from '../../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../../ui/States';
import { CommentItem, uniqueById } from './CommentItem';
import { Replies } from './Replies';

export interface CommentsTabProps {
  sort: CommentSort;
  /** `queries.comments(videoId, sort)`, which the tabs read for their count. */
  comments: UseInfiniteQueryResult<InfiniteData<CommentsPage>>;
}

/**
 * A video's top comments, 20 at a time in the reader's order, each with its replies behind a toggle. Anyone reads
 * them, signed in or not.
 *
 * A read that fails before any comment is in shows `comments-error` with Try again in the list's place; a next page
 * that fails keeps the comments and puts it where Load more was. Only this tab says so: the player, the editions and
 * buying never wait on Community. Load more waits while anything is read: a next page asked during a refetch could
 * overwrite it (TanStack Query's guide to infinite queries).
 *
 * Under "top" a comment's likes are part of Community's cursor. A comment on a page already read that loses likes
 * comes again on a later page, and the list shows it once (`uniqueById`). A comment on a page not yet read that gains
 * likes moves above the cursor and is skipped: the reader sees it after another sort or a reload.
 */
export function CommentsTab({ sort, comments }: CommentsTabProps) {
  const [params, setParams] = useSearchParams();
  const sortId = useId();
  const latest = comments.data?.pages.at(-1);
  const items = uniqueById(comments.data?.pages);

  // The default is not written. A sort replaces the address, as the studio's does: Back leaves the page.
  const choose = (next: CommentSort) => {
    const search = new URLSearchParams(params);
    if (next === 'top') {
      search.delete('sort');
    } else {
      search.set('sort', next);
    }
    setParams(search, { replace: true, preventScrollReset: true });
  };

  if (comments.isPending) {
    return (
      <div role="status" aria-label="Loading comments" className="flex flex-col gap-6">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="flex gap-3">
            <Skeleton shape="full" className="size-9 shrink-0" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-4" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (!latest) {
    return (
      <div data-testid="comments-error">
        <ErrorState
          title="Could not load the comments."
          description="The video plays and its editions can be bought as usual. Comments are usually back in a moment."
          onRetry={() => void comments.refetch()}
          retrying={comments.isFetching}
        />
      </div>
    );
  }
  if (!latest.commentsEnabled) {
    return (
      <p data-testid="comments-off" role="status" className="flex items-center gap-2 text-sm text-ink-muted">
        <InfoIcon className="size-4 shrink-0" />
        Comments are turned off for this video.
      </p>
    );
  }
  if (items.length === 0 && !comments.hasNextPage) {
    return (
      <div data-testid="comments-empty">
        <EmptyState title="No comments yet." description="When viewers comment on this video, it shows here." />
      </div>
    );
  }
  return (
    <>
      <div className="mb-6 flex items-center justify-end gap-3">
        <label htmlFor={sortId} className="text-sm whitespace-nowrap text-ink-muted">
          Sort by
        </label>
        {/* The width is the box's: `Select` is `w-full`, which a width in its `className` would not override. */}
        <div className="w-36">
          <Select
            id={sortId}
            data-testid="comment-sort"
            value={sort}
            onChange={(event) => choose(event.target.value === 'newest' ? 'newest' : 'top')}
          >
            <option value="top">Top</option>
            <option value="newest">Newest</option>
          </Select>
        </div>
      </div>
      <ul
        aria-busy={comments.isPlaceholderData || undefined}
        className={cx(
          'flex flex-col gap-6 transition-opacity duration-(--duration-base)',
          comments.isPlaceholderData && 'opacity-50',
        )}
      >
        {items.map((comment) => (
          <CommentItem key={comment.id} comment={comment} kind="comment">
            {comment.replies > 0 && <Replies comment={comment} />}
          </CommentItem>
        ))}
      </ul>
      {comments.isFetchNextPageError ? (
        <Notice
          data-testid="comments-error"
          tone="danger"
          className="mt-6"
          action={
            <Button loading={comments.isFetching} onClick={() => void comments.fetchNextPage()}>
              Try again
            </Button>
          }
        >
          Could not load more comments.
        </Notice>
      ) : (
        comments.hasNextPage &&
        !comments.isPlaceholderData && (
          <div className="mt-6 flex justify-center">
            <Button
              data-testid="load-more"
              loading={comments.isFetchingNextPage}
              disabled={comments.isFetching}
              onClick={() => void comments.fetchNextPage()}
            >
              Load more
            </Button>
          </div>
        )
      )}
    </>
  );
}
