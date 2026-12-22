import { useId, type ComponentProps } from 'react';
import { cx } from './cx';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  /** How many things this option would show. Shown after the label, also when it is 0. */
  count?: number;
}

export interface SegmentedControlProps<T extends string> extends Omit<ComponentProps<'div'>, 'children' | 'onChange'> {
  /** What is being chosen ("Status"): the group's name for a screen reader. */
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
}

/**
 * One choice out of a few, all visible: a filter by status, a sort. It is a group of native radio buttons, so the
 * arrow keys move the choice and Tab stops at it once; each pill is the radio's `<label>`, and the radio inside it is
 * visually hidden but still in the page. A radio's name is its label and its count ("Draft 2").
 *
 * Every other prop (`data-testid`) goes to the group. Each pill has `data-value`, and its count is in `[data-count]`.
 */
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onValueChange,
  className,
  ...rest
}: SegmentedControlProps<T>) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cx('flex flex-wrap gap-1.5', className)} {...rest}>
      {options.map((option) => (
        <label
          key={option.value}
          data-value={option.value}
          className={cx(
            'inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-line px-3.5 text-sm font-semibold whitespace-nowrap text-ink-muted select-none',
            'transition-[background-color,border-color,color] duration-(--duration-fast) ease-out hover:bg-raised hover:text-ink',
            'has-checked:border-line-strong has-checked:bg-raised has-checked:text-ink',
            'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent',
          )}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onValueChange(option.value)}
            className="sr-only"
          />
          {option.label}
          {option.count !== undefined && (
            <>
              {' '}
              <span data-count className="tabular text-xs font-medium text-ink-faint">
                {option.count}
              </span>
            </>
          )}
        </label>
      ))}
    </div>
  );
}
