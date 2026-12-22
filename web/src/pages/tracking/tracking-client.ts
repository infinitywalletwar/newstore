import { HttpTransportType, type HubConnection, HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import { api } from '../../api/endpoints';
import { isStatus } from '../../api/http';
import type { PositionMessage, ShipmentDetails } from '../../api/models';

// The only file that imports the SignalR client. The tracking page is a lazy route, so the client stays out of the
// first load (build/bundle-budget.ts fails the build if it gets in). No React here: the page calls `track()`.

export interface TrackingHandlers {
  snapshot(details: ShipmentDetails): void;
  position(message: PositionMessage): void;
  connection(state: 'connected' | 'reconnecting'): void;
  /** The hub answered `not-found`: the shipment is missing or not the buyer's. Final, so the client stops. */
  notFound?(): void;
  /** The session is gone: a connect failed and the gateway answered 401 when asked over HTTP. Final, so the client stops. */
  signedOut?(): void;
}

export interface TrackingSubscription {
  stop(): Promise<void>;
}

/** The pause before a new connection when the old one closed for good, or when the first connect failed. */
export const REOPEN_DELAY_MS = 2000;

const RETRY_DELAYS_MS = [0, 1000, 2000, 5000];

/** The automatic reconnect policy: 0, 1, 2, then every 5 seconds. It never returns null, so it never gives up. */
export function nextRetryDelay(previousRetryCount: number): number {
  return RETRY_DELAYS_MS[previousRetryCount] ?? 5000;
}

/**
 * Connects, calls Track, and calls it again after every reconnect. Resolves after the first snapshot, or when the
 * session ended before one. `signal` ends it from outside: a page that is left before the first snapshot has no
 * subscription to stop yet, and without this the retries would never end.
 */
export async function track(
  shipmentId: string,
  handlers: TrackingHandlers,
  signal?: AbortSignal,
): Promise<TrackingSubscription> {
  const session = new TrackingSession(shipmentId, handlers, () => sessionEnded(shipmentId));
  if (signal?.aborted) {
    await session.stop();
    return session;
  }
  signal?.addEventListener('abort', () => void session.stop(), { once: true });
  await session.begin();
  return session;
}

/**
 * Whether the gateway answers 401: the same read the page makes, through `api`, so the session store hears the 401
 * and signs the user out as it does for any API call. Any other answer, or none, is not proof that the session is gone.
 */
async function sessionEnded(shipmentId: string): Promise<boolean> {
  try {
    await api.shipments.get(shipmentId);
    return false;
  } catch (error) {
    return isStatus(error, 401);
  }
}

/**
 * One tracked shipment. The hub forgets a connection's groups when the connection goes, so every way back to a working
 * connection ends in the same place: start, then `Track`. A failure anywhere on that path drops the connection and
 * tries again, until `stop()` or a final answer: `not-found` from the hub, or a 401 when the session is checked.
 */
class TrackingSession implements TrackingSubscription {
  private readonly shipmentId: string;
  private readonly handlers: TrackingHandlers;
  private readonly sessionEnded: () => Promise<boolean>;
  private stopped = false;
  private connection?: HubConnection;
  private timer?: ReturnType<typeof setTimeout>;
  private firstSnapshot?: () => void;
  private checkingSession = false;

  // Fields written out, not constructor parameter properties: `erasableSyntaxOnly` (tsconfig.app.json) forbids those.
  constructor(shipmentId: string, handlers: TrackingHandlers, sessionEnded: () => Promise<boolean>) {
    this.shipmentId = shipmentId;
    this.handlers = handlers;
    this.sessionEnded = sessionEnded;
  }

  begin(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.firstSnapshot = resolve;
      void this.open();
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    // A stop before the first snapshot still lets `track()` resolve.
    this.firstSnapshot?.();
    this.firstSnapshot = undefined;
    const connection = this.connection;
    this.connection = undefined;
    await connection?.stop();
  }

  private async open(): Promise<void> {
    if (this.stopped) {
      return;
    }
    // The browser sends the session cookie with the upgrade by itself. A WebSocket can't carry a header anyway.
    const connection = new HubConnectionBuilder()
      .withUrl('/api/hubs/tracking', { transport: HttpTransportType.WebSockets, skipNegotiation: true })
      // Warnings and errors only. Without this the client logs at Information (`createLogger` in its Utils.js): a line
      // in the buyer's console for every connect and disconnect.
      .configureLogging(LogLevel.Warning)
      .withAutomaticReconnect({
        nextRetryDelayInMilliseconds: (context) => {
          // Called once when the connection drops (count 0), then after each failed attempt, which may have been a 401.
          if (context.previousRetryCount > 0) {
            void this.checkSession();
          }
          return nextRetryDelay(context.previousRetryCount);
        },
      })
      .build();
    this.connection = connection;

    connection.on('position', (message: PositionMessage) => this.handlers.position(message));
    connection.onreconnecting(() => this.handlers.connection('reconnecting'));
    connection.onreconnected(async () => {
      try {
        await this.subscribe(connection);
      } catch (error) {
        this.fail(connection, error);
      }
    });
    // Closed for good: the server closed it (the token expired) or the automatic reconnect was stopped.
    connection.onclose(() => this.drop(connection));

    try {
      await connection.start();
    } catch {
      this.drop(connection);
      void this.checkSession();
      return;
    }
    try {
      await this.subscribe(connection);
    } catch (error) {
      this.fail(connection, error);
    }
  }

  /**
   * A browser hides why a WebSocket upgrade failed, so the gateway's 401 for an ended session looks like a 502 from a
   * stopped instance. After a failed start the session asks over HTTP, where the status shows, and a 401 ends it for
   * good. The retry already scheduled goes ahead meanwhile, so an answer that is slow or lost only costs a request.
   */
  private async checkSession(): Promise<void> {
    if (this.checkingSession || this.stopped) {
      return;
    }
    this.checkingSession = true;
    try {
      if ((await this.sessionEnded()) && !this.stopped) {
        await this.stop();
        this.handlers.signedOut?.();
      }
    } finally {
      this.checkingSession = false;
    }
  }

  private async subscribe(connection: HubConnection): Promise<void> {
    const snapshot = await connection.invoke<ShipmentDetails>('Track', this.shipmentId);
    if (this.connection !== connection) {
      return;
    }
    this.handlers.snapshot(snapshot);
    this.handlers.connection('connected');
    this.firstSnapshot?.();
    this.firstSnapshot = undefined;
  }

  /** `not-found` is final (the hub's `HubException("not-found")`); anything else is a fault that may pass. */
  private fail(connection: HubConnection, error: unknown): void {
    if (error instanceof Error && error.message.includes('not-found') && this.connection === connection) {
      void this.stop().then(() => this.handlers.notFound?.());
    } else {
      this.drop(connection);
    }
  }

  /** Forgets `connection` and opens a new one after a pause. Called from every failure path, so the first caller wins. */
  private drop(connection: HubConnection): void {
    if (this.stopped || this.connection !== connection) {
      return;
    }
    this.connection = undefined;
    this.handlers.connection('reconnecting');
    void connection.stop().catch(() => {});
    this.timer = setTimeout(() => void this.open(), REOPEN_DELAY_MS);
  }
}
