import { Dialog as RadixDialog } from 'radix-ui';
import { useRef, type ReactNode, type RefObject } from 'react';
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
  /**
   * What takes the focus when the dialog opens, instead of its first field: the safe button of a question
   * (`ConfirmDialog`'s Cancel).
   */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * Where the focus goes when the dialog closes and the control that opened it is no longer in the page: ending a sale
   * removes the "End sale" button that asked. Without it, and without the opener, the focus would fall to `<body>` and
   * a keyboard user would start again from the top of the page.
   */
  fallbackFocus?: () => HTMLElement | null | undefined;
  /** The content. Without any (a question whose title and description say it all) the dialog has no body. */
  children?: ReactNode;
}

/**
 * A task that takes over the page until it is done or dismissed. Radix's Dialog does the hard part: focus moves in and
 * is kept in, Escape closes, and the page behind is inert. On a phone it is a sheet from the bottom edge; from `sm` up
 * a centred panel.
 *
 * Giving the focus back is this component's own work. Radix's modal content returns it to its `Dialog.Trigger`
 * (`onCloseAutoFocus` in @radix-ui/react-dialog focuses `context.triggerRef`), and this dialog has none: a page opens
 * it from state. So it remembers what had the focus when it opened and returns the focus there when it closes, or to
 * `fallbackFocus` when that control is gone.
 *
 * The content is mounted only while the dialog is open, so a form inside starts empty every time.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  size = 'md',
  footer,
  initialFocus,
  fallbackFocus,
  children,
}: DialogProps) {
  // What had the focus when the dialog opened: the button that opened it.
  const opener = useRef<Element | null>(null);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 animate-fade-in bg-black/70 backdrop-blur-sm" />
        <RadixDialog.Content
          // Without a description Radix warns unless told there is none on purpose.
          {...(description ? {} : { 'aria-describedby': undefined })}
          // Radix focuses the first thing that can take focus, which is the close button. A dialog with a form starts in
          // its first field instead, so the user can type at once; a question starts where `initialFocus` says. A form
          // that is loaded lazily is not here yet the first time: its first field takes the focus itself when it mounts
          // (`autoFocus`, as the delivery form's address). The event comes before the focus moves, so the element that
          // has it now is the opener.
          onOpenAutoFocus={(event) => {
            opener.current = document.activeElement;
            const target =
              initialFocus?.current ??
              (event.currentTarget instanceof HTMLElement
                ? event.currentTarget.querySelector<HTMLElement>('input, textarea, select')
                : null);
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
          // Runs after the dialog left the page, so the page behind already shows what the dialog's action changed.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // <body> as the opener means nothing had the focus: that is no place to return to.
            const had = opener.current;
            const back = had instanceof HTMLElement && had !== document.body && had.isConnected ? had : null;
            (back ?? fallbackFocus?.())?.focus();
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
