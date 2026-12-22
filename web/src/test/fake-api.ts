import { vi } from 'vitest';
import type { Problem } from '../api/models';

/** One call the code under test made through `fetch`. */
export interface RecordedRequest {
  method: string;
  /** The absolute URL, with the query string. */
  url: string;
  path: string;
  search: URLSearchParams;
  headers: Headers;
  /** The JSON body, parsed; the raw body when it is not JSON; undefined when there is none. */
  body: unknown;
}

type Reply = Response | ((request: RecordedRequest) => Response);

/** A call that waits until the test answers it, to look at the page while the call is on its way. */
export interface HeldCall {
  /** Resolves when the code under test has made the call. */
  request: Promise<RecordedRequest>;
  respond(reply: Response): void;
  fail(error: Error): void;
}

export interface FakeApi {
  /** Answers every call of `'METHOD /path'` (or `'METHOD https://other.example/path'`) with `reply`. The latest `on` wins. */
  on(route: string, reply: Reply): void;
  /** The next call of `route` waits for `respond` or `fail`. */
  hold(route: string): HeldCall;
  /** Every call so far, in order. */
  requests: RecordedRequest[];
  /** The calls of one route so far. */
  calls(route: string): RecordedRequest[];
}

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** An RFC 9457 problem, as the services and the front door send one. */
export const problem = (status: number, body: Omit<Problem, 'status'> = {}): Response =>
  new Response(JSON.stringify({ ...body, status }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });

export const noContent = (): Response => new Response(null, { status: 204 });

const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

/**
 * Replaces `fetch` for one test (src/test/setup.ts puts the real one back after each test). A call no route answers
 * rejects, as a failed network call does, with a message that names the route.
 */
export function fakeApi(): FakeApi {
  const replies = new Map<string, Reply>();
  const held = new Map<string, { resolveRequest: (r: RecordedRequest) => void; answer: Promise<Response> }[]>();
  const requests: RecordedRequest[] = [];
  const routeOf = (r: RecordedRequest) => [`${r.method} ${r.path}`, `${r.method} ${r.url.split('?')[0]}`];

  const fetchFake = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
    const text = typeof init.body === 'string' ? init.body : undefined;
    let body: unknown = init.body ?? undefined;
    if (text !== undefined) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    const request: RecordedRequest = {
      method: (init.method ?? 'GET').toUpperCase(),
      url: url.href,
      path: url.pathname,
      search: url.searchParams,
      headers: new Headers(init.headers),
      body,
    };
    const signal = init.signal ?? undefined;
    if (signal?.aborted) {
      throw abortError();
    }
    requests.push(request);

    for (const route of routeOf(request)) {
      const waiting = held.get(route)?.shift();
      if (waiting) {
        waiting.resolveRequest(request);
        // An aborted call rejects at once, as the browser's does, even while the test still holds its answer.
        return Promise.race([
          waiting.answer,
          new Promise<never>((_, reject) =>
            signal?.addEventListener('abort', () => reject(abortError()), { once: true }),
          ),
        ]);
      }
      const reply = replies.get(route);
      if (reply) {
        // A Response can be read once, so each call gets its own copy.
        return typeof reply === 'function' ? reply(request) : reply.clone();
      }
    }
    throw new TypeError(`fakeApi: no answer for ${request.method} ${request.path}`);
  };
  vi.stubGlobal('fetch', vi.fn(fetchFake));

  return {
    requests,
    on: (route, reply) => void replies.set(route, reply),
    hold(route) {
      let resolveRequest!: (r: RecordedRequest) => void;
      let respond!: (reply: Response) => void;
      let fail!: (error: Error) => void;
      const request = new Promise<RecordedRequest>((resolve) => (resolveRequest = resolve));
      const answer = new Promise<Response>((resolve, reject) => {
        respond = resolve;
        fail = reject;
      });
      // A held call nobody answers must not fail the run as an unhandled rejection.
      answer.catch(() => {});
      held.set(route, [...(held.get(route) ?? []), { resolveRequest, answer }]);
      return { request, respond, fail };
    },
    calls: (route) => requests.filter((r) => routeOf(r).includes(route)),
  };
}
