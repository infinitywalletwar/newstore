import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router';
import { api } from '../../../api/endpoints';
import type { Comment } from '../../../api/models';
import { session, useSession } from '../../../auth/session';
import { Avatar } from '../../../ui/Avatar';
import { Badge } from '../../../ui/Badge';
import { Button } from '../../../ui/Button';
import { formatCount, formatRelative } from '../../../ui/format';
import { ThumbUpIcon } from '../icons';
import { commentCache } from './comment-cache';
import { CommentForm } from './CommentForm';
import { CommentMenu } from './CommentMenu';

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
  /** Opens the thread's reply form: top comments have Reply. */
  onReply?: () => void;
  /** Reply's button, which takes the focus back when the form closes. */
  replyRef?: Ref<HTMLButtonElement>;
  /** Where the focus goes after the viewer deleted this comment: the list it was in says (`CommentMenu`). */
  focusAfterDelete: () => HTMLElement | null;
  /** What goes under it: a top comment's reply form and replies. */
  children?: ReactNode;
}

/**
 * One comment: its pin, who wrote it (a channel's name leads to the channel), the creator's mark, when, "edited", the
 * text, the likes and Reply. The viewer's own has a menu to edit it, in its place, or delete it. A signed-out click on
 * Reply starts the sign-in, which comes back to the page, as 8a's like does.
 *
 * The text is a React child, so React puts it in the page as a text node: markup in it stays the characters the
 * author typed and never becomes an element. `whitespace-pre-line` keeps the author's line breaks.
 */
export function CommentItem({ comment, kind, onReply, replyRef, focusAfterDelete, children }: CommentItemProps) {
  const { author } = comment;
  const client = useQueryClient();
  const { ready, user } = useSession();
  // Community names an author by the user's id, the token's `sub` the session has too.
  const own = user.isAuthenticated && user.sub === author.id;
  const [editing, setEditing] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  // The edit form goes with the focus in it: the menu's button, which opened it, takes the focus back.
  const stopEditing = () => {
    setEditing(false);
    menu.current?.focus();
  };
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
        {/* A session that ended (a 401) takes the menu away, and the form with it. */}
        {editing && own ? (
          <CommentForm
            kind="edit"
            videoId={comment.videoId}
            label="Edit your comment"
            submitLabel="Save"
            initialText={comment.text}
            send={(text) => api.comments.update(comment.id, text)}
            sent={async (edited) => {
              await commentCache.edited(client, edited);
              stopEditing();
            }}
            onCancel={stopEditing}
          />
        ) : (
          <p className="mt-1 whitespace-pre-line text-ink wrap-break-word">{comment.text}</p>
        )}
        <div className="mt-1 flex items-center gap-3">
          <p data-testid="comment-like" className="flex items-center gap-1.5 text-sm text-ink-muted">
            <ThumbUpIcon className="size-4" />
            <span className="sr-only">Likes</span>
            <span data-testid="comment-like-count" className="tabular">
              {formatCount(comment.likes)}
            </span>
          </p>
          {/* Until the session has answered, neither a signed-in nor a signed-out control. */}
          {ready && onReply && (
            <Button
              ref={replyRef}
              variant="ghost"
              data-testid="comment-reply"
              onClick={() => (user.isAuthenticated ? onReply() : session.signIn())}
            >
              Reply
            </Button>
          )}
          {own && (
            <CommentMenu
              comment={comment}
              trigger={menu}
              onEdit={() => setEditing(true)}
              focusAfterDelete={focusAfterDelete}
            />
          )}
        </div>
        {children}
      </div>
    </li>
  );
}
