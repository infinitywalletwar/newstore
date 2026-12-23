import { useRef, type ReactNode } from 'react';
import { Button, type ButtonVariant } from './Button';
import { Dialog } from './Dialog';
import { Notice } from './Notice';

export interface ConfirmDialogProps {
  open: boolean;
  /** Called with `false` when the user backs out: Cancel, Escape, a click outside. Not called while `loading`. */
  onOpenChange: (open: boolean) => void;
  /** The question: "End the sale of the DVD edition?". */
  title: string;
  /** What will happen, and whether it can be undone. */
  description: ReactNode;
  /** The confirm button's words: the action itself ("End sale"), never "OK" or "Yes". */
  confirmLabel: string;
  /** `danger` for what cannot be undone (the default); `primary` otherwise. */
  confirmVariant?: Extract<ButtonVariant, 'danger' | 'primary'>;
  /** Called on Confirm. The dialog stays open: the caller closes it when the action has worked. */
  onConfirm: () => void;
  /** The action is on its way: both buttons are disabled and the dialog cannot be dismissed. */
  loading?: boolean;
  /** Why the action failed. Shown in the dialog as an alert; the user can try again or cancel. */
  error?: ReactNode;
  /** Where the focus goes after closing when the button that asked is gone (`Dialog`'s `fallbackFocus`). */
  fallbackFocus?: () => HTMLElement | null | undefined;
  confirmTestId?: string;
  cancelTestId?: string;
  errorTestId?: string;
}

/**
 * A question before an action that cannot be taken back. The focus starts on Cancel, so Enter does not confirm by
 * accident. Built on `Dialog` (Radix), so use it only from a lazy page: Radix stays out of the first load.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  confirmVariant = 'danger',
  onConfirm,
  loading = false,
  error,
  fallbackFocus,
  confirmTestId,
  cancelTestId,
  errorTestId,
}: ConfirmDialogProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!loading) {
          onOpenChange(next);
        }
      }}
      title={title}
      description={description}
      size="sm"
      initialFocus={cancel}
      fallbackFocus={fallbackFocus}
      footer={
        <>
          <Button
            ref={cancel}
            variant="ghost"
            disabled={loading}
            data-testid={cancelTestId}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button variant={confirmVariant} loading={loading} data-testid={confirmTestId} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {error && (
        <Notice tone="danger" data-testid={errorTestId}>
          {error}
        </Notice>
      )}
    </Dialog>
  );
}
