import type { IncomingMessage } from 'node:http';
import type { Plugin } from 'vite';
import { respond } from './api.ts';
import { flagsOf, parseFlags, setCookie } from './flags.ts';
import { attachTrackingHub } from './hub.ts';
import { createWorld } from './world.ts';

const SLOW_MS = 1200;

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  // A part PUT to /mock-s3 is megabytes of video: only a JSON body is parsed.
  if (!request.headers['content-type']?.includes('json')) {
    return undefined;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * The dev-only mock API: `npm run start:mock` answers every call of the app from fixtures (mock/world.ts), so the
 * pages can be looked at and developed with no service running. vite.config.ts adds this plugin only in mode `mock`,
 * and `apply: 'serve'` keeps it out of any build.
 *
 * `?mock=` on any page of the app sets the visitor's flags in a cookie: `signed-out`, `empty`, `error`, `slow`,
 * `no-channel`, `reserved`, `catalog-down`, `community-down`, `payment-refused`, `hold-too-short`, joined with commas. `?mock=` alone clears them. README.md ("The mock API") lists the addresses worth opening.
 */
export function mockApi(): Plugin {
  return {
    name: 'newstore:mock-api',
    apply: 'serve',
    configureServer(server) {
      const world = createWorld();
      if (server.httpServer) {
        attachTrackingHub(server.httpServer, world);
      }
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? '/', 'http://localhost');
        let flags = flagsOf(request);
        // A page opened with ?mock=...: remember the flags, then let Vite serve the page.
        if (url.searchParams.has('mock') && !url.pathname.startsWith('/api/')) {
          flags = parseFlags(url.searchParams.get('mock') ?? '');
          setCookie(response, flags);
        }
        void (async () => {
          const answer = respond(world, {
            method: request.method ?? 'GET',
            path: url.pathname,
            query: url.searchParams,
            flags,
            body: await readJson(request),
          });
          if (!answer) {
            next();
            return;
          }
          if (flags.has('slow') && url.pathname.startsWith('/api/')) {
            await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
          }
          if (answer.flags) {
            setCookie(response, answer.flags);
          }
          const isText = typeof answer.body === 'string';
          response.statusCode = answer.status;
          if (answer.body !== undefined && !isText) {
            response.setHeader('Content-Type', 'application/json');
          }
          for (const [name, value] of Object.entries(answer.headers ?? {})) {
            response.setHeader(name, value);
          }
          response.end(
            answer.body === undefined ? undefined : isText ? (answer.body as string) : JSON.stringify(answer.body),
          );
        })().catch(next);
      });
    },
  };
}
