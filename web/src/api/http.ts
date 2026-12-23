import { browserLocation } from './browser-location';
import type { Problem } from './models';

/** An answer that is not 2xx. `problem` is the RFC 9457 body when the reply had one. */
export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem | null;

  constructor(status: number, problem: Problem | null) {
    super(problem?.title ?? `The request failed with status ${status}.`);
    this.name = 'ApiError';
    this.status = status;
    this.problem = problem;
  }
}

/** True for an answer with this status. A call that got no answer at all (offline, aborted) has no status. */
export function isStatus(error: unknown, status: number): error is ApiError {
  return error instanceof ApiError && error.status === status;
}

type UnauthorizedListener = (problem: Problem | null) => void;
let unauthorizedListener: UnauthorizedListener | undefined;

/** The session registers here to hear about every 401, whoever made the call (src/auth/session.ts). */
export function onUnauthorized(listener: UnauthorizedListener): void {
  unauthorizedListener = listener;
}

/**
 * The gateway rejects a cookie-authenticated call without `X-CSRF: 1` (ADR 0015). The header goes on our own origin's
 * `/api` and `/auth` calls and on nothing else: on a call to another site it would trigger a CORS preflight and leak
 * the marker.
 */
function isOurs(url: URL, origin: string): boolean {
  return url.origin === origin && ['/api', '/auth'].some((p) => url.pathname === p || url.pathname.startsWith(p + '/'));
}

export interface RequestOptions {
  /** Sent as JSON. Leave it out for a call without a body. */
  body?: unknown;
  /** Cancels the call. TanStack Query passes one to every query function. */
  signal?: AbortSignal;
}

async function readProblem(response: Response): Promise<Problem | null> {
  if (!response.headers.get('Content-Type')?.includes('json')) {
    return null;
  }
  try {
    return (await response.json()) as Problem;
  } catch {
    return null;
  }
}

/**
 * Every call to the gateway goes through here: the CSRF header, JSON in and out, an `ApiError` for an answer that is
 * not 2xx, and a word to the session about a 401 before the error reaches the caller, so the page can still react.
 */
async function request<T>(method: string, url: string, options: RequestOptions = {}): Promise<T> {
  const origin = browserLocation().origin;
  const headers = new Headers({ Accept: 'application/json' });
  if (isOurs(new URL(url, origin), origin)) {
    headers.set('X-CSRF', '1');
  }
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    if (response.status === 401) {
      unauthorizedListener?.(problem);
    }
    throw new ApiError(response.status, problem);
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const http = {
  get: <T>(url: string, options?: Pick<RequestOptions, 'signal'>) => request<T>('GET', url, options),
  post: <T>(url: string, body?: unknown, options?: Pick<RequestOptions, 'signal'>) =>
    request<T>('POST', url, { ...options, body }),
  /** A partial change: only the fields in `body` are touched. */
  patch: <T>(url: string, body: unknown, options?: Pick<RequestOptions, 'signal'>) =>
    request<T>('PATCH', url, { ...options, body }),
  /** Sets something to a state, so sending it twice changes nothing more: a reaction, a subscription. */
  put: <T = void>(url: string, body?: unknown, options?: Pick<RequestOptions, 'signal'>) =>
    request<T>('PUT', url, { ...options, body }),
  delete: <T = void>(url: string, options?: Pick<RequestOptions, 'signal'>) => request<T>('DELETE', url, options),
};
