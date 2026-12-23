import type { IncomingMessage, ServerResponse } from 'node:http';
import { FLAGS, type Flag } from './api.ts';

const COOKIE = 'newstore-mock';

export const parseFlags = (text: string): Set<Flag> =>
  new Set(text.split(',').filter((f): f is Flag => (FLAGS as readonly string[]).includes(f)));

/** The visitor's flags, from the cookie the mock set. */
export function flagsOf(request: IncomingMessage): Set<Flag> {
  const cookie = (request.headers.cookie ?? '').split('; ').find((c) => c.startsWith(`${COOKIE}=`));
  return parseFlags(decodeURIComponent(cookie?.slice(COOKIE.length + 1) ?? ''));
}

export function setCookie(response: ServerResponse, flags: Iterable<Flag>): void {
  response.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent([...flags].join(','))}; Path=/; SameSite=Lax`);
}
