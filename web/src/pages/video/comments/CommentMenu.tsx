import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type RefObject } from 'react';
import { api } from '../../../api/endpoints';
import type { Comment } from '../../../api/models';
import { ConfirmDialog } from '../../../ui/ConfirmDialog';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../../../ui/Menu';
import { commentCache, useCommentWrite } from './comment-cache';

export interface CommentMenuProps {
  comment: Comment;
  /** The menu's button. The comment's edit form gives the focus back to it when it closes. */
  trigger: RefObject<HTMLButtonElement | null>;
  onEdit: () => void;
  /** Where the focus goes once a delete has taken the comment, and this menu with it, off the page. */
  focusAfterDelete: () => HTMLElement | null;
}

/**
 * What the viewer may do to a comment of their own: edit it, in its place, or delete it after a question, since a
 * deleted comment cannot come back. A deleted one leaves the page at once (`commentCache.deleted`), and the menu with
 * it, so the focus then goes where the list it was in says (`focusAfterDelete`).
 */
export function CommentMenu({ comment, trigger, onEdit, focusAfterDelete }: CommentMenuProps) {
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  /**
   * Edit was chosen. The form opens once the menu has closed, so its box can take the focus: while open, the menu keeps
   * the focus inside it, and as it closes it would take the focus back to its button.
   */
  const editing = useRef(false);
  const { write, failure } = useCommentWrite(
    comment.videoId,
    () => api.comments.delete(comment.id),
    () => commentCache.deleted(client, comment),
  );

  return (
    <>
      <Menu>
        <MenuTrigger>
          <button
            ref={trigger}
            type="button"
            data-testid="comment-menu"
            aria-label="Comment actions"
            className="grid size-10 place-items-center rounded-full text-ink-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-ink"
          >
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" className="size-5">
              <circle cx="12" cy="5" r="1.75" />
              <circle cx="12" cy="12" r="1.75" />
              <circle cx="12" cy="19" r="1.75" />
            </svg>
          </button>
        </MenuTrigger>
        <MenuContent
          onCloseAutoFocus={(event) => {
            if (editing.current) {
              editing.current = false;
              event.preventDefault();
              onEdit();
            }
          }}
        >
          <MenuItem
            data-testid="comment-edit"
            onSelect={() => {
              editing.current = true;
            }}
          >
            Edit
          </MenuItem>
          <MenuItem
            data-testid="comment-delete"
            onSelect={() => {
              write.reset();
              setAsking(true);
            }}
          >
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Delete this comment?"
        description={comment.parentId === null ? 'It goes for everyone, with its replies.' : 'It goes for everyone.'}
        confirmLabel="Delete"
        onConfirm={() => write.mutate(undefined)}
        loading={write.isPending}
        error={failure}
        fallbackFocus={() => (trigger.current?.isConnected ? trigger.current : focusAfterDelete())}
      />
    </>
  );
}
