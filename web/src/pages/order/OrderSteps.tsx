import type { OrderStatus } from '../../api/models';
import { cx } from '../../ui/cx';
import { CheckIcon } from '../../ui/icons';

type StepState = 'done' | 'current' | 'todo';

const STEPS = ['Hold', 'Payment', 'Copy number'] as const;

/** Where the buyer is on the way to a copy number. Off that way (expired, failed, refunded) there are no steps. */
function statesOf(status: OrderStatus): StepState[] | null {
  switch (status) {
    case 'Reserved':
    case 'Paying':
      return ['done', 'current', 'todo'];
    case 'Completed':
      return ['done', 'done', 'done'];
    default:
      return null;
  }
}

const CIRCLE: Record<StepState, string> = {
  done: 'border-success/40 bg-success/12 text-success',
  // The current step is one of the few places the accent belongs (web/ARCHITECTURE.md, "Tokens").
  current: 'border-accent bg-accent/12 text-accent',
  todo: 'border-line text-ink-faint',
};

/** The three steps of a purchase: the hold, the payment, the copy number. */
export function OrderSteps({ status }: { status: OrderStatus }) {
  const states = statesOf(status);
  if (!states) {
    return null;
  }
  return (
    <ol aria-label="Progress" className="flex items-center gap-2 text-xs font-medium">
      {STEPS.map((label, i) => {
        const state = states[i] ?? 'todo';
        return (
          <li
            key={label}
            aria-current={state === 'current' ? 'step' : undefined}
            className="flex min-w-0 flex-1 items-center gap-2 last:flex-none sm:flex-none"
          >
            <span
              aria-hidden="true"
              className={cx('tabular grid size-6 shrink-0 place-items-center rounded-full border', CIRCLE[state])}
            >
              {state === 'done' ? <CheckIcon className="size-3.5" /> : i + 1}
            </span>
            <span className={cx('whitespace-nowrap', state === 'todo' ? 'text-ink-faint' : 'text-ink')}>
              {label}
              {state === 'done' && <span className="sr-only"> (done)</span>}
            </span>
            {i < STEPS.length - 1 && (
              <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-line sm:w-8 sm:flex-none" />
            )}
          </li>
        );
      })}
    </ol>
  );
}
