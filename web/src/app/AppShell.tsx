import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Link, matchPath, Outlet, ScrollRestoration, useLocation } from 'react-router';
import { session, useSession } from '../auth/session';
import { Button } from '../ui/Button';
import { cx } from '../ui/cx';
import { DiscIcon, FilmIcon, HomeIcon, LogoMark } from '../ui/icons';
import { Notice } from '../ui/Notice';
import { Skeleton } from '../ui/Skeleton';
import { useSignInFlag } from './use-sign-in-flag';

// Lazy: only a signed-in user needs the menu, and Radix's dropdown with its positioning code is the largest thing the
// shell would otherwise put in the first load (`npm run build` prints the size of the UserMenu chunk).
const UserMenu = lazy(async () => ({ default: (await import('./UserMenu')).UserMenu }));

/** The widest the content gets; the header and the page share it, so their edges line up. */
const FRAME = 'gutter mx-auto w-full max-w-[100rem]';

/**
 * The frame around every page: the header with the brand, the navigation and the user, the session notice, the notice
 * for a sign-in that did not finish, and the page itself in `<main>`.
 *
 * Each `data-testid` exists once. The navigation is one `<nav>` that CSS moves: a tab bar on the bottom edge of a
 * phone, links in the header from `md` up. Two copies (one hidden) would make `getByTestId('studio-link')` ambiguous.
 */
export function AppShell() {
  const { user, ready, notice, isSignedIn } = useSession();
  const signInFlag = useSignInFlag();
  // Asks the gateway who is signed in, once: `load` returns the same promise to every caller (the guard is another).
  useEffect(() => void session.load(), []);
  return (
    <div className="relative flex min-h-dvh flex-col">
      {/* A faint light behind the top of every page, so the dark canvas has depth. Decoration only. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[32rem] bg-[radial-gradient(60rem_24rem_at_20%_-4rem,rgb(198_241_53/0.07),transparent_70%)]"
      />
      <a
        href="#main"
        className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:top-3 focus-visible:left-3 focus-visible:z-50 focus-visible:rounded-md focus-visible:bg-raised focus-visible:px-4 focus-visible:py-2 focus-visible:text-sm focus-visible:font-semibold"
      >
        Skip to the content
      </a>
      <header className="sticky top-0 z-30 border-b border-line">
        {/* The frosted background is a layer of its own: `backdrop-filter` on the header itself would make the header the
            containing block of the phone's fixed tab bar, and pin the bar to the header instead of the screen. */}
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-canvas/80 backdrop-blur-xl" />
        <div className={cx(FRAME, 'flex h-16 items-center gap-8')}>
          <Link to="/" className="flex items-center gap-2.5 rounded-sm text-lg font-bold tracking-tight text-ink">
            <LogoMark />
            newstore
          </Link>
          {/* A signed-out phone has one destination, so no tab bar; from `md` up the link shows where you are. */}
          <nav
            aria-label="Main"
            className={cx(
              'fixed inset-x-0 bottom-0 z-30 grid auto-cols-fr grid-flow-col border-t border-line bg-canvas/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl',
              'md:static md:flex md:gap-1 md:border-0 md:bg-transparent md:pb-0 md:backdrop-blur-none',
              !isSignedIn && 'max-md:hidden',
            )}
          >
            {/* A video's page is one of the videos, and a channel is a list of them: the link stays current there. */}
            <NavItem to="/" also={['/videos/:id', '/channels/:slug']} icon={<HomeIcon />}>
              Videos
            </NavItem>
            {isSignedIn && (
              <>
                {/* The management page of one video is part of the studio. */}
                <NavItem to="/studio" also={['/studio/videos/:id']} icon={<FilmIcon />} data-testid="studio-link">
                  Studio
                </NavItem>
                <NavItem to="/me/copies" icon={<DiscIcon />} data-testid="my-copies-link">
                  My copies
                </NavItem>
              </>
            )}
          </nav>
          <div className="ml-auto flex items-center">
            {!ready ? (
              // Until /auth/user answers, neither "Sign in" nor a name: no flash of the wrong one.
              <Skeleton shape="full" className="h-9 w-24" />
            ) : user.isAuthenticated ? (
              // The skeleton again while the menu's own chunk arrives.
              <Suspense fallback={<Skeleton shape="full" className="h-9 w-24" />}>
                <UserMenu name={user.name} />
              </Suspense>
            ) : (
              <Button data-testid="sign-in" onClick={() => session.signIn()}>
                Sign in
              </Button>
            )}
          </div>
        </div>
      </header>

      {notice && (
        <div className={cx(FRAME, 'pt-4')}>
          <Notice
            tone="warning"
            data-testid="session-notice"
            action={
              <Button size="sm" onClick={() => session.signIn()}>
                Sign in
              </Button>
            }
          >
            {notice}
          </Notice>
        </div>
      )}

      {/* After the session answered, and only to someone signed out: the Back button can post a callback again after a
          sign-in that worked, and the gateway then says "failed" to a browser whose session is fine. */}
      {signInFlag && ready && !isSignedIn && (
        <div className={cx(FRAME, 'pt-4')}>
          {signInFlag === 'failed' ? (
            <Notice
              tone="warning"
              data-testid="sign-in-notice"
              action={
                <Button size="sm" onClick={() => session.signIn()}>
                  Sign in
                </Button>
              }
            >
              Sign-in did not finish. Try again.
            </Notice>
          ) : (
            <Notice tone="info" data-testid="sign-in-notice">
              Sign-in was cancelled.
            </Notice>
          )}
        </div>
      )}

      {/* The bottom padding keeps the last row clear of the phone's tab bar. */}
      <main id="main" tabIndex={-1} className={cx(FRAME, 'flex-1 pt-8 pb-28 outline-none md:pt-12 md:pb-20')}>
        <Outlet />
      </main>
      <ScrollRestoration />
    </div>
  );
}

/**
 * A link of the main navigation, `aria-current="page"` (and styled so) where it leads and on the paths of `also`.
 * NavLink can't do the second part: it sets `aria-current` only when the address matches its own `to`.
 */
function NavItem({
  to,
  also = [],
  icon,
  children,
  ...rest
}: {
  to: string;
  /** More paths where this link is the current one, as route patterns (`/videos/:id`). */
  also?: string[];
  icon: ReactNode;
  children: ReactNode;
  'data-testid'?: string;
}) {
  const { pathname } = useLocation();
  // A string pattern matches the whole path, as NavLink's `end` did.
  const current = [to, ...also].some((pattern) => matchPath(pattern, pathname) !== null);
  return (
    <Link
      to={to}
      aria-current={current ? 'page' : undefined}
      className={cx(
        'flex flex-col items-center gap-1 py-2.5 text-micro font-semibold text-ink-muted transition-colors duration-(--duration-fast) hover:text-ink aria-[current=page]:text-ink',
        'md:h-9 md:flex-row md:rounded-full md:px-3.5 md:py-0 md:text-sm md:hover:bg-raised md:aria-[current=page]:bg-raised',
        // The icons are for the phone's tab bar; the header's links are words.
        '[&>svg]:size-5 md:[&>svg]:hidden',
      )}
      {...rest}
    >
      {icon}
      {children}
    </Link>
  );
}

/** What shows while the first route is still loading its code or checking the session: the frame, without a page. */
export function ShellFallback() {
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="border-b border-line">
        <div className={cx(FRAME, 'flex h-16 items-center gap-2.5 text-lg font-bold tracking-tight text-ink')}>
          <LogoMark />
          newstore
        </div>
      </div>
      <div role="status" aria-label="Loading" className={cx(FRAME, 'flex flex-col gap-4 pt-12')}>
        <Skeleton className="h-9 w-72 max-w-full" />
        <Skeleton className="h-5 w-96 max-w-full" />
      </div>
    </div>
  );
}
