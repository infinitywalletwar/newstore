import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { isStatus } from '../../api/http';
import type { ChannelPage as ChannelAnswer } from '../../api/models';
import { queries } from '../../api/queries';
import { useSession } from '../../auth/session';
import { buttonClass } from '../../ui/Button';
import { FilmIcon } from '../../ui/icons';
import { BackLink } from '../../ui/PageHeader';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../ui/States';
import { VIDEO_GRID, VideoCardSkeleton } from '../../ui/VideoCard';
import { ChannelAbout } from './ChannelAbout';
import { ChannelHeader, ChannelHeaderSkeleton } from './ChannelHeader';
import { ChannelTabs, channelAddress, channelTabOf } from './ChannelTabs';
import { ChannelVideos } from './ChannelVideos';

/** The last answer of the same channel, kept while the next loads; another channel's never (it starts from skeletons). */
const sameChannel = (slug: string) => (previous: ChannelAnswer | undefined) =>
  previous?.slug === slug ? previous : undefined;

/**
 * A channel: its header, then the tabs Videos (its published videos, newest first), On sale (those with an edition on
 * sale) and About (its description). Public: anyone can open it, signed in or not.
 *
 * The tab and the page number are in the address (`/channels/long-take?tab=on-sale&page=2`), absent for Videos and for
 * the first page, so a tab and a page can be reloaded, shared and reached again with Back. Catalog pages both lists
 * (20 to a page). Keep the exported name: src/app/routes.tsx imports it.
 *
 * A signed-in visitor's own channel (`GET /api/me/channel`, the same read as the account menu's) says it is theirs and
 * offers Edit channel instead of Subscribe. A signed-out visitor asks nothing: the call needs a session.
 */
export function ChannelPage() {
  const { slug = '' } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const tab = channelTabOf(params);
  // A whole number from 1, as the home page reads it: Catalog answers 400 to a page below 1.
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  // Adds an entry to the history, so Back returns to the page before.
  const goTo = (next: number) => void navigate(channelAddress(slug, tab, next));

  // The channel itself, for the header: the Videos tab's page (one call for both), or the first page under the other
  // tabs. Another page of the same channel keeps the last one on screen, dimmed, so the header does not blink. The last
  // answer's slug is the one its address asked for: Catalog finds a channel by its exact slug (ChannelEndpoints.cs).
  const channel = useQuery({
    ...queries.channel({ slug, page: tab === 'videos' ? page : 1 }),
    placeholderData: sameChannel(slug),
  });
  // The On sale tab's list: Catalog's same page with `onSale=true`, read only while the tab is open.
  const onSale = useQuery({
    ...queries.channel({ slug, page, onSale: true }),
    enabled: tab === 'on-sale',
    placeholderData: sameChannel(slug),
  });
  const { isSignedIn } = useSession();
  const mine = useQuery({ ...queries.myChannel(), enabled: isSignedIn });
  // By id, which never changes; the slug would do as well (Catalog never changes it).
  const owner = mine.data && mine.data.id === channel.data?.id ? mine.data : undefined;
  // Not known while a signed-in viewer's channel is on its way: Subscribe waits, disabled.
  const own = !isSignedIn ? false : mine.isPending ? undefined : owner !== undefined;

  if (isStatus(channel.error, 404)) {
    return (
      <div data-testid="channel-not-found">
        <title>No such channel · newstore</title>
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title="No such channel."
          titleAs="h1"
          description="There is no channel at this address. Check the link, or find its videos among all videos."
          action={
            <Link to="/" className={buttonClass()}>
              See all videos
            </Link>
          }
        />
      </div>
    );
  }
  if (channel.isError) {
    return (
      <>
        <title>newstore</title>
        <ErrorState
          title="Could not load this channel."
          titleAs="h1"
          description="The catalog did not answer. It is usually back in a moment."
          onRetry={() => void channel.refetch()}
          retrying={channel.isFetching}
        />
      </>
    );
  }

  const list = tab === 'on-sale' ? onSale : channel;
  return (
    <>
      <title>{channel.data ? `${(owner ?? channel.data).name} · newstore` : 'newstore'}</title>
      <BackLink to="/" label="All videos" className="mb-6" />
      {channel.isPending ? (
        <div role="status" aria-label="Loading the channel">
          <ChannelHeaderSkeleton />
          <Skeleton className="mb-8 h-11 w-72 max-w-full" />
          <GridSkeleton />
        </div>
      ) : (
        <>
          <ChannelHeader channel={channel.data} owner={owner} own={own} />
          <ChannelTabs slug={slug} current={tab} />
          {tab === 'about' ? (
            <ChannelAbout description={(owner ?? channel.data).description} />
          ) : list.isPending ? (
            <div role="status" aria-label="Loading the videos on sale">
              <GridSkeleton />
            </div>
          ) : list.isError ? (
            <ErrorState
              title="Could not load the videos on sale."
              description="The catalog did not answer. It is usually back in a moment."
              onRetry={() => void list.refetch()}
              retrying={list.isFetching}
            />
          ) : (
            <ChannelVideos
              heading={tab === 'on-sale' ? 'On sale' : 'Videos'}
              videos={list.data.videos}
              empty={
                tab === 'on-sale'
                  ? {
                      title: 'Nothing of this channel is on sale right now.',
                      description: 'Its videos with copies for sale are listed here.',
                      to: channelAddress(slug, 'videos'),
                      label: 'See its videos',
                    }
                  : {
                      title: 'This channel has not published anything yet.',
                      description: 'Its videos are listed here once they are published.',
                      to: '/',
                      label: 'See all videos',
                    }
              }
              firstPage={channelAddress(slug, tab)}
              stale={list.isPlaceholderData}
              onPage={goTo}
            />
          )}
        </>
      )}
    </>
  );
}

/** A grid of cards while they load. */
function GridSkeleton() {
  return (
    <div className={VIDEO_GRID}>
      {Array.from({ length: 8 }, (_, i) => (
        <VideoCardSkeleton key={i} />
      ))}
    </div>
  );
}
