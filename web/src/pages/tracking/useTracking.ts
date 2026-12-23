import { useEffect, useReducer } from 'react';
import type { Position, PositionMessage, ShipmentDetails, ShipmentStatus } from '../../api/models';
import { track, type TrackingHandlers } from './tracking-client';

/** What the page shows of a shipment while the hub keeps it current. */
interface LiveState {
  /** The path, oldest first, with each seq once. */
  path: Position[];
  /** The connection is down and the client is getting it back. */
  reconnecting: boolean;
  /** A final answer: the hub's `not-found`, or a 401 when the client asked about the session. Tracking has stopped. */
  ended: 'not-found' | 'signed-out' | null;
}

type LiveEvent =
  | { type: 'snapshot'; path: readonly Position[] }
  | { type: 'position'; message: PositionMessage }
  | { type: 'connection'; state: 'connected' | 'reconnecting' }
  | { type: 'not-found' }
  | { type: 'signed-out' };

/** A snapshot: every position of `incoming` that is not shown yet, by seq. A position already shown keeps its place. */
function merge(path: readonly Position[], incoming: readonly Position[]): Position[] {
  const bySeq = new Map(path.map((p) => [p.seq, p]));
  for (const position of incoming) {
    bySeq.set(position.seq, bySeq.get(position.seq) ?? position);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function reduce(state: LiveState, event: LiveEvent): LiveState {
  switch (event.type) {
    case 'snapshot':
      return { ...state, path: merge(state.path, event.path) };
    case 'position': {
      // A pushed position counts only when it is newer than everything shown. A repeat or a late one changes nothing,
      // and returning the same state tells React there is nothing to render.
      const highest = state.path.at(-1)?.seq ?? -1;
      if (event.message.seq <= highest) {
        return state;
      }
      const { shipmentId: _shipmentId, ...position } = event.message;
      return { ...state, path: [...state.path, position] };
    }
    case 'connection':
      return { ...state, reconnecting: event.state === 'reconnecting' };
    case 'not-found':
      return { ...state, ended: 'not-found' };
    case 'signed-out':
      return { ...state, reconnecting: false, ended: 'signed-out' };
  }
}

const start = (shipment: ShipmentDetails): LiveState => ({
  path: merge([], shipment.path),
  reconnecting: false,
  ended: null,
});

/**
 * Keeps a loaded shipment live: its path grows as the courier moves, over the tracking hub. The page renders this hook
 * only once the shipment has loaded, and with `key={id}`, so the state starts from the loaded path.
 *
 * One effect owns the connection. It does not start for a shipment that is already delivered, and reaching
 * `Delivered` runs its cleanup, which stops the client. The cleanup's `abort()` stops the client wherever it is (before
 * its first snapshot or after it), and every handler checks the same signal, so a message that was already on its way
 * when the page was left changes nothing.
 */
export function useTracking(shipment: ShipmentDetails) {
  const [live, dispatch] = useReducer(reduce, shipment, start);
  const latest = live.path.at(-1);
  /** The status of the highest seq; before the first position, the shipment's own. */
  const status: ShipmentStatus = latest?.status ?? shipment.status;
  const delivered = status === 'Delivered';
  const { id } = shipment;

  useEffect(() => {
    if (delivered) {
      return;
    }
    const abort = new AbortController();
    const handle = (event: LiveEvent) => {
      if (!abort.signal.aborted) {
        dispatch(event);
      }
    };
    const handlers: TrackingHandlers = {
      snapshot: (details) => handle({ type: 'snapshot', path: details.path }),
      position: (message) => handle({ type: 'position', message }),
      connection: (state) => handle({ type: 'connection', state }),
      notFound: () => handle({ type: 'not-found' }),
      signedOut: () => handle({ type: 'signed-out' }),
    };
    // In development React runs a new effect, its cleanup, then the effect again, in one go. Connecting a microtask
    // later lets that first cleanup's abort come first, and `track` opens nothing for an aborted signal: one connection
    // opens, as in production, and SignalR never logs its error for a connection stopped while it starts.
    queueMicrotask(() => void track(id, handlers, abort.signal));
    return () => abort.abort();
  }, [id, delivered]);

  return { path: live.path, latest, status, reconnecting: live.reconnecting, ended: live.ended };
}
