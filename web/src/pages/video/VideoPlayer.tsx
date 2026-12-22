import type Hls from 'hls.js';
import { useEffect, useId, useRef, useState } from 'react';
import { Select } from '../../ui/Field';
import { Notice } from '../../ui/Notice';

export interface VideoPlayerProps {
  /** The HLS master playlist. */
  src: string;
  /** The video's title: the player's accessible name, so a screen reader says which video this is. */
  title: string;
  /** The picture shown before the video starts. */
  poster?: string | null;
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
 */
export function VideoPlayer({ src, title, poster }: VideoPlayerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const hls = useRef<Hls | null>(null);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const qualityId = useId();

  const current = playback?.src === src ? playback : null;
  const failed = current?.failed ?? false;
  const heights = current?.heights ?? [];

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

  /** `-1` is Auto: hls.js picks the variant by bandwidth. Any other value pins the variant at that index of `hls.levels`. */
  const choose = (value: string) => {
    if (hls.current) {
      hls.current.currentLevel = Number(value);
    }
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
        />
        {failed && (
          <div className="absolute inset-0 grid animate-fade-in place-items-center bg-black/75 p-4 backdrop-blur-sm">
            <Notice tone="danger" data-testid="player-error" className="max-w-sm">
              This browser cannot play this video.
            </Notice>
          </div>
        )}
      </div>
      {/* The player's own bar, under the picture: it appears once hls.js has read the variants. */}
      {heights.length > 0 && (
        <div className="flex items-center justify-end gap-3 border-t border-line bg-surface px-3 py-2 sm:px-4">
          <label htmlFor={qualityId} className="text-sm font-medium text-ink-muted">
            Quality
          </label>
          <div className="w-32">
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
    </div>
  );
}
