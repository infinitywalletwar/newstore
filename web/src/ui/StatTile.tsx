import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';

export interface StatTileProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** What the number is: "Sold". */
  label: string;
  value: ReactNode;
  /** A few quiet words after the value: "of 100". */
  hint?: ReactNode;
}

/**
 * One figure with its name: "Sold 37 of 100". Put several in a `<dl>` (`<dl className="grid grid-cols-3 gap-3">`): each
 * tile is a `<dt>` and a `<dd>`, so a screen reader reads the name with the number. Every other prop (`data-testid`)
 * goes to the tile. Only for a figure the API sent or a plain difference of two it sent, never an estimate.
 */
export function StatTile({ label, value, hint, className, ...rest }: StatTileProps) {
  return (
    <div className={cx('flex min-w-0 flex-col gap-1 rounded-md bg-raised px-3.5 py-3', className)} {...rest}>
      <dt className="text-xs font-medium text-ink-faint">{label}</dt>
      <dd className="tabular truncate text-lg leading-tight font-semibold text-ink">
        {value}
        {hint && <span className="ml-1.5 text-xs font-medium text-ink-muted">{hint}</span>}
      </dd>
    </div>
  );
}
