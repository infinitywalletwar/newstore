import type { ComponentProps } from 'react';
import { cx } from './cx';

const SHAPES = { md: 'rounded-md', lg: 'rounded-lg', full: 'rounded-full' };

export interface SkeletonProps extends ComponentProps<'div'> {
  /**
   * The radius: `md` for a line of text or a control, `lg` for a card or a cover, `full` for an avatar or a pill. A
   * prop, not a class: two `rounded-*` classes on one element do not override each other by their order.
   */
  shape?: keyof typeof SHAPES;
}

/**
 * A grey block in the shape of what is loading; give it the size with a class (`h-4 w-40`, `aspect-video`). It is
 * hidden from a screen reader: the region around the skeletons says "Loading" once (`role="status"` and a label).
 */
export function Skeleton({ shape = 'md', className, ...rest }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cx(
        'animate-shimmer bg-[linear-gradient(90deg,var(--color-raised)_0%,var(--color-hover)_50%,var(--color-raised)_100%)] bg-[length:200%_100%]',
        SHAPES[shape],
        className,
      )}
      {...rest}
    />
  );
}
