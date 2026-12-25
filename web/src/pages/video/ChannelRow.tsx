import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Channel } from '../../api/models';
import { queries } from '../../api/queries';
import { Avatar } from '../../ui/Avatar';
import { formatCount } from '../../ui/format';
import { Notice } from '../../ui/Notice';
import { SubscribeButton, useSubscribe } from '../../social/SubscribeButton';
import type { Social } from './social';

export interface ChannelRowProps {
  videoId: string;
  channel: Channel & { subscribers?: number };
  /**
   * The viewer's own channel: no Subscribe, which Community would refuse (409 `own-channel`). Undefined while the page
   * does not know yet: Subscribe is there, disabled.
   */
  own: boolean | undefined;
  social: Social;
}

/**
 * The video's channel: its name (a link to its page), its subscribers when Catalog sends the count, and Subscribe
 * (`useSubscribe`, shared with the channel's page). A success goes into the video's `me` entry.
 */
export function ChannelRow({ videoId, channel, own, social }: ChannelRowProps) {
  const queryClient = useQueryClient();
  const subscription = useSubscribe({
    channelId: channel.id,
    held: social.state === 'on' && social.me.subscribed,
    signedOut: social.state === 'signed-out',
    confirm: (to) =>
      queryClient.setQueryData(queries.videoMe(videoId).queryKey, (me) => me && { ...me, subscribed: to }),
  });
  const { subscribers } = channel;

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
        {own !== true && (
          <SubscribeButton
            subscribed={subscription.subscribed}
            disabled={social.state === 'waiting' || social.state === 'off' || own === undefined}
            onClick={subscription.press}
            className="ml-2"
          />
        )}
      </div>
      {subscription.failure && <Notice tone="danger">{subscription.failure}</Notice>}
    </div>
  );
}
