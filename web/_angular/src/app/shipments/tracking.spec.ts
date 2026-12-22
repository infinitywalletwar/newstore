import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BROWSER_LOCATION } from '../api/browser-location';
import { Position, PositionMessage, ShipmentDetails, ShipmentStatus } from '../api/models';
import { AuthService } from '../auth/auth.service';
import { sessionInterceptor } from '../auth/session.interceptor';
import { createMap } from '../maps/leaflet-map';
import { TrackingPageComponent } from './tracking-page.component';
import { REOPEN_DELAY_MS, TrackingClient } from './tracking-client';

// The real SignalR client needs a server and a WebSocket. The fake records how it is built and lets a test fire its events.
const hub = vi.hoisted(() => ({
  connections: [] as Array<Record<string, any>>,
  snapshot: undefined as unknown,
  startFails: 0,
  invokeError: undefined as Error | undefined,
}));
vi.mock('@microsoft/signalr', () => {
  class FakeConnection {
    handlers: Record<string, (...args: any[]) => any> = {};
    builder: FakeBuilder | undefined;
    start = vi.fn(async () => {
      if (hub.startFails > 0) {
        hub.startFails--;
        throw new Error('connection refused');
      }
    });
    stop = vi.fn(async () => {});
    invoke = vi.fn(async () => {
      if (hub.invokeError) {
        throw hub.invokeError;
      }
      return hub.snapshot;
    });
    on = (name: string, handler: (...args: any[]) => any) => (this.handlers[name] = handler);
    onreconnecting = (handler: () => void) => (this.handlers['reconnecting'] = handler);
    onreconnected = (handler: () => void) => (this.handlers['reconnected'] = handler);
    onclose = (handler: () => void) => (this.handlers['close'] = handler);
  }
  class FakeBuilder {
    url = '';
    options: unknown;
    reconnect: { nextRetryDelayInMilliseconds(context: { previousRetryCount: number }): number | null } | undefined;
    withUrl(url: string, options: unknown) {
      this.url = url;
      this.options = options;
      return this;
    }
    withAutomaticReconnect(reconnect: FakeBuilder['reconnect']) {
      this.reconnect = reconnect;
      return this;
    }
    build() {
      const connection = new FakeConnection();
      connection.builder = this;
      hub.connections.push(connection);
      return connection;
    }
  }
  return { HubConnectionBuilder: FakeBuilder, HttpTransportType: { WebSockets: 1 } };
});

// Leaflet draws into a real DOM. The fake records what the page asks it to draw.
const leaflet = vi.hoisted(() => ({
  maps: [] as Array<Record<string, any>>,
  tiles: [] as Array<{ url: string; options: { attribution: string } }>,
  lines: [] as Array<{ points: number[][]; setLatLngs: (points: number[][]) => void }>,
  markers: [] as Array<{ latLng: number[] }>,
  circles: [] as Array<{ latLng: number[] }>,
}));
vi.mock('leaflet', () => {
  const layer = <T extends object>(self: T) => Object.assign(self, { addTo: vi.fn(() => self), setLatLng: vi.fn() });
  return {
    Icon: { Default: {} },
    map: vi.fn(() => {
      const m: Record<string, any> = { on: vi.fn(), fitBounds: vi.fn(), remove: vi.fn() };
      m['setView'] = vi.fn(() => m);
      leaflet.maps.push(m);
      return m;
    }),
    tileLayer: vi.fn((url: string, options: { attribution: string }) => {
      leaflet.tiles.push({ url, options });
      return layer({});
    }),
    marker: vi.fn((latLng: number[]) => {
      const m = layer({ latLng });
      leaflet.markers.push(m);
      return m;
    }),
    circleMarker: vi.fn((latLng: number[]) => {
      const m = layer({ latLng });
      leaflet.circles.push(m);
      return m;
    }),
    polyline: vi.fn((points: number[][]) => {
      const line: { points: number[][]; setLatLngs: (p: number[][]) => void } = layer({ points, setLatLngs: (p: number[][]) => (line.points = p) });
      leaflet.lines.push(line);
      return line;
    }),
  };
});

const position = (seq: number, status: ShipmentStatus = 'InTransit'): Position => ({
  seq, status, latitude: 52.4 + seq / 1000, longitude: 13.3 + seq / 1000, recordedAt: '2026-01-01T00:00:00Z',
});
const message = (seq: number, status: ShipmentStatus = 'InTransit'): PositionMessage => ({ shipmentId: 's1', ...position(seq, status) });
const details = (path: Position[] = [], status: ShipmentStatus = 'InTransit'): ShipmentDetails => ({
  id: 's1', orderId: 'o1', copyNumber: 3, videoId: 'v1', status, address: 'Alexanderplatz 1, Berlin',
  destination: { latitude: 52.5219, longitude: 13.4132 },
  warehouse: { name: 'newstore warehouse', latitude: 52.4836, longitude: 13.3897 },
  lastPosition: path.at(-1) ?? null, path, createdAt: '2026-01-01T00:00:00Z', pickedUpAt: null, deliveredAt: null,
});

const q = (f: ComponentFixture<unknown>, id: string) => (f.nativeElement as HTMLElement).querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const all = (f: ComponentFixture<unknown>, id: string) => Array.from((f.nativeElement as HTMLElement).querySelectorAll(`[data-testid="${id}"]`)) as HTMLElement[];
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** Where `AuthService.signIn()` sends the browser. */
const browser = { pathname: '/shipments/s1', search: '', href: '' };

/** The app's `sessionInterceptor` is in, so a 401 signs the user out here as it does in the app. */
function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(withInterceptors([sessionInterceptor])), provideHttpClientTesting(),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 's1' }) } } },
      { provide: BROWSER_LOCATION, useValue: browser },
    ],
  });
  return TestBed.inject(HttpTestingController);
}

/** Opens the page, answers `GET /api/shipments/s1` and lets the connection start and answer `Track`. */
async function openPage(shipment: ShipmentDetails, snapshot: ShipmentDetails = shipment) {
  hub.snapshot = snapshot;
  const backend = setup();
  const f = TestBed.createComponent(TrackingPageComponent);
  f.detectChanges();
  backend.expectOne('/api/shipments/s1').flush(shipment);
  f.detectChanges();
  await tick();
  f.detectChanges();
  // The newest connection: a test that opens a second page gets the second page's.
  return { f, backend, connection: hub.connections.at(-1)! };
}

const handlers = () => ({ snapshot: vi.fn(), position: vi.fn(), connection: vi.fn() });
const unauthorized = { type: 'urn:newstore:problem:unauthorized', title: 'Sign in to use this.' };

describe('tracking', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hub.connections.length = 0;
    hub.startFails = 0;
    hub.invokeError = undefined;
    hub.snapshot = details();
    browser.href = '';
    leaflet.maps.length = leaflet.tiles.length = leaflet.lines.length = leaflet.markers.length = leaflet.circles.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('Tracking_client_connects_with_websockets_only_and_skips_negotiation', async () => {
    setup();
    const subscription = await Promise.all([TestBed.inject(TrackingClient).track('s1', handlers()), tick()]).then(([s]) => s);

    const builder = hub.connections[0]['builder'];
    expect(builder.url).toBe('/api/hubs/tracking');
    expect(builder.options).toEqual({ transport: 1, skipNegotiation: true });
    expect(hub.connections[0]['invoke']).toHaveBeenCalledWith('Track', 's1');
    await subscription.stop();
  });

  it('Tracking_client_keeps_reconnecting_until_stopped', async () => {
    setup();
    const tracked = TestBed.inject(TrackingClient).track('s1', handlers());
    await tick();
    const subscription = await tracked;

    const policy = hub.connections[0]['builder'].reconnect.nextRetryDelayInMilliseconds;
    expect([0, 1, 2, 3, 4, 50].map((previousRetryCount) => policy({ previousRetryCount }))).toEqual([0, 1000, 2000, 5000, 5000, 5000]);

    // The server closed the connection (the token expired): a new one starts 2 s later, with Track again.
    hub.connections[0]['handlers']['close']();
    await tick(REOPEN_DELAY_MS - 1);
    expect(hub.connections).toHaveLength(1);
    await tick(1);
    expect(hub.connections).toHaveLength(2);
    expect(hub.connections[1]['invoke']).toHaveBeenCalledWith('Track', 's1');

    // After stop() a close starts nothing.
    await subscription.stop();
    hub.connections[1]['handlers']['close']();
    await tick(60_000);
    expect(hub.connections).toHaveLength(2);
  });

  it('Tracking_client_retries_when_the_first_connect_fails', async () => {
    hub.startFails = 2;
    const backend = setup();
    const h = handlers();
    const tracked = TestBed.inject(TrackingClient).track('s1', h);
    await tick();
    expect(hub.connections).toHaveLength(1);
    // After each failed connect the client asks whether the session is still there. It is, so it goes on retrying.
    backend.expectOne('/api/shipments/s1').flush(details());
    await tick(REOPEN_DELAY_MS);
    expect(hub.connections).toHaveLength(2);
    backend.expectOne('/api/shipments/s1').flush(details());
    await tick(REOPEN_DELAY_MS);
    expect(hub.connections).toHaveLength(3);

    const subscription = await tracked;
    expect(h.snapshot).toHaveBeenCalledTimes(1);
    await subscription.stop();
  });

  it('Tracking_page_loads_the_shipment_then_tracks_it', async () => {
    hub.snapshot = details([position(2)]);
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    await tick();
    expect(hub.connections).toHaveLength(0); // nothing connects before the REST answer

    backend.expectOne('/api/shipments/s1').flush(details([position(2)]));
    f.detectChanges();
    await tick();
    f.detectChanges();

    const connection = hub.connections[0];
    expect(connection['invoke']).toHaveBeenCalledWith('Track', 's1');
    expect(q(f, 'tracking-address')?.textContent).toContain('Alexanderplatz 1, Berlin');
    expect(leaflet.maps).toHaveLength(1);
    expect(leaflet.markers.map((m) => m.latLng)).toEqual([[52.4836, 13.3897], [52.5219, 13.4132]]);
    expect(leaflet.lines[0].points).toEqual([[position(2).latitude, position(2).longitude]]);
    expect(leaflet.circles[0].latLng).toEqual([position(2).latitude, position(2).longitude]);
  });

  it('Tracking_page_ignores_positions_it_has_already_shown', async () => {
    const { f, connection } = await openPage(details());

    for (const seq of [5, 4, 5]) {
      connection['handlers']['position'](message(seq));
    }
    f.detectChanges();

    expect(leaflet.lines[0].points).toEqual([[position(5).latitude, position(5).longitude]]);
    expect(q(f, 'courier-position')?.dataset['seq']).toBe('5');
  });

  it('Tracking_page_tracks_again_after_a_reconnect_and_merges_the_snapshot', async () => {
    const { f, connection } = await openPage(details());
    connection['handlers']['position'](message(3));
    connection['handlers']['position'](message(4));
    f.detectChanges();

    connection['handlers']['reconnecting']();
    f.detectChanges();
    expect(q(f, 'tracking-connection')?.textContent).toContain('Reconnecting…');

    // The gap: positions 5 and 6 were sent while the page was away. The snapshot has them.
    connection['invoke'].mockResolvedValueOnce(details([1, 2, 3, 4, 5, 6].map((seq) => position(seq))));
    await connection['handlers']['reconnected']();
    f.detectChanges();

    expect(connection['invoke'].mock.calls.filter(([method]: string[]) => method === 'Track')).toHaveLength(2);
    expect(q(f, 'tracking-connection')).toBeNull();
    expect(leaflet.lines[0].points).toHaveLength(6);
    expect(q(f, 'courier-position')?.dataset['seq']).toBe('6');

    // A late position from before the gap changes nothing.
    connection['handlers']['position'](message(5));
    f.detectChanges();
    expect(leaflet.lines[0].points).toHaveLength(6);
    expect(q(f, 'courier-position')?.dataset['seq']).toBe('6');
  });

  it('Tracking_page_shows_the_four_steps', async () => {
    const { f } = await openPage(details([position(20, 'InTransit')]));

    expect(all(f, 'tracking-step').map((s) => [s.dataset['step'], s.dataset['state']])).toEqual([
      ['Preparing', 'done'], ['PickedUp', 'done'], ['InTransit', 'current'], ['Delivered', 'todo'],
    ]);
    expect(q(f, 'tracking-status')?.dataset['status']).toBe('InTransit');
    expect(q(f, 'tracking-status')?.textContent).toContain('In transit');
  });

  it('Tracking_page_stops_at_delivered_and_on_destroy', async () => {
    const { f, connection } = await openPage(details());
    expect(connection['stop']).not.toHaveBeenCalled();

    connection['handlers']['position'](message(9, 'Delivered'));
    f.detectChanges();
    expect(connection['stop']).toHaveBeenCalledTimes(1);
    expect(all(f, 'tracking-step').map((s) => s.dataset['state'])).toEqual(['done', 'done', 'done', 'done']);

    TestBed.resetTestingModule();
    const second = await openPage(details());
    second.f.destroy();
    await tick();
    expect(second.connection['stop']).toHaveBeenCalledTimes(1);
  });

  it('Tracking_page_left_before_the_first_snapshot_stops_retrying', async () => {
    hub.startFails = 1000;
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    backend.expectOne('/api/shipments/s1').flush(details());
    f.detectChanges();
    await tick();
    expect(hub.connections).toHaveLength(1);

    f.destroy();
    await tick(60_000);

    expect(hub.connections).toHaveLength(1);
  });

  it('Tracking_page_left_before_the_shipment_loads_never_connects', async () => {
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    const request = backend.expectOne('/api/shipments/s1');

    f.destroy();
    await tick(60_000);

    expect(request.cancelled).toBe(true);
    expect(hub.connections).toHaveLength(0);
  });

  it('Tracking_page_treats_a_not_found_from_the_hub_as_final', async () => {
    hub.invokeError = new Error("An unexpected error occurred invoking 'Track' on the server. HubException: not-found");
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    backend.expectOne('/api/shipments/s1').flush(details());
    f.detectChanges();
    await tick(60_000);
    f.detectChanges();

    expect(q(f, 'tracking-not-found')).not.toBeNull();
    expect(hub.connections).toHaveLength(1);
  });

  it('Tracking_client_keeps_retrying_a_fault_that_is_not_not_found', async () => {
    setup();
    hub.invokeError = new Error('Server timeout elapsed');
    const tracked = TestBed.inject(TrackingClient).track('s1', handlers(), undefined);
    await tick(REOPEN_DELAY_MS * 3);
    expect(hub.connections.length).toBeGreaterThanOrEqual(3);

    const subscription = await Promise.race([tracked, Promise.resolve(undefined)]);
    expect(subscription).toBeUndefined(); // still waiting for a first snapshot
    hub.invokeError = undefined;
    await tick(REOPEN_DELAY_MS);
    await (await tracked).stop();
  });

  it('Tracking_client_treats_a_401_after_a_failed_connect_as_final', async () => {
    hub.startFails = 1000;
    const backend = setup();
    const h = { ...handlers(), signedOut: vi.fn() };
    const tracked = TestBed.inject(TrackingClient).track('s1', h);
    await tick();

    // The browser doesn't tell a script why an upgrade failed, so the client asks over HTTP, where the status shows.
    backend.expectOne('/api/shipments/s1').flush(unauthorized, { status: 401, statusText: 'Unauthorized' });
    await tick(60_000);

    expect(h.signedOut).toHaveBeenCalledTimes(1);
    expect(hub.connections).toHaveLength(1);
    backend.expectNone('/api/shipments/s1');
    await tracked; // resolves, though no snapshot came
  });

  it('Tracking_client_asks_about_the_session_when_an_automatic_reconnect_fails', async () => {
    const backend = setup();
    const h = { ...handlers(), signedOut: vi.fn() };
    const tracked = TestBed.inject(TrackingClient).track('s1', h);
    await tick();
    await tracked;
    const connection = hub.connections[0];
    const policy = connection['builder'].reconnect.nextRetryDelayInMilliseconds;

    // The first call comes when the connection drops: no attempt has failed yet, so there is nothing to ask.
    policy({ previousRetryCount: 0 });
    backend.expectNone('/api/shipments/s1');
    // Every later call follows a failed attempt.
    policy({ previousRetryCount: 1 });
    backend.expectOne('/api/shipments/s1').flush(unauthorized, { status: 401, statusText: 'Unauthorized' });
    await tick();

    expect(h.signedOut).toHaveBeenCalledTimes(1);
    expect(connection['stop']).toHaveBeenCalled();
  });

  it('Tracking_page_offers_sign_in_when_the_session_is_gone', async () => {
    hub.startFails = 1000;
    const backend = setup();
    const auth = TestBed.inject(AuthService);
    auth.user.set({ isAuthenticated: true, sub: 'u1', name: 'Ann', logoutUrl: '/auth/logout?sid=x' });
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    backend.expectOne('/api/shipments/s1').flush(details());
    f.detectChanges();
    await tick();
    backend.expectOne('/api/shipments/s1').flush(unauthorized, { status: 401, statusText: 'Unauthorized' });
    await tick(60_000);
    f.detectChanges();

    expect(auth.isSignedIn()).toBe(false); // sessionInterceptor saw the 401
    expect(q(f, 'tracking-connection')).toBeNull();
    expect(hub.connections).toHaveLength(1);
    q(f, 'tracking-sign-in')!.click();
    expect(browser.href).toBe('/auth/login?returnUrl=%2Fshipments%2Fs1');
  });

  it('Tracking_page_shows_not_found_for_a_404', async () => {
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    backend.expectOne('/api/shipments/s1').flush({ title: 'Not found.' }, { status: 404, statusText: 'Not Found' });
    await tick(60_000);
    f.detectChanges();

    expect(q(f, 'tracking-not-found')).not.toBeNull();
    expect(hub.connections).toHaveLength(0);
    backend.expectNone('/api/shipments/s1'); // final: no retry
  });

  it('Tracking_page_retries_the_load_with_the_hub_backoff_until_it_answers', async () => {
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    const badGateway = { status: 502, statusText: 'Bad Gateway' };

    // A stopped Delivery instance the gateway hasn't marked unhealthy yet: YARP answers 502 (ADR 0023).
    backend.expectOne('/api/shipments/s1').flush(null, badGateway);
    await tick();
    f.detectChanges();
    expect(q(f, 'tracking-load-error')).not.toBeNull();
    backend.expectOne('/api/shipments/s1').flush(null, badGateway); // the first retry: at once
    await tick(999);
    backend.expectNone('/api/shipments/s1');
    await tick(1);
    backend.expectOne('/api/shipments/s1').flush(null, { status: 500, statusText: 'Internal Server Error' }); // after 1 s
    await tick(1999);
    backend.expectNone('/api/shipments/s1');
    await tick(1);
    backend.expectOne('/api/shipments/s1').flush(details()); // after 2 s
    f.detectChanges();
    await tick();
    f.detectChanges();

    expect(q(f, 'tracking-load-error')).toBeNull();
    expect(q(f, 'tracking-address')).not.toBeNull();
    expect(hub.connections).toHaveLength(1);
    expect(hub.connections[0]['invoke']).toHaveBeenCalledWith('Track', 's1');
  });

  it('Tracking_page_left_during_the_load_retry_never_connects', async () => {
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    backend.expectOne('/api/shipments/s1').flush(null, { status: 502, statusText: 'Bad Gateway' });
    await tick();
    backend.expectOne('/api/shipments/s1').flush(null, { status: 502, statusText: 'Bad Gateway' });

    f.destroy();
    await tick(60_000);

    backend.expectNone('/api/shipments/s1');
    expect(hub.connections).toHaveLength(0);
  });

  it('Tracking_page_offers_sign_in_when_the_load_is_401', async () => {
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    backend.expectOne('/api/shipments/s1').flush(unauthorized, { status: 401, statusText: 'Unauthorized' });
    await tick(60_000);
    f.detectChanges();

    expect(q(f, 'tracking-sign-in')).not.toBeNull();
    backend.expectNone('/api/shipments/s1'); // final: retrying can't sign anyone in
    expect(hub.connections).toHaveLength(0);
  });

  it('Tracking_page_drops_the_retry_notice_when_a_retry_ends_in_401', async () => {
    const backend = setup();
    const f = TestBed.createComponent(TrackingPageComponent);
    f.detectChanges();
    backend.expectOne('/api/shipments/s1').flush(null, { status: 502, statusText: 'Bad Gateway' });
    await tick();
    f.detectChanges();
    expect(q(f, 'tracking-load-error')).not.toBeNull();

    backend.expectOne('/api/shipments/s1').flush(unauthorized, { status: 401, statusText: 'Unauthorized' });
    await tick();
    f.detectChanges();

    expect(q(f, 'tracking-sign-in')).not.toBeNull();
    expect(q(f, 'tracking-load-error')).toBeNull();
    expect(q(f, 'tracking-not-found')).toBeNull();
  });

  it('Map_shows_the_openstreetmap_attribution', () => {
    createMap(document.createElement('div'), { latitude: 52.4836, longitude: 13.3897 }, 12);

    expect(leaflet.tiles[0].url).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(leaflet.tiles[0].options.attribution).toContain('OpenStreetMap');
    expect(leaflet.tiles[0].options.attribution).toContain('https://www.openstreetmap.org/copyright');
  });
});
