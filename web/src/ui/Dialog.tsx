import { Dialog as RadixDialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { cx } from './cx';
import { CloseIcon } from './icons';

const SIZES = { sm: 'sm:max-w-md', md: 'sm:max-w-xl', lg: 'sm:max-w-3xl' };

export interface DialogProps {
  open: boolean;
  /** Called with `false` when the user closes it: Escape, a click outside, the close button. */
  onOpenChange: (open: boolean) => void;
  /** The dialog's name: its heading, and what a screen reader announces when it opens. */
  title: string;
  description?: ReactNode;
  size?: keyof typeof SIZES;
  /** Buttons under the content, the main one last. */
  footer?: ReactNode;
  /** The content. Without any (a question whose title and description say it all) the dialog has no body. */
  children?: ReactNode;
}

/**
 * A task that takes over the page until it is done or dismissed. Radix's Dialog does the hard part: focus moves in and
 * is kept in, Escape closes, the page behind is inert, and focus returns to the button that opened it. On a phone it
 * is a sheet from the bottom edge; from `sm` up a centred panel.
 *
 * The content is mounted only while the dialog is open, so a form inside starts empty every time.
 */
export function Dialog({ open, onOpenChange, title, description, size = 'md', footer, children }: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 animate-fade-in bg-black/70 backdrop-blur-sm" />
        <RadixDialog.Content
          // Without a description Radix warns unless told there is none on purpose.
          {...(description ? {} : { 'aria-describedby': undefined })}
          // Radix focuses the first thing that can take focus, which is the close button. A dialog with a form starts in
          // its first field instead, so the user can type at once. A form that is loaded lazily is not here yet the first
          // time: its first field takes the focus itself when it mounts (`autoFocus`, as the delivery form's address).
          onOpenAutoFocus={(event) => {
            const field =
              event.currentTarget instanceof HTMLElement
                ? event.currentTarget.querySelector<HTMLElement>('input, textarea, select')
                : null;
            if (field) {
              event.preventDefault();
              field.focus();
            }
          }}
          className={cx(
            'fixed z-50 flex max-h-[92dvh] w-full flex-col border border-line bg-surface shadow-pop outline-none',
            'inset-x-0 bottom-0 animate-sheet-in rounded-t-xl',
            'sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:animate-fade-in sm:rounded-xl',
            SIZES[size],
          )}
        >
          <div className="flex items-start gap-4 border-b border-line px-5 py-4 sm:px-6">
            <div className="min-w-0 flex-1">
              <RadixDialog.Title className="text-lg font-semibold text-ink">{title}</RadixDialog.Title>
              {description && (
                <RadixDialog.Description className="mt-1 text-sm text-ink-muted">{description}</RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close
              aria-label="Close"
              className="-mr-2 grid size-9 shrink-0 place-items-center rounded-full text-ink-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-ink"
            >
              <CloseIcon className="size-4.5" />
            </RadixDialog.Close>
          </div>
          {children && <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>}
          {footer && (
            <div className="flex flex-col-reverse gap-2 border-t border-line px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
              {footer}
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
