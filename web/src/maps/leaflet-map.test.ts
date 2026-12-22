import { describe, expect, it, vi } from 'vitest';
import { leaflet } from '../test/fake-leaflet';
import { createMap, pinIcon, pinOptions } from './leaflet-map';

vi.mock('leaflet', async () => (await import('../test/fake-leaflet')).fakeLeafletModule());

describe('map', () => {
  it('Map_shows_the_openstreetmap_attribution', () => {
    createMap(document.createElement('div'), { latitude: 52.4836, longitude: 13.3897 }, 12);

    expect(leaflet.tiles[0]?.url).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(leaflet.tiles[0]?.options.attribution).toContain('OpenStreetMap');
    expect(leaflet.tiles[0]?.options.attribution).toContain('https://www.openstreetmap.org/copyright');
  });

  it('Map_starts_on_the_centre_it_is_given', () => {
    const element = document.createElement('div');

    createMap(element, { latitude: 52.4836, longitude: 13.3897 }, 12);

    expect(leaflet.maps[0]?.['element']).toBe(element);
    expect(leaflet.maps[0]?.['view']).toEqual([[52.4836, 13.3897], 12]);
  });

  it('A_pin_is_drawn_by_the_app_not_fetched_as_a_picture', () => {
    const icon = pinIcon('destination') as unknown as { options: { html: string; className: string } };

    expect(icon.options.className).toContain('map-pin-destination');
    expect(icon.options.html).toContain('<svg');
  });

  it('A_pin_is_no_keyboard_stop_and_takes_no_clicks', () => {
    const options = pinOptions('warehouse');

    // Leaflet gives a marker tabindex="0" and role="button" unless `keyboard` is false; these pins do nothing.
    expect(options.keyboard).toBe(false);
    expect(options.interactive).toBe(false);
    expect((options.icon as unknown as { options: { className: string } }).options.className).toContain(
      'map-pin-warehouse',
    );
  });
});
