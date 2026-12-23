import type { Server } from 'node:http';
import type { Http2SecureServer } from 'node:http2';
import { WebSocketServer, type WebSocket } from 'ws';
import type { PositionMessage } from '../src/api/models';
import { flagsOf } from './flags.ts';
import { HUB_TICK_MS, shipments, type World } from './world.ts';

/** SignalR ends every JSON message with this character (the JSON hub protocol's record separator). */
const RECORD_SEPARATOR = '\u001e';

// The message types of SignalR's JSON hub protocol that the tracking page's client uses.
const INVOCATION = 1;
const COMPLETION = 3;
const PING = 6;

interface Frame {
  type?: number;
  protocol?: string;
  invocationId?: string;
  target?: string;
  arguments?: unknown[];
}

/**
 * Delivery's tracking hub at `/api/hubs/tracking`, as far as the app uses it: a WebSocket that speaks SignalR's JSON
 * hub protocol, so the real client (`@microsoft/signalr`, WebSockets only, no negotiation: ADR 0023) connects to the
 * mock unchanged. `Track(shipmentId)` answers with the shipment and subscribes the connection; a `position` message
 * follows for every new point of the courier's path. A signed-out visitor is refused with 401, as the gateway does.
 */
export function attachTrackingHub(httpServer: Server | Http2SecureServer, world: World): void {
  const sockets = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    // Vite's own hot-reload socket shares this server: only the hub's path is ours.
    if (!request.url?.startsWith('/api/hubs/tracking')) {
      return;
    }
    if (flagsOf(request).has('signed-out')) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => serve(ws, world));
  });
}

function serve(ws: WebSocket, world: World): void {
  const send = (frame: object) => ws.send(JSON.stringify(frame) + RECORD_SEPARATOR);
  let timer: ReturnType<typeof setInterval> | undefined;
  ws.on('close', () => clearInterval(timer));

  ws.on('message', (data) => {
    const frames = (data as Buffer).toString('utf8').split(RECORD_SEPARATOR).filter(Boolean);
    for (const frame of frames.map((text) => JSON.parse(text) as Frame)) {
      if (frame.protocol) {
        // The handshake: the client names the protocol, the server agrees with an empty object.
        send({});
      } else if (frame.type === PING) {
        send({ type: PING });
      } else if (frame.type === INVOCATION && frame.target === 'Track') {
        const shipmentId = String(frame.arguments?.[0]);
        const found = shipments(world).find((s) => s.id === shipmentId);
        if (!found) {
          // What a HubException("not-found") looks like to the client.
          send({ type: COMPLETION, invocationId: frame.invocationId, error: 'not-found' });
          continue;
        }
        send({ type: COMPLETION, invocationId: frame.invocationId, result: found });

        // The subscription: push each position the snapshot did not have yet.
        let lastSeq = found.lastPosition?.seq ?? -1;
        clearInterval(timer);
        timer = setInterval(() => {
          const now = shipments(world).find((s) => s.id === shipmentId);
          for (const position of now?.path ?? []) {
            if (position.seq > lastSeq) {
              lastSeq = position.seq;
              send({
                type: INVOCATION,
                target: 'position',
                arguments: [{ shipmentId, ...position } satisfies PositionMessage],
              });
            }
          }
        }, HUB_TICK_MS / 4);
      }
    }
  });
}
