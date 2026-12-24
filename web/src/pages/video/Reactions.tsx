import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/endpoints';
import type { Reaction } from '../../api/models';
import { queries } from '../../api/queries';
import { session } from '../../auth/session';
import { formatCount } from '../../ui/format';
import { Notice } from '../../ui/Notice';
import { ThumbDownIcon, ThumbUpIcon } from './icons';
import { useOptimisticWrite, type Social } from './social';

const likeOf = (reaction: Reaction | null) => (reaction === 'like' ? 1 : 0);

const HALF =
  'group flex h-full items-center gap-2 px-3.5 text-sm font-semibold text-ink-muted transition-colors ' +
  'duration-(--duration-fast) hover:bg-hover hover:text-ink aria-pressed:text-ink disabled:pointer-events-none ' +
  'disabled:opacity-45';

/**
 * Like and dislike, one pill. The like count is public: Catalog's `likes`, with no number while Catalog does not send
 * it; the dislike count is the creator's alone (the design, section 4). A click shows the new state and count at once,
 * in the video's own cache entries (`setQueryData`: invalidating the video's key would read its editions and "Up next"
 * again too), and goes back with the problem's title when Community refuses. Pressing the pressed one takes it back.
 */
export function Reactions({ videoId, likes, social }: { videoId: string; likes: number | undefined; social: Social }) {
  const queryClient = useQueryClient();
  const write = useOptimisticWrite<Reaction | null>({
    scope: `reaction:${videoId}`,
    send: (to) => (to ? api.videos.setReaction(videoId, to) : api.videos.removeReaction(videoId)),
    show: (to, from) => {
      queryClient.setQueryData(queries.videoMe(videoId).queryKey, (me) => me && { ...me, reaction: to });
      queryClient.setQueryData(queries.video(videoId).queryKey, (video) =>
        video?.likes === undefined ? video : { ...video, likes: video.likes + likeOf(to) - likeOf(from) },
      );
    },
  });
  const current = social.state === 'on' ? social.me.reaction : null;
  const disabled = social.state === 'waiting' || social.state === 'off';
  const press = (value: Reaction) => {
    if (social.state === 'signed-out') {
      session.signIn();
    } else {
      write.change(current, current === value ? null : value);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex h-10 items-center overflow-hidden rounded-full border border-line bg-raised">
        <button
          type="button"
          data-testid="like"
          aria-pressed={current === 'like'}
          disabled={disabled}
          onClick={() => press('like')}
          className={HALF}
        >
          <ThumbUpIcon className="size-5 group-aria-pressed:fill-current" />
          <span className="sr-only">Like</span>
          {likes !== undefined && (
            <span data-testid="like-count" className="tabular">
              {formatCount(likes)}
            </span>
          )}
        </button>
        <span aria-hidden="true" className="h-6 w-px bg-line" />
        <button
          type="button"
          data-testid="dislike"
          aria-pressed={current === 'dislike'}
          disabled={disabled}
          onClick={() => press('dislike')}
          className={HALF}
        >
          <ThumbDownIcon className="size-5 group-aria-pressed:fill-current" />
          <span className="sr-only">Dislike</span>
        </button>
      </div>
      {write.failure && <Notice tone="danger">{write.failure}</Notice>}
    </div>
  );
}
