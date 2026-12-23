import type { ComponentProps } from 'react';
import type { OrderStatus, ShipmentStatus, UploadStatus } from '../api/models';
import type { EditionState } from '../editions/edition-state';
import { TONES, type Tone } from './Badge';
import { cx } from './cx';

export interface StatusChipProps extends ComponentProps<'span'> {
  tone: Tone;
  /** The status is still moving (Paying, Processing, In transit): the dot pulses. */
  live?: boolean;
}

/**
 * A status: a dot and its name. The colour only repeats what the text says, so the text is always there. Every other
 * prop (`data-testid`, `data-status`) goes to the `<span>`.
 */
export function StatusChip({ tone, live = false, className, children, ...rest }: StatusChipProps) {
  return (
    <span
      className={cx(
        'inline-flex h-6 items-center gap-1.5 rounded-full pr-2.5 pl-2 text-xs font-semibold whitespace-nowrap',
        TONES[tone],
        className,
      )}
      {...rest}
    >
      <span aria-hidden="true" className="relative flex size-1.5">
        {live && <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-60" />}
        <span className="relative inline-flex size-1.5 rounded-full bg-current" />
      </span>
      {children}
    </span>
  );
}

/** The tone of each status, so an order is the same colour on every page. `live` is true while the status still changes by itself. */
export const ORDER_STATUS: Record<OrderStatus, { tone: Tone; live: boolean }> = {
  Reserved: { tone: 'accent', live: false },
  Paying: { tone: 'info', live: true },
  Completed: { tone: 'success', live: false },
  Expired: { tone: 'neutral', live: false },
  Failed: { tone: 'danger', live: false },
  Refunding: { tone: 'warning', live: true },
  Refunded: { tone: 'neutral', live: false },
};

export const SHIPMENT_STATUS: Record<ShipmentStatus, { tone: Tone; live: boolean }> = {
  Preparing: { tone: 'neutral', live: true },
  PickedUp: { tone: 'info', live: true },
  InTransit: { tone: 'accent', live: true },
  Delivered: { tone: 'success', live: false },
};

export const UPLOAD_STATUS: Record<UploadStatus | 'Draft', { tone: Tone; live: boolean }> = {
  Draft: { tone: 'neutral', live: false },
  Uploading: { tone: 'info', live: true },
  Processing: { tone: 'warning', live: true },
  Published: { tone: 'success', live: false },
  Failed: { tone: 'danger', live: false },
  Expired: { tone: 'neutral', live: false },
};

/** An edition as its creator sees it (src/editions/edition-state.ts). `SoldOut` is live: an expired reservation puts a copy back. */
export const EDITION_STATE: Record<EditionState, { tone: Tone; live: boolean }> = {
  Open: { tone: 'success', live: false },
  Locked: { tone: 'success', live: false },
  SoldOut: { tone: 'info', live: false },
  Ended: { tone: 'neutral', live: false },
};
