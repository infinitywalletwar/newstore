import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fakeApi, problem } from '../../test/fake-api';
import { useViewReport } from './useViewReport';

/** The `<video>` of the page's player, with only what the report listens to. */
function Player({ videoId }: { videoId: string }) {
  return <video data-testid="player" {...useViewReport(videoId)} />;
}

const player = () => screen.getByTestId('player') as HTMLVideoElement;

/**
 * jsdom plays nothing: its `played` is always empty and its `duration` NaN. A test sets what a browser would report,
 * the ranges played so far and the length, then fires the event the browser would fire.
 */
function playback({ played, duration = 600 }: { played: [number, number][]; duration?: number }) {
  const ranges = { length: played.length, start: (i: number) => played[i]![0], end: (i: number) => played[i]![1] };
  Object.defineProperty(player(), 'played', { configurable: true, get: () => ranges });
  Object.defineProperty(player(), 'duration', { configurable: true, get: () => duration });
}

const VIEWS = 'POST /api/videos/v1/views';
const accepted = () => new Response(null, { status: 202 });

describe('view report', () => {
  it('A_view_is_reported_after_10_seconds_of_playback', () => {
    const server = fakeApi();
    server.on(VIEWS, accepted());
    render(<Player videoId="v1" />);

    playback({ played: [[0, 9.9]] });
    fireEvent.timeUpdate(player());
    expect(server.calls(VIEWS)).toHaveLength(0);

    playback({ played: [[0, 10]] });
    fireEvent.timeUpdate(player());
    expect(server.calls(VIEWS)).toHaveLength(1);
  });

  it('A_paused_video_does_not_reach_the_10_seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = fakeApi();
    server.on(VIEWS, accepted());
    render(<Player videoId="v1" />);

    fireEvent.play(player());
    playback({ played: [[0, 6]] });
    fireEvent.timeUpdate(player());
    fireEvent.pause(player());
    // A paused video fires no `timeupdate`: a minute on the page is not a minute of playback.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.calls(VIEWS)).toHaveLength(0);

    // A jump is not playback either: 6 s, a seek, then 4 s more make the 10.
    fireEvent.play(player());
    playback({
      played: [
        [0, 6],
        [120, 123.9],
      ],
    });
    fireEvent.timeUpdate(player());
    expect(server.calls(VIEWS)).toHaveLength(0);
    playback({
      played: [
        [0, 6],
        [120, 124],
      ],
    });
    fireEvent.timeUpdate(player());
    expect(server.calls(VIEWS)).toHaveLength(1);
  });

  it('A_shorter_video_reports_at_its_end', () => {
    const server = fakeApi();
    server.on(VIEWS, accepted());
    const longer = render(<Player videoId="v1" />);

    // A longer video that ends before 10 s of playback (the viewer jumped to its end) counts nothing.
    playback({ played: [[590, 596]], duration: 600 });
    fireEvent.ended(player());
    expect(server.calls(VIEWS)).toHaveLength(0);
    longer.unmount();

    render(<Player videoId="v1" />);
    playback({ played: [[0, 8]], duration: 8 });
    fireEvent.timeUpdate(player());
    expect(server.calls(VIEWS)).toHaveLength(0);
    fireEvent.ended(player());
    expect(server.calls(VIEWS)).toHaveLength(1);
  });

  it('A_view_is_reported_once_per_visit', () => {
    const server = fakeApi();
    server.on(VIEWS, accepted());
    server.on('POST /api/videos/v2/views', accepted());
    const view = render(<Player videoId="v1" />);

    playback({ played: [[0, 10]], duration: 12 });
    fireEvent.timeUpdate(player());
    playback({ played: [[0, 12]], duration: 12 });
    fireEvent.timeUpdate(player());
    fireEvent.ended(player());
    // Played again from the start: still the same visit.
    fireEvent.timeUpdate(player());
    expect(server.calls(VIEWS)).toHaveLength(1);

    // "Up next" opens another video in the same page: a new visit, of that video.
    view.rerender(<Player videoId="v2" />);
    playback({ played: [[0, 10]] });
    fireEvent.timeUpdate(player());
    expect(server.calls('POST /api/videos/v2/views')).toHaveLength(1);
    expect(server.calls(VIEWS)).toHaveLength(1);
  });

  it('A_failed_view_call_shows_nothing', async () => {
    const server = fakeApi();
    const call = server.hold(VIEWS);
    render(<Player videoId="v1" />);
    playback({ played: [[0, 10]] });
    fireEvent.timeUpdate(player());

    await call.request;
    const answer = problem(503, { title: 'The service is not available.' });
    call.respond(answer);
    // Read, the answer has become the call's error. A failure the hook let through would be an unhandled rejection, which
    // Vitest reports and fails the run for (measured: "Vitest caught 1 unhandled error during the test run").
    await vi.waitFor(() => expect(answer.bodyUsed).toBe(true));

    expect(screen.queryByRole('alert')).toBeNull();
    // Not asked again: a view that could not be counted is not worth a second call.
    fireEvent.timeUpdate(player());
    expect(server.calls(VIEWS)).toHaveLength(1);
  });
});
