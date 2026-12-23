import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadState, UploadSummary } from '../../api/models';
import { fakeApi, json } from '../../test/fake-api';
import { fakeXhr } from './fake-xhr';
import { PartError } from './put-part';
import { resume, upload } from './uploader';

const CREATE = 'POST /api/uploads';
const GET = 'GET /api/uploads/u1';
const COMPLETE = 'POST /api/uploads/u1/complete';

const s3 = (part: number, n = 1) => `http://localhost:4566/newstore-media/originals/u1?partNumber=${part}&sig=${n}`;

/** 25 bytes, each byte equal to its index, so a slice shows which bytes a part carried. Parts of 10 make three: 10, 10 and 5. */
const file = () => new File([Uint8Array.from({ length: 25 }, (_, i) => i)], 'a.mp4', { type: 'video/mp4' });

const state = (over: Partial<UploadState> = {}): UploadState => ({
  id: 'u1',
  videoId: 'v1',
  fileName: 'a.mp4',
  sizeBytes: 25,
  status: 'Uploading',
  failureReason: null,
  partSize: 10,
  partCount: 3,
  uploadedParts: [],
  partUrls: [
    { partNumber: 1, url: s3(1), size: 10 },
    { partNumber: 2, url: s3(2), size: 10 },
    { partNumber: 3, url: s3(3), size: 5 },
  ],
  partUrlsExpireAt: '2026-01-01T01:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});
/** The whole file in one part. */
const onePart = (n = 1) =>
  state({ partCount: 1, partSize: 25, partUrls: [{ partNumber: 1, url: s3(1, n), size: 25 }] });
const processing = () => state({ status: 'Processing', partUrls: [] });

const summary = (over: Partial<UploadSummary> = {}): UploadSummary => ({
  id: 'u1',
  videoId: 'v1',
  fileName: 'a.mp4',
  sizeBytes: 25,
  status: 'Uploading',
  failureReason: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

/** Lets the promises between two requests run, and fires the timers due within `ms`. */
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const etag = (value: string) => ({ ETag: value });
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

describe('uploader', () => {
  // Plain fake timers: the retry tests count the pauses to the millisecond. src/test/setup.ts puts real ones back.
  beforeEach(() => vi.useFakeTimers());

  it('Uploads_parts_and_completes_with_their_etags', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(CREATE, json(state(), 201));
    api.on(COMPLETE, json(processing()));
    const progress = vi.fn();
    const done = upload('v1', file(), progress);
    await tick();

    expect(api.calls(CREATE).map((r) => r.body)).toEqual([
      { videoId: 'v1', fileName: 'a.mp4', contentType: 'video/mp4', sizeBytes: 25 },
    ]);
    const puts = [1, 2, 3].map((n) => xhr.expectOne(s3(n)));
    expect(puts.map((p) => p.method)).toEqual(['PUT', 'PUT', 'PUT']);
    expect(await puts[0]!.bytes()).toEqual(range(0, 10));
    expect(await puts[1]!.bytes()).toEqual(range(10, 20));
    expect(await puts[2]!.bytes()).toEqual(range(20, 25));
    expect(api.calls(COMPLETE)).toHaveLength(0);
    puts.forEach((p, i) => p.respond(200, etag(`"e${i + 1}"`)));
    await tick();

    expect(api.calls(COMPLETE).map((r) => r.body)).toEqual([
      {
        parts: [
          { partNumber: 1, eTag: '"e1"' },
          { partNumber: 2, eTag: '"e2"' },
          { partNumber: 3, eTag: '"e3"' },
        ],
      },
    ]);
    expect((await done).status).toBe('Processing');
    expect(progress).toHaveBeenLastCalledWith(25, 25);
  });

  it('Retries_a_failed_part_then_completes', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(CREATE, json(onePart(), 201));
    api.on(COMPLETE, json(processing()));
    const done = upload('v1', file(), vi.fn());
    await tick();

    xhr.expectOne(s3(1)).fail();
    await tick(999);
    xhr.expectNone(s3(1));
    await tick(1);
    xhr.expectOne(s3(1)).fail();
    await tick(1999);
    xhr.expectNone(s3(1));
    await tick(1);
    xhr.expectOne(s3(1)).respond(200, etag('"e1"'));
    await tick();

    expect((await done).status).toBe('Processing');
    expect(xhr.requests).toHaveLength(3);
    expect(api.calls(COMPLETE)).toHaveLength(1);
  });

  it('Gives_up_after_three_retries', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(CREATE, json(onePart(), 201));
    const failure = upload('v1', file(), vi.fn()).catch((e: unknown) => e);
    await tick();

    xhr.expectOne(s3(1)).fail();
    for (const wait of [1000, 2000, 4000]) {
      await tick(wait);
      xhr.expectOne(s3(1)).fail();
    }
    await tick(60_000);

    xhr.expectNone(s3(1));
    expect(xhr.requests).toHaveLength(4);
    expect(await failure).toBeInstanceOf(PartError);
    expect(api.calls(COMPLETE)).toHaveLength(0);
  });

  it('Resume_uploads_only_the_missing_parts', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(
      GET,
      json(
        state({
          uploadedParts: [{ partNumber: 1, eTag: '"e1"', size: 10 }],
          partUrls: [
            { partNumber: 2, url: s3(2), size: 10 },
            { partNumber: 3, url: s3(3), size: 5 },
          ],
        }),
      ),
    );
    api.on(COMPLETE, json(processing()));
    const progress = vi.fn();
    const done = resume(summary(), file(), progress);
    await tick();

    expect(progress).toHaveBeenCalledWith(10, 25);
    expect(xhr.open().map((r) => r.url)).toEqual([s3(2), s3(3)]);
    const puts = [2, 3].map((n) => xhr.expectOne(s3(n)));
    expect(await puts[0]!.bytes()).toEqual(range(10, 20));
    expect(await puts[1]!.bytes()).toEqual(range(20, 25));
    puts[0]!.respond(200, etag('"e2"'));
    puts[1]!.respond(200, etag('"e3"'));
    await tick();

    expect(api.calls(COMPLETE).map((r) => r.body)).toEqual([
      {
        parts: [
          { partNumber: 1, eTag: '"e1"' },
          { partNumber: 2, eTag: '"e2"' },
          { partNumber: 3, eTag: '"e3"' },
        ],
      },
    ]);
    await done;
  });

  it('Resume_of_an_assembled_upload_completes_with_the_listed_etags', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(
      GET,
      json(
        state({
          uploadedParts: [1, 2, 3].map((n) => ({ partNumber: n, eTag: '"assembled"', size: n === 3 ? 5 : 10 })),
          partUrls: [],
        }),
      ),
    );
    api.on(COMPLETE, json(processing()));
    const done = resume(summary(), file(), vi.fn());
    await tick();

    expect(api.calls(COMPLETE).map((r) => r.body)).toEqual([
      { parts: [1, 2, 3].map((n) => ({ partNumber: n, eTag: '"assembled"' })) },
    ]);
    await done;
    expect(xhr.requests).toHaveLength(0);
  });

  it('Resume_refuses_a_different_file', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();

    await expect(resume(summary({ fileName: 'other.mp4' }), file(), vi.fn())).rejects.toThrow(
      'Choose the same file you started with',
    );
    await expect(resume(summary({ sizeBytes: 26 }), file(), vi.fn())).rejects.toThrow(
      'Choose the same file you started with',
    );
    expect(api.requests).toHaveLength(0);
    expect(xhr.requests).toHaveLength(0);
  });

  it('Refreshes_part_urls_after_a_403', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    const first = api.hold(GET);
    const refresh = api.hold(GET);
    api.on(COMPLETE, json(processing()));
    const done = resume(summary(), file(), vi.fn());
    first.respond(json(onePart()));
    await tick();

    xhr.expectOne(s3(1)).respond(403);
    await tick();
    expect(api.calls(GET)).toHaveLength(2);
    refresh.respond(json(onePart(2)));
    await tick();
    xhr.expectNone(s3(1));
    xhr.expectOne(s3(1, 2)).respond(200, etag('"e1"'));
    await tick();

    expect(api.calls(COMPLETE).map((r) => r.body)).toEqual([{ parts: [{ partNumber: 1, eTag: '"e1"' }] }]);
    await done;
  });

  it('Refreshes_once_when_every_part_gets_a_403_together', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    const first = api.hold(GET);
    const refresh = api.hold(GET);
    api.on(COMPLETE, json(processing()));
    const done = resume(summary(), file(), vi.fn());
    first.respond(json(state()));
    await tick();

    [1, 2, 3].forEach((n) => xhr.expectOne(s3(n)).respond(403));
    await tick();
    expect(api.calls(GET)).toHaveLength(2);
    refresh.respond(
      json(state({ partUrls: [1, 2, 3].map((n) => ({ partNumber: n, url: s3(n, 2), size: n === 3 ? 5 : 10 })) })),
    );
    await tick();

    expect(api.calls(GET)).toHaveLength(2);
    [1, 2, 3].forEach((n) => xhr.expectOne(s3(n, 2)).respond(200, etag(`"e${n}"`)));
    await tick();
    expect(api.calls(COMPLETE)).toHaveLength(1);
    await done;
  });

  it('Keeps_at_most_three_parts_in_flight', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    const big = new File([new Uint8Array(70)], 'a.mp4', { type: 'video/mp4' });
    const urls = Array.from({ length: 7 }, (_, i) => ({ partNumber: i + 1, url: s3(i + 1), size: 10 }));
    api.on(GET, json(state({ sizeBytes: 70, partCount: 7, partUrls: urls })));
    api.on(COMPLETE, json(processing()));
    const done = resume(summary({ sizeBytes: 70 }), big, vi.fn());
    await tick();

    expect(xhr.open()).toHaveLength(3);
    let max = 0;
    let finished = 0;
    for (let open = xhr.open(); open.length > 0; open = xhr.open()) {
      max = Math.max(max, open.length);
      open[0]!.respond(200, etag(`"e${++finished}"`));
      await tick();
    }

    expect(max).toBe(3);
    expect(finished).toBe(7);
    expect(api.calls(COMPLETE)).toHaveLength(1);
    await done;
  });

  it('Stops_when_aborted_and_makes_no_further_request', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(CREATE, json(onePart(), 201));
    const abort = new AbortController();
    const failure = upload('v1', file(), vi.fn(), abort.signal).catch((e: unknown) => e);
    await tick();
    xhr.expectOne(s3(1)).fail();
    await tick(10); // now waiting to retry

    abort.abort();
    await tick(60_000);

    expect((await failure) as Error).toHaveProperty('name', 'AbortError');
    expect(xhr.requests).toHaveLength(1);
    expect(api.calls(COMPLETE)).toHaveLength(0);
  });

  it('Cancels_the_request_in_flight_when_aborted', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(CREATE, json(onePart(), 201));
    const abort = new AbortController();
    const failure = upload('v1', file(), vi.fn(), abort.signal).catch((e: unknown) => e);
    await tick();
    const put = xhr.expectOne(s3(1));

    abort.abort();
    await tick();

    expect(put.cancelled).toBe(true);
    expect((await failure) as Error).toHaveProperty('name', 'AbortError');
  });

  it('Stops_the_other_parts_when_one_fails_for_good', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    const five = [1, 2, 3, 4, 5].map((n) => ({ partNumber: n, url: s3(n), size: 5 }));
    api.on(CREATE, json(state({ partCount: 5, partSize: 5, partUrls: five }), 201));
    const progress = vi.fn();
    const failure = upload('v1', file(), progress).catch((e: unknown) => e);
    await tick();

    // Three parts are on the wire. Part 1 answers a permanent error; 2 and 3 are still sending.
    const [first, second, third] = [1, 2, 3].map((n) => xhr.expectOne(s3(n)));
    first!.respond(400);
    await tick(60_000);

    expect(await failure).toBeInstanceOf(PartError);
    expect(await failure).toHaveProperty('status', 400);
    expect([second!.cancelled, third!.cancelled]).toEqual([true, true]);
    // The workers took no further part, and nothing completes.
    expect(xhr.requests.map((r) => r.url)).toEqual([s3(1), s3(2), s3(3)]);
    expect(api.calls(COMPLETE)).toHaveLength(0);
    // The row's progress is not reported again once the run has failed.
    const calls = progress.mock.calls.length;
    await tick(60_000);
    expect(progress.mock.calls.length).toBe(calls);
  });

  it('Takes_the_content_type_from_the_extension_when_the_browser_gives_none', async () => {
    const api = fakeApi();
    void upload('v1', new File(['x'], 'clip.WEBM', { type: '' }), vi.fn()).catch(() => undefined);
    await tick();

    expect(api.calls(CREATE).map((r) => r.body)).toEqual([
      { videoId: 'v1', fileName: 'clip.WEBM', contentType: 'video/webm', sizeBytes: 1 },
    ]);
  });

  it('Refuses_a_file_with_no_content_type_before_it_calls_create', async () => {
    const api = fakeApi();

    await expect(upload('v1', new File(['x'], 'clip.avi', { type: '' }), vi.fn())).rejects.toThrow('MP4, MOV or WebM');

    expect(api.requests).toHaveLength(0);
  });

  it('S3_requests_carry_no_csrf_header', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(CREATE, json(onePart(), 201));
    api.on(COMPLETE, json(processing()));
    const done = upload('v1', file(), vi.fn());
    await tick();

    const put = xhr.expectOne(s3(1));
    put.respond(200, etag('"e1"'));
    await tick();
    await done;

    const [create] = api.calls(CREATE);
    const [complete] = api.calls(COMPLETE);
    expect(create?.headers.get('X-CSRF')).toBe('1');
    expect(complete?.headers.get('X-CSRF')).toBe('1');
    expect(put.headers.has('X-CSRF')).toBe(false);
    expect(put.withCredentials).toBe(false);
  });

  // Not in the Angular spec: the transport is new (XMLHttpRequest instead of HttpClient), so these prove what
  // HttpClient's events gave before: the bytes of a part on its way, and the error for an ETag the browser hides.
  it('Counts_the_bytes_of_parts_on_their_way', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(CREATE, json(state(), 201));
    const progress = vi.fn();
    void upload('v1', file(), progress);
    await tick();

    xhr.expectOne(s3(1)).progress(4);
    expect(progress).toHaveBeenLastCalledWith(4, 25);
    xhr.expectOne(s3(2)).progress(7);
    expect(progress).toHaveBeenLastCalledWith(11, 25);
    xhr.expectOne(s3(1)).respond(200, etag('"e1"'));
    await tick();
    // Part 1 counts in full (10), part 2 by what it has sent (7).
    expect(progress).toHaveBeenLastCalledWith(17, 25);
  });

  it('Fails_with_a_clear_message_when_s3_sends_no_etag', async () => {
    const api = fakeApi();
    const xhr = fakeXhr();
    api.on(CREATE, json(onePart(), 201));
    const failure = upload('v1', file(), vi.fn()).catch((e: unknown) => e);
    await tick();

    xhr.expectOne(s3(1)).respond(200);
    await tick();

    expect(await failure).toEqual(new Error('S3 sent no ETag: its CORS rule must expose the ETag header.'));
    expect(api.calls(COMPLETE)).toHaveLength(0);
  });
});
