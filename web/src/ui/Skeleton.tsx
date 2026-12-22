import type { ComponentProps } from 'react';
import { cx } from './cx';

/**
 * A grey block in the shape of what is loading; give it the size with a class (`h-4 w-40`, `aspect-video`). It is
 * hidden from a screen reader: the region around the skeletons says "Loading" once (`role="status"` and a label).
 */
export function Skeleton({ className, ...rest }: ComponentProps<'div'>) {
  return (
    <div
      aria-hidden="true"
      className={cx(
        'animate-shimmer rounded-md bg-[linear-gradient(90deg,var(--color-raised)_0%,var(--color-hover)_50%,var(--color-raised)_100%)] bg-[length:200%_100%]',
        className,
      )}
      {...rest}
    />
  );
}
