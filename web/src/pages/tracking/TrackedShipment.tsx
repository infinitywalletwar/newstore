import type { ReactNode } from 'react';
import type { Position, ShipmentDetails, ShipmentStatus } from '../../api/models';
import { STATUS_LABELS } from '../../shipments/shipment-status';
import { Card } from '../../ui/Card';
import { formatDateTime } from '../../ui/format';
import { MapPinIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { PageHeader } from '../../ui/PageHeader';
import { SHIPMENT_STATUS, StatusChip } from '../../ui/StatusChip';
import { TrackingMap } from './TrackingMap';
import { ShipmentNotFound, SignedOutNotice } from './TrackingStates';
import { TrackingSteps } from './TrackingSteps';
import { useTracking } from './useTracking';

/** When each step began: the shipment's own times where it has them, else the first position with that status. */
function stepTimes(shipment: ShipmentDetails, path: readonly Position[]): Partial<Record<ShipmentStatus, string>> {
  const firstAt = (status: ShipmentStatus) => path.find((p) => p.status === status)?.recordedAt;
  return {
    Preparing: shipment.createdAt,
    PickedUp: shipment.pickedUpAt ?? firstAt('PickedUp'),
    InTransit: firstAt('InTransit'),
    Delivered: shipment.deliveredAt ?? firstAt('Delivered'),
  };
}

/** A loaded shipment, kept live by the hub: its status, its four steps, and the courier on the map. */
export function TrackedShipment({ shipment }: { shipment: ShipmentDetails }) {
  const { path, latest, status, reconnecting, ended } = useTracking(shipment);

  if (ended === 'not-found') {
    return <ShipmentNotFound />;
  }

  const times = stepTimes(shipment, path);
  const delivered = status === 'Delivered';
  // The status still changes by itself only while the hub is listening.
  const live = SHIPMENT_STATUS[status].live && ended === null;

  return (
    <>
      <title>{`Tracking DVD #${shipment.copyNumber} · newstore`}</title>
      {ended === 'signed-out' && <SignedOutNotice className="mb-6" />}
      <PageHeader
        back={{ to: '/me/copies', label: 'My copies' }}
        title={`Tracking your DVD #${shipment.copyNumber}`}
        description={
          delivered && times.Delivered
            ? `Delivered ${formatDateTime(times.Delivered)}.`
            : 'Follow the courier live, from the warehouse to your door.'
        }
        actions={
          <StatusChip
            data-testid="tracking-status"
            data-status={status}
            tone={SHIPMENT_STATUS[status].tone}
            live={live}
          >
            {STATUS_LABELS[status]}
          </StatusChip>
        }
      />

      <Card padding="lg">
        <TrackingSteps status={status} times={times} live={live} />
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section
          aria-label="Map of the delivery"
          className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface shadow-card"
        >
          <div className="relative">
            <TrackingMap warehouse={shipment.warehouse} destination={shipment.destination} path={path} />
            {reconnecting && (
              // A solid backing: the notice's own tint is made for a page's surface, not for a map.
              <div className="absolute top-3 right-3 left-14 z-10 rounded-md bg-surface shadow-pop sm:left-auto sm:w-80">
                <Notice tone="info" data-testid="tracking-connection">
                  <p className="font-semibold">Reconnecting…</p>
                  <p className="mt-0.5 text-ink-muted">The map catches up when the connection is back.</p>
                </Notice>
              </div>
            )}
          </div>
          <ul className="flex flex-wrap gap-x-5 gap-y-2 border-t border-line px-4 py-3 text-xs text-ink-muted">
            <Legend mark={<span className="size-2.5 rounded-full bg-accent ring-2 ring-canvas" />}>Courier</Legend>
            <Legend mark={<MapPinIcon className="size-4 text-accent" />}>Your address</Legend>
            <Legend mark={<MapPinIcon className="size-4 text-ink-muted" />}>Warehouse</Legend>
          </ul>
        </section>

        <Card padding="lg" className="lg:self-start">
          <dl className="flex flex-col gap-6">
            <Fact label="Delivering to">
              <p data-testid="tracking-address" className="text-ink">
                {shipment.address}
              </p>
            </Fact>
            <Fact label="Courier">
              {latest ? (
                <>
                  <p
                    data-testid="courier-position"
                    data-seq={latest.seq}
                    data-lat={latest.latitude}
                    data-lng={latest.longitude}
                    className="tabular text-ink"
                  >
                    The courier is at {latest.latitude.toFixed(5)}, {latest.longitude.toFixed(5)}.
                  </p>
                  <p className="tabular mt-1 text-xs text-ink-faint">
                    {delivered ? 'Arrived ' : 'Seen '}
                    <time dateTime={latest.recordedAt}>{formatDateTime(latest.recordedAt)}</time>
                  </p>
                </>
              ) : (
                <p className="text-ink-muted">No position yet. The courier appears on the map with the first one.</p>
              )}
            </Fact>
            <Fact label="Sent from">
              <p className="text-ink">{shipment.warehouse.name}</p>
            </Fact>
          </dl>
        </Card>
      </div>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="eyebrow mb-1.5">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

function Legend({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden="true" className="grid size-4 place-items-center">
        {mark}
      </span>
      {children}
    </li>
  );
}
