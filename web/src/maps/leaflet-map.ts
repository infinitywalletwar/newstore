import 'leaflet/dist/leaflet.css';
import './leaflet-map.css';
import * as L from 'leaflet';
import type { GeoPoint } from '../api/models';

// Whoever imports this file imports Leaflet. Only lazy code may: the delivery form and the tracking page. The build
// fails when Leaflet reaches the first load (build/bundle-budget.ts).

export const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

/**
 * A map centred on `center`, with OpenStreetMap's tiles. The attribution control stays on (bottom-right), as the
 * tile usage policy asks. The tiles are only those the map shows: no pre-fetching.
 *
 * The element needs a size before this is called (a height class, for example `h-80`): Leaflet measures it once.
 * Call `map.remove()` when the component goes, in the cleanup of the effect that created the map.
 */
export function createMap(element: HTMLElement, center: GeoPoint, zoom: number): L.Map {
  const map = L.map(element).setView([center.latitude, center.longitude], zoom);
  L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTRIBUTION }).addTo(map);
  return map;
}

export type PinKind = 'warehouse' | 'destination';

const PIN_SVG =
  '<svg viewBox="0 0 32 40" aria-hidden="true"><path d="M16 39C16 39 30 26.5 30 15A14 14 0 1 0 2 15C2 26.5 16 39 16 39Z"/><circle cx="16" cy="15" r="5"/></svg>';

/**
 * The icon of a fixed place: `L.marker(latLng, { icon: pinIcon('destination') })`. It is an inline SVG coloured by
 * leaflet-map.css, so the map needs none of Leaflet's marker pictures. The destination is in the accent; the warehouse
 * is quiet. Its tip is on the point.
 */
export function pinIcon(kind: PinKind): L.DivIcon {
  return L.divIcon({ className: `map-pin map-pin-${kind}`, html: PIN_SVG, iconSize: [32, 40], iconAnchor: [16, 39] });
}

/** The courier: `L.circleMarker(latLng, COURIER_OPTIONS)`. Coloured by leaflet-map.css. */
export const COURIER_OPTIONS: L.CircleMarkerOptions = { radius: 8, className: 'map-courier' };

/** The path the courier has driven: `L.polyline(points, PATH_OPTIONS)`. Coloured by leaflet-map.css. */
export const PATH_OPTIONS: L.PolylineOptions = { className: 'map-path' };
