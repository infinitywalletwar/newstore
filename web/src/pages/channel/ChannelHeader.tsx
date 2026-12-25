import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChannelPage, MyChannel } from '../../api/models';
import { queries } from '../../api/queries';
import { useSession } from '../../auth/session';
import { Avatar } from '../../ui/Avatar';
import { cx } from '../../ui/cx';
import { formatCount, hueOf } from '../../ui/format';
import { InfoIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { Skeleton } from '../../ui/Skeleton';
import { SubscribeButton, useSubscribe } from '../../social/SubscribeButton';
import { ChannelOwner } from './ChannelOwner';

/** The same in the header and its skeleton, so nothing moves when the channel arrives. */
const BANNER = 'h-24 sm:h-36 lg:h-44';
const ROW = 'mt-5 mb-6 flex flex-wrap items-center gap-x-5 gap-y-4';

export interface ChannelHeaderProps {
  channel: ChannelPage;
  /** The signed-in user's `GET /api/me/channel` when it is this channel. */
  owner?: MyChannel;
  /** The viewer's own channel: no Subscribe. Undefined while the page does not know yet: Subscribe waits, disabled. */
  own: boolean | undefined;
}

/**
 * The channel's identity: a banner drawn from its slug (images arrive in 8c), a large avatar beside its name, its
 * subscribers and videos, and Subscribe.
 *
 * The video count is `videos.total` of the whole channel, never the page shown or the On sale tab's. The subscriber
 * count is Catalog's, absent while Catalog does not send it; it moves with a click on Subscribe at once. Subscribe is
 * pressed when the channel is in `GET /api/me/subscriptions` (Community), the list the left menu shows. When that read
 * fails (Community down, or the gateway's 404 while it does not route Community) Subscribe is disabled under a short
 * note, and the rest of the page stays, as on the watch page.
 *
 * For its owner (`owner`) the name is that read's, straight from Catalog's database, while the public page can be up
 * to a minute old in a Catalog copy's cache (ADR 0009): the owner sees their own edit at once.
 */
export function ChannelHeader({ channel, owner, own }: ChannelHeaderProps) {
  const queryClient = useQueryClient();
  const { ready, isSignedIn } = useSession();
  // A signed-out visitor never asks: the call's 401 would sign the page out.
  const following = useQuery({ ...queries.mySubscriptions(), enabled: isSignedIn });
  // Signed out (a session that ended mid-visit included), the cached list is no one's state: the button reads Subscribe.
  const held = isSignedIn && (following.data?.items.some((c) => c.channelId === channel.id) ?? false);
  const subscription = useSubscribe({
    channelId: channel.id,
    held,
    signedOut: ready && !isSignedIn,
    confirm: (to) => {
      // Catalog's count includes the subscription the server held before, which is the one in the list.
      const key = queries.mySubscriptions().queryKey;
      const from = queryClient.getQueryData(key)?.items.some((c) => c.channelId === channel.id) ?? false;
      // No list in the cache, no write: an answer of undefined leaves the cache as it is. The read that follows the
      // write puts the list in Community's order.
      queryClient.setQueryData(key, (list) => {
        const others = list?.items.filter((c) => c.channelId !== channel.id);
        const added = { channelId: channel.id, slug: channel.slug, name: channel.name, avatarPath: null };
        return others && { items: to ? [...others, added] : others };
      });
      // Every page and tab of this channel (`queries.channel`'s keys start with its slug).
      queryClient.setQueriesData<ChannelPage>({ queryKey: ['channels', channel.slug] }, (page) =>
        page?.subscribers === undefined ? page : { ...page, subscribers: page.subscribers + Number(to) - Number(from) },
      );
    },
  });
  const off = isSignedIn && following.isError;
  const subscribers =
    channel.subscribers === undefined
      ? undefined
      : channel.subscribers + Number(subscription.subscribed) - Number(held);
  const { total } = channel.videos;
  const { name } = owner ?? channel;
  const hue = hueOf(channel.slug);

  return (
    <header>
      <div
        aria-hidden="true"
        className={cx(BANNER, 'rounded-lg')}
        style={{
          backgroundImage: `linear-gradient(120deg, hsl(${hue} 45% 24%), hsl(${(hue + 60) % 360} 40% 11%))`,
        }}
      />
      <div className={ROW}>
        <Avatar name={name} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="eyebrow mb-1">Channel</p>
          <h1
            data-testid="channel-title"
            className="text-3xl font-bold tracking-tight wrap-break-word text-ink sm:text-4xl"
          >
            {name}
          </h1>
          <p className="tabular mt-1 text-sm text-ink-muted">
            {subscribers !== undefined && (
              <>
                <span data-testid="subscriber-count">
                  {formatCount(subscribers)} {subscribers === 1 ? 'subscriber' : 'subscribers'}
                </span>
                <span aria-hidden="true"> · </span>
              </>
            )}
            <span data-testid="channel-video-count">
              {total} {total === 1 ? 'video' : 'videos'}
            </span>
          </p>
          {owner && <ChannelOwner channel={owner} />}
        </div>
        {own !== true && (
          // On a phone a line of its own under the name, which keeps the width of the name's column.
          <div className="flex w-full flex-col items-start gap-2 sm:w-auto">
            <SubscribeButton
              subscribed={subscription.subscribed}
              disabled={!ready || (isSignedIn && following.isPending) || off || own === undefined}
              onClick={subscription.press}
              className="w-full sm:w-auto"
            />
            {subscription.failure && <Notice tone="danger">{subscription.failure}</Notice>}
            {off && (
              <p data-testid="social-off" role="status" className="flex items-center gap-2 text-sm text-ink-muted">
                <InfoIcon className="size-4 shrink-0" />
                Subscriptions are not available right now.
              </p>
            )}
          </div>
        )}
      </div>
    </header>
  );
}

/** The shape of `ChannelHeader`: the banner, the avatar, the label, the name and the counts. No Subscribe: it may be absent. */
export function ChannelHeaderSkeleton() {
  return (
    <div>
      <Skeleton shape="lg" className={BANNER} />
      <div className={ROW}>
        <Skeleton shape="full" className="size-16" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-8 w-64 max-w-full sm:h-10 sm:w-80" />
          <Skeleton className="h-4 w-40" />
        </div>
      </div>
    </div>
  );
}
