import { cx } from '../../ui/cx';
import { Skeleton } from '../../ui/Skeleton';

/**
 * A skeleton in a rounder shape than `Skeleton`'s own `rounded-md`: a circle, a pill, a cover. A radius class on
 * `Skeleton` itself loses to its `rounded-md` (Tailwind writes the radius utilities in the order of their names), so
 * the shape comes from a wrapper that clips it. `className` gives the size and the radius: `size-9 rounded-full`.
 */
export function ClippedSkeleton({ className }: { className: string }) {
  return (
    <div aria-hidden="true" className={cx('overflow-hidden', className)}>
      <Skeleton className="size-full" />
    </div>
  );
}
