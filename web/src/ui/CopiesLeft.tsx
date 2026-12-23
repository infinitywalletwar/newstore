import type { ComponentProps } from 'react';
import { cx } from './cx';

export interface CopiesLeftProps extends Omit<ComponentProps<'div'>, 'children'> {
  left: number;
  total: number;
}

/**
 * The counter of a limited edition: "4 left of 10" in the accent, and a bar that shows how much of the run is gone.
 * At zero it says "Sold out" and loses the accent. The text carries everything; the bar is decoration.
 */
export function CopiesLeft({ left, total, className, ...rest }: CopiesLeftProps) {
  const soldOut = left <= 0;
  const sold = total > 0 ? Math.min(1, Math.max(0, (total - left) / total)) : 1;
  return (
    <div className={cx('flex min-w-28 flex-col gap-1.5', className)} {...rest}>
      <p className="tabular text-sm">
        {soldOut ? (
          <span className="font-semibold text-ink-muted">Sold out</span>
        ) : (
          <>
            <span className="font-bold text-accent">{left} left</span>
            <span className="text-ink-faint"> of {total}</span>
          </>
        )}
      </p>
      <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-white/8">
        <div
          className={cx(
            'h-full rounded-full transition-[width] duration-(--duration-slow) ease-out',
            soldOut ? 'bg-ink-faint' : 'bg-accent',
          )}
          style={{ width: `${sold * 100}%` }}
        />
      </div>
    </div>
  );
}
