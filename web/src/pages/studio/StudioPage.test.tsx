import { defaultScheduler, notifyManager } from '@tanstack/react-query';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/http';
import type { MyVideo, UploadState, UploadSummary } from '../../api/models';
import { fakeApi, json, noContent, problem } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { PartError } from './put-part';
import { StudioPage } from './StudioPage';
import { resume, upload } from './uploader';

// The page is tested with the uploader replaced (uploader.test.ts tests the real one); VIDEO_ACCEPT stays real.
vi.mock(import('./uploader'), async (importOriginal) => ({
  ...(await importOriginal()),
  upload: vi.fn(),
  resume: vi.fn(),
}));

const VIDEOS = 'GET /api/me/videos';
const UPLOADS = 'GET /api/me/uploads';
const CREATE = 'POST /api/videos';
const CANCEL = 'DELETE /api/uploads/u1';
const ACCEPT = '.mp4,.mov,.webm,video/mp4,video/quicktime,video/webm';

const myVideo = (over: Partial<MyVideo> = {}): MyVideo => ({
  id: 'v1',
  title: 'Sourdough',
  status: 'Draft',
  createdAt: '2026-01-01T00:00:00Z',
  publishedAt: null,
  thumbnailUrl: null,
  ...over,
});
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
const processed = { status: 'Processing' } as UploadState;
const file = () => new File([new Uint8Array(25)], 'a.mp4', { type: 'video/mp4' });

/**
 * Moves the fake clock by `ms` and lets everything then due happen inside `act`: the requests, their answers and the
 * renders they cause. Plain fake timers, as in OrderPage.test.tsx: the polling test counts requests at the millisecond.
 */
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** Opens the studio on these lists and lets their answers render. */
async function open(videos: MyVideo[], uploads: UploadSummary[]) {
  const api = fakeApi();
  api.on(VIDEOS, json(videos));
  api.on(UPLOADS, json(uploads));
  const view = renderPage(<StudioPage />, { path: '/studio' });
  await advance(0);
  return { api, ...view };
}

// The user's actions are `fireEvent`s, as the Angular spec dispatched `input` and `change`. user-event waits on a
// zero-delay timer after each action (Testing Library's `asyncWrapper`), which the plain fake timers never fire.
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const choose = (testId: string, chosen: File) =>
  fireEvent.change(screen.getByTestId(testId), { target: { files: [chosen] } });
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));

describe('studio', () => {
  // TanStack Query tells React about an answer in a microtask, not a zero-delay timer: see OrderPage.test.tsx.
  beforeEach(() => {
    vi.useFakeTimers();
    notifyManager.setScheduler(queueMicrotask);
    vi.mocked(upload).mockReset();
    vi.mocked(resume).mockReset();
  });
  afterEach(() => notifyManager.setScheduler(defaultScheduler));

  it('Studio_creates_a_video_and_lists_it_as_draft', async () => {
    const { api } = await open([], []);
    type('new-video-title', '  Sourdough ');
    type('new-video-description', 'Bread ');
    api.on(CREATE, json(myVideo(), 201));
    api.on(VIDEOS, json([myVideo()]));
    click('create-video');
    await advance(0);

    expect(api.calls(CREATE).map((r) => r.body)).toEqual([{ title: 'Sourdough', description: 'Bread' }]);
    // Both lists are read again: the new video, and its (absent) upload.
    expect(api.calls(VIDEOS)).toHaveLength(2);
    expect(api.calls(UPLOADS)).toHaveLength(2);
    const row = screen.getByTestId('studio-row');
    expect(row).toHaveAttribute('data-video-id', 'v1');
    expect(within(row).getByTestId('upload-status')).toHaveTextContent(/^Draft$/);
    expect(within(row).getByTestId('upload-file')).toBeInTheDocument();
    expect(screen.getByTestId('new-video-title')).toHaveValue('');
    expect(screen.getByTestId('new-video-description')).toHaveValue('');
  });

  it('Studio_shows_failed_with_its_reason', async () => {
    await open([myVideo()], [summary({ status: 'Failed', failureReason: 'unreadable' })]);

    // tests/e2e reads both with toHaveText: the whole text, nothing around it.
    expect(screen.getByTestId('upload-status')).toHaveTextContent(/^Failed$/);
    expect(screen.getByTestId('failure-reason')).toHaveTextContent(/^The file isn't a video FFmpeg can read$/);
  });

  it('Studio_resumes_with_the_chosen_file', async () => {
    vi.mocked(resume).mockResolvedValue(processed);
    const upload = summary();
    const { api } = await open([myVideo()], [upload]);

    const chosen = file();
    choose('resume-file', chosen);
    await advance(0);

    expect(resume).toHaveBeenCalledWith(upload, chosen, expect.any(Function), expect.any(AbortSignal));
    expect(api.calls(UPLOADS)).toHaveLength(2);
  });

  it('Studio_polls_while_processing_until_published', async () => {
    const { api } = await open([myVideo()], [summary({ status: 'Processing' })]);
    let polls = 1;
    const poll = async (ms: number) => {
      await advance(ms);
      expect(api.calls(UPLOADS)).toHaveLength(++polls);
    };

    // Every 5 s for the first minute: 12 polls.
    for (let i = 0; i < 12; i++) {
      await advance(4999);
      expect(api.calls(UPLOADS)).toHaveLength(polls);
      await poll(1);
    }
    // Then every 15 s, with no cap: still polling after 10 minutes.
    await advance(14_999);
    expect(api.calls(UPLOADS)).toHaveLength(polls);
    await poll(1);
    for (let i = 0; i < 40; i++) {
      await poll(15_000);
    }
    expect(api.calls(VIDEOS)).toHaveLength(1);

    // A terminal status stops the polling and refreshes the videos (the thumbnail and status changed).
    api.on(UPLOADS, json([summary({ status: 'Published' })]));
    api.on(VIDEOS, json([myVideo({ status: 'Published' })]));
    await poll(15_000);
    expect(api.calls(VIDEOS)).toHaveLength(2);
    await advance(60_000);
    expect(api.calls(UPLOADS)).toHaveLength(polls);
    expect(screen.getByTestId('upload-status')).toHaveTextContent(/^Published$/);
  });

  it('Studio_blocks_a_second_upload_while_one_is_in_flight', async () => {
    vi.mocked(upload).mockImplementation((_id, _file, progress) => {
      progress(5, 25);
      return new Promise(() => {});
    });
    await open([myVideo()], []);

    choose('upload-file', file());
    await advance(0);

    expect(screen.getByTestId('upload-status')).toHaveTextContent(/^Uploading$/);
    expect(screen.getByTestId('upload-progress')).toHaveAttribute('value', '5');
    expect(screen.getByTestId('upload-progress')).toHaveAttribute('max', '25');
    expect(screen.queryByTestId('upload-file')).toBeNull();
    expect(screen.queryByTestId('resume-file')).toBeNull();
  });

  it('Studio_aborts_an_upload_when_destroyed', async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(upload).mockImplementation((_id, _file, _progress, s) => {
      signal = s;
      return new Promise(() => {});
    });
    const { api, unmount } = await open([myVideo()], []);
    choose('upload-file', file());
    await advance(0);
    const requests = api.requests.length;

    unmount();
    await advance(60_000);

    expect(signal?.aborted).toBe(true);
    expect(api.requests).toHaveLength(requests);
  });

  it('Studio_offers_webm_in_both_file_pickers', async () => {
    const draft = await open([myVideo()], []);
    expect(screen.getByTestId('upload-file')).toHaveAttribute('accept', ACCEPT);
    draft.unmount();

    await open([myVideo()], [summary()]);
    expect(screen.getByTestId('resume-file')).toHaveAttribute('accept', ACCEPT);
  });

  it('Studio_says_what_each_failure_code_means', async () => {
    for (const code of ['encode-failed', 'timed-out', 'retries-exhausted', 'size-mismatch']) {
      const { unmount } = await open([myVideo()], [summary({ status: 'Failed', failureReason: code })]);
      const text = screen.getByTestId('failure-reason').textContent;
      expect(text, code).not.toContain(code);
      expect(text.length, code).toBeGreaterThan(20);
      unmount();
    }
  });

  it('Cancel_expires_the_upload_and_offers_a_new_file', async () => {
    const { api } = await open([myVideo()], [summary()]);
    expect(screen.getByTestId('resume-file')).toBeInTheDocument();
    api.on(CANCEL, noContent());
    // The upload is Expired now (Media's cancel), and the studio offers a new upload for that status.
    api.on(UPLOADS, json([summary({ status: 'Expired', failureReason: 'cancelled' })]));

    click('cancel-upload');
    await advance(0);

    expect(api.calls(CANCEL)).toHaveLength(1);
    expect(api.calls(UPLOADS)).toHaveLength(2);
    expect(screen.getByTestId('upload-file')).toBeInTheDocument();
    expect(screen.queryByTestId('resume-file')).toBeNull();
    expect(screen.queryByTestId('cancel-upload')).toBeNull();
  });

  it('Cancel_is_offered_after_the_upload_is_lost', async () => {
    vi.mocked(resume).mockRejectedValue(
      new ApiError(409, { type: 'urn:newstore:problem:upload-lost', title: 'Upload lost', status: 409 }),
    );
    const { api } = await open([myVideo()], [summary()]);
    choose('resume-file', file());
    await advance(0);

    expect(screen.getByTestId('upload-error')).toHaveTextContent('Storage lost this upload. It must start over.');
    api.on(CANCEL, noContent());
    api.on(UPLOADS, json([summary({ status: 'Expired', failureReason: 'cancelled' })]));
    click('cancel-upload');
    await advance(0);

    expect(screen.getByTestId('upload-file')).toBeInTheDocument();
    expect(screen.queryByTestId('upload-error')).toBeNull();
  });

  it('Cancel_aborts_the_run_in_flight_first', async () => {
    let signal: AbortSignal | undefined;
    let cancelsWhenAborted = -1;
    vi.mocked(resume).mockImplementation((_upload, _file, _progress, s) => {
      signal = s;
      return new Promise((_, reject) =>
        s?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError'))),
      );
    });
    const { api } = await open([myVideo()], [summary()]);
    choose('resume-file', file());
    await advance(0);
    expect(screen.getByTestId('upload-progress')).toBeInTheDocument();
    signal?.addEventListener('abort', () => (cancelsWhenAborted = api.calls(CANCEL).length));
    api.on(CANCEL, noContent());
    api.on(UPLOADS, json([summary({ status: 'Expired', failureReason: 'cancelled' })]));

    click('cancel-upload');
    await advance(0);

    expect(signal?.aborted).toBe(true);
    // The run stopped before the DELETE left, so no part PUT goes on after the upload is gone.
    expect(cancelsWhenAborted).toBe(0);
    expect(api.calls(CANCEL)).toHaveLength(1);
    expect(screen.getByTestId('upload-file')).toBeInTheDocument();
    expect(screen.queryByTestId('upload-progress')).toBeNull();
    // The abort is the creator's own choice, so it is not shown as a failure.
    expect(screen.queryByTestId('upload-error')).toBeNull();
  });

  it('A_new_upload_can_be_cancelled_while_it_runs', async () => {
    vi.mocked(upload).mockImplementation((_id, _file, progress, s) => {
      // The uploader's first report: Media has created the upload, so its list has it now.
      progress(0, 25);
      return new Promise((_, reject) =>
        s?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError'))),
      );
    });
    const { api } = await open([myVideo()], []);
    api.on(UPLOADS, json([summary()]));

    choose('upload-file', file());
    await advance(0);

    // The list was read again when the run started, so the row knows the upload it can cancel.
    expect(api.calls(UPLOADS)).toHaveLength(2);
    expect(screen.getByTestId('upload-progress')).toBeInTheDocument();
    expect(screen.queryByTestId('resume-file')).toBeNull();
    api.on(CANCEL, noContent());
    api.on(UPLOADS, json([summary({ status: 'Expired', failureReason: 'cancelled' })]));

    click('cancel-upload');
    await advance(0);

    expect(api.calls(CANCEL)).toHaveLength(1);
    expect(screen.getByTestId('upload-status')).toHaveTextContent(/^Expired$/);
    expect(screen.queryByTestId('upload-progress')).toBeNull();
    expect(screen.queryByTestId('upload-error')).toBeNull();
  });

  it('A_resumed_upload_is_already_listed_so_the_list_is_not_read_when_it_starts', async () => {
    vi.mocked(resume).mockImplementation((_upload, _file, progress) => {
      progress(10, 25);
      return new Promise(() => {});
    });
    const { api } = await open([myVideo()], [summary()]);

    choose('resume-file', file());
    await advance(0);

    expect(screen.getByTestId('upload-progress')).toHaveAttribute('value', '10');
    expect(api.calls(UPLOADS)).toHaveLength(1);
  });

  it('Studio_shows_resume_and_the_error_after_a_part_fails_for_good', async () => {
    vi.mocked(resume).mockRejectedValue(new PartError(400));
    const { api } = await open([myVideo()], [summary()]);
    choose('resume-file', file());
    await advance(0);

    expect(api.calls(UPLOADS)).toHaveLength(2);
    expect(screen.queryByTestId('upload-progress')).toBeNull();
    expect(screen.getByTestId('resume-file')).toBeInTheDocument();
    expect(screen.getByTestId('upload-error')).toHaveTextContent('The upload failed. Try again.');
    expect(screen.getByTestId('upload-error')).toHaveAttribute('role', 'alert');
  });

  it('Studio_stops_polling_when_destroyed', async () => {
    const { api, unmount } = await open([myVideo()], [summary({ status: 'Processing' })]);

    unmount();
    await advance(60_000);

    expect(api.calls(UPLOADS)).toHaveLength(1);
  });

  // Not in the Angular spec: the brief's other behaviours, and the React page's own states.
  it('Create_is_disabled_while_the_title_is_blank', async () => {
    await open([], []);
    expect(screen.getByTestId('create-video')).toBeDisabled();

    type('new-video-title', '   ');
    expect(screen.getByTestId('create-video')).toBeDisabled();
    type('new-video-title', '   x');
    expect(screen.getByTestId('create-video')).toBeEnabled();
  });

  it('Studio_says_when_creating_failed_and_keeps_the_fields', async () => {
    const { api } = await open([], []);
    type('new-video-title', 'Sourdough');
    api.on(CREATE, problem(503, { title: 'Service unavailable' }));
    click('create-video');
    await advance(0);

    expect(screen.getByRole('alert')).toHaveTextContent('Could not create the video. Try again.');
    expect(screen.getByTestId('new-video-title')).toHaveValue('Sourdough');
  });

  it('Create_shows_the_title_of_a_problem_the_request_caused', async () => {
    const { api } = await open([], []);
    type('new-video-title', 'Sourdough');
    const refusedWith = async (answer: Response) => {
      api.on(CREATE, answer);
      click('create-video');
      await advance(0);
      return screen.getByRole('alert').textContent;
    };

    // A 4xx says what was wrong with this request: its title is shown.
    expect(await refusedWith(problem(403, { title: 'Only a creator may add videos.' }))).toBe(
      'Only a creator may add videos.',
    );
    expect(await refusedWith(problem(409, { type: 'urn:newstore:problem:other', title: 'Something else.' }))).toBe(
      'Something else.',
    );
    // No title, a 401 (the shell already says the session ended), a 5xx or no answer: the studio's own sentence.
    expect(await refusedWith(problem(400))).toBe('Could not create the video. Try again.');
    expect(await refusedWith(problem(401, { type: 'urn:newstore:problem:session-expired', title: 'Ended.' }))).toBe(
      'Could not create the video. Try again.',
    );
    expect(await refusedWith(problem(502, { title: 'Bad gateway' }))).toBe('Could not create the video. Try again.');
  });

  it('Studio_says_when_there_are_no_videos', async () => {
    await open([], []);

    expect(screen.getByText('You have no videos yet.')).toBeInTheDocument();
  });

  it('Studio_says_when_the_videos_did_not_load', async () => {
    const api = fakeApi();
    api.on(VIDEOS, problem(503));
    api.on(UPLOADS, json([]));
    renderPage(<StudioPage />, { path: '/studio' });
    await advance(0);

    expect(screen.getByRole('alert')).toHaveTextContent('Could not load your videos.');
    expect(screen.queryByText('You have no videos yet.')).toBeNull();
  });

  it('Studio_offers_no_file_until_the_uploads_have_loaded', async () => {
    const api = fakeApi();
    api.on(VIDEOS, json([myVideo()]));
    api.on(UPLOADS, problem(503));
    renderPage(<StudioPage />, { path: '/studio' });
    await advance(0);

    // Without its upload a row would say Draft and offer a file for a video that may already have one.
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load your videos.');
    expect(screen.queryByTestId('studio-row')).toBeNull();
    expect(screen.queryByTestId('upload-file')).toBeNull();

    // Try again reads what failed, and only that.
    api.on(UPLOADS, json([summary({ status: 'Published' })]));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await advance(0);

    expect(screen.getByTestId('upload-status')).toHaveTextContent(/^Published$/);
    expect(screen.queryByTestId('upload-file')).toBeNull();
    expect(api.calls(VIDEOS)).toHaveLength(1);
    expect(api.calls(UPLOADS)).toHaveLength(2);
  });

  it('Studio_keeps_the_videos_when_a_reload_fails', async () => {
    const { api } = await open([myVideo()], []);
    type('new-video-title', 'Rye');
    api.on(CREATE, json(myVideo({ id: 'v2', title: 'Rye' }), 201));
    api.on(VIDEOS, problem(503));
    click('create-video');
    await advance(0);

    expect(api.calls(VIDEOS)).toHaveLength(2);
    expect(screen.getByText('Could not load your videos.')).toBeInTheDocument();
    expect(screen.getByTestId('studio-row')).toHaveAttribute('data-video-id', 'v1');
  });

  it('Studio_keeps_the_last_uploads_when_a_poll_fails', async () => {
    const { api } = await open([myVideo()], [summary({ status: 'Processing' })]);

    api.on(UPLOADS, problem(503));
    await advance(5000);
    expect(api.calls(UPLOADS)).toHaveLength(2);
    expect(screen.getByTestId('upload-status')).toHaveTextContent(/^Processing$/);

    // The next poll still comes, and its answer is shown.
    api.on(UPLOADS, json([summary({ status: 'Published' })]));
    await advance(5000);
    expect(screen.getByTestId('upload-status')).toHaveTextContent(/^Published$/);
  });

  it('Studio_shows_the_uploaders_own_message_and_storage_problems', async () => {
    vi.mocked(resume).mockRejectedValueOnce(new Error('Choose the same file you started with'));
    vi.mocked(resume).mockRejectedValueOnce(
      new ApiError(503, { type: 'urn:newstore:problem:storage-unavailable', status: 503 }),
    );
    await open([myVideo()], [summary()]);

    choose('resume-file', file());
    await advance(0);
    expect(screen.getByTestId('upload-error')).toHaveTextContent(/^Choose the same file you started with$/);

    choose('resume-file', file());
    await advance(0);
    expect(screen.getByTestId('upload-error')).toHaveTextContent(/^Storage is not reachable. Try again later.$/);
  });
});
