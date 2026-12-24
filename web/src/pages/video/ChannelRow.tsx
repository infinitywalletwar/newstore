import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../../api/endpoints';
import type { Channel } from '../../api/models';
import { queries } from '../../api/queries';
import { session } from '../../auth/session';
import { Avatar } from '../../ui/Avatar';
import { Button } from '../../ui/Button';
import { formatCount } from '../../ui/format';
import { CheckIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { useOptimisticWrite, type Social } from './social';

export interface ChannelRowProps {
  videoId: string;
  channel: Channel & { subscribers?: number };
  /** The viewer's own channel: no Subscribe, which Community would refuse (409 `own-channel`). */
  own: boolean;
  social: Social;
}

/**
 * The video's channel: its name (a link to its page), its subscribers when Catalog sends the count, and Subscribe. A
 * click shows the new state at once, in the video's `me` entry, and goes back with the problem's title when Community
 * refuses. Either way the left menu's list of followed channels is read again.
 */
export function ChannelRow({ videoId, channel, own, social }: ChannelRowProps) {
  const queryClient = useQueryClient();
  const write = useOptimisticWrite<boolean>({
    scope: `subscription:${channel.id}`,
    send: (to) => (to ? api.channels.subscribe(channel.id) : api.channels.unsubscribe(channel.id)),
    show: (to) => queryClient.setQueryData(queries.videoMe(videoId).queryKey, (me) => me && { ...me, subscribed: to }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: queries.mySubscriptions().queryKey }),
  });
  const subscribed = social.state === 'on' && social.me.subscribed;
  const { subscribers } = channel;
  const press = () => {
    if (social.state === 'signed-out') {
      session.signIn();
    } else {
      write.change(subscribed, !subscribed);
    }
  };

  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar name={channel.name} />
        <div className="min-w-0">
          <p className="truncate text-base font-semibold text-ink">
            <Link
              to={`/channels/${channel.slug}`}
              data-testid="channel-link"
              className="rounded-sm underline-offset-2 hover:underline"
            >
              {channel.name}
            </Link>
          </p>
          {subscribers !== undefined && (
            <p data-testid="subscriber-count" className="tabular text-sm text-ink-muted">
              {formatCount(subscribers)} {subscribers === 1 ? 'subscriber' : 'subscribers'}
            </p>
          )}
        </div>
        {!own && (
          <Button
            data-testid="subscribe"
            variant={subscribed ? 'ghost' : 'secondary'}
            leading={subscribed ? <CheckIcon className="size-4" /> : undefined}
            disabled={social.state === 'waiting' || social.state === 'off'}
            onClick={press}
            className="ml-2"
          >
            {subscribed ? 'Subscribed' : 'Subscribe'}
          </Button>
        )}
      </div>
      {write.failure && <Notice tone="danger">{write.failure}</Notice>}
    </div>
  );
}
