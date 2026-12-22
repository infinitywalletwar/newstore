import * as L from 'leaflet';
import { useEffect, useRef } from 'react';
import type { GeoPoint, Position } from '../../api/models';
import { COURIER_OPTIONS, createMap, PATH_OPTIONS, pinIcon } from '../../maps/leaflet-map';

const START_ZOOM = 12;

/** Room around the two pins when the map fits them, so neither sits on the frame's edge. */
const FIT_PADDING: L.PointTuple = [48, 48];

interface Drawn {
  map: L.Map;
  path?: L.Polyline;
  courier?: L.CircleMarker;
}

export interface TrackingMapProps {
  warehouse: GeoPoint;
  destination: GeoPoint;
  /** The courier's path, oldest first. The courier is drawn at its last point. */
  path: readonly Position[];
}

/**
 * The trip on a map: the warehouse and the destination as pins, the path the courier drove as a line, and the courier
 * at its end. The map is created once; a new path moves the line and the courier in place, so the view the buyer has
 * zoomed or panned to stays as it is.
 */
export function TrackingMap({ warehouse, destination, path }: TrackingMapProps) {
  const element = useRef<HTMLDivElement>(null);
  const drawn = useRef<Drawn | null>(null);

  // The places never change during a visit, so this runs once (twice on mount in development, with the cleanup between).
  useEffect(() => {
    if (!element.current) {
      return;
    }
    const map = createMap(element.current, warehouse, START_ZOOM);
    L.marker([warehouse.latitude, warehouse.longitude], { icon: pinIcon('warehouse') }).addTo(map);
    L.marker([destination.latitude, destination.longitude], { icon: pinIcon('destination') }).addTo(map);
    map.fitBounds(
      [
        [warehouse.latitude, warehouse.longitude],
        [destination.latitude, destination.longitude],
      ],
      { padding: FIT_PADDING },
    );
    drawn.current = { map };
    return () => {
      drawn.current = null;
      map.remove();
    };
  }, [warehouse, destination]);

  // Declared after the map's effect, so on mount it runs after the map exists.
  useEffect(() => {
    const current = drawn.current;
    if (!current) {
      return;
    }
    const points = path.map((p): L.LatLngTuple => [p.latitude, p.longitude]);
    if (current.path) {
      current.path.setLatLngs(points);
    } else {
      current.path = L.polyline(points, PATH_OPTIONS).addTo(current.map);
    }
    const last = points.at(-1);
    if (!last) {
      return;
    }
    if (current.courier) {
      current.courier.setLatLng(last);
    } else {
      current.courier = L.circleMarker(last, COURIER_OPTIONS).addTo(current.map);
    }
  }, [path]);

  // Leaflet adds its own classes to this element, so its className must never change after the first render.
  return <div ref={element} data-testid="tracking-map" className="h-96 w-full lg:h-140" />;
}
