import { vi } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any -- a fake stands in for Leaflet's whole surface; its users are tests. */

/**
 * Leaflet draws into a real layout, which jsdom has not. This fake records what a page asks Leaflet to draw, and keeps
 * a map's handlers so a test can click the map: `leaflet.maps[0].handlers['click']({ latlng })`.
 *
 * In a test file (the factory is hoisted above the imports, so it imports this file itself):
 *
 *   vi.mock('leaflet', async () => (await import('../../test/fake-leaflet')).fakeLeafletModule());
 *   import { leaflet } from '../../test/fake-leaflet';
 *
 * src/test/setup.ts empties the record after each test.
 */
export const leaflet = {
  maps: [] as Array<Record<string, any>>,
  tiles: [] as Array<{ url: string; options: { attribution: string } }>,
  markers: [] as Array<{ latLng: number[]; options?: any; setLatLng: ReturnType<typeof vi.fn> }>,
  circles: [] as Array<{ latLng: number[]; options?: any; setLatLng: ReturnType<typeof vi.fn> }>,
  lines: [] as Array<{ points: number[][]; setLatLngs: (points: number[][]) => void }>,
};

export function resetFakeLeaflet(): void {
  for (const list of Object.values(leaflet)) {
    list.length = 0;
  }
}

const layer = <T extends object>(self: T) =>
  Object.assign(self, { addTo: vi.fn(() => self), setLatLng: vi.fn(), remove: vi.fn() });

/** What `import * as L from 'leaflet'` gives the code under test. */
export function fakeLeafletModule() {
  return {
    Icon: { Default: {} },
    divIcon: vi.fn((options: unknown) => ({ options })),
    map: vi.fn((element: HTMLElement) => {
      const map: Record<string, any> = {
        element,
        view: undefined,
        handlers: {} as Record<string, (event: unknown) => void>,
      };
      map['setView'] = vi.fn((...args: unknown[]) => {
        map['view'] = args;
        return map;
      });
      // The centre of the current view (`view[0]`). A test moves the map by setting `map.view`; `wrap()` brings a
      // longitude past the date line back inside [-180, 180], as Leaflet's LatLng does.
      map['getCenter'] = vi.fn(() => {
        const [lat, lng] = (map['view']?.[0] ?? [0, 0]) as [number, number];
        return { lat, lng, wrap: () => ({ lat, lng: lng === 180 ? lng : ((((lng + 180) % 360) + 360) % 360) - 180 }) };
      });
      map['on'] = vi.fn((name: string, handler: (event: unknown) => void) => {
        map['handlers'][name] = handler;
        return map;
      });
      map['fitBounds'] = vi.fn(() => map);
      map['invalidateSize'] = vi.fn(() => map);
      map['remove'] = vi.fn();
      leaflet.maps.push(map);
      return map;
    }),
    tileLayer: vi.fn((url: string, options: { attribution: string }) => {
      leaflet.tiles.push({ url, options });
      return layer({});
    }),
    marker: vi.fn((latLng: number[], options?: unknown) => {
      const marker = layer({ latLng, options });
      leaflet.markers.push(marker);
      return marker;
    }),
    circleMarker: vi.fn((latLng: number[], options?: unknown) => {
      const circle = layer({ latLng, options });
      leaflet.circles.push(circle);
      return circle;
    }),
    polyline: vi.fn((points: number[][]) => {
      const line = layer({ points, setLatLngs: (next: number[][]) => void (line.points = next) }) as {
        points: number[][];
        setLatLngs: (points: number[][]) => void;
      };
      leaflet.lines.push(line);
      return line;
    }),
  };
}
