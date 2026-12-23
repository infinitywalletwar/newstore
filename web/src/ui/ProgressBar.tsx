import type { ComponentProps } from 'react';
import { cx } from './cx';

/**
 * A native `<progress>` in the app's colours: `<ProgressBar value={sent} max={total} aria-label="Upload" />`. The
 * browser gives it the progressbar role and its values, so nothing is announced by hand.
 */
export function ProgressBar({ className, ...rest }: ComponentProps<'progress'>) {
  return (
    <progress
      className={cx(
        'h-1.5 w-full appearance-none overflow-hidden rounded-full bg-white/8',
        '[&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-accent',
        '[&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-accent',
        className,
      )}
      {...rest}
    />
  );
}
