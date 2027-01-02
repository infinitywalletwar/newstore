import { useId, useState } from 'react';
import { COMMENT_MAX_LENGTH, type Comment } from '../../../api/models';
import { Button } from '../../../ui/Button';
import { Textarea } from '../../../ui/Field';
import { Notice } from '../../../ui/Notice';
import { useCommentWrite } from './comment-cache';

/** The test ids of each kind of form. An edit's is found by its label: `comment-edit` opens it in the comment's place. */
const TEST_IDS = {
  comment: { form: 'comment-form', text: 'comment-text', submit: 'comment-submit' },
  reply: { form: 'reply-form', text: 'reply-text', submit: 'reply-submit' },
  edit: { form: undefined, text: undefined, submit: undefined },
};

export interface CommentFormProps {
  kind: keyof typeof TEST_IDS;
  videoId: string;
  /** The box's name, and its placeholder: "Add a comment", "Reply to Mira", "Edit your comment". */
  label: string;
  submitLabel: string;
  initialText?: string;
  /** The write: `api.comments.create` or `update`. */
  send: (text: string) => Promise<Comment>;
  /** Puts the answer into the cache (`commentCache`) and closes what opened the form. */
  sent: (comment: Comment) => unknown;
  onCancel?: () => void;
}

/**
 * A comment's text and its button: a new comment over the list, a reply under its top comment, an edit in the
 * comment's place. Plain text up to Community's 2,000 characters, which `maxLength` counts as Community does. The button
 * waits for something that is not only spaces, and an edit's for a change: the same text sent again (Community trims
 * it) would come back marked edited, as the mock marks it. It is busy while the write is on its way. A failure shows at
 * the form, and the draft stays, to be sent again.
 */
export function CommentForm({
  kind,
  videoId,
  label,
  submitLabel,
  initialText = '',
  send,
  sent,
  onCancel,
}: CommentFormProps) {
  const [text, setText] = useState(initialText);
  const errorId = useId();
  const ids = TEST_IDS[kind];
  const unsendable = text.trim() === '' || text.trim() === initialText.trim();
  const { write, failure, textRefused } = useCommentWrite(videoId, send, async (comment: Comment) => {
    await sent(comment);
    setText('');
  });

  return (
    <form
      data-testid={ids.form}
      onSubmit={(event) => {
        event.preventDefault();
        write.mutate(text);
      }}
      className="mt-3 flex flex-col gap-2"
    >
      <Textarea
        data-testid={ids.text}
        aria-label={label}
        placeholder={`${label}…`}
        maxLength={COMMENT_MAX_LENGTH}
        rows={kind === 'comment' ? 3 : 2}
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-invalid={textRefused || undefined}
        aria-describedby={failure ? errorId : undefined}
        // A reply or an edit opens from a click that asked to write there.
        autoFocus={kind !== 'comment'}
      />
      {failure && (
        <Notice id={errorId} tone="danger" data-testid="comment-form-error">
          {failure}
        </Notice>
      )}
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" data-testid={ids.submit} loading={write.isPending} disabled={unsendable}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
