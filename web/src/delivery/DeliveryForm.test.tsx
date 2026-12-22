import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { lazy, Suspense } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Warehouse } from '../api/models';
import { fakeApi, json, problem } from '../test/fake-api';
import { leaflet } from '../test/fake-leaflet';
import { renderPage } from '../test/render';
import { Dialog } from '../ui/Dialog';
import { DeliveryForm } from './DeliveryForm';

vi.mock('leaflet', async () => (await import('../test/fake-leaflet')).fakeLeafletModule());

const WAREHOUSE = 'GET /api/delivery/warehouse';
const warehouse: Warehouse = { name: 'newstore warehouse', latitude: 52.4836, longitude: 13.3897 };

function renderForm({ busy = false } = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const view = renderPage(<DeliveryForm busy={busy} onConfirm={onConfirm} onCancel={onCancel} />);
  return { ...view, onConfirm, onCancel };
}

/** Sets the address the way the Angular spec did: the value and an input event, without the browser's maxlength. */
const typeAddress = (text: string) =>
  fireEvent.change(screen.getByTestId('delivery-address'), { target: { value: text } });

/** Like Leaflet's click on the map: `wrap()` brings a longitude past the date line back inside [-180, 180]. */
const clickMap = (lat: number, lng: number) =>
  act(() =>
    leaflet.maps[0]?.['handlers'].click({
      latlng: { lat, lng, wrap: () => ({ lat, lng: lng > 180 ? lng - 360 : lng }) },
    }),
  );

const confirm = () => screen.getByTestId('confirm-buy');

/** Focuses the button named `name` and presses Enter on it, as a keyboard user does. */
const focusAndPress = async (user: UserEvent, name: string) => {
  screen.getByRole('button', { name }).focus();
  await user.keyboard('{Enter}');
};
const pin = () => screen.getByTestId('delivery-pin');

describe('delivery form', () => {
  it('The_address_takes_the_focus_when_the_form_arrives_in_an_open_dialog', async () => {
    fakeApi().on(WAREHOUSE, json(warehouse));
    // The video page loads the form lazily, so the first time the dialog opens the form's code is still on its way.
    let arrive = () => {};
    const LateForm = lazy(
      () =>
        new Promise<{ default: typeof DeliveryForm }>((resolve) => (arrive = () => resolve({ default: DeliveryForm }))),
    );
    renderPage(
      <Dialog open onOpenChange={() => {}} title="Where should we send it?">
        <Suspense fallback={<p>Loading the form</p>}>
          <LateForm busy={false} onConfirm={vi.fn()} onCancel={vi.fn()} />
        </Suspense>
      </Dialog>,
    );
    // Nothing to type in yet: the dialog put the focus on the first thing that takes it.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());

    await act(async () => arrive());

    expect(await screen.findByTestId('delivery-address')).toHaveFocus();
  });

  it('Checkout_map_starts_on_the_warehouse', async () => {
    fakeApi().on(WAREHOUSE, json(warehouse));
    renderForm();

    await screen.findByTestId('delivery-map');
    expect(leaflet.maps).toHaveLength(1);
    expect(leaflet.maps[0]?.['view']).toEqual([[52.4836, 13.3897], 12]);
    expect(pin()).toHaveTextContent('Click the map to drop a pin');
  });

  it('Map_click_drops_the_pin_and_enables_confirm', async () => {
    fakeApi().on(WAREHOUSE, json(warehouse));
    renderForm();
    await screen.findByTestId('delivery-map');
    typeAddress('Alexanderplatz 1, 10178 Berlin');
    expect(confirm()).toBeDisabled();

    clickMap(52.5219, 13.4132);
    expect(pin()).toHaveTextContent('52.52190, 13.41320');
    expect(confirm()).toBeEnabled();
    expect(leaflet.markers[0]?.options.icon.options.className).toContain('map-pin-destination');
    // The pin is no stop for the Tab key: it has no action and Leaflet would give it no name.
    expect(leaflet.markers[0]?.options.keyboard).toBe(false);

    // A second click moves the one marker.
    clickMap(52.5, 13.4);
    expect(leaflet.markers).toHaveLength(1);
    expect(leaflet.markers[0]?.setLatLng).toHaveBeenCalledWith([52.5, 13.4]);
    expect(pin()).toHaveTextContent('52.50000, 13.40000');
  });

  it('Map_click_past_the_date_line_is_wrapped_before_it_is_sent', async () => {
    fakeApi().on(WAREHOUSE, json(warehouse));
    const { user, onConfirm } = renderForm();
    await screen.findByTestId('delivery-map');
    typeAddress('Somewhere');
    clickMap(52.5, 193);

    expect(pin()).toHaveTextContent('52.50000, -167.00000');
    await user.click(confirm());
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ address: 'Somewhere', latitude: 52.5, longitude: -167 });
  });

  it('Cancel_before_the_warehouse_answers_creates_no_map', async () => {
    const api = fakeApi();
    const answer = api.hold(WAREHOUSE);
    const { user, onCancel, unmount } = renderForm();
    await answer.request;

    await user.click(screen.getByTestId('cancel-buy'));
    expect(onCancel).toHaveBeenCalledOnce();
    // The video page closes its dialog on cancel, which unmounts the form: the call is cancelled.
    unmount();
    const init = vi.mocked(fetch).mock.calls[0]?.[1];
    expect(init?.signal?.aborted).toBe(true);

    answer.respond(json(warehouse));
    await act(async () => {});
    expect(leaflet.maps).toHaveLength(0);
  });

  it('Address_over_200_characters_keeps_confirm_disabled', async () => {
    fakeApi().on(WAREHOUSE, json(warehouse));
    renderForm();
    await screen.findByTestId('delivery-map');
    clickMap(52.5219, 13.4132);
    expect(screen.getByTestId('delivery-address')).toHaveAttribute('maxlength', '200');

    typeAddress('x'.repeat(200));
    expect(confirm()).toBeEnabled();
    typeAddress('x'.repeat(201));
    expect(confirm()).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('At most 200 characters.');
    typeAddress('   ');
    expect(confirm()).toBeDisabled();
  });

  it('Map_starts_on_berlin_when_the_warehouse_cannot_be_read', async () => {
    fakeApi().on(WAREHOUSE, problem(503, { title: 'The service is not available. Try again in a moment.' }));
    renderForm();

    await screen.findByTestId('delivery-map');
    expect(leaflet.maps).toHaveLength(1);
    expect(leaflet.maps[0]?.['view']).toEqual([[52.52, 13.405], 12]);
  });

  it('Delivery_map_id_is_set_only_once_the_map_exists', async () => {
    const answer = fakeApi().hold(WAREHOUSE);
    renderForm();
    await answer.request;

    // tests/e2e clicks delivery-map as soon as it finds it: before the map exists the click would drop no pin.
    expect(screen.getByRole('status', { name: 'Loading the map' })).toBeInTheDocument();
    expect(screen.queryByTestId('delivery-map')).toBeNull();
    expect(leaflet.maps).toHaveLength(0);

    answer.respond(json(warehouse));
    const element = await screen.findByTestId('delivery-map');
    expect(leaflet.maps[0]?.['element']).toBe(element);
    expect(screen.queryByRole('status', { name: 'Loading the map' })).toBeNull();
  });

  it('Pin_the_maps_centre_drops_the_pin_without_a_mouse', async () => {
    const answer = fakeApi().hold(WAREHOUSE);
    const { user, onConfirm } = renderForm();
    await answer.request;
    // No map yet: nothing to pin.
    expect(screen.getByRole('button', { name: "Pin the map's centre" })).toBeDisabled();
    answer.respond(json(warehouse));
    await screen.findByTestId('delivery-map');

    await user.type(screen.getByTestId('delivery-address'), 'Alexanderplatz 1, 10178 Berlin');
    // The arrow keys move a focused Leaflet map; here the buyer moved it east, past the date line.
    leaflet.maps[0]!['view'] = [[52.5, 193], 12];
    await focusAndPress(user, "Pin the map's centre");

    expect(pin()).toHaveTextContent('52.50000, -167.00000');
    expect(leaflet.markers).toHaveLength(1);
    expect(leaflet.markers[0]?.options.icon.options.className).toContain('map-pin-destination');
    await user.click(confirm());
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({
      address: 'Alexanderplatz 1, 10178 Berlin',
      latitude: 52.5,
      longitude: -167,
    });

    // Pinned again after a move, the one marker moves.
    leaflet.maps[0]!['view'] = [[52.5, 13.5], 12];
    await focusAndPress(user, "Pin the map's centre");
    expect(leaflet.markers).toHaveLength(1);
    expect(leaflet.markers[0]?.setLatLng).toHaveBeenCalledWith([52.5, 13.5]);
    expect(pin()).toHaveTextContent('52.50000, 13.50000');
  });

  it('Confirm_stays_disabled_while_busy', async () => {
    fakeApi().on(WAREHOUSE, json(warehouse));
    const { onConfirm } = renderForm({ busy: true });
    await screen.findByTestId('delivery-map');
    typeAddress('Alexanderplatz 1, 10178 Berlin');
    clickMap(52.5219, 13.4132);

    expect(confirm()).toBeDisabled();
    fireEvent.click(confirm());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('Submitting_the_form_does_nothing', async () => {
    fakeApi().on(WAREHOUSE, json(warehouse));
    const { onConfirm } = renderForm();
    await screen.findByTestId('delivery-map');
    typeAddress('Alexanderplatz 1, 10178 Berlin');
    clickMap(52.5219, 13.4132);

    // Enter in the address submits the form; the form ignores it, so only the button confirms.
    expect(fireEvent.submit(screen.getByTestId('delivery-form'))).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('The_map_is_removed_with_the_form', async () => {
    fakeApi().on(WAREHOUSE, json(warehouse));
    const { unmount } = renderForm();
    await screen.findByTestId('delivery-map');

    unmount();
    expect(leaflet.maps[0]?.['remove']).toHaveBeenCalledOnce();
  });
});
