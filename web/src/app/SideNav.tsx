import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, matchPath, useLocation } from 'react-router';
import { queries } from '../api/queries';
import { useSession } from '../auth/session';
import { Avatar } from '../ui/Avatar';
import { cx } from '../ui/cx';
import { DiscIcon, FilmIcon, HomeIcon, SubscriptionsIcon } from '../ui/icons';
import { Skeleton } from '../ui/Skeleton';

/** True when `pathname` is `to` or one of the route patterns of `also` (`/videos/:id`). A pattern matches the whole path. */
export function isCurrent(pathname: string, to: string, also: string[] = []): boolean {
  return [to, ...also].some((pattern) => matchPath(pattern, pathname) !== null);
}

/**
 * The left menu: Home for everyone; Subscriptions, My copies, Studio and the channels the viewer follows for a
 * signed-in viewer. History, Watch later, Liked and Orders join it with their stages.
 *
 * One `<nav>` that CSS moves, as the shell's navigation always was: a column under the top bar from `md` up, which
 * `folded` narrows to icons with a small label, and a tab bar on the bottom edge of a phone. The followed channels
 * show only in the open column; a phone's bar has no room for them.
 *
 * The channels come from Community (`GET /api/me/subscriptions`). When that call fails the section is absent and the
 * rest of the menu stays: a social read never takes the navigation down with it.
 */
export function SideNav({ id, folded }: { id: string; folded: boolean }) {
  const { pathname } = useLocation();
  const { isSignedIn } = useSession();
  const following = useQuery({ ...queries.mySubscriptions(), enabled: isSignedIn });
  const channels = (isSignedIn && following.data?.items) || [];
  // On a followed channel's page its own entry is the current one; any other channel is a list of videos, under Home.
  const slug = matchPath('/channels/:slug', pathname)?.params.slug;
  const onFollowedChannel = channels.some((c) => c.slug === slug);
  const item = { pathname, folded };

  return (
    <nav
      id={id}
      aria-label="Main"
      data-folded={folded || undefined}
      className={cx(
        'fixed inset-x-0 bottom-0 z-30 border-t border-line bg-canvas/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl',
        'md:sticky md:top-16 md:z-20 md:h-[calc(100dvh-4rem)] md:shrink-0 md:overflow-y-auto md:border-t-0 md:border-r md:bg-transparent md:p-3 md:backdrop-blur-none',
        folded ? 'md:w-22' : 'md:w-60',
        // A signed-out phone has one destination, so no tab bar.
        !isSignedIn && 'max-md:hidden',
      )}
    >
      <ul className="grid auto-cols-fr grid-flow-col md:flex md:flex-col md:gap-1">
        {/* A video's page is one of the videos, and a channel is a list of them: Home stays current there. */}
        <MenuItem
          {...item}
          to="/"
          also={onFollowedChannel ? ['/videos/:id'] : ['/videos/:id', '/channels/:slug']}
          icon={<HomeIcon />}
          data-testid="nav-home"
        >
          Home
        </MenuItem>
        {isSignedIn && (
          <>
            <MenuItem {...item} to="/feed/subscriptions" icon={<SubscriptionsIcon />} data-testid="nav-subscriptions">
              Subscriptions
            </MenuItem>
            <MenuItem {...item} to="/me/copies" icon={<DiscIcon />} data-testid="nav-my-copies">
              My copies
            </MenuItem>
            {/* The management page of one video is part of the studio. */}
            <MenuItem {...item} to="/studio" also={['/studio/videos/:id']} icon={<FilmIcon />} data-testid="nav-studio">
              Studio
            </MenuItem>
          </>
        )}
      </ul>

      {isSignedIn && !folded && (following.isPending || channels.length > 0) && (
        <div className="mt-3 border-t border-line pt-4 max-md:hidden">
          {/* A label, not a heading: the menu comes before the page's <h1> and is not one of its sections. */}
          <p id={`${id}-following`} className="px-3 pb-2 text-xs font-semibold tracking-wide text-ink-faint uppercase">
            Subscriptions
          </p>
          {following.isPending ? (
            <div role="status" aria-label="Loading subscriptions" className="flex flex-col gap-3 px-3 py-1">
              {Array.from({ length: 3 }, (_, i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton shape="full" className="size-7" />
                  <Skeleton className="h-3 w-28" />
                </div>
              ))}
            </div>
          ) : (
            <ul aria-labelledby={`${id}-following`} className="flex flex-col gap-0.5">
              {channels.map((channel) => (
                <li key={channel.channelId}>
                  <Link
                    to={`/channels/${channel.slug}`}
                    data-testid="nav-channel"
                    aria-current={isCurrent(pathname, `/channels/${channel.slug}`) ? 'page' : undefined}
                    className="flex h-10 items-center gap-3 rounded-md px-3 text-sm text-ink-muted transition-colors duration-(--duration-fast) hover:bg-raised hover:text-ink aria-[current=page]:bg-raised aria-[current=page]:text-ink"
                  >
                    <Avatar name={channel.name} size="sm" />
                    <span className="truncate">{channel.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </nav>
  );
}

/** One entry of the menu: an icon over a small label in the phone's bar and the folded column, side by side when open. */
function MenuItem({
  pathname,
  folded,
  to,
  also,
  icon,
  children,
  ...rest
}: {
  pathname: string;
  folded: boolean;
  to: string;
  /** More route patterns where this entry is the current one. */
  also?: string[];
  icon: ReactNode;
  children: ReactNode;
  'data-testid': string;
}) {
  return (
    <li>
      <Link
        to={to}
        aria-current={isCurrent(pathname, to, also) ? 'page' : undefined}
        className={cx(
          'flex flex-col items-center gap-1 py-2.5 text-micro font-semibold text-ink-muted transition-colors duration-(--duration-fast) hover:text-ink aria-[current=page]:text-ink [&>svg]:size-5',
          'md:rounded-md md:hover:bg-raised md:aria-[current=page]:bg-raised',
          folded ? 'md:py-3' : 'md:h-10 md:flex-row md:gap-4 md:px-3 md:py-0 md:text-sm',
        )}
        {...rest}
      >
        {icon}
        {children}
      </Link>
    </li>
  );
}
