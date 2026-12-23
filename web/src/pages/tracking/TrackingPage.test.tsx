import { act, fireEvent, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { replaceBrowserLocation } from '../../api/browser-location';
import type { ShipmentDetails } from '../../api/models';
import { session } from '../../auth/session';
import { fakeApi, json, problem } from '../../test/fake-api';
import { leaflet } from '../../test/fake-leaflet';
import { renderPage } from '../../test/render';
import { details, hub, message, position, sessionExpired, unauthorized } from './fakes';
import { TrackingPage } from './TrackingPage';

vi.mock('@microsoft/signalr', async () => (await import('./fakes')).fakeSignalRModule());
vi.mock('leaflet', async () => (await import('../../test/fake-leaflet')).fakeLeafletModule());

const SHIPMENT = 'GET /api/shipments/s1';
const ROUTE = { path: '/shipments/:id', route: '/shipments/s1' };

/** Moves the fake clock and lets React render what happened meanwhile. */
const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const byTestId = (id: string) => screen.queryByTestId(id);
const stepStates = () => screen.getAllByTestId('tracking-step').map((s) => s.dataset['state']);
const latLng = (seq: number) => [position(seq).latitude, position(seq).longitude];

const renderTracking = () => renderPage(<TrackingPage />, ROUTE);

/** Opens the page, answers `GET /api/shipments/s1` and lets the connection start and answer `Track`. */
async function openPage(shipment: ShipmentDetails, snapshot: ShipmentDetails = shipment) {
  hub.snapshot = snapshot;
  const api = fakeApi();
  api.on(SHIPMENT, json(shipment));
  const view = renderTracking();
  await tick();
  // The newest connection: a test that opens a second page gets the second page's.
  const connection = hub.connections.at(-1);
  if (!connection) {
    throw new Error('The page did not connect.');
  }
  return { ...view, api, connection };
}

describe('tracking page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hub.reset();
  });

  it('Tracking_page_loads_the_shipment_then_tracks_it', async () => {
    hub.snapshot = details([position(2)]);
    const api = fakeApi();
    const load = api.hold(SHIPMENT);
    renderTracking();
    await tick();
    expect(hub.connections).toHaveLength(0); // nothing connects before the REST answer

    load.respond(json(details([position(2)])));
    await tick();

    expect(hub.at(0).invoke).toHaveBeenCalledWith('Track', 's1');
    expect(screen.getByTestId('tracking-address')).toHaveTextContent('Alexanderplatz 1, Berlin');
    expect(leaflet.maps).toHaveLength(1);
    expect(leaflet.markers.map((m) => m.latLng)).toEqual([
      [52.4836, 13.3897],
      [52.5219, 13.4132],
    ]);
    // Neither pin is a stop for the Tab key: they have no action, and the legend under the map names them.
    expect(leaflet.markers.map((m) => m.options.keyboard)).toEqual([false, false]);
    expect(leaflet.lines[0]?.points).toEqual([latLng(2)]);
    expect(leaflet.circles[0]?.latLng).toEqual(latLng(2));
  });

  it('Tracking_page_ignores_positions_it_has_already_shown', async () => {
    const { connection } = await openPage(details());

    act(() => {
      for (const seq of [5, 4, 5]) {
        connection.emit('position', message(seq));
      }
    });

    expect(leaflet.lines[0]?.points).toEqual([latLng(5)]);
    expect(screen.getByTestId('courier-position').dataset['seq']).toBe('5');
  });

  it('Tracking_page_tracks_again_after_a_reconnect_and_merges_the_snapshot', async () => {
    const { connection } = await openPage(details());
    act(() => {
      connection.emit('position', message(3));
      connection.emit('position', message(4));
    });

    act(() => {
      connection.emit('reconnecting');
    });
    expect(screen.getByTestId('tracking-connection')).toHaveTextContent('Reconnecting…');

    // The gap: positions 5 and 6 were sent while the page was away. The snapshot has them.
    connection.invoke.mockResolvedValueOnce(details([1, 2, 3, 4, 5, 6].map((seq) => position(seq))));
    await act(async () => {
      await connection.emit('reconnected');
    });

    expect(connection.invoke.mock.calls.filter(([method]) => method === 'Track')).toHaveLength(2);
    expect(byTestId('tracking-connection')).toBeNull();
    expect(leaflet.lines[0]?.points).toHaveLength(6);
    expect(screen.getByTestId('courier-position').dataset['seq']).toBe('6');

    // A late position from before the gap changes nothing.
    act(() => {
      connection.emit('position', message(5));
    });
    expect(leaflet.lines[0]?.points).toHaveLength(6);
    expect(screen.getByTestId('courier-position').dataset['seq']).toBe('6');
  });

  it('Tracking_page_shows_the_four_steps', async () => {
    await openPage(details([position(20, 'InTransit')]));

    expect(screen.getAllByTestId('tracking-step').map((s) => [s.dataset['step'], s.dataset['state']])).toEqual([
      ['Preparing', 'done'],
      ['PickedUp', 'done'],
      ['InTransit', 'current'],
      ['Delivered', 'todo'],
    ]);
    expect(screen.getByTestId('tracking-status').dataset['status']).toBe('InTransit');
    expect(screen.getByTestId('tracking-status')).toHaveTextContent('In transit');
  });

  it('Tracking_page_stops_at_delivered_and_on_destroy', async () => {
    const first = await openPage(details());
    expect(first.connection.stop).not.toHaveBeenCalled();

    act(() => {
      first.connection.emit('position', message(9, 'Delivered'));
    });
    await tick();
    expect(first.connection.stop).toHaveBeenCalledTimes(1);
    expect(stepStates()).toEqual(['done', 'done', 'done', 'done']);
    first.unmount();

    const second = await openPage(details());
    second.unmount();
    await tick();
    expect(second.connection.stop).toHaveBeenCalledTimes(1);
  });

  it('Tracking_page_left_before_the_first_snapshot_stops_retrying', async () => {
    hub.startFails = 1000;
    const api = fakeApi();
    api.on(SHIPMENT, json(details()));
    const view = renderTracking();
    await tick();
    expect(hub.connections).toHaveLength(1);

    view.unmount();
    await tick(60_000);

    expect(hub.connections).toHaveLength(1);
  });

  it('Tracking_page_left_before_the_shipment_loads_never_connects', async () => {
    const api = fakeApi();
    api.hold(SHIPMENT);
    const view = renderTracking();
    await tick();
    expect(api.calls(SHIPMENT)).toHaveLength(1);

    view.unmount();
    await tick(60_000);

    // The read's signal was aborted: the browser cancels the request.
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(hub.connections).toHaveLength(0);
  });

  it('Tracking_page_treats_a_not_found_from_the_hub_as_final', async () => {
    hub.invokeError = new Error("An unexpected error occurred invoking 'Track' on the server. HubException: not-found");
    const api = fakeApi();
    api.on(SHIPMENT, json(details()));
    renderTracking();
    await tick(60_000);

    expect(byTestId('tracking-not-found')).not.toBeNull();
    expect(byTestId('tracking-address')).toBeNull();
    expect(hub.connections).toHaveLength(1);
  });

  it('Tracking_page_offers_sign_in_when_the_session_is_gone', async () => {
    hub.startFails = 1000;
    const api = fakeApi();
    api.on('GET /auth/user', json({ isAuthenticated: true, sub: 'u1', name: 'Ann', logoutUrl: '/auth/logout?sid=x' }));
    await session.load();
    const location = replaceBrowserLocation({
      origin: 'http://localhost',
      pathname: '/shipments/s1',
      search: '',
      href: '',
    });
    // The page's read works; the client's check after the failed connect is the gateway's 401.
    const answers = [json(details()), problem(401, unauthorized)];
    api.on(SHIPMENT, () => answers.shift() ?? problem(401, unauthorized));
    renderTracking();
    await tick();
    await tick(60_000);

    expect(session.getState().user.isAuthenticated).toBe(false); // the session store heard the 401
    expect(byTestId('tracking-connection')).toBeNull();
    expect(hub.connections).toHaveLength(1);
    fireEvent.click(screen.getByTestId('tracking-sign-in'));
    expect(location.href).toBe('/auth/login?returnUrl=%2Fshipments%2Fs1');
  });

  it('Tracking_page_shows_not_found_for_a_404', async () => {
    const api = fakeApi();
    api.on(SHIPMENT, problem(404, { title: 'Not found.' }));
    renderTracking();
    await tick(60_000);

    expect(byTestId('tracking-not-found')).not.toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'No such shipment.' })).toBeInTheDocument();
    expect(hub.connections).toHaveLength(0);
    expect(api.calls(SHIPMENT)).toHaveLength(1); // final: no retry
  });

  it('Tracking_page_retries_the_load_with_the_hub_backoff_until_it_answers', async () => {
    const api = fakeApi();
    const [first, second, third, fourth] = [1, 2, 3, 4].map(() => api.hold(SHIPMENT));
    renderTracking();
    await tick();

    // A stopped Delivery instance the gateway hasn't marked unhealthy yet: YARP answers 502 (ADR 0023).
    first?.respond(problem(502));
    await tick();
    expect(byTestId('tracking-load-error')).not.toBeNull();
    // While it loads and retries, the page already has its heading and the way back.
    expect(screen.getByRole('heading', { level: 1, name: 'Tracking your DVD' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My copies' })).toHaveAttribute('href', '/me/copies');
    expect(api.calls(SHIPMENT)).toHaveLength(2); // the first retry: at once
    second?.respond(problem(502));
    await tick(999);
    expect(api.calls(SHIPMENT)).toHaveLength(2);
    await tick(1);
    expect(api.calls(SHIPMENT)).toHaveLength(3); // after 1 s
    third?.respond(problem(500));
    await tick(1999);
    expect(api.calls(SHIPMENT)).toHaveLength(3);
    await tick(1);
    expect(api.calls(SHIPMENT)).toHaveLength(4); // after 2 s
    fourth?.respond(json(details()));
    await tick();

    expect(byTestId('tracking-load-error')).toBeNull();
    expect(byTestId('tracking-address')).not.toBeNull();
    expect(hub.connections).toHaveLength(1);
    expect(hub.at(0).invoke).toHaveBeenCalledWith('Track', 's1');
  });

  it('Tracking_page_left_during_the_load_retry_never_connects', async () => {
    const api = fakeApi();
    api.on(SHIPMENT, problem(502));
    const view = renderTracking();
    await tick();
    expect(api.calls(SHIPMENT)).toHaveLength(2); // the first answer and the first retry, at once

    view.unmount();
    await tick(60_000);

    expect(api.calls(SHIPMENT)).toHaveLength(2);
    expect(hub.connections).toHaveLength(0);
  });

  it('Tracking_page_offers_sign_in_when_the_load_is_401', async () => {
    const api = fakeApi();
    api.on(SHIPMENT, problem(401, unauthorized));
    renderTracking();
    await tick(60_000);

    expect(byTestId('tracking-sign-in')).not.toBeNull();
    expect(api.calls(SHIPMENT)).toHaveLength(1); // final: retrying can't sign anyone in
    expect(hub.connections).toHaveLength(0);
  });

  it('Tracking_page_leaves_the_session_notice_to_the_shell_when_the_load_says_the_session_ended', async () => {
    const api = fakeApi();
    api.on(SHIPMENT, problem(401, sessionExpired));
    renderTracking();
    await tick(60_000);

    // The shell shows this notice with its own Sign in (src/app/AppShell.tsx); the page repeats neither.
    expect(session.getState().notice).toBe('Your session ended. Sign in again.');
    expect(byTestId('tracking-signed-out')).toHaveTextContent('Sign in to follow this delivery.');
    expect(byTestId('tracking-sign-in')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Tracking your DVD' })).toBeInTheDocument();
  });

  it('Tracking_page_leaves_the_session_notice_to_the_shell_when_the_session_ends_while_tracking', async () => {
    hub.startFails = 1000;
    const api = fakeApi();
    // The page's read works; the client's check after the failed connect is the gateway's 401 for an ended session.
    const answers = [json(details()), problem(401, sessionExpired)];
    api.on(SHIPMENT, () => answers.shift() ?? problem(401, sessionExpired));
    renderTracking();
    await tick();
    await tick(60_000);

    expect(session.getState().notice).toBe('Your session ended. Sign in again.');
    expect(byTestId('tracking-signed-out')).toBeNull();
    expect(byTestId('tracking-connection')).toBeNull();
    // What was loaded stays on the page.
    expect(byTestId('tracking-address')).not.toBeNull();
  });

  it('Tracking_page_drops_the_retry_notice_when_a_retry_ends_in_401', async () => {
    const api = fakeApi();
    const [first, second] = [1, 2].map(() => api.hold(SHIPMENT));
    renderTracking();
    await tick();
    first?.respond(problem(502));
    await tick();
    expect(byTestId('tracking-load-error')).not.toBeNull();

    second?.respond(problem(401, unauthorized));
    await tick();

    expect(byTestId('tracking-sign-in')).not.toBeNull();
    expect(byTestId('tracking-load-error')).toBeNull();
    expect(byTestId('tracking-not-found')).toBeNull();
  });

  it('Tracking_page_in_strict_mode_keeps_one_live_connection_and_one_map', async () => {
    const api = fakeApi();
    api.on(SHIPMENT, json(details()));
    renderPage(
      <StrictMode>
        <TrackingPage />
      </StrictMode>,
      ROUTE,
    );
    await tick();

    // In development React runs each new effect, its cleanup, then the effect again. The first run's connect was
    // cancelled before it began, and its map was removed.
    expect(hub.connections).toHaveLength(1);
    expect(hub.at(0).stop).not.toHaveBeenCalled();
    expect(leaflet.maps.filter((m) => m['remove'].mock.calls.length === 0)).toHaveLength(1);
  });
});
