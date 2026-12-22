# 0037. The web app is rewritten in React

## Status

Accepted

## Date

2026-12-22

## Context

The web app was Angular 22: six pages, 1,953 lines of TypeScript and 1,845 lines of specs, with the browser behaviour the back end needs a client for (the cookie session and its CSRF header, the multipart upload, the HLS player, the live map). It had ten lines of global CSS and no component library: the README's stack named Angular Material, but `web/package.json` never had it. So the app worked and had the browser's default look, and any real design meant building a design system first, on whichever framework.

The owner decided: rewrite the app in React, with a modern look. Dark, like a video platform: large covers, one bright colour for "Buy" and the copies counter, one theme.

Three things must not move:

- **`tests/e2e` passes unchanged.** The Playwright specs find elements by `data-testid` and a few texts. Those ids, the routes and the behaviour they exercise are the contract of the rewrite.
- **The first load stays under 500 kB**, the budget Angular's build had, and the tracking page (Leaflet, the SignalR client) and the player (hls.js) stay out of it.
- **Nginx still serves static files** from `web/`'s build, in both images (ADR 0024, ADR 0032). The app is a single-page app; nothing renders on a server.

## Decision

The web app is React 19 with TypeScript, built by Vite, with React Router, TanStack Query, Tailwind CSS and our own components on Radix primitives. Leaflet, hls.js and `@microsoft/signalr` stay at their versions. While the pages were ported the Angular source stayed in `web/_angular/` as each page's behaviour spec; it was deleted with the last one, and its last version is in git at commit bae1009 (`git ls-tree -r --name-only bae1009 web/src`). `web/ARCHITECTURE.md` holds the rules a page follows.

Each choice, with what it was chosen over.

### The build: Vite

Vite is "a dev server" and "a build command that bundles your code with Rolldown, pre-configured to output highly optimized static assets for production" ([Vite, Overview](https://vite.dev/guide/#overview)). Static assets are exactly what Nginx serves, so the Dockerfile changes one path (`/web/dist`) and nothing else in the front door.

- **Instead of a framework with a server** (Next.js, or React Router's Framework mode): they add rendering on a server, which means a Node process in production. The front door is Nginx by an earlier decision (ADR 0024), and it serves files. A rendering server would be one more workload to deploy, for something this app does not use.
- The interview question: "When would you add server-side rendering to a React app, and what does it cost you in operations?"

### Routing: React Router in Data mode

React Router has three modes whose features "are additive, so moving from Declarative to Data to Framework simply adds more features at the cost of architectural control" ([Picking a Mode](https://reactrouter.com/start/modes)). Data mode moves "route configuration outside of React rendering" (same page), which gives the two things this app needs from a router:

- **A route's `lazy`**: "Most properties can be lazily imported to reduce the initial bundle size" ([Route Object, `lazy`](https://reactrouter.com/start/data/route-object#lazy)). Every page but the home page is a chunk of its own.
- **A route's `loader`**, which runs before the page renders. The signed-in guard is one: it throws `redirectDocument`, "a redirect `Response` that will force a document reload to the new location" ([`redirectDocument`](https://reactrouter.com/api/utils/redirectDocument)). The sign-in is a redirect to Keycloak through the gateway, so it has to be a document navigation and not a route change.

- **Instead of Declarative mode** (`<BrowserRouter>` and `<Routes>`): the guard would be a wrapper component that reads the session and redirects in an effect. A component reacts to every change of the session, so a session that expires while a page is open would throw the viewer to the sign-in in the middle of their work. A loader runs when the route is entered and not again, which is what the Angular guard did and what the tracking page's own "session ended" message relies on.
- **Not the loaders for data.** The pages read through TanStack Query (below), not through loaders: polling, cache keys and invalidation are its job. The loader is used for the guard only.
- The interview question: "Where do you put an auth check in a single-page app, and what happens when the session ends while the page is open?"

### Server state: TanStack Query

It "makes fetching, caching, synchronizing and updating server state in your web applications a breeze" ([Overview](https://tanstack.com/query/latest/docs/framework/react/overview)). The order page polls until an order is final, the studio polls while an upload is processed, the home page keeps the last page of results on screen while the next loads: each is one option on a query instead of a hand-written timer with its own cancellation.

Its defaults are switched off in `src/app/query-client.ts`. Out of the box "Queries that fail are silently retried 3 times, with exponential backoff delay" and stale queries are refetched when "The window is refocused" ([Important Defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults)). Here a failed read is not retried and a focused tab does not refetch, so a page asks exactly when its code says so; the pages whose specs demand a retry or a poll (tracking, the order page) say it on their own query. That keeps the ported unit specs, which count requests, meaningful.

- **Instead of `useEffect` and `useState` per page**: every page would write loading, error, cancellation and the race between two answers again. The Angular components did that by hand: the order page alone keeps two timers, two start times and a `destroyed` flag for it (`web/src/app/orders/order-page.component.ts` at commit bae1009).
- **One difference from the Angular pages that stays: a retry waits for the tab.** The tracking page retries its first read without a limit, as the Angular page did, but TanStack Query pauses a retry while the tab is hidden: "retries will pause when the browser tab is inactive. This happens because retries respect the same focus behavior as regular refetches" ([Query Retries, "Background Retry Behavior"](https://tanstack.com/query/latest/docs/framework/react/guides/query-retries#background-retry-behavior)). In the installed source the retry goes on only when `focusManager.isFocused()`, and a query continues a paused fetch when the tab gets the focus back (`retryer.ts` and `onFocus` in `query.ts` of `@tanstack/query-core`). Nobody reads a hidden tab, and the read goes on the moment the tab is looked at, so the pause is kept. Polling is another matter: the order page and the studio poll in a hidden tab too (`refetchIntervalInBackground`), with retries off, so their cadence does not depend on the tab.
- **Not for the session.** Who is signed in lives in a small store outside React (`src/auth/session.ts`), read with `useSyncExternalStore`, "a React Hook that lets you subscribe to an external store" ([React reference](https://react.dev/reference/react/useSyncExternalStore)). The API client must reach it on a 401 whichever component made the call, including code that is no component (the uploader, the tracking client), and it is loaded once and never refetched: none of the cache's features apply.
- The interview question: "What is the difference between server state and client state, and why does it matter which library holds which?"

### Styles: Tailwind CSS with our own tokens

The design tokens are theme variables: "special CSS variables defined using the `@theme` directive that influence which utility classes exist in your project" ([Theme variables](https://tailwindcss.com/docs/theme)). Tailwind's own palette is removed (`--color-*: initial`; "all of the default utilities that use that namespace (like `bg-red-500`) will be removed", same page), so a class can only name a colour the design has. A test computes the contrast of every text token on every surface and fails under WCAG AA (`web/build/tokens.test.ts`).

- **Instead of a component library with its own look** (Angular Material on the Angular side, MUI on the React side): the look the owner asked for is not Material's. Angular Material's theming system "is inspired by Google's Material Design", and a theme is "a map that defines color, typography, and density values" ([Theming guide](https://github.com/angular/components/blob/main/guides/theming.md)): the map has no entry for a component's shape or layout. A library restyled past what its theme offers is harder to keep than twenty small components of our own.
- **Instead of CSS modules or plain CSS**: both work. Utilities keep a component's markup and its styles in one file, and the tokens make "which grey?" a closed question. The cost is long class strings, and one sharp edge: two classes for one property do not override each other by their order in `className`, so a shared component is restyled by a variant, never from outside (`web/ARCHITECTURE.md`).
- The interview question: "How do you keep a design consistent across pages written by different people?"

### Behaviour of complex components: Radix primitives

The dialog, the menu and the toast are Radix's, unstyled, with our classes. A modal dialog is the standard example of what is hard to write correctly: Radix's "Focus is automatically trapped within modal", "Esc closes the component automatically", and it "Adheres to the Dialog WAI-ARIA design pattern" ([Radix, Dialog](https://www.radix-ui.com/primitives/docs/components/dialog)). Buttons, fields, cards and the rest are plain elements and need no library.

- **Instead of writing them**: trapping the focus, giving it back when the dialog closes (Esc "Closes the dialog and moves focus to `Dialog.Trigger`", same page) and announcing the title are each easy to get slightly wrong, and only a keyboard or a screen reader shows it.
- **The cost is size**, which is why none of Radix is in the first load: the user menu, the toast list and the dialog are lazy chunks (measured below).
- The interview question: "What does a modal dialog have to do to be accessible?"

### Staying with Angular was the alternative

Keep Angular 22, add Angular Material or a hand-written design system, and restyle. It would have kept the 1,845 lines of unit specs as they are, and it is less work.

It lost on the owner's decision, and the decision has a reason this record can state: the app had no design system on either framework, so the largest part of the work (tokens, components, page layouts, states) is the same on both. What the rewrite adds on top is porting the logic and its specs, with `tests/e2e` as the proof that nothing the browser tests cover has changed.

- The interview question: "You inherit a working front end on a framework the team no longer wants. What do you check before agreeing to a rewrite?"

### What makes the rewrite safe

- **`tests/e2e` is not edited.** `web/ARCHITECTURE.md` lists every `data-testid` with what the specs do with it.
- **`index.html` keeps `<app-root>`** as the element React mounts in, because `tests/smoke/front-door.sh` finds the app by that name.
- **The first-load budget is a build failure.** `web/build/bundle-budget.ts` is a Vite plugin that follows the entry chunk's static imports, adds up the JavaScript and CSS, and fails `npm run build` over 500 kB or when a module of `leaflet`, `hls.js` or `@microsoft/signalr` is in that set. Measured on commit 9bf2274, the base with the home page and five placeholders: 418.4 kB (378.4 kB of JavaScript, 40.0 kB of CSS, not compressed). Measured on commit 9ab154b, with all six pages ported and the Angular app deleted: 432.0 kB (381.7 kB of JavaScript, 50.3 kB of CSS); the pages are chunks of 10 to 68 kB, Leaflet one of 149 kB and hls.js one of 578 kB, each fetched when first needed. With the user menu and the toasts in the first load it was 517.7 kB, over the budget; moving them to lazy chunks is what brought it under. Adding the three libraries to the home page on purpose failed the build with one line per library.
- **The unit specs are ported by name**, one for one. Compared before the Angular app was deleted: each of the 84 names of its specs is the name of a test here (`grep` of both trees, sorted, `comm -23` printed nothing).

### Dependencies

Every dependency is pinned to an exact version that was at least two weeks old on 2026-12-22, the rule of `deploy/kind/versions.env`. The lock file was made once, with `npm install --ignore-scripts --before=2026-12-08`: `before` makes npm "rebuild the npm tree such that only versions that were available on or before the given date are installed" ([npm config, `before`](https://docs.npmjs.com/cli/v11/using-npm/config#before)), which applies the rule to the 377 packages of the tree and not only to the 32 named here.

No install script runs, on the Mac, in CI or in the image: `web/.npmrc` sets `ignore-scripts`, and CI and the Dockerfile pass `--ignore-scripts` as well. With it "npm does not run scripts specified in package.json files", while `npm test` and `npm run` "will still run their intended script" ([npm config, `ignore-scripts`](https://docs.npmjs.com/cli/v11/using-npm/config#ignore-scripts)). One package in the lock file has an install script, `fsevents` (optional, macOS only); it ships its binary, and the dev server and the tests run without the script (measured: `npm ci --ignore-scripts`, then the lint, the tests, the build and `npm run start:mock`). `.npmrc` also sets `min-release-age=14`, so a later `npm install` resolves only versions "that were available more than the given number of days ago" ([npm config, `min-release-age`](https://docs.npmjs.com/cli/v11/using-npm/config#min-release-age)).

Release dates are from `npm view <name>@<version> time`, read on 2026-12-22.

| Package | Version | Released | Why it is here |
|---|---|---|---|
| `react`, `react-dom` | 19.3.1 | 2026-10-14 | The UI library. |
| `react-router` | 8.5.3 | 2026-11-24 | Routes, lazy pages, the guard. |
| `@tanstack/react-query` | 5.108.6 | 2026-12-06 | Server state: caching, polling, cancellation. |
| `radix-ui` | 1.8.4 | 2026-12-07 | The dialog, the menu, the toast: behaviour and accessibility, no styles. One package for all primitives; only what is imported is bundled. |
| `@fontsource-variable/inter` | 5.3.1 | 2026-12-06 | The typeface, served from our own files: the same type on every system, no request to a font service. |
| `@microsoft/signalr` | 10.0.11 | 2026-08-04 | Kept at the version the Angular app had. The tracking hub's client. |
| `hls.js` | 1.7.4 | 2026-10-28 | Kept. The player. |
| `leaflet` | 1.9.4 | 2023-05-18 | Kept. The maps. |
| `vite` | 8.4.1 | 2026-12-02 | The dev server and the build. |
| `@vitejs/plugin-react` | 6.3.1 | 2026-12-02 | JSX and fast refresh in Vite. |
| `@vitejs/plugin-basic-ssl` | 2.3.0 | 2026-03-24 | A self-signed certificate for `npm start`: the `__Host-` session cookie needs an HTTPS page (ADR 0024). `ng serve --ssl` did this before. |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | 2026-11-06 | The styles and their Vite plugin. |
| `typescript` | 6.0.3 | 2026-04-16 | The compiler. Not 7: `typescript-eslint` 8.75.0 declares `typescript >=4.8.4 <6.1.0` as its peer (`npm view typescript-eslint@8.75.0 peerDependencies`). |
| `vitest` | 5.1.2 | 2026-11-25 | The test runner, as before. |
| `jsdom` | 31.0.1 | 2026-11-13 | The DOM the tests run in: no browser on the Mac. |
| `@testing-library/react`, `/dom`, `/user-event`, `/jest-dom` | 16.3.3, 10.4.2, 14.6.14, 8.0.0 | 2026-08-27, 2026-09-13, 2026-12-02, 2026-11-19 | Render a component, act as a user, assert on the DOM. |
| `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks` | 10.16.0, 10.0.1, 8.75.0, 7.1.1 | 2026-11-27, 2026-02-06, 2026-12-07, 2026-04-17 | The lint. The hooks plugin catches a missing effect dependency and a conditional hook, which TypeScript cannot see. |
| `prettier` | 3.10.2 | 2026-12-03 | The format check, as before. |
| `ws`, `@types/ws` | 8.23.1, 8.18.2 | 2026-11-27, 2026-09-29 | Dev only: the mock API's tracking hub is a real WebSocket. |
| `@types/react`, `@types/react-dom`, `@types/leaflet`, `@types/node` | 19.3.3, 19.3.0, 1.9.22, 26.6.11 | 2026-11-25, 2026-09-09, 2026-08-01, 2026-11-26 | Types. |

Left out on purpose: an icon package (twenty inline SVGs in `src/ui/icons.tsx`), `clsx` and `tailwind-merge` (a four-line `cx`), a mocking library for the tests (a fake `fetch` of about a hundred lines, `src/test/fake-api.ts`).

### The mock API

`npm run start:mock` serves the app with every API call answered from fixtures in memory (`web/mock/`), because the Mac usually runs the cluster or nothing, and a page cannot be designed against a blank screen. It is a Vite plugin: `configureServer` is the "Hook for configuring the dev server" whose common use is "adding custom middlewares to the internal connect app", and "`configureServer` is not called when running the production build" ([Vite, Plugin API](https://vite.dev/guide/api-plugin#configureserver)). `vite.config.ts` imports it only in mode `mock`. Measured: no file of `dist/` contains the mock's paths.

- **Instead of a mock inside the browser**: Mock Service Worker "uses the Service Worker API to intercept actual production requests on the network level" ([MSW documentation, "Seamless"](https://mswjs.io/docs/)). Its start-up call would be code of the app, kept out of production by a build flag. A middleware of the dev server is outside the app: the code that runs under the mock is the code that runs under the stack.
- **The risk is drift**: the mock can answer what the services would not. The fixtures are typed with the app's own models, `web/mock/api.test.ts` calls every read the app makes, and the mock is for looking, never for proving: the proof is `tests/e2e` against the real stack.
- The interview question: "What can a mocked back end not tell you?"

## Alternatives considered

They are with each choice above. In one place:

- **Stay on Angular and restyle**: less work, the same design work; lost to the owner's decision.
- **Next.js or React Router's Framework mode**: a server to run, for rendering this app does not need.
- **React Router's Declarative mode**: a guard that reacts to every session change instead of running once at the door.
- **Hand-written fetching in effects**: every page solves loading, errors, races and polling again.
- **A styled component library (MUI, Angular Material)**: its look, not the one asked for.
- **Hand-written dialog, menu and toast**: accessibility bugs we would have to find ourselves.
- **A mock inside the browser**: its start-up is code of the app.

## Consequences

- **Easier:** a page is a folder with one component, its queries and its tests, on shared components that already handle focus, contrast and motion. A new page costs no first-load bytes.
- **Harder:** the app now depends on four libraries' conventions instead of one framework's. `web/ARCHITECTURE.md` is the one place that says how they are used together, and it has to stay true.
- **To watch:**
  - The first load had 81.6 kB of room with the base alone and has 68.0 kB with every page ported. React, React Router and TanStack Query are most of it and grow with their releases. The CSS is one style sheet for the whole app, in the first load: "Tailwind works by scanning your project for utility classes, then generating all of the necessary CSS" ([Detecting classes in source files](https://tailwindcss.com/docs/detecting-classes-in-source-files)), so it grows a little with each page (10.3 kB for the five ported ones). `src/styles/index.css` keeps the Markdown documents out of that scan; with the documents in, the style sheet was 0.8 kB larger (measured). The build says so when the room is gone.
  - A shared component that imports Radix must not be imported by the shell or the home page. The budget catches the size; the rule is "no barrel files" (`web/ARCHITECTURE.md`).
  - React runs effects twice in development. A page that opens a connection, a player or a map closes it in the effect's cleanup, or it leaks in development and hides a real bug.
  - The unit specs run in jsdom, which has no layout: Leaflet and hls.js are faked there, as they were under Angular. Only `tests/e2e` shows that a map takes a click and a video plays.
  - hls.js is one lazy chunk of 578 kB, and Vite's build prints its warning for a chunk over 500 kB. It is not in the first load (the budget would fail the build), and only a page with a player fetches it. The package also exports `hls.js/light`, about a third smaller as source (958 kB against 1,497 kB in `node_modules/hls.js/dist`); it was not taken: `tests/e2e` plays the video in Chrome, and a smaller build would be a change of the player under a rewrite that promises none.
