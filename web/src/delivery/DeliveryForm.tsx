import type { DeliveryDetails } from '../api/models';
import { Button } from '../ui/Button';

/**
 * The contract between the video page, which shows this form in a `Dialog` when a DVD is bought, and the form itself.
 * The props are fixed, so the two can be written at the same time; a change to them goes through the base.
 */
export interface DeliveryFormProps {
  /** True while the order is being posted, so a second click cannot send it twice. */
  busy: boolean;
  /** The buyer confirmed: the trimmed address (1 to 200 characters) and the pin they dropped. */
  onConfirm: (delivery: DeliveryDetails) => void;
  onCancel: () => void;
}

/**
 * Not ported yet. Its behaviour spec is web/_angular/src/app/delivery/delivery-form.component.ts: an address, a
 * Leaflet map that starts on the warehouse, and a pin the buyer drops with a click.
 *
 * Lazy only: the real form imports Leaflet (src/maps/leaflet-map.ts), so the video page loads this file with
 * `lazy(() => import(...))` and nothing in the first load may import it.
 */
export function DeliveryForm({ onCancel }: DeliveryFormProps) {
  return (
    <div className="flex flex-col items-start gap-4">
      <p className="text-sm text-ink-muted">The delivery form is being rebuilt in React.</p>
      <Button onClick={onCancel}>Cancel</Button>
    </div>
  );
}
