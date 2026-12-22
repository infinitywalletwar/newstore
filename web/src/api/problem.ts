import { ApiError } from './http';

/** The text to show for a failed call: the problem's title, or a generic line when the reply had none. */
export function problemTitle(error: unknown): string {
  const title = error instanceof ApiError ? error.problem?.title : undefined;
  return title ?? 'Something went wrong. Try again.';
}
