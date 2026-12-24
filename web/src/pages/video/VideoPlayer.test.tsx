import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoPlayer } from './VideoPlayer';

type Listener = (...args: unknown[]) => void;

// hls.js needs a browser with Media Source Extensions; jsdom has none. The fake records what the player does with it.
const hls = vi.hoisted(() => {
  const state = { supported: true, failToLoad: false, instances: [] as FakeHls[], FakeHls: undefined as unknown };
  class FakeHls {
    static Events = { MANIFEST_PARSED: 'hlsManifestParsed', ERROR: 'hlsError' };
    static isSupported = () => state.supported;
    levels = [{ height: 360 }, { height: 720 }];
    currentLevel = -1;
    loadSource = vi.fn<(url: string) => void>();
    attachMedia = vi.fn<(media: HTMLMediaElement) => void>();
    destroy = vi.fn<() => void>();
    on = vi.fn<(event: string, listener: Listener) => void>();
    constructor() {
      state.instances.push(this);
    }
    /** What the player registered for `event`, to call as hls.js would. */
    listener(event: string): Listener {
      const call = this.on.mock.calls.find(([name]) => name === event);
      if (!call) {
        throw new Error(`The player did not listen to ${event}.`);
      }
      return call[1];
    }
  }
  state.FakeHls = FakeHls;
  return state;
});

// A getter that throws makes `import('hls.js').then(({ default: Hls }) => ...)` reject, as a chunk that fails to load does.
vi.mock('hls.js', () => ({
  get default() {
    if (hls.failToLoad) {
      throw new Error('Failed to fetch dynamically imported module');
    }
    return hls.FakeHls;
  },
}));

const SRC = 'http://localhost:4566/newstore-media/hls/v1/master.m3u8';
const player = () => screen.getByTestId('player') as HTMLVideoElement;

/** The one hls.js the player made, once `import('hls.js')` has resolved. */
async function onlyInstance() {
  await waitFor(() => expect(hls.instances).toHaveLength(1));
  return hls.instances[0]!;
}

describe('player', () => {
  beforeEach(() => {
    hls.supported = true;
    hls.failToLoad = false;
    hls.instances.length = 0;
  });
  afterEach(() => vi.restoreAllMocks());

  it('Player_loads_the_playback_url_with_hls_js_and_destroys_it', async () => {
    const view = render(<VideoPlayer src={SRC} title="Sourdough" />);

    const instance = await onlyInstance();
    expect(instance.loadSource).toHaveBeenCalledWith(SRC);
    expect(instance.attachMedia).toHaveBeenCalledWith(player());
    expect(player()).toHaveAttribute('controls');
    expect(screen.queryByTestId('player-error')).toBeNull();

    view.unmount();
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });

  it('Player_uses_native_hls_when_hls_js_is_unsupported_and_errors_otherwise', async () => {
    hls.supported = false;
    const canPlayType = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    const native = render(<VideoPlayer src="http://x/master.m3u8" title="Sourdough" />);
    await waitFor(() => expect(player().src).toBe('http://x/master.m3u8'));
    expect(hls.instances).toHaveLength(0);
    expect(screen.queryByTestId('player-error')).toBeNull();
    native.unmount();

    canPlayType.mockReturnValue('');
    render(<VideoPlayer src={SRC} title="Sourdough" />);
    expect(await screen.findByTestId('player-error')).toHaveTextContent('This browser cannot play this video.');
  });

  it('Quality_menu_lists_the_variants_and_switches', async () => {
    const user = userEvent.setup();
    render(<VideoPlayer src={SRC} title="Sourdough" />);
    const instance = await onlyInstance();
    expect(screen.queryByTestId('quality')).toBeNull();

    act(() => instance.listener('hlsManifestParsed')());

    const menu = screen.getByTestId('quality') as HTMLSelectElement;
    expect(menu).toHaveAccessibleName('Quality');
    expect(Array.from(menu.options, (o) => o.textContent)).toEqual(['Auto', '360p', '720p']);
    expect(Array.from(menu.options, (o) => o.value)).toEqual(['-1', '0', '1']);
    await user.selectOptions(menu, '1');
    expect(instance.currentLevel).toBe(1);
    await user.selectOptions(menu, '-1');
    expect(instance.currentLevel).toBe(-1);
  });

  it('Speed_sets_the_players_rate', async () => {
    const user = userEvent.setup();
    render(<VideoPlayer src={SRC} title="Sourdough" />);

    // Not hls.js's: the browser's own rate, there from the start.
    const speed = screen.getByTestId('speed') as HTMLSelectElement;
    expect(speed).toHaveAccessibleName('Speed');
    expect(Array.from(speed.options, (o) => o.value)).toEqual(['0.5', '0.75', '1', '1.25', '1.5', '2']);
    expect(speed.value).toBe('1');

    await user.selectOptions(speed, '1.5');
    expect(player().playbackRate).toBe(1.5);
    // The rate a new source starts at (the media element load algorithm), so the next video keeps it.
    expect(player().defaultPlaybackRate).toBe(1.5);

    // The browser's own controls can change it too: the menu follows, also to a rate it does not offer.
    act(() => {
      player().playbackRate = 0.5;
    });
    await waitFor(() => expect(speed.value).toBe('0.5'));
    act(() => {
      player().playbackRate = 1.75;
    });
    await waitFor(() => expect(speed.value).toBe('1.75'));
    expect(speed.selectedOptions[0]).toHaveTextContent('1.75×');
  });

  it('The_wide_toggle_asks_the_page_for_the_wide_mode', async () => {
    const user = userEvent.setup();
    const onWideChange = vi.fn<(wide: boolean) => void>();
    const view = render(<VideoPlayer src={SRC} title="Sourdough" wide={false} onWideChange={onWideChange} />);

    const toggle = screen.getByTestId('wide-toggle');
    expect(toggle).toHaveAccessibleName('Wide mode');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(onWideChange).toHaveBeenLastCalledWith(true);

    view.rerender(<VideoPlayer src={SRC} title="Sourdough" wide onWideChange={onWideChange} />);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(onWideChange).toHaveBeenLastCalledWith(false);
  });

  it('The_next_video_opens_after_5_seconds_unless_cancelled', async () => {
    // Plain fake timers: `shouldAdvanceTime` also moves the clock with real time, which blurs the 1 ms boundary at
    // 5 s on a busy machine (ARCHITECTURE.md, "Testing").
    vi.useFakeTimers();
    const open = vi.fn<() => void>();
    render(<VideoPlayer src={SRC} title="Sourdough" next={{ title: 'Rye', open }} />);
    expect(screen.queryByTestId('next-countdown')).toBeNull();

    // Cancelled: nothing opens, however long the viewer stays.
    fireEvent.ended(player());
    expect(screen.getByTestId('next-countdown')).toHaveTextContent('Up next in 5');
    expect(screen.getByText('Rye')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('next-cancel'));
    expect(screen.queryByTestId('next-countdown')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(open).not.toHaveBeenCalled();

    // Played again under the countdown: the viewer is staying.
    fireEvent.ended(player());
    fireEvent.play(player());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(open).not.toHaveBeenCalled();

    // Left alone: it counts down and opens the next video at 5 s, not before.
    fireEvent.ended(player());
    await act(() => vi.advanceTimersByTimeAsync(4_999));
    expect(screen.getByTestId('next-countdown')).toHaveTextContent('Up next in 1');
    expect(open).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('next-countdown')).toBeNull();
  });

  it('A_countdown_does_not_come_back_with_its_video', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const open = vi.fn<() => void>();
    const next = { title: 'Rye', open };
    const view = render(<VideoPlayer src={SRC} title="Sourdough" next={next} />);
    fireEvent.ended(player());
    expect(screen.getByTestId('next-countdown')).toBeInTheDocument();

    // Another video in the same player, then back (Back and Forward between two cached videos).
    view.rerender(<VideoPlayer src="http://x/other.m3u8" title="Rye" next={next} />);
    view.rerender(<VideoPlayer src={SRC} title="Sourdough" next={next} />);

    expect(screen.queryByTestId('next-countdown')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(open).not.toHaveBeenCalled();
  });

  it('Player_shows_an_error_and_frees_hls_js_after_a_fatal_error', async () => {
    const view = render(<VideoPlayer src={SRC} title="Sourdough" />);
    const instance = await onlyInstance();
    act(() => instance.listener('hlsManifestParsed')());
    const onError = instance.listener('hlsError');

    act(() => onError('hlsError', { fatal: false }));
    expect(screen.queryByTestId('player-error')).toBeNull();

    act(() => onError('hlsError', { fatal: true }));
    expect(screen.getByTestId('player-error')).toBeInTheDocument();
    expect(screen.queryByTestId('quality')).toBeNull();
    expect(instance.destroy).toHaveBeenCalledTimes(1);

    // Already freed: leaving the page does not destroy it a second time.
    view.unmount();
    expect(instance.destroy).toHaveBeenCalledTimes(1);
  });

  it('Player_shows_an_error_when_the_hls_js_chunk_fails_to_load', async () => {
    hls.failToLoad = true;
    render(<VideoPlayer src={SRC} title="Sourdough" />);

    expect(await screen.findByTestId('player-error')).toBeInTheDocument();
    expect(hls.instances).toHaveLength(0);
  });

  it('A_new_source_destroys_the_old_hls_js_and_loads_the_new_one', async () => {
    const view = render(<VideoPlayer src={SRC} title="Sourdough" />);
    const first = await onlyInstance();

    view.rerender(<VideoPlayer src="http://x/other.m3u8" title="Sourdough" />);

    await waitFor(() => expect(hls.instances).toHaveLength(2));
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(hls.instances[1]!.loadSource).toHaveBeenCalledWith('http://x/other.m3u8');
  });

  it('Leaving_before_hls_js_has_loaded_starts_nothing', async () => {
    const view = render(<VideoPlayer src={SRC} title="Sourdough" />);
    view.unmount();

    await vi.dynamicImportSettled();

    expect(hls.instances).toHaveLength(0);
  });
});
