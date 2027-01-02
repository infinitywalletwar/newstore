import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { Comment } from '../../../api/models';
import { Avatar } from '../../../ui/Avatar';
import { Badge } from '../../../ui/Badge';
import { formatCount, formatRelative } from '../../../ui/format';
import { ThumbUpIcon } from '../icons';

/**
 * Every comment of `pages` once, at the place it was first seen, with what the latest page said of it. Pages by a
 * cursor over a changing order can repeat one: under "top", a comment on a page already read that loses likes drops
 * below the cursor and comes again on a later page. React's keys must be unique.
 */
export function uniqueById(pages: readonly { items: Comment[] }[] = []): Comment[] {
  return [...new Map(pages.flatMap((page) => page.items.map((c) => [c.id, c] as const))).values()];
}

export interface CommentItemProps {
  comment: Comment;
  /** A top comment or a reply: its `data-testid`, and the size of its avatar. */
  kind: 'comment' | 'reply';
  /** What goes under it: a top comment's replies. */
  children?: ReactNode;
}

/**
 * One comment: its pin, who wrote it (a channel's name leads to the channel), the creator's mark, when, "edited", the
 * text and the likes.
 *
 * The text is a React child, so React puts it in the page as a text node: markup in it stays the characters the
 * author typed and never becomes an element. `whitespace-pre-line` keeps the author's line breaks.
 */
export function CommentItem({ comment, kind, children }: CommentItemProps) {
  const { author } = comment;
  return (
    <li data-testid={kind} data-comment-id={comment.id} className="flex gap-3">
      <Avatar name={author.name} size={kind === 'comment' ? 'md' : 'sm'} />
      <div className="min-w-0 flex-1">
        {comment.pinned && (
          <p data-testid="comment-pinned" className="mb-1 text-xs font-semibold text-ink-muted">
            Pinned
          </p>
        )}
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {author.channelSlug ? (
            <Link
              to={`/channels/${author.channelSlug}`}
              data-testid="comment-author"
              className="rounded-sm font-semibold text-ink underline-offset-2 hover:underline"
            >
              {author.name}
            </Link>
          ) : (
            <span data-testid="comment-author" className="font-semibold text-ink">
              {author.name}
            </span>
          )}
          {comment.byCreator && <Badge data-testid="comment-creator">Creator</Badge>}
          <time dateTime={comment.createdAt} className="text-ink-faint">
            {formatRelative(comment.createdAt)}
          </time>
          {comment.edited && (
            <span data-testid="comment-edited" className="text-ink-faint">
              (edited)
            </span>
          )}
        </p>
        <p className="mt-1 whitespace-pre-line text-ink wrap-break-word">{comment.text}</p>
        <p data-testid="comment-like" className="mt-2 flex items-center gap-1.5 text-sm text-ink-muted">
          <ThumbUpIcon className="size-4" />
          <span className="sr-only">Likes</span>
          <span data-testid="comment-like-count" className="tabular">
            {formatCount(comment.likes)}
          </span>
        </p>
        {children}
      </div>
    </li>
  );
}
