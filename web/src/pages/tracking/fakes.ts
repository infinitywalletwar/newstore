import { vi } from 'vitest';
import type { Position, PositionMessage, ShipmentDetails, ShipmentStatus } from '../../api/models';

/**
 * The real SignalR client needs a server and a WebSocket, which jsdom has not. This fake records how the client builds
 * each connection and lets a test fire the connection's events: `hub.at(0).emit('position', message(5))`.
 *
 * In a test file (the factory is hoisted above the imports, so it imports this file itself):
 *
 *   vi.mock('@microsoft/signalr', async () => (await import('./fakes')).fakeSignalRModule());
 *   import { hub } from './fakes';
 *
 * Call `hub.reset()` before each test.
 */

/** The automatic reconnect policy the client passed to `withAutomaticReconnect`. */
interface RetryPolicy {
  nextRetryDelayInMilliseconds(context: { previousRetryCount: number }): number | null;
}

type Handler = (...args: never[]) => unknown;

class FakeBuilder {
  url = '';
  options: unknown;
  reconnect: RetryPolicy | undefined;
  logLevel: number | undefined;

  withUrl(url: string, options: unknown) {
    this.url = url;
    this.options = options;
    return this;
  }

  withAutomaticReconnect(reconnect: RetryPolicy) {
    this.reconnect = reconnect;
    return this;
  }

  configureLogging(logLevel: number) {
    this.logLevel = logLevel;
    return this;
  }

  build() {
    const connection = new FakeConnection(this);
    hub.connections.push(connection);
    return connection;
  }
}

export class FakeConnection {
  readonly handlers = new Map<string, Handler>();
  readonly builder: FakeBuilder;

  constructor(builder: FakeBuilder) {
    this.builder = builder;
  }

  start = vi.fn(async () => {
    if (hub.startFails > 0) {
      hub.startFails--;
      throw new Error('connection refused');
    }
  });

  stop = vi.fn(async () => {});

  invoke = vi.fn(async (_method: string, ..._args: unknown[]): Promise<unknown> => {
    if (hub.invokeError) {
      throw hub.invokeError;
    }
    return hub.snapshot;
  });

  on(name: string, handler: Handler) {
    this.handlers.set(name, handler);
  }
  onreconnecting(handler: Handler) {
    this.handlers.set('reconnecting', handler);
  }
  onreconnected(handler: Handler) {
    this.handlers.set('reconnected', handler);
  }
  onclose(handler: Handler) {
    this.handlers.set('close', handler);
  }

  /** Fires an event the client registered for, as the real connection would: `position`, `reconnecting`, `reconnected`, `close`. */
  emit(name: string, ...args: unknown[]): unknown {
    const handler = this.handlers.get(name) as ((...args: unknown[]) => unknown) | undefined;
    if (!handler) {
      throw new Error(`The client registered no handler for '${name}'.`);
    }
    return handler(...args);
  }

  /** The delay the client's reconnect policy gives after `previousRetryCount` failed attempts. */
  retryDelay(previousRetryCount: number): number | null {
    return this.builder.reconnect?.nextRetryDelayInMilliseconds({ previousRetryCount }) ?? null;
  }
}

export const hub = {
  /** Every connection the client built, oldest first. */
  connections: [] as FakeConnection[],
  /** What `invoke('Track', ...)` answers. */
  snapshot: undefined as unknown,
  /** How many of the next `start()` calls fail. */
  startFails: 0,
  /** When set, `invoke` throws it. */
  invokeError: undefined as Error | undefined,

  /** The connection built `index`-th, or a clear failure when there is none. */
  at(index: number): FakeConnection {
    const connection = this.connections[index];
    if (!connection) {
      throw new Error(`No connection ${index}: the client built ${this.connections.length}.`);
    }
    return connection;
  },

  reset() {
    this.connections.length = 0;
    this.snapshot = details();
    this.startFails = 0;
    this.invokeError = undefined;
  },
};

/**
 * What `import { ... } from '@microsoft/signalr'` gives the code under test. `WebSockets` is 1 and the log levels are
 * 2 and 3, as in the real enums.
 */
export function fakeSignalRModule() {
  return {
    HubConnectionBuilder: FakeBuilder,
    HttpTransportType: { WebSockets: 1 },
    LogLevel: { Information: 2, Warning: 3 },
  };
}

// The shipments the tracking tests share.

export const position = (seq: number, status: ShipmentStatus = 'InTransit'): Position => ({
  seq,
  status,
  latitude: 52.4 + seq / 1000,
  longitude: 13.3 + seq / 1000,
  recordedAt: '2026-01-01T00:00:00Z',
});

export const message = (seq: number, status: ShipmentStatus = 'InTransit'): PositionMessage => ({
  shipmentId: 's1',
  ...position(seq, status),
});

export const details = (path: Position[] = [], status: ShipmentStatus = 'InTransit'): ShipmentDetails => ({
  id: 's1',
  orderId: 'o1',
  copyNumber: 3,
  videoId: 'v1',
  status,
  address: 'Alexanderplatz 1, Berlin',
  destination: { latitude: 52.5219, longitude: 13.4132 },
  warehouse: { name: 'newstore warehouse', latitude: 52.4836, longitude: 13.3897 },
  lastPosition: path.at(-1) ?? null,
  path,
  createdAt: '2026-01-01T00:00:00Z',
  pickedUpAt: null,
  deliveredAt: null,
});

/** The gateway's 401 problem. */
export const unauthorized = { type: 'urn:newstore:problem:unauthorized', title: 'Sign in to use this.' };

/** The gateway's 401 for a session that ended by itself (`Problems.SessionExpired` in src/Gateway/Auth/Problems.cs). */
export const sessionExpired = {
  type: 'urn:newstore:problem:session-expired',
  title: 'Your session ended. Sign in again.',
};
