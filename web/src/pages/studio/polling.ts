import { TERMINAL_UPLOAD_STATUSES, type UploadSummary } from '../../api/models';

/** While an upload is `Processing`: every 5 s for the first minute of waiting, then every 15 s, with no cap. */
export const FAST_POLL_MS = 5000;
export const SLOW_POLL_MS = 15000;
export const FAST_POLL_WINDOW_MS = 60000;

/** The pause before the next read of the uploads, after `waitedMs` of waiting for the worker. */
export function pollDelay(waitedMs: number): number {
  return waitedMs < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : SLOW_POLL_MS;
}

/** The worker changes a `Processing` upload, not the browser: only then is there anything to ask for again. */
export function anyProcessing(uploads: readonly UploadSummary[] | undefined): boolean {
  return uploads?.some((u) => u.status === 'Processing') ?? false;
}

/**
 * True when an upload that was `Processing` has reached a status it never leaves. Its video then has a new status and
 * thumbnail in Catalog, so the videos are read again.
 */
export function leftProcessing(before: readonly UploadSummary[] | undefined, after: readonly UploadSummary[]): boolean {
  const was = new Map(before?.map((u) => [u.videoId, u.status]));
  return after.some((u) => was.get(u.videoId) === 'Processing' && TERMINAL_UPLOAD_STATUSES.includes(u.status));
}
