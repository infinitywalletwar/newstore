import { ApiError } from './http';

/** The text to show for a failed call: the problem's title, or a generic line when the reply had none. */
export function problemTitle(error: unknown): string {
  const title = error instanceof ApiError ? error.problem?.title : undefined;
  return title ?? 'Something went wrong. Try again.';
}

/**
 * True when the call failed with the problem `urn:newstore:problem:<slug>`, the type every service writes (ADR 0006):
 * `isProblem(error, 'no-channel')`. A page decides by this, never by the title's text.
 */
export function isProblem(error: unknown, slug: string): error is ApiError {
  return error instanceof ApiError && error.problem?.type === `urn:newstore:problem:${slug}`;
}

/**
 * A validation problem's first message for each field, `{ slug: 'slug must be …' }`, to show at that field. Empty for
 * any other failure.
 */
export function fieldErrors(error: unknown): Record<string, string> {
  const errors = error instanceof ApiError ? error.problem?.errors : undefined;
  return Object.fromEntries(
    Object.entries(errors ?? {}).flatMap(([field, messages]) => (messages[0] ? [[field, messages[0]]] : [])),
  );
}
