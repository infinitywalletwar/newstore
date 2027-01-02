import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef } from 'react';
import type { Comment } from '../../../api/models';
import { isProblem } from '../../../api/problem';
import { queries } from '../../../api/queries';
import { Button } from '../../../ui/Button';
import { cx } from '../../../ui/cx';
import { formatCount } from '../../../ui/format';
import { ChevronDownIcon } from '../../../ui/icons';
import { Notice } from '../../../ui/Notice';
import { Skeleton } from '../../../ui/Skeleton';
import { commentCache } from './comment-cache';
import { CommentItem, uniqueById } from './CommentItem';

/**
 * A top comment's replies, behind a toggle that says how many there are. They are read when first opened, oldest
 * first, 20 at a time: More replies asks for the next page. A failure, of the first page or a later one, is a notice
 * under what did load, with Try again.
 *
 * The toggle is a disclosure: its name stays the count, `aria-expanded` says whether the replies show, and
 * `aria-controls` names the box they show in. The thread opens it too, when the viewer starts a reply.
 */
export function Replies({
  comment,
  open,
  setOpen,
  focusAfterLast,
}: {
  comment: Comment;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Where the focus goes after the viewer deleted the last reply, which takes these replies off the page. */
  focusAfterLast: () => HTMLElement | null;
}) {
  const client = useQueryClient();
  const boxId = useId();
  const list = useRef<HTMLUListElement>(null);
  const replies = useInfiniteQuery({ ...queries.replies(comment.id), enabled: open });
  const count = comment.replies;
  // Comments turned off since the list was read: the plan's B2 answers the replies with 409, and the tab says so.
  useEffect(() => {
    if (isProblem(replies.error, 'comments-off')) {
      void commentCache.turnedOff(client, comment.videoId);
    }
  }, [client, comment.videoId, replies.error]);

  return (
    <div className="mt-1">
      <Button
        variant="ghost"
        data-testid="replies-toggle"
        aria-expanded={open}
        aria-controls={boxId}
        onClick={() => setOpen(!open)}
        leading={<ChevronDownIcon className={cx('size-4', open && 'rotate-180')} />}
        className="-ml-4"
      >
        {`${formatCount(count)} ${count === 1 ? 'reply' : 'replies'}`}
      </Button>
      {/* There while the replies are hidden too, so `aria-controls` always names an element. */}
      <div id={boxId}>
        {open && replies.isPending && (
          <div role="status" aria-label="Loading replies" className="mt-3 flex flex-col gap-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-64" />
          </div>
        )}
        {open && replies.data && (
          <ul ref={list} tabIndex={-1} aria-label="Replies" className="mt-3 flex flex-col gap-4">
            {uniqueById(replies.data.pages).map((reply) => (
              <CommentItem
                key={reply.id}
                comment={reply}
                kind="reply"
                focusAfterDelete={() => list.current ?? focusAfterLast()}
              />
            ))}
          </ul>
        )}
        {open && replies.isError && (
          <Notice
            tone="danger"
            className="mt-3"
            action={
              <Button
                loading={replies.isFetching}
                onClick={() => void (replies.isFetchNextPageError ? replies.fetchNextPage() : replies.refetch())}
              >
                Try again
              </Button>
            }
          >
            Could not load the replies.
          </Notice>
        )}
        {open && replies.hasNextPage && !replies.isError && (
          <Button
            variant="ghost"
            data-testid="replies-more"
            loading={replies.isFetchingNextPage}
            disabled={replies.isFetching}
            onClick={() => void replies.fetchNextPage()}
            className="mt-2 -ml-4"
          >
            More replies
          </Button>
        )}
      </div>
    </div>
  );
}
