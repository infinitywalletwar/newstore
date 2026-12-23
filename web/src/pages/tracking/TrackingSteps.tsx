import type { ShipmentStatus } from '../../api/models';
import { SHIPMENT_STEPS, STATUS_LABELS, stepState, type StepState } from '../../shipments/shipment-status';
import { cx } from '../../ui/cx';
import { formatDateTime } from '../../ui/format';
import { CheckIcon } from '../../ui/icons';

/** Read before the step's name, because the marker that shows the state is a picture. */
const SPOKEN: Record<StepState, string> = { done: 'Done: ', current: 'Now: ', todo: 'Next: ' };

export interface TrackingStepsProps {
  status: ShipmentStatus;
  /** When each step began, where that is known. */
  times: Partial<Record<ShipmentStatus, string>>;
  /** Tracking is on: the current step's marker pulses. */
  live: boolean;
}

/**
 * The four steps of a delivery: a vertical list on a phone, a horizontal stepper from `sm` up. A step's state is told
 * three ways besides colour: a check mark (done), a ring around a dot (current), its number (to do).
 */
export function TrackingSteps({ status, times, live }: TrackingStepsProps) {
  return (
    <ol aria-label="Delivery steps" className="grid sm:grid-cols-4">
      {SHIPMENT_STEPS.map((step, index) => {
        const state = stepState(step, status);
        const time = times[step];
        return (
          <li
            key={step}
            data-testid="tracking-step"
            data-step={step}
            data-state={state}
            aria-current={state === 'current' ? 'step' : undefined}
            className="relative flex gap-4 pb-7 last:pb-0 sm:flex-col sm:gap-3 sm:pr-6 sm:pb-0"
          >
            {index < SHIPMENT_STEPS.length - 1 && <Connector filled={state === 'done'} />}
            <Marker state={state} number={index + 1} live={live} />
            <div className="min-w-0 pt-1.5 sm:pt-0">
              <p className={cx('text-sm font-semibold', state === 'todo' ? 'text-ink-muted' : 'text-ink')}>
                <span className="sr-only">{SPOKEN[state]}</span>
                {STATUS_LABELS[step]}
              </p>
              <p className="tabular mt-0.5 text-xs text-ink-faint">
                {time && state !== 'todo' ? <time dateTime={time}>{formatDateTime(time)}</time> : 'Not yet'}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The line to the next step: down to it on a phone, across to it from `sm` up. Solid once this step is done. */
function Connector({ filled }: { filled: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'absolute top-10 bottom-1.5 left-4 w-0.5 -translate-x-1/2 rounded-full',
        'sm:top-4 sm:right-3 sm:bottom-auto sm:left-11 sm:h-0.5 sm:w-auto sm:translate-x-0 sm:-translate-y-1/2',
        filled ? 'bg-ink-muted' : 'bg-line',
      )}
    />
  );
}

function Marker({ state, number, live }: { state: StepState; number: number; live: boolean }) {
  if (state === 'done') {
    return (
      <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-ink text-canvas">
        <CheckIcon className="size-4" strokeWidth={2.5} />
      </span>
    );
  }
  if (state === 'current') {
    return (
      <span
        aria-hidden="true"
        className="relative grid size-8 shrink-0 place-items-center rounded-full border-2 border-accent bg-accent/10"
      >
        {live && <span className="absolute inset-0 animate-ping rounded-full bg-accent/30" />}
        <span className="relative size-2.5 rounded-full bg-accent" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="tabular grid size-8 shrink-0 place-items-center rounded-full border border-line-strong text-xs font-semibold text-ink-muted"
    >
      {number}
    </span>
  );
}
