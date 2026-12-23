import { ApiError, isStatus } from '../../api/http';
import { fieldErrors, isProblem } from '../../api/problem';
import { formFieldErrors } from './edition-form';

/**
 * Why a write failed, in the page's words. A 4xx says what was wrong with this request, so its title is shown (an
 * edition that is not yours, a video that is not published). A 401 says nothing here: the shell already says that the
 * session ended. Anything else (a 5xx, no answer, no title) gets `fallback`, the page's own sentence.
 */
export function writeErrorMessage(error: unknown, fallback: string): string | null {
  if (isStatus(error, 401)) {
    return null;
  }
  const ownFault = error instanceof ApiError && error.status >= 400 && error.status < 500;
  return (ownFault && error.problem?.title) || fallback;
}

/** A validation problem whose messages all have a field in the form: they are shown there, and nothing else is. */
function onlyFieldErrors(error: unknown): boolean {
  const all = Object.keys(fieldErrors(error));
  const shown = Object.values(formFieldErrors(error)).filter(Boolean);
  return isProblem(error, 'validation') && all.length > 0 && shown.length === all.length;
}

/** What `edition-error` says after a failed create, or null when the fields say it all. */
export function createErrorMessage(error: unknown): string | null {
  if (onlyFieldErrors(error)) {
    return null;
  }
  // Inventory asked Catalog for the video and Catalog had none (EditionEndpoints.cs:71-74).
  if (isProblem(error, 'validation') && fieldErrors(error).videoId) {
    return 'This video is no longer in the catalog.';
  }
  return writeErrorMessage(error, 'Could not create the edition. Try again.');
}

/** What `edition-error` says after a failed change, or null when the fields say it all. */
export function changeErrorMessage(error: unknown): string | null {
  return onlyFieldErrors(error) ? null : writeErrorMessage(error, 'Could not save the edition. Try again.');
}

/** A change refused because the edition moved on: a buyer reserved a copy, or the sale ended. Nothing can be saved now. */
export const editionMovedOn = (error: unknown): boolean =>
  isProblem(error, 'edition-locked') || isProblem(error, 'sale-ended');

/** Why the sold copies did not load: a 404's or a 403's title, otherwise the page's own sentence. */
export function copiesErrorMessage(error: unknown): string {
  return isStatus(error, 404) || isStatus(error, 403)
    ? (error.problem?.title ?? 'Could not load the sold copies.')
    : 'Could not load the sold copies.';
}

/**
 * What `edit-video-error` says after a failed edit of the video, or null when the fields say it all. A validation
 * message for a field the form does not have (`request`: "title or description is required.") is said here.
 */
export function videoErrorMessage(error: unknown): string | null {
  if (isProblem(error, 'validation')) {
    const others = Object.entries(fieldErrors(error)).filter(([field]) => field !== 'title' && field !== 'description');
    return others.length > 0 ? others.map(([, message]) => message).join(' ') : null;
  }
  return writeErrorMessage(error, 'Could not save the video. Try again.');
}

/** "1 copy", "60 copies". */
export const copiesCount = (count: number): string => (count === 1 ? '1 copy' : `${count} copies`);
