import type { ComponentProps } from 'react';
import { cx } from './cx';
import { formatPrice } from './format';

export interface PriceProps extends Omit<ComponentProps<'span'>, 'children'> {
  value: number;
}

/** A price, always with two decimals and digits of equal width. Size and weight come from the class of the caller. */
export function Price({ value, className, ...rest }: PriceProps) {
  return (
    <span className={cx('tabular font-semibold text-ink', className)} {...rest}>
      {formatPrice(value)}
    </span>
  );
}
