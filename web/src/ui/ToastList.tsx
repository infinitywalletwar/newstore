import { Toast as RadixToast } from 'radix-ui';
import { cx } from './cx';
import { AlertIcon, CheckIcon, CloseIcon, InfoIcon } from './icons';
import type { ShownToast } from './Toast';

const ICONS = { info: InfoIcon, success: CheckIcon, danger: AlertIcon };
const ICON_TONES = { info: 'text-info', success: 'text-success', danger: 'text-danger' };

/**
 * The toasts on screen, on Radix's Toast: each is announced to a screen reader, pauses while hovered or focused, can
 * be swiped away, and F8 moves the keyboard to the list. Rendered by `ToastProvider` (src/ui/Toast.tsx), which loads
 * this file lazily; nothing else imports it.
 */
export function ToastList({ toasts, onClose }: { toasts: ShownToast[]; onClose: (id: number) => void }) {
  return (
    <RadixToast.Provider duration={5000} swipeDirection="right">
      {toasts.map(({ id, title, description, tone = 'info' }) => {
        const Icon = ICONS[tone];
        return (
          <RadixToast.Root
            key={id}
            // A failure interrupts the screen reader; anything else waits for it to be idle.
            type={tone === 'danger' ? 'foreground' : 'background'}
            onOpenChange={(open) => !open && onClose(id)}
            className="flex animate-rise-in items-start gap-3 rounded-lg border border-line bg-raised p-4 shadow-pop data-[swipe=end]:opacity-0 data-[swipe=move]:translate-x-(--radix-toast-swipe-move-x)"
          >
            <Icon className={cx('mt-0.5 size-4.5 shrink-0', ICON_TONES[tone])} />
            <div className="min-w-0 flex-1">
              <RadixToast.Title className="text-sm font-semibold text-ink">{title}</RadixToast.Title>
              {description && (
                <RadixToast.Description className="mt-0.5 text-sm text-ink-muted">{description}</RadixToast.Description>
              )}
            </div>
            <RadixToast.Close
              aria-label="Dismiss"
              className="-m-1 grid size-7 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-hover hover:text-ink"
            >
              <CloseIcon className="size-4" />
            </RadixToast.Close>
          </RadixToast.Root>
        );
      })}
      {/* Above the phone's tab bar; bottom right from `md` up. */}
      <RadixToast.Viewport className="fixed right-0 bottom-18 z-60 flex w-full max-w-sm flex-col gap-2 p-4 outline-none md:bottom-0" />
    </RadixToast.Provider>
  );
}
