import type { ComponentProps } from 'react';
import { cx } from './cx';

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

/** The tinted fill and the text colour of each tone. `Badge`, `StatusChip` and `Notice` share it. */
export const TONES: Record<Tone, string> = {
  neutral: 'bg-white/8 text-ink-muted',
  accent: 'bg-accent/12 text-accent',
  success: 'bg-success/12 text-success',
  warning: 'bg-warning/12 text-warning',
  danger: 'bg-danger/12 text-danger',
  info: 'bg-info/12 text-info',
};

export interface BadgeProps extends ComponentProps<'span'> {
  tone?: Tone;
}

/** A short label on something: a format ("DVD"), a count, "New". For a status that changes, use `StatusChip`. */
export function Badge({ tone = 'neutral', className, ...rest }: BadgeProps) {
  return (
    <span
      className={cx(
        'inline-flex h-5.5 items-center rounded-full px-2 text-xs font-semibold whitespace-nowrap',
        TONES[tone],
        className,
      )}
      {...rest}
    />
  );
}
