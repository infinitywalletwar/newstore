import { useState } from 'react';
import { cx } from './cx';
import { formatDuration, hueOf } from './format';
import { FilmIcon } from './icons';

export interface VideoCoverProps {
  /** The thumbnail's URL, or null until the video has been processed. */
  src: string | null;
  /** The video's id: the colour of a cover without a picture is always the same for the same video. */
  seed: string;
  /** Shown in the corner when given. */
  durationSeconds?: number;
  /** The `data-testid` of the `<img>`, which exists only when there is a picture. */
  imageTestId?: string;
  className?: string;
}

/**
 * A video's 16:9 cover. Without a picture (or when it fails to load) it is a quiet gradient with a film icon, so a
 * grid of covers never has a hole. The picture is decoration (`alt=""`): the title next to it names the video.
 * Put `group` on the card to make the picture zoom slightly when the card is hovered.
 */
export function VideoCover({ src, seed, durationSeconds, imageTestId, className }: VideoCoverProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const hue = hueOf(seed);
  const showImage = src !== null && src !== failedSrc;
  return (
    <div
      className={cx(
        'relative aspect-video overflow-hidden rounded-lg bg-surface ring-1 ring-white/6 ring-inset',
        className,
      )}
      style={{ backgroundImage: `linear-gradient(135deg, hsl(${hue} 38% 20%), hsl(${(hue + 50) % 360} 45% 9%))` }}
    >
      {showImage ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          data-testid={imageTestId}
          onError={() => setFailedSrc(src)}
          className="size-full object-cover transition-transform duration-(--duration-slow) ease-out group-hover:scale-[1.04]"
        />
      ) : (
        <FilmIcon className="absolute top-1/2 left-1/2 size-9 -translate-1/2 text-white/25" />
      )}
      {durationSeconds !== undefined && (
        <span className="tabular absolute right-2 bottom-2 rounded-sm bg-black/75 px-1.5 py-0.5 text-xs font-semibold text-white backdrop-blur-sm">
          {formatDuration(durationSeconds)}
        </span>
      )}
    </div>
  );
}
