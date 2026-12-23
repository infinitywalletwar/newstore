/** The parts of `window.location` the app uses. */
export type BrowserLocation = Pick<Location, 'origin' | 'pathname' | 'search' | 'href'>;

let current: BrowserLocation = window.location;

/**
 * The browser's `location`, behind a function so tests can replace it: in jsdom, assigning a new URL to `href` logs
 * "Not implemented: navigation" and a test cannot read where it went. Leaving the app (sign-in, sign-out, the checkout,
 * a download) is `browserLocation().href = url`.
 */
export const browserLocation = (): BrowserLocation => current;

/** Tests only: puts `fake` in the browser's place and returns it. src/test/setup.ts puts the real one back. */
export function replaceBrowserLocation<T extends BrowserLocation>(fake: T): T {
  current = fake;
  return fake;
}

export function resetBrowserLocation(): void {
  current = window.location;
}
