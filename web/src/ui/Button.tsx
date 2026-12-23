import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';
import { Spinner } from './icons';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  // The accent is for the one action a page is about: Buy, Pay, Confirm.
  primary: 'bg-accent text-accent-ink shadow-card hover:bg-accent-hover',
  secondary: 'border border-line bg-raised text-ink hover:border-line-strong hover:bg-hover',
  ghost: 'text-ink-muted hover:bg-raised hover:text-ink',
  danger: 'border border-danger/30 bg-danger/10 text-danger hover:bg-danger/20',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 gap-1.5 px-3 text-sm',
  md: 'h-10 gap-2 px-4 text-sm',
  lg: 'h-12 gap-2 px-6 text-base',
};

/** The classes of a button, for a link that must look like one: `<Link className={buttonClass({ variant: 'primary' })}>`. */
export function buttonClass({
  variant = 'secondary',
  size = 'md',
  block = false,
}: { variant?: ButtonVariant; size?: ButtonSize; block?: boolean } = {}): string {
  return cx(
    'inline-flex shrink-0 items-center justify-center rounded-md font-semibold whitespace-nowrap select-none',
    'transition-[background-color,border-color,color,transform] duration-(--duration-fast) ease-out active:scale-[0.98]',
    'disabled:pointer-events-none disabled:opacity-45',
    VARIANTS[variant],
    SIZES[size],
    block && 'w-full',
  );
}

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** The action is on its way: the button is disabled, says so to a screen reader and shows a spinner. */
  loading?: boolean;
  /** Fills the width of its container. */
  block?: boolean;
  /** An icon before the label. */
  leading?: ReactNode;
}

/**
 * A button. `type` is "button" unless said otherwise, so one inside a form never submits it by accident. Every other
 * prop (`data-testid`, `onClick`, `aria-*`, `ref`) goes to the `<button>`.
 */
export function Button({
  variant,
  size,
  loading = false,
  block,
  leading,
  className,
  disabled,
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(buttonClass({ variant, size, block }), className)}
      {...rest}
    >
      {loading ? <Spinner /> : leading}
      {children}
    </button>
  );
}
