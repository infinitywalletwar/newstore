import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from 'react';
import { Link, Outlet, ScrollRestoration, useLocation } from 'react-router';
import { session, useSession } from '../auth/session';
import { Button, buttonClass } from '../ui/Button';
import { cx } from '../ui/cx';
import { LogoMark, MenuIcon, UploadIcon } from '../ui/icons';
import { Notice } from '../ui/Notice';
import { Skeleton } from '../ui/Skeleton';
import { SearchBox } from './SearchBox';
import { isCurrent, SideNav } from './SideNav';
import { useSignInFlag } from './use-sign-in-flag';

// Lazy: only a signed-in user needs the menu, and Radix's dropdown with its positioning code is the largest thing the
// shell would otherwise put in the first load (`npm run build` prints the size of the UserMenu chunk).
const UserMenu = lazy(async () => ({ default: (await import('./UserMenu')).UserMenu }));

/** The widest the content gets; the notices and the page share it, so their edges line up. */
const FRAME = 'gutter mx-auto w-full max-w-[100rem]';

/** The top bar's height and side padding, shared with `ShellFallback` so nothing moves when the app arrives. */
const TOP_BAR = 'flex h-16 items-center gap-2 px-3 sm:gap-3 md:px-5';

/**
 * The frame around every page, as a video site has it: the top bar (the menu's fold button, the brand, the search box,
 * Upload, Studio and My copies, the user), the left menu (`SideNav`), the session notice, the notice for a sign-in
 * that did not finish, and the page itself in `<main>`.
 *
 * Each `data-testid` exists once. tests/e2e clicks `studio-link` and `my-copies-link` at 1280 px, so they stay links
 * in the top bar there; the left menu has entries of its own for the same pages (`nav-studio`, `nav-my-copies`).
 * Below `lg` the top bar hides those two and the menu (a column, or a phone's bottom bar) is the way there.
 */
export function AppShell() {
  const { user, ready, notice, isSignedIn } = useSession();
  const signInFlag = useSignInFlag();
  const [menuFolded, setMenuFolded] = useState(false);
  const menuId = useId();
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
        <div className={TOP_BAR}>
          {/* A phone's menu is the bottom bar, which never folds. */}
          <button
            type="button"
            data-testid="menu-toggle"
            aria-label="Menu"
            aria-expanded={!menuFolded}
            aria-controls={menuId}
            onClick={() => setMenuFolded((folded) => !folded)}
            className="grid size-10 shrink-0 place-items-center rounded-full text-ink-muted transition-colors duration-(--duration-fast) hover:bg-raised hover:text-ink max-md:hidden"
          >
            <MenuIcon />
          </button>
          <Link
            to="/"
            className="flex shrink-0 items-center gap-2.5 rounded-sm text-lg font-bold tracking-tight text-ink"
          >
            <LogoMark />
            <span className="max-sm:sr-only">newstore</span>
          </Link>
          <SearchBox className="mx-auto min-w-0 flex-1 md:max-w-xl" />
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {isSignedIn && (
              <>
                <Link to="/studio" data-testid="upload-link" className={buttonClass({ size: 'md' })}>
                  <UploadIcon className="size-4.5" />
                  <span className="max-sm:sr-only">Upload</span>
                </Link>
                {/* The management page of one video is part of the studio. */}
                <TopLink to="/studio" also={['/studio/videos/:id']} data-testid="studio-link">
                  Studio
                </TopLink>
                <TopLink to="/me/copies" data-testid="my-copies-link">
                  My copies
                </TopLink>
              </>
            )}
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

      <div className="flex flex-1">
        <SideNav id={menuId} folded={menuFolded} />
        <div className="flex min-w-0 flex-1 flex-col">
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

          {/* After the session answered, and only to someone signed out: the Back button can post a callback again after
              a sign-in that worked, and the gateway then says "failed" to a browser whose session is fine. */}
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
          <main id="main" tabIndex={-1} className={cx(FRAME, 'flex-1 pt-6 pb-28 outline-none md:pt-8 md:pb-20')}>
            <Outlet />
          </main>
        </div>
      </div>
      <ScrollRestoration />
    </div>
  );
}

/** A link of the top bar, from `lg` up; `aria-current="page"` (and styled so) where it leads and on the paths of `also`. */
function TopLink({
  to,
  also,
  children,
  ...rest
}: {
  to: string;
  /** More route patterns where this link is the current one (`/studio/videos/:id`). */
  also?: string[];
  children: ReactNode;
  'data-testid': string;
}) {
  const { pathname } = useLocation();
  return (
    <Link
      to={to}
      aria-current={isCurrent(pathname, to, also) ? 'page' : undefined}
      className="flex h-9 items-center rounded-full px-3.5 text-sm font-semibold text-ink-muted transition-colors duration-(--duration-fast) hover:bg-raised hover:text-ink aria-[current=page]:bg-raised aria-[current=page]:text-ink max-lg:hidden"
      {...rest}
    >
      {children}
    </Link>
  );
}

/** What shows while the first route is still loading its code or checking the session: the frame, without a page. */
export function ShellFallback() {
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="border-b border-line">
        <div className={cx(TOP_BAR, 'text-lg font-bold tracking-tight text-ink')}>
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
