import { HttpTransportType, LogLevel } from '@microsoft/signalr';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApi, json, problem } from '../../test/fake-api';
import { details, hub, unauthorized } from './fakes';
import { REOPEN_DELAY_MS, track } from './tracking-client';

vi.mock('@microsoft/signalr', async () => (await import('./fakes')).fakeSignalRModule());

const SHIPMENT = 'GET /api/shipments/s1';
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const handlers = () => ({ snapshot: vi.fn(), position: vi.fn(), connection: vi.fn() });

describe('tracking client', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hub.reset();
  });

  it('Tracking_client_connects_with_websockets_only_and_skips_negotiation', async () => {
    fakeApi();
    const [subscription] = await Promise.all([track('s1', handlers()), tick()]);

    const { builder } = hub.at(0);
    expect(builder.url).toBe('/api/hubs/tracking');
    expect(builder.options).toEqual({ transport: HttpTransportType.WebSockets, skipNegotiation: true });
    expect(hub.at(0).invoke).toHaveBeenCalledWith('Track', 's1');
    await subscription.stop();
  });

  it('Tracking_client_logs_warnings_and_errors_only', async () => {
    fakeApi();
    const [subscription] = await Promise.all([track('s1', handlers()), tick()]);

    // The client's own default is Information: a line in the console for every connect and disconnect.
    expect(hub.at(0).builder.logLevel).toBe(LogLevel.Warning);
    await subscription.stop();
  });

  it('Tracking_client_keeps_reconnecting_until_stopped', async () => {
    fakeApi();
    const tracked = track('s1', handlers());
    await tick();
    const subscription = await tracked;

    expect([0, 1, 2, 3, 4, 50].map((count) => hub.at(0).retryDelay(count))).toEqual([0, 1000, 2000, 5000, 5000, 5000]);

    // The server closed the connection (the token expired): a new one starts 2 s later, with Track again.
    hub.at(0).emit('close');
    await tick(REOPEN_DELAY_MS - 1);
    expect(hub.connections).toHaveLength(1);
    await tick(1);
    expect(hub.connections).toHaveLength(2);
    expect(hub.at(1).invoke).toHaveBeenCalledWith('Track', 's1');

    // After stop() a close starts nothing.
    await subscription.stop();
    hub.at(1).emit('close');
    await tick(60_000);
    expect(hub.connections).toHaveLength(2);
  });

  it('Tracking_client_retries_when_the_first_connect_fails', async () => {
    hub.startFails = 2;
    const api = fakeApi();
    // After each failed connect the client asks whether the session is still there. It is, so it goes on retrying.
    api.on(SHIPMENT, json(details()));
    const h = handlers();
    const tracked = track('s1', h);
    await tick();
    expect(hub.connections).toHaveLength(1);
    expect(api.calls(SHIPMENT)).toHaveLength(1);

    await tick(REOPEN_DELAY_MS);
    expect(hub.connections).toHaveLength(2);
    expect(api.calls(SHIPMENT)).toHaveLength(2);
    await tick(REOPEN_DELAY_MS);
    expect(hub.connections).toHaveLength(3);

    const subscription = await tracked;
    expect(h.snapshot).toHaveBeenCalledTimes(1);
    expect(api.calls(SHIPMENT)).toHaveLength(2);
    await subscription.stop();
  });

  it('Tracking_client_keeps_retrying_a_fault_that_is_not_not_found', async () => {
    fakeApi();
    hub.invokeError = new Error('Server timeout elapsed');
    const tracked = track('s1', handlers(), undefined);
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
    const api = fakeApi();
    // The browser doesn't tell a script why an upgrade failed, so the client asks over HTTP, where the status shows.
    api.on(SHIPMENT, problem(401, unauthorized));
    const h = { ...handlers(), signedOut: vi.fn() };
    const tracked = track('s1', h);
    await tick();
    await tick(60_000);

    expect(h.signedOut).toHaveBeenCalledTimes(1);
    expect(hub.connections).toHaveLength(1);
    expect(api.calls(SHIPMENT)).toHaveLength(1);
    await tracked; // resolves, though no snapshot came
  });

  it('Tracking_client_asks_about_the_session_when_an_automatic_reconnect_fails', async () => {
    const api = fakeApi();
    api.on(SHIPMENT, problem(401, unauthorized));
    const h = { ...handlers(), signedOut: vi.fn() };
    const tracked = track('s1', h);
    await tick();
    await tracked;
    const connection = hub.at(0);

    // The first call comes when the connection drops: no attempt has failed yet, so there is nothing to ask.
    connection.retryDelay(0);
    await tick();
    expect(api.calls(SHIPMENT)).toHaveLength(0);
    // Every later call follows a failed attempt.
    connection.retryDelay(1);
    await tick();

    expect(api.calls(SHIPMENT)).toHaveLength(1);
    expect(h.signedOut).toHaveBeenCalledTimes(1);
    expect(connection.stop).toHaveBeenCalled();
  });
});
