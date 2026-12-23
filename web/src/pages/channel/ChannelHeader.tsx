import type { ChannelPage, MyChannel } from '../../api/models';
import { Avatar } from '../../ui/Avatar';
import { cx } from '../../ui/cx';
import { Skeleton } from '../../ui/Skeleton';
import { ChannelOwner } from './ChannelOwner';

/**
 * The header's grid, the same in the header and its skeleton, so nothing moves when the channel arrives: the avatar
 * beside the name, and the description under them. On a phone the description takes the full width; from `sm` up it
 * stays in the name's column.
 */
const GRID = 'mb-8 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 border-b border-line pb-8 sm:gap-x-6';
const UNDER_THE_NAME = 'col-span-2 mt-5 sm:col-span-1 sm:col-start-2 sm:mt-4';

/**
 * The channel's identity: a large avatar beside its name, how many videos it has published, and what it is about.
 *
 * The count is `videos.total`, the whole channel's, never the length of the page shown. Catalog sends an empty
 * description when the creator gave none (`ChannelPage.cs`), and then there is no line for it at all.
 *
 * For its owner (`owner`, the signed-in user's `GET /api/me/channel` when it is this channel) the name and the
 * description are that read's: it comes straight from Catalog's database, while the public page can be up to a minute
 * old in a Catalog copy's cache (ADR 0009). So the owner sees their own edit at once.
 */
export function ChannelHeader({ channel, owner }: { channel: ChannelPage; owner?: MyChannel }) {
  const { total } = channel.videos;
  const { name, description } = owner ?? channel;
  return (
    <header className={GRID}>
      <Avatar name={name} size="lg" />
      <div>
        <p className="eyebrow mb-1">Channel</p>
        <h1
          data-testid="channel-title"
          className="text-3xl font-bold tracking-tight wrap-break-word text-ink sm:text-4xl"
        >
          {name}
        </h1>
        <p data-testid="channel-video-count" className="tabular mt-1 text-sm text-ink-muted">
          {total} {total === 1 ? 'video' : 'videos'}
        </p>
        {owner && <ChannelOwner channel={owner} />}
      </div>
      {description && (
        <p
          data-testid="channel-about"
          className={cx(UNDER_THE_NAME, 'max-w-2xl text-base whitespace-pre-line text-ink-muted sm:text-lg')}
        >
          {description}
        </p>
      )}
    </header>
  );
}

/**
 * The shape of `ChannelHeader`: the avatar, the label, the name, the count and a line of description.
 *
 * One line, whatever the channel: a description's length is not known before the answer, and a channel may have none
 * (Catalog sends an empty string). So a two-line description grows the header by a line and a missing one shrinks it by
 * a line; two lines here would make the common short description jump instead.
 */
export function ChannelHeaderSkeleton() {
  return (
    <div className={GRID}>
      <Skeleton shape="full" className="size-16" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-8 w-64 max-w-full sm:h-10 sm:w-80" />
        <Skeleton className="h-4 w-20" />
      </div>
      <Skeleton className={cx(UNDER_THE_NAME, 'h-5 w-full max-w-xl')} />
    </div>
  );
}
