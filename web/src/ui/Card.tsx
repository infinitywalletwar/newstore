import type { ComponentProps } from 'react';
import { cx } from './cx';

const PADDING = { none: '', md: 'p-4 sm:p-5', lg: 'p-5 sm:p-7' };

export interface CardProps extends ComponentProps<'div'> {
  padding?: keyof typeof PADDING;
}

/** A surface that groups what belongs together: an edition, an order, a studio row. */
export function Card({ padding = 'md', className, ...rest }: CardProps) {
  return (
    <div
      className={cx('rounded-lg border border-line bg-surface shadow-card', PADDING[padding], className)}
      {...rest}
    />
  );
}
