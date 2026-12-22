import { useQuery } from '@tanstack/react-query';
import * as L from 'leaflet';
import { useLayoutEffect, useRef, useState } from 'react';
import type { DeliveryDetails, GeoPoint } from '../api/models';
import { queries } from '../api/queries';
import { createMap, pinIcon } from '../maps/leaflet-map';
import { Button } from '../ui/Button';
import { cx } from '../ui/cx';
import { Field, Input } from '../ui/Field';
import { MapPinIcon } from '../ui/icons';
import { Skeleton } from '../ui/Skeleton';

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

const MAX_ADDRESS_LENGTH = 200;
/** Where the map starts when the warehouse can't be read: the pin is still the buyer's to drop. */
const FALLBACK_CENTER: GeoPoint = { latitude: 52.52, longitude: 13.405 };
const START_ZOOM = 12;

/**
 * Where a DVD goes: an address, and a pin the buyer drops on a Leaflet map that starts on the warehouse.
 *
 * Lazy only: this file imports Leaflet, so the video page loads it with `lazy(() => import(...))` and nothing in the
 * first load may import it (the build fails when Leaflet reaches the first load).
 */
export function DeliveryForm({ busy, onConfirm, onCancel }: DeliveryFormProps) {
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState<GeoPoint | null>(null);

  // Where the map starts, decided once: the warehouse when it answers, Berlin when the read failed. A failure the cache
  // kept from an earlier form is not an answer while the read is tried again (`isFetching`). Once decided the centre
  // stays, so a later refetch of the warehouse (on reconnect, for example) never rebuilds the map under a pin the buyer
  // already dropped.
  const warehouse = useQuery(queries.warehouse());
  const [center, setCenter] = useState<GeoPoint | null>(null);
  const answer = warehouse.data ?? (warehouse.isError && !warehouse.isFetching ? FALLBACK_CENTER : null);
  if (center === null && answer !== null) {
    setCenter(answer);
  }

  // React runs a layout effect right after the commit that gave the map's element its `data-testid`, before the
  // browser repaints, in the same run of script: no click can land between the two. So whoever finds `delivery-map`
  // (tests/e2e clicks it at once) finds a map that takes clicks. Unmounted before the warehouse answered: `center` was
  // never set, so no map is made.
  const mapElement = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = mapElement.current;
    if (!center || !element) {
      return;
    }
    const map = createMap(element, center, START_ZOOM);
    let marker: L.Marker | undefined;
    map.on('click', (event: L.LeafletMouseEvent) => {
      // Dragging across the date line gives longitudes beyond ±180, which Delivery refuses.
      const { lat, lng } = event.latlng.wrap();
      setPin({ latitude: lat, longitude: lng });
      if (marker) {
        marker.setLatLng([lat, lng]);
      } else {
        marker = L.marker([lat, lng], { icon: pinIcon('destination') }).addTo(map);
      }
    });
    return () => {
      map.remove();
    };
  }, [center]);

  const trimmed = address.trim();
  const tooLong = trimmed.length > MAX_ADDRESS_LENGTH;
  const canConfirm = trimmed.length > 0 && !tooLong && pin !== null;

  const confirm = () => {
    if (canConfirm && !busy) {
      onConfirm({ address: trimmed, latitude: pin.latitude, longitude: pin.longitude });
    }
  };

  return (
    // Enter in the address would submit the form; only the button confirms.
    <form data-testid="delivery-form" onSubmit={(event) => event.preventDefault()} className="flex flex-col gap-5">
      <Field
        label="Delivery address"
        hint="Street and number, postcode and city."
        error={tooLong && `At most ${MAX_ADDRESS_LENGTH} characters.`}
      >
        {(control) => (
          <Input
            {...control}
            data-testid="delivery-address"
            maxLength={MAX_ADDRESS_LENGTH}
            autoComplete="street-address"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        )}
      </Field>

      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium text-ink">Where should the courier stop?</p>
        {/* At least 200 by 150 px at every width: tests/e2e clicks the map at (200, 150). */}
        <div className="relative h-56 overflow-hidden rounded-lg border border-line bg-surface sm:h-64">
          {/* Leaflet owns this element's children and adds its own classes, so React renders none and never changes
              its className. */}
          <div ref={mapElement} data-testid={center ? 'delivery-map' : undefined} className="size-full" />
          {!center && (
            <div role="status" aria-label="Loading the map" className="absolute inset-0">
              <Skeleton className="size-full" />
              <MapPinIcon className="absolute inset-0 m-auto size-8 text-ink-faint" />
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 text-sm">
          <MapPinIcon className={cx('size-4 shrink-0', pin ? 'text-ink' : 'text-ink-faint')} />
          <p data-testid="delivery-pin" aria-live="polite" className={pin ? 'tabular text-ink' : 'text-ink-muted'}>
            {pin ? `${pin.latitude.toFixed(5)}, ${pin.longitude.toFixed(5)}` : 'Click the map to drop a pin'}
          </p>
        </div>
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button data-testid="cancel-buy" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" data-testid="confirm-buy" disabled={!canConfirm} loading={busy} onClick={confirm}>
          Confirm and buy
        </Button>
      </div>
    </form>
  );
}
