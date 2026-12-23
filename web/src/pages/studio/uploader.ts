import { api } from '../../api/endpoints';
import type { PartUrl, UploadState, UploadSummary } from '../../api/models';
import { PartError, abortError, putPart } from './put-part';

export type Progress = (sent: number, total: number) => void;

/** The content type Media expects for each extension it accepts (`ContentTypes` in `UploadEndpoints.cs`). */
const CONTENT_TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };

/** The `accept` of the file pickers: the extensions and the types, so a file whose type the OS does not know is still offered. */
export const VIDEO_ACCEPT = [...Object.keys(CONTENT_TYPES), ...Object.values(CONTENT_TYPES)].join(',');

/** The browser's type for the file; when it has none (the OS maps no type to the extension), the one the extension implies. */
function contentTypeOf(file: File): string {
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  const type = file.type || CONTENT_TYPES[extension];
  if (!type) {
    throw new Error('Could not tell what kind of file this is. Choose an MP4, MOV or WebM video.');
  }
  return type;
}

/** How many parts are on the wire at once. */
const CONCURRENCY = 3;
/** The pauses before the 1st, 2nd and 3rd retry of a part that failed on the network. */
const RETRY_DELAYS_MS = [1000, 2000, 4000];

/** What the parts of one run share: the part list (which a refresh replaces) and the ETags collected so far. */
interface Run {
  state: UploadState;
  file: File;
  etags: Map<number, string>;
  urls: Map<number, PartUrl>;
  /** The `GET` that fetches fresh URLs while one is running: parts that get a 403 together await this one promise. */
  refreshing?: Promise<void>;
  /** Stops the run: pending retries, the requests in flight and the next steps. */
  signal: AbortSignal;
  /** The bytes each part on its way has sent so far, for the progress bar. */
  inFlight: Map<number, number>;
  progress: Progress;
}

/**
 * Sends a file straight to S3 in parts, on presigned URLs from Media, and tells Media to assemble it.
 *
 * The browser keeps nothing: after a reload `resume` asks Media (`GET /api/uploads/{id}`) which parts S3 already has
 * and sends only the rest. The calls to Media go through `api.uploads`, like any call to the gateway; the part PUTs go
 * straight to S3 (`putPart`), with no `X-CSRF` header and no cookie. An `AbortSignal` stops the run; the parts already
 * on S3 stay there for `resume`. Plain TypeScript: the studio page calls it, and no React is in it.
 */
export async function upload(
  videoId: string,
  file: File,
  progress: Progress,
  signal?: AbortSignal,
): Promise<UploadState> {
  // Before the request: a file with no usable type is refused here, not by a 400 the creator cannot read.
  const contentType = contentTypeOf(file);
  const created = await api.uploads.create({ videoId, fileName: file.name, contentType, sizeBytes: file.size }, signal);
  return send(created, file, progress, signal);
}

/** Goes on with an upload left `Uploading`: the creator must choose the same file (same name and size) again. */
export async function resume(
  upload: UploadSummary,
  file: File,
  progress: Progress,
  signal?: AbortSignal,
): Promise<UploadState> {
  if (file.name !== upload.fileName || file.size !== upload.sizeBytes) {
    throw new Error('Choose the same file you started with');
  }
  return send(await api.uploads.get(upload.id, signal), file, progress, signal);
}

async function send(state: UploadState, file: File, progress: Progress, signal?: AbortSignal): Promise<UploadState> {
  // The run's own signal: it follows the caller's, and the first failed part aborts it too, so the other parts stop.
  const stop = new AbortController();
  const follow = () => stop.abort();
  if (signal?.aborted) {
    stop.abort();
  }
  signal?.addEventListener('abort', follow, { once: true });
  const run: Run = {
    state,
    file,
    etags: new Map(),
    urls: new Map(),
    inFlight: new Map(),
    progress,
    signal: stop.signal,
  };
  adopt(run, state);
  report(run);

  // A small pool: CONCURRENCY workers take the next missing part until none is left or the run is stopped. The first
  // failure is kept and stops the others; the pool settles before it rethrows, so nothing reports progress after the
  // caller has seen the error. The parts already sent stay on S3 and `resume` finds them.
  const queue = [...run.urls.keys()].sort((a, b) => a - b);
  let failure: { error: unknown } | undefined;
  const worker = async (): Promise<void> => {
    try {
      for (let part = queue.shift(); part !== undefined && !stop.signal.aborted; part = queue.shift()) {
        if (!run.etags.has(part)) {
          await sendPart(run, part);
        }
      }
    } catch (error) {
      failure ??= { error };
      stop.abort();
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  } finally {
    signal?.removeEventListener('abort', follow);
  }
  if (failure) {
    throw failure.error;
  }
  if (stop.signal.aborted) {
    throw abortError(); // Aborted between two parts: do not complete with parts missing.
  }

  // Every part's ETag: the ones S3 already listed and the ones our own PUTs returned.
  const parts = [...run.etags].sort(([a], [b]) => a - b).map(([partNumber, eTag]) => ({ partNumber, eTag }));
  return api.uploads.complete(state.id, parts, signal);
}

/** Takes in what Media says: the parts S3 has (their ETags) and the URLs for the rest. */
function adopt(run: Run, state: UploadState): void {
  for (const p of state.uploadedParts) {
    run.etags.set(p.partNumber, p.eTag);
  }
  run.urls = new Map(state.partUrls.map((u) => [u.partNumber, u]));
}

/** Parts with an ETag are finished (S3 had them or we sent them); the others count the bytes they have sent so far. */
function report(run: Run): void {
  let sent = 0;
  for (const part of run.etags.keys()) {
    sent += partSize(run, part);
  }
  for (const loaded of run.inFlight.values()) {
    sent += loaded;
  }
  run.progress(Math.min(sent, run.file.size), run.file.size);
}

function partSize(run: Run, part: number): number {
  return Math.min(run.state.partSize, run.file.size - (part - 1) * run.state.partSize);
}

async function sendPart(run: Run, part: number): Promise<void> {
  let retries = 0;
  let refreshed = false;
  for (;;) {
    const target = run.urls.get(part);
    if (!target) {
      return; // A refresh showed that S3 has the part by now.
    }
    try {
      run.etags.set(part, await put(run, target));
      report(run);
      return;
    } catch (error) {
      if (run.signal.aborted) {
        throw error; // Stopped (by the creator or by another part's failure): no more reports.
      }
      run.inFlight.delete(part);
      report(run);
      const status = error instanceof PartError ? error.status : -1;
      if (status === 403 && !refreshed) {
        // The URL expired: ask Media for fresh ones, once per part, and retry at once.
        refreshed = true;
        await refresh(run);
      } else if (status === 0 && retries < RETRY_DELAYS_MS.length) {
        await delay(RETRY_DELAYS_MS[retries++]!, run.signal);
      } else {
        throw error;
      }
    }
  }
}

/**
 * All part URLs expire together, so several parts can get a 403 at once. They share one `GET`: the first starts it,
 * the others await the same promise, and each then retries with the new URLs.
 */
function refresh(run: Run): Promise<void> {
  run.refreshing ??= api.uploads
    .get(run.state.id, run.signal)
    .then((fresh) => {
      run.state = fresh;
      adopt(run, fresh);
    })
    .finally(() => (run.refreshing = undefined));
  return run.refreshing;
}

/** PUTs one slice and returns the `ETag` S3 answers with. */
async function put(run: Run, target: PartUrl): Promise<string> {
  const start = (target.partNumber - 1) * run.state.partSize;
  const body = run.file.slice(start, start + target.size);
  const etag = await putPart(
    target.url,
    body,
    (loaded) => {
      run.inFlight.set(target.partNumber, loaded);
      report(run);
    },
    run.signal,
  );
  run.inFlight.delete(target.partNumber);
  return etag;
}

/** A pause that an abort cuts short. */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
