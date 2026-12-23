import { useId, useLayoutEffect, useRef, type ComponentProps } from 'react';
import { cx } from './cx';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  /** How many things this option would show. Shown after the label, also when it is 0. */
  count?: number;
}

export interface SegmentedControlProps<T extends string> extends Omit<
  ComponentProps<'div'>,
  'children' | 'onChange' | 'ref'
> {
  /** What is being chosen ("Status"): the group's name for a screen reader. */
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  /**
   * What the pills do when they do not fit: `wrap` onto more lines (the default), or stay on one line and `scroll`
   * sideways inside the group, with the chosen pill scrolled into view. The page itself never scrolls sideways.
   */
  overflow?: 'wrap' | 'scroll';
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
  overflow = 'wrap',
  className,
  ...rest
}: SegmentedControlProps<T>) {
  const name = useId();
  const group = useRef<HTMLDivElement>(null);
  const scrolls = overflow === 'scroll';

  // Before the paint, so the row never shows the wrong place first. Only the group scrolls: `scrollIntoView` would
  // also scroll the page down to a group below the fold.
  useLayoutEffect(() => {
    const row = group.current;
    if (!scrolls || !row) {
      return;
    }
    const pill = Array.from(row.children).find(
      (child): child is HTMLElement => child instanceof HTMLElement && child.dataset.value === value,
    );
    if (!pill) {
      return;
    }
    const start = pill.offsetLeft;
    const end = start + pill.offsetWidth;
    if (start < row.scrollLeft || end > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = start - (row.clientWidth - pill.offsetWidth) / 2;
    }
  }, [scrolls, value]);

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      className={cx(
        'flex gap-1.5',
        // The padding keeps each pill's focus ring (2 px, 2 px away) inside the scrolling box, which clips what is
        // outside it; the negative side margin keeps the first pill's edge where a wrapping group has it, so place a
        // scrolling group with a gap or a margin above or below, not at its sides. `relative` makes the group the
        // pills' offset parent, which `offsetLeft` is measured from.
        scrolls ? 'relative -mx-1 flex-nowrap overflow-x-auto p-1' : 'flex-wrap',
        className,
      )}
      {...rest}
    >
      {options.map((option) => (
        <label
          key={option.value}
          data-value={option.value}
          className={cx(
            'inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-line px-3.5 text-sm font-semibold whitespace-nowrap text-ink-muted select-none',
            'transition-[background-color,border-color,color] duration-(--duration-fast) ease-out hover:bg-raised hover:text-ink',
            'has-checked:border-line-strong has-checked:bg-raised has-checked:text-ink',
            'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent',
            scrolls && 'shrink-0',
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
