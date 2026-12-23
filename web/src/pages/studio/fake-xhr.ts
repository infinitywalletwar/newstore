import { vi } from 'vitest';

/**
 * One request the code under test sent through `XMLHttpRequest`. The test answers it the way the browser would end
 * it: `respond` (an answer with a status), `fail` (no answer: the network failed) or, from the code's side, `abort()`.
 */
export interface FakeXhrRequest {
  method: string;
  url: string;
  /** The headers the code set with `setRequestHeader`. */
  headers: Headers;
  withCredentials: boolean;
  body: Blob;
  /** The code called `abort()` while the request was on its way. */
  cancelled: boolean;
  /** Answered, failed or aborted. */
  done: boolean;
  /** The body's bytes, to see which slice of the file a part carried. */
  bytes(): Promise<number[]>;
  /** An upload `progress` event: `loaded` bytes of the body are sent. */
  progress(loaded: number): void;
  /** The answer: `load`, then `loadend`. */
  respond(status: number, headers?: Record<string, string>): void;
  /** No answer at all (offline, a reset connection): status 0, `error`, then `loadend`. */
  fail(): void;
}

export interface FakeXhr {
  /** Every request sent so far, in order. */
  requests: FakeXhrRequest[];
  /** The requests on their way now (sent, not yet done), all of them or those to `url`. */
  open(url?: string): FakeXhrRequest[];
  /** The one request to `url` on its way now. Throws when there is none or more than one. */
  expectOne(url: string): FakeXhrRequest;
  /** Throws when a request to `url` is on its way. */
  expectNone(url: string): void;
}

/**
 * Replaces `XMLHttpRequest` for one test with the part of it the uploader uses (src/test/setup.ts puts the real one
 * back after each test, with `vi.unstubAllGlobals`). Nothing goes on the network.
 */
export function fakeXhr(): FakeXhr {
  const requests: FakeXhrRequest[] = [];

  class FakeXMLHttpRequest extends EventTarget {
    readonly upload = new EventTarget();
    withCredentials = false;
    status = 0;
    readyState = 0;
    #method = '';
    #url = '';
    #headers = new Headers();
    #responseHeaders = new Headers();
    #request: FakeXhrRequest | undefined;

    open(method: string, url: string): void {
      this.#method = method.toUpperCase();
      this.#url = url;
      this.readyState = 1;
    }

    setRequestHeader(name: string, value: string): void {
      this.#headers.set(name, value);
    }

    getResponseHeader(name: string): string | null {
      return this.#responseHeaders.get(name);
    }

    send(body: Blob): void {
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- the record answers for this request
      const xhr = this;
      const finish = (status: number, ...events: string[]) => {
        if (request.done) {
          throw new Error(`fakeXhr: ${request.method} ${request.url} is already done`);
        }
        request.done = true;
        xhr.status = status;
        xhr.readyState = 4;
        for (const type of events) {
          xhr.dispatchEvent(new Event(type));
        }
      };
      const request: FakeXhrRequest = {
        method: this.#method,
        url: this.#url,
        headers: this.#headers,
        withCredentials: this.withCredentials,
        body,
        cancelled: false,
        done: false,
        bytes: async () => Array.from(new Uint8Array(await body.arrayBuffer())),
        progress: (loaded) =>
          xhr.upload.dispatchEvent(new ProgressEvent('progress', { loaded, total: body.size, lengthComputable: true })),
        respond: (status, headers = {}) => {
          xhr.#responseHeaders = new Headers(headers);
          finish(status, 'load', 'loadend');
        },
        fail: () => finish(0, 'error', 'loadend'),
      };
      this.#request = request;
      requests.push(request);
    }

    /** As the browser's: a request on its way ends with `abort` and `loadend`, status 0 and state UNSENT (MDN). */
    abort(): void {
      const request = this.#request;
      if (!request || request.done) {
        return;
      }
      request.cancelled = true;
      request.done = true;
      this.status = 0;
      this.readyState = 0;
      this.dispatchEvent(new Event('abort'));
      this.dispatchEvent(new Event('loadend'));
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest);

  const open = (url?: string) => requests.filter((r) => !r.done && (url === undefined || r.url === url));
  return {
    requests,
    open,
    expectOne(url) {
      const found = open(url);
      if (found.length !== 1) {
        const all = open().map((r) => `${r.method} ${r.url}`);
        throw new Error(`fakeXhr: expected one open request to ${url}, found ${found.length}. Open: ${all.join(', ')}`);
      }
      return found[0]!;
    },
    expectNone(url) {
      if (open(url).length > 0) {
        throw new Error(`fakeXhr: expected no open request to ${url}`);
      }
    },
  };
}
