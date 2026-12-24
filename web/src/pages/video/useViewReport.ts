import { useRef, type SyntheticEvent } from 'react';
import { api } from '../../api/endpoints';

/** The playback that makes a view (the design, section 4): 10 seconds, or the whole of a shorter video. */
export const VIEW_AFTER_SECONDS = 10;

/** The seconds of the video played so far: the length of every range in `played`, so a seek adds nothing. */
function playedSeconds(played: TimeRanges): number {
  let total = 0;
  for (let i = 0; i < played.length; i++) {
    total += played.end(i) - played.start(i);
  }
  return total;
}

/**
 * Reports one view of `videoId` to Community once per visit: when the player has played 10 seconds of it, or when a
 * shorter video ends. Played time, not time on the page: the browser's `played` holds the ranges the video actually
 * played through, without the jumps of a seek, and a paused video fires no `timeupdate`. Spread the handlers on the
 * `<video>`.
 *
 * A view is counted on a best-effort basis (Community answers 202 and drops what it cannot count), so a failed call
 * shows nothing and is not sent again. Another video in the same page (Up next) is another visit.
 */
export function useViewReport(videoId: string) {
  /** The video whose view this visit has sent. */
  const reported = useRef<string | null>(null);

  const report = () => {
    if (reported.current === videoId) {
      return;
    }
    reported.current = videoId;
    api.videos.reportView(videoId).catch(() => {});
  };

  return {
    onTimeUpdate: (event: SyntheticEvent<HTMLVideoElement>) => {
      if (playedSeconds(event.currentTarget.played) >= VIEW_AFTER_SECONDS) {
        report();
      }
    },
    onEnded: (event: SyntheticEvent<HTMLVideoElement>) => {
      if (event.currentTarget.duration < VIEW_AFTER_SECONDS) {
        report();
      }
    },
  };
}
