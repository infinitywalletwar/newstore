import type Hls from 'hls.js';
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactEventHandler } from 'react';
import { Button } from '../../ui/Button';
import { Select } from '../../ui/Field';
import { Notice } from '../../ui/Notice';
import { WideIcon } from './icons';

/** The rates the speed menu offers (the design, section 8). */
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
/** How long the next video waits after this one ends. */
export const NEXT_AFTER_SECONDS = 5;

export interface VideoPlayerProps {
  /** The HLS master playlist. */
  src: string;
  /** The video's title: the player's accessible name, so a screen reader says which video this is. */
  title: string;
  /** The picture shown before the video starts. */
  poster?: string | null;
  /** The page lays the player over both of its columns. The toggle is there only with `onWideChange`. */
  wide?: boolean;
  onWideChange?: (wide: boolean) => void;
  /** What "Up next" opens when this video ends, after a countdown the viewer can cancel. */
  next?: { title: string; open: () => void } | null;
  /** The `<video>`'s own events, for the page's view report. */
  onTimeUpdate?: ReactEventHandler<HTMLVideoElement>;
  onEnded?: ReactEventHandler<HTMLVideoElement>;
}

/** What the current `src` turned out to be. It carries its `src`, so a new one starts clean without an extra render. */
interface Playback {
  src: string;
  failed: boolean;
  /** The heights of the variants hls.js found in the playlist, in the order of `hls.levels`. */
  heights: number[];
}

/**
 * Plays an HLS master playlist. The order matters (hls.js's README: check `Hls.isSupported()` first): hls.js through
 * Media Source Extensions where the browser has them, the browser's own HLS (Safari) otherwise, an error when it has
 * neither. hls.js is loaded with `import()`, so it is a chunk of its own that only a page with a player downloads.
 *
 * The `<video>` is the `player` itself: tests/e2e calls `play()` on it, so the stream is attached without a click.
 * Under it, the player's bar: the speed, the quality once hls.js has read the variants, and the wide mode.
 */
export function VideoPlayer({
  src,
  title,
  poster,
  wide = false,
  onWideChange,
  next,
  onTimeUpdate,
  onEnded,
}: VideoPlayerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const hls = useRef<Hls | null>(null);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const [rate, setRate] = useState(1);
  /** The countdown to the next video, in seconds left, for the `src` that ended. */
  const [ending, setEnding] = useState<{ src: string; left: number } | null>(null);
  const qualityId = useId();
  const speedId = useId();

  const current = playback?.src === src ? playback : null;
  const failed = current?.failed ?? false;
  const heights = current?.heights ?? [];
  // A countdown belongs to the source that ended: a new one drops it, so coming back to that source starts none.
  // (React's "storing information from previous renders": a state set while rendering, guarded so it runs once.)
  if (ending && ending.src !== src) {
    setEnding(null);
  }
  const left = ending?.src === src ? ending.left : null;
  // The browser's own controls offer other rates (MDN lists no `controlslist` value that removes them): the menu
  // shows whatever plays, adding it to the list when it is not one of ours.
  const speeds = SPEEDS.includes(rate) ? SPEEDS : [...SPEEDS, rate].sort((a, b) => a - b);
  const counting = left !== null;

  useEffect(() => {
    const element = video.current;
    if (!element) {
      return;
    }
    // The cleanup runs before the effect runs again (a new `src`) and when the player leaves the page; `cancelled`
    // covers a cleanup that comes while hls.js is still loading.
    let cancelled = false;
    const release = () => {
      hls.current?.destroy();
      hls.current = null;
    };
    const fail = () => setPlayback({ src, failed: true, heights: [] });

    import('hls.js')
      .then(({ default: Hls }) => {
        if (cancelled) {
          return;
        }
        if (Hls.isSupported()) {
          const instance = new Hls();
          hls.current = instance;
          instance.on(Hls.Events.MANIFEST_PARSED, () =>
            setPlayback({ src, failed: false, heights: instance.levels.map((level) => level.height) }),
          );
          instance.on(Hls.Events.ERROR, (_event, data) => {
            // hls.js retries what it can by itself; a fatal error is one it gave up on.
            if (data.fatal) {
              release();
              fail();
            }
          });
          instance.loadSource(src);
          instance.attachMedia(element);
        } else if (element.canPlayType('application/vnd.apple.mpegurl')) {
          element.src = src;
        } else {
          fail();
        }
      })
      .catch(() => {
        // The chunk could not be loaded (offline, a deploy replaced it): an error, not a blank player.
        if (!cancelled) {
          fail();
        }
      });

    return () => {
      cancelled = true;
      release();
    };
  }, [src]);

  // Read when the countdown ends, not when it starts: the page may have a newer "Up next" by then.
  const openNext = useEffectEvent(() => next?.open());
  useEffect(() => {
    if (!counting) {
      return;
    }
    // One timer opens the next video at 5 s whatever the renders in between; the other only moves the number.
    const tick = setInterval(() => setEnding((e) => e && { ...e, left: e.left - 1 }), 1000);
    const open = setTimeout(() => {
      setEnding(null);
      openNext();
    }, NEXT_AFTER_SECONDS * 1000);
    return () => {
      clearInterval(tick);
      clearTimeout(open);
    };
  }, [counting, src]);

  /** `-1` is Auto: hls.js picks the variant by bandwidth. Any other value pins the variant at that index of `hls.levels`. */
  const choose = (value: string) => {
    if (hls.current) {
      hls.current.currentLevel = Number(value);
    }
  };

  /**
   * The browser's own rate, so it works with hls.js and with native HLS alike. The default rate too: a new source
   * starts at it (the media element load algorithm sets `playbackRate` to `defaultPlaybackRate`).
   */
  const changeRate = (value: number) => {
    if (video.current) {
      video.current.defaultPlaybackRate = value;
      video.current.playbackRate = value;
    }
    setRate(value);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-black shadow-card">
      <div className="relative">
        <video
          ref={video}
          data-testid="player"
          // `<video>` has no corresponding ARIA role and takes the global aria-* attributes (W3C, ARIA in HTML).
          aria-label={title}
          controls
          playsInline
          poster={poster ?? undefined}
          className="block aspect-video w-full bg-black"
          onTimeUpdate={onTimeUpdate}
          onEnded={(event) => {
            onEnded?.(event);
            if (next) {
              setEnding({ src, left: NEXT_AFTER_SECONDS });
            }
          }}
          // Played again (the keyboard can, under the countdown): the viewer is staying.
          onPlay={() => setEnding(null)}
          // The browser's own controls can change the rate too; the menu shows what plays.
          onRateChange={(event) => setRate(event.currentTarget.playbackRate)}
        />
        {failed && (
          <div className="absolute inset-0 grid animate-fade-in place-items-center bg-black/75 p-4 backdrop-blur-sm">
            <Notice tone="danger" data-testid="player-error" className="max-w-sm">
              This browser cannot play this video.
            </Notice>
          </div>
        )}
        {left !== null && next && (
          <div className="absolute inset-0 grid animate-fade-in place-items-center bg-black/75 p-4 text-center backdrop-blur-sm">
            <div className="flex max-w-sm flex-col items-center">
              <p data-testid="next-countdown" role="status" className="tabular text-sm text-ink-muted">
                Up next in {left}
              </p>
              <p className="mt-1 line-clamp-2 text-lg font-semibold text-ink">{next.title}</p>
              <Button data-testid="next-cancel" className="mt-4" onClick={() => setEnding(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
      {!failed && (
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-line bg-surface px-3 py-2 sm:px-4">
          <div className="flex items-center gap-2">
            <label htmlFor={speedId} className="text-sm font-medium text-ink-muted">
              Speed
            </label>
            <div className="w-28">
              <Select
                id={speedId}
                data-testid="speed"
                value={rate}
                onChange={(event) => changeRate(Number(event.target.value))}
              >
                {speeds.map((speed) => (
                  <option key={speed} value={speed}>
                    {speed === 1 ? 'Normal' : `${speed}×`}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          {/* Once hls.js has read the variants. */}
          {heights.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor={qualityId} className="text-sm font-medium text-ink-muted">
                Quality
              </label>
              <div className="w-28">
                <Select
                  id={qualityId}
                  data-testid="quality"
                  defaultValue="-1"
                  onChange={(event) => choose(event.target.value)}
                >
                  <option value="-1">Auto</option>
                  {heights.map((height, index) => (
                    <option key={index} value={index}>
                      {height}p
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          )}
          {/* Only where the page has two columns to lay the player over. */}
          {onWideChange && (
            <button
              type="button"
              data-testid="wide-toggle"
              aria-label="Wide mode"
              aria-pressed={wide}
              onClick={() => onWideChange(!wide)}
              className="grid size-10 place-items-center rounded-md text-ink-muted transition-colors duration-(--duration-fast) hover:bg-raised hover:text-ink aria-pressed:bg-raised aria-pressed:text-ink max-lg:hidden"
            >
              <WideIcon />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
