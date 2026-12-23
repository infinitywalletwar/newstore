/** A part PUT that S3 did not accept: `status` is its answer's, or 0 when there was no answer (the network failed). */
export class PartError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(status === 0 ? 'The part did not reach storage.' : `Storage refused the part with status ${status}.`);
    this.name = 'PartError';
    this.status = status;
  }
}

export function abortError(): DOMException {
  return new DOMException('The upload was cancelled.', 'AbortError');
}

/**
 * PUTs one slice of the file to its presigned S3 URL and returns the `ETag` S3 answers with.
 *
 * `XMLHttpRequest`, not `fetch`: its `upload` object fires `progress` events while the body is on its way, which the
 * progress bar needs. `fetch` could count the bytes only by streaming the body, and MDN ("Using the Fetch API",
 * "Streaming the request body") says a streamed body needs HTTP/2 or HTTP/3, so HTTPS: the local S3 is plain HTTP.
 * The request does not go through src/api/http.ts, so it carries no `X-CSRF` header, and `withCredentials` stays
 * false, so the browser sends no cookie with it to S3's origin. S3 is another origin: the browser shows its `ETag`
 * header only when S3's CORS rule lists it in `Access-Control-Expose-Headers`.
 */
export function putPart(
  url: string,
  body: Blob,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const settle = (outcome: () => void) => {
      signal.removeEventListener('abort', onAbort);
      outcome();
    };
    // MDN: the upload's listeners must be in place before `send()`, and some browsers need them before `open()`.
    xhr.upload.addEventListener('progress', (event) => onProgress(event.loaded));
    xhr.addEventListener('load', () =>
      settle(() => {
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new PartError(xhr.status));
          return;
        }
        const etag = xhr.getResponseHeader('ETag');
        if (etag) {
          resolve(etag);
        } else {
          reject(new Error('S3 sent no ETag: its CORS rule must expose the ETag header.'));
        }
      }),
    );
    xhr.addEventListener('error', () => settle(() => reject(new PartError(0))));
    xhr.addEventListener('abort', () => settle(() => reject(abortError())));
    xhr.open('PUT', url);
    // The default, said aloud: a cross-origin request with credentials off carries no cookie.
    xhr.withCredentials = false;
    signal.addEventListener('abort', onAbort, { once: true });
    xhr.send(body);
  });
}
