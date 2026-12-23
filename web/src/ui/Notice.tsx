import type { ComponentProps, ReactNode } from 'react';
import type { Tone } from './Badge';
import { cx } from './cx';
import { AlertIcon, CheckIcon, InfoIcon } from './icons';

type NoticeTone = Exclude<Tone, 'neutral' | 'accent'>;

const TONES: Record<NoticeTone, string> = {
  info: 'border-info/25 bg-info/8 [--notice:var(--color-info)]',
  success: 'border-success/25 bg-success/8 [--notice:var(--color-success)]',
  warning: 'border-warning/25 bg-warning/8 [--notice:var(--color-warning)]',
  danger: 'border-danger/25 bg-danger/8 [--notice:var(--color-danger)]',
};

const ICONS: Record<NoticeTone, typeof InfoIcon> = {
  info: InfoIcon,
  success: CheckIcon,
  warning: AlertIcon,
  danger: AlertIcon,
};

export interface NoticeProps extends Omit<ComponentProps<'div'>, 'title'> {
  tone?: NoticeTone;
  /** A button or a link at the end of the line. */
  action?: ReactNode;
}

/**
 * A message that stays in the page until its cause is gone: a failed action, a session that ended, a slow status.
 * `danger` is `role="alert"` (read at once), the others `role="status"` (read when the reader is idle); pass `role` to
 * change that. Every other prop (`data-testid`) goes to the element that has the role and the text.
 */
export function Notice({ tone = 'info', action, role, className, children, ...rest }: NoticeProps) {
  const Icon = ICONS[tone];
  return (
    <div
      role={role ?? (tone === 'danger' ? 'alert' : 'status')}
      className={cx(
        'flex animate-fade-in items-start gap-3 rounded-md border px-4 py-3 text-sm text-ink',
        TONES[tone],
        className,
      )}
      {...rest}
    >
      <Icon className="mt-0.5 size-4 shrink-0 text-(color:--notice)" />
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="-my-1 shrink-0">{action}</div>}
    </div>
  );
}
