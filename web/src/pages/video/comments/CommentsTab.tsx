import { useQueryClient, type InfiniteData, type UseInfiniteQueryResult } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../../../api/endpoints';
import type { Comment, CommentSort, CommentsPage } from '../../../api/models';
import { session, useSession } from '../../../auth/session';
import { Button } from '../../../ui/Button';
import { cx } from '../../../ui/cx';
import { Select } from '../../../ui/Field';
import { InfoIcon } from '../../../ui/icons';
import { Notice } from '../../../ui/Notice';
import { Skeleton } from '../../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../../ui/States';
import { commentCache } from './comment-cache';
import { CommentForm } from './CommentForm';
import { CommentItem, uniqueById } from './CommentItem';
import { Replies } from './Replies';

export interface CommentsTabProps {
  videoId: string;
  sort: CommentSort;
  /** `queries.comments(videoId, sort)`, which the tabs read for their count. */
  comments: UseInfiniteQueryResult<InfiniteData<CommentsPage>>;
  /** The video's own read has answered. Until then a failed list keeps its skeletons: the page may yet say "No such video.". */
  videoLoaded: boolean;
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
 *
 * Over the list a signed-in viewer writes a comment; a signed-out one gets the sign-in in its place, which comes back
 * to this address. Each write puts the server's answer into the cache (`commentCache`).
 */
export function CommentsTab({ videoId, sort, comments, videoLoaded }: CommentsTabProps) {
  const [params, setParams] = useSearchParams();
  const sortId = useId();
  const client = useQueryClient();
  const { ready, isSignedIn } = useSession();
  const latest = comments.data?.pages.at(-1);
  const items = uniqueById(comments.data?.pages);
  const list = useRef<HTMLUListElement>(null);
  const empty = useRef<HTMLDivElement>(null);
  /** After a delete took a comment and its menu: the list, or "No comments yet." when it was the last. */
  const focusAfterDelete = () => list.current ?? empty.current;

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

  if (comments.isPending || (!latest && !videoLoaded)) {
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
  // Until the session has answered, neither the form nor its sign-in.
  const write =
    ready &&
    (isSignedIn ? (
      <CommentForm
        kind="comment"
        videoId={videoId}
        label="Add a comment"
        submitLabel="Comment"
        send={(text) => api.comments.create(videoId, { text })}
        sent={(comment) => commentCache.posted(client, comment)}
      />
    ) : (
      <Button data-testid="sign-in-to-comment" onClick={() => session.signIn()}>
        Sign in to comment
      </Button>
    ));
  if (items.length === 0 && !comments.hasNextPage) {
    return (
      <>
        {write && <div className="mb-6">{write}</div>}
        <div ref={empty} data-testid="comments-empty" tabIndex={-1}>
          <EmptyState title="No comments yet." description="When viewers comment on this video, it shows here." />
        </div>
      </>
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
      {write && <div className="mb-6">{write}</div>}
      <ul
        ref={list}
        // The focus comes here when a deleted comment took the control that had it (`focusAfterDelete`).
        tabIndex={-1}
        aria-label="Comments"
        aria-busy={comments.isPlaceholderData || undefined}
        className={cx(
          'flex flex-col gap-6 transition-opacity duration-(--duration-base)',
          comments.isPlaceholderData && 'opacity-50',
        )}
      >
        {items.map((comment) => (
          <Thread key={comment.id} comment={comment} focusAfterDelete={focusAfterDelete} />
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

/**
 * A top comment, its reply form and its replies. Reply opens the form and the replies with it, so the thread is read
 * while the reply is written; a posted reply closes the form and shows at the end of what is read of the thread
 * (`commentCache.posted`). Opening the thread after the post instead would read its first page again, without a reply
 * that belongs on a later one.
 *
 * The form closes after a post or Cancel with the focus in it, so Reply, which opened it, takes the focus back. A
 * session that ended (a 401) closes it too, and Reply then starts the sign-in.
 */
function Thread({ comment, focusAfterDelete }: { comment: Comment; focusAfterDelete: () => HTMLElement | null }) {
  const client = useQueryClient();
  const { isSignedIn } = useSession();
  const [replying, setReplying] = useState(false);
  const [open, setOpen] = useState(false);
  const reply = useRef<HTMLButtonElement>(null);
  const close = () => {
    setReplying(false);
    reply.current?.focus();
  };
  return (
    <CommentItem
      comment={comment}
      kind="comment"
      replyRef={reply}
      focusAfterDelete={focusAfterDelete}
      onReply={() => {
        setReplying(true);
        setOpen(true);
      }}
    >
      {replying && isSignedIn && (
        <CommentForm
          kind="reply"
          videoId={comment.videoId}
          label={`Reply to ${comment.author.name}`}
          submitLabel="Reply"
          send={(text) => api.comments.create(comment.videoId, { text, parentId: comment.id })}
          sent={async (posted) => {
            await commentCache.posted(client, posted);
            close();
          }}
          onCancel={close}
        />
      )}
      {comment.replies > 0 && (
        <Replies comment={comment} open={open} setOpen={setOpen} focusAfterLast={() => reply.current} />
      )}
    </CommentItem>
  );
}
