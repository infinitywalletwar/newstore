import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { Comment } from '../../../api/models';
import { queries } from '../../../api/queries';
import { Button } from '../../../ui/Button';
import { cx } from '../../../ui/cx';
import { formatCount } from '../../../ui/format';
import { ChevronDownIcon } from '../../../ui/icons';
import { Notice } from '../../../ui/Notice';
import { Skeleton } from '../../../ui/Skeleton';
import { CommentItem, uniqueById } from './CommentItem';

/**
 * A top comment's replies, behind a toggle that says how many there are. They are read when first opened, oldest
 * first, 20 at a time: More replies asks for the next page. A failure, of the first page or a later one, is a notice
 * under what did load, with Try again.
 */
export function Replies({ comment }: { comment: Comment }) {
  const [open, setOpen] = useState(false);
  const replies = useInfiniteQuery({ ...queries.replies(comment.id), enabled: open });
  const count = comment.replies;

  return (
    <div className="mt-1">
      <Button
        variant="ghost"
        data-testid="replies-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        leading={<ChevronDownIcon className={cx('size-4', open && 'rotate-180')} />}
        className="-ml-4"
      >
        {open ? 'Hide replies' : `${formatCount(count)} ${count === 1 ? 'reply' : 'replies'}`}
      </Button>
      {open && replies.isPending && (
        <div role="status" aria-label="Loading replies" className="mt-3 flex flex-col gap-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-64" />
        </div>
      )}
      {open && replies.data && (
        <ul className="mt-3 flex flex-col gap-4">
          {uniqueById(replies.data.pages).map((reply) => (
            <CommentItem key={reply.id} comment={reply} kind="reply" />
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
  );
}
