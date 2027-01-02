# The web app's architecture

For whoever writes or reviews a page. `README.md` says how to run the app; ADR 0037 (`docs/adr/`) says why it is built this way. This file says where things go and which rules every page follows.

**The one rule above the others:** `tests/e2e` must pass unchanged. Every `data-testid`, route and text listed in [the inventory](#the-data-testid-inventory) is a contract with those specs.

## The structure

```mermaid
flowchart TB
    subgraph first["First load (one chunk, under 500 kB)"]
        main[main.tsx] --> providers[Providers: query cache, toasts]
        providers --> router[routes.tsx]
        router --> shell[AppShell: top bar, left menu, session notice]
        shell --> box[SearchBox: the address's q, suggestions]
        shell --> nav[SideNav: the left menu, followed channels]
        shell --> home[HomePage]
        shell -.->|"loader: requireSignedIn"| guard[require-signed-in.ts]
        home --> queries[api/queries.ts]
        box --> queries
        nav --> queries
        queries --> endpoints[api/endpoints.ts]
        endpoints --> http[api/http.ts]
        guard --> session[auth/session.ts]
        shell --> session
        session --> http
        http -.->|"401"| session
    end
    subgraph lazy["Lazy chunks (fetched when first needed)"]
        video[VideoPage + player: hls.js]
        order[OrderPage]
        delivery[DeliveryForm: Leaflet]
        tracking[TrackingPage: Leaflet, SignalR]
        studio[StudioPage + uploader]
        copies[CopiesPage]
        manage[ManageVideoPage: a creator's editions]
        channel[ChannelPage]
        feed[SubscriptionsPage]
        menu[UserMenu, ToastList, Dialog: Radix]
    end
    router -.->|lazy| video & order & tracking & studio & copies & manage & channel & feed
    video -.->|lazy| delivery
    shell -.->|lazy| menu
    http -->|"fetch, X-CSRF: 1"| gateway[(front door, then the gateway: /api, /auth)]
    tracking -->|WebSocket| gateway
```

`main.tsx` renders the providers and the router. The router always renders `AppShell`, and inside it the page of the current route. The home page is in the first load; every other page is a chunk the router fetches when the route is first entered (dashed arrows). A page reads through `api/queries.ts`, which wraps the functions of `api/endpoints.ts`, which all go through `api/http.ts`: the only place that calls `fetch` for the gateway. When any call gets a 401, `http.ts` tells `auth/session.ts` before the error reaches the page, so the header changes whichever component made the call. The three heavy libraries (Leaflet, hls.js, the SignalR client) and the Radix components that are not on the first screen live only in lazy chunks; `npm run build` fails when one of them reaches the first load.

## Folders

```
web/
  index.html          the page; React mounts in <app-root> (tests/smoke/front-door.sh looks for that name)
  vite.config.ts      the dev server (proxy or mock), the build, the tests
  build/              Node-side checks: the first-load budget, the tokens' contrast
  mock/               the dev-only mock API (npm run start:mock); never in a build
  src/
    main.tsx          the entry
    app/              the shell, the routes, the providers, the error and not-found pages
    api/              http client, models, endpoints, query options, problem titles, browser location
    auth/             the session store and the signed-in guard
    ui/               the shared components and the format helpers (the design system)
    maps/             the Leaflet helper shared by the delivery form and the tracking page (lazy only)
    shipments/        shipment statuses: labels, steps (shared by tracking and my copies)
    editions/         an edition's state as its creator sees it (the management page; StatusChip's tones)
    delivery/         the delivery form (lazy; shown by the video page)
    social/           the optimistic write of a reaction or a subscription, and Subscribe (the watch page, the channel page)
    pages/<page>/     one folder per page: the page, its own components and hooks, its tests
    styles/index.css  the design tokens and the base styles
    test/             test setup and helpers
  docs/               design notes of a slice: creator-tools.md
```

Rules:

- **A page owns its folder.** What only one page uses stays in that page's folder. What two pages use is in `ui/`, `api/` or a named shared folder, and the base owns it: a page's task asks for a change there instead of making it.
- **No barrel files** (`index.ts` that re-exports). Import a component from its file: `import { Button } from '../../ui/Button'`. A barrel would pull Radix into every chunk that imports one button.
- **Node-side files** (`vite.config.ts`, `build/`, `mock/`) write the `.ts` extension in relative imports, because Node loads them itself. Files under `src/` do not.
- **TypeScript is strict** (`tsconfig.app.json`): no `any` (ESLint makes it an error), `noUncheckedIndexedAccess`, type-only imports written as `import type`.

## Routing

`src/app/routes.tsx` is the whole table (React Router in Data mode: `createBrowserRouter`).

| Path                  | Page                | Guard             | Loaded |
| --------------------- | ------------------- | ----------------- | ------ |
| `/`                   | `HomePage`          | none              | first  |
| `/videos/:id`         | `VideoPage`         | none              | lazy   |
| `/channels/:slug`     | `ChannelPage`       | none              | lazy   |
| `/orders/:id`         | `OrderPage`         | none              | lazy   |
| `/shipments/:id`      | `TrackingPage`      | `requireSignedIn` | lazy   |
| `/studio`             | `StudioPage`        | `requireSignedIn` | lazy   |
| `/studio/videos/:id`  | `ManageVideoPage`   | `requireSignedIn` | lazy   |
| `/me/copies`          | `CopiesPage`        | `requireSignedIn` | lazy   |
| `/feed/subscriptions` | `SubscriptionsPage` | `requireSignedIn` | lazy   |
| anything else         | `NotFoundPage`      | none              | first  |

- No path may start with `api`, `auth` or `health`: the front door and the gateway send those to the services.
- A page exports a named component (`export function VideoPage()`); the route's `lazy` imports it.
- A page sets the document's title by rendering `<title>` (React moves it to `<head>`): `<title>{`${video.title} · newstore`}</title>`.
- State that should survive a reload or be shareable goes in the address (`useSearchParams`), as the search box's `q`, the home page's `category` and a channel's `tab` do.
- The search box is the shell's, on every page (`app/SearchBox.tsx`). It owns `q` and nothing else: on `/` typing replaces `?q=` after a pause, elsewhere the pause opens `/?q=` as a new entry. A page reads `q` from the address and never keeps a copy of the box's text. The suggestions under the box close when a grid on screen shows its answer for the typed text (an active `videos` or `videosGrid` query with that `q`, `searchTextOf` in `api/queries.ts`), on Escape and on blur.
- To leave the app (sign-in, sign-out, the checkout, a download) assign `browserLocation().href`, never `window.location` directly: tests replace `browserLocation()`.

## The data layer

| File                      | What it is                                                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `api/models.ts`           | The JSON the services send, as types.                                                                                                                                                                        |
| `api/http.ts`             | `http.get/post/put/patch/delete`, `ApiError`, `isStatus(error, 404)`. Adds `X-CSRF: 1`, parses JSON, reports a 401.                                                                                          |
| `api/endpoints.ts`        | `api.orders.create(editionId, delivery)`: one function per call, so a URL is written once.                                                                                                                   |
| `api/queries.ts`          | `queries.order(id)`: the cache key and the read of every GET, for `useQuery`.                                                                                                                                |
| `api/problem.ts`          | `problemTitle(error)`: the problem's title, or "Something went wrong. Try again." `isProblem(error, 'no-channel')`: the problem's type. `fieldErrors(error)`: a validation problem's message for each field. |
| `api/browser-location.ts` | `browserLocation()`: `window.location` behind a function tests can replace.                                                                                                                                  |
| `app/query-client.ts`     | The cache's defaults: no retry, no refetch on focus. A page that wants either says so on its own query.                                                                                                      |

- **Reads** are `useQuery({ ...queries.x(), /* the page's own options */ })`. Polling is `refetchInterval` on the page's query, with the page's own stop rule; a limit in time is measured from `answeredAt(query.state)` (`api/queries.ts`), the latest answer good or bad, so a failed poll keeps the cadence.
- **Writes** are `useMutation({ mutationFn: () => api.x.y(...) })`. After a write, invalidate what it changed by the same key: `queryClient.invalidateQueries({ queryKey: queries.myUploads().queryKey })`. A write shown before the server has it (a like, a subscription) uses `useOptimisticWrite` (`social/use-optimistic-write.ts`): the control shows the click on its way in place of the cache, and only a confirmed state goes into the cache, with `setQueryData`. A failure has nothing to undo, and a refetch meanwhile cannot be overwritten. Two writes of one thing share a `writeScope`, so they run one at a time whichever page sent them.
- **Lists that grow** (the home grid, the subscriptions feed, a video's comments and a comment's replies) are `useInfiniteQuery({ ...queries.videosGrid(filters) })`, `queries.feed()`, `queries.comments(videoId, sort)` and `queries.replies(commentId)`: pages by number until Catalog's `total`, or by cursor until `nextCursor` is null. Every comments call names its `sort` (`top` or `newest`), because Community's default, `newest`, is not the page's; each order is a cache entry of its own. Under `top` a comment whose likes moved between two pages can come again, so the list keeps one per id (`uniqueById`, `pages/video/comments/CommentItem.tsx`). `queries.feed()` joins each page of Community's ids with Catalog's cards (`GET /api/videos?ids=`, at most `VIDEO_IDS_MAX` a call) in its query function, in the ids' order and without what Catalog left out, so a page arrives whole or fails whole. The home grid's next page is a button that an `IntersectionObserver` also presses when it scrolls into view (`useAutoPress`, `pages/home/HomePage.tsx`); the page number is never in the address.
- **A social read** (Community: `videoMe`, `mySubscriptions`, `feed`) can fail while Catalog answers. Its control turns off with a short note, and the page stays (the menu's followed channels, which have no control, are simply absent); it never replaces the page with an error. The subscriptions page, whose list is the feed, shows `feed-error` with Try again in the list's place, and the watch page's Comments tab (`comments`, `replies`, which anyone may read) shows `comments-error` in the tab's place. `related` and `suggestions` answer 404 until Catalog has them: a failure is "none".
- **Errors** are `application/problem+json` (ADR 0006). Show `problemTitle(error)` for an action that failed; decide by `isStatus(error, 404)` or `isProblem(error, '<slug>')` (the type `urn:newstore:problem:<slug>`), never by the title's text. A validation problem (400, `errors` by field) is shown at its fields: `fieldErrors(error)` into each `Field`'s `error`. A 401 needs no message from the page: see below.
- **CSRF**: the gateway refuses a cookie-authenticated call without `X-CSRF: 1` (ADR 0015). `http.ts` adds it to this origin's `/api` and `/auth` calls and to nothing else. A call that must not carry it (a part PUT to S3's presigned URL) does not go through `http.ts`.
- A call outside React (the uploader, the tracking client) uses `api.*` directly, so it still goes through `http.ts`.

## Auth and the guard

The app never sees a token. The gateway keeps the session; the browser has an HttpOnly cookie and asks `GET /auth/user` who it is (ADR 0015).

- `auth/session.ts` is the one store: `user`, `ready` (false until `/auth/user` answered), `notice`. Components read it with `useSession()`; code outside React with `session.getState()`.
- `session.signIn(returnUrl?)` and `session.signOut()` are full-page navigations to the gateway.
- **A 401 from any call** signs the user out in the store (the header shows "Sign in"). When the problem's type ends with `session-expired`, the shell also shows the notice "Your session ended. Sign in again." The page still gets the error and decides what to show in its own place; it never shows a second "session ended" banner. The tracking page has a notice of its own for a session that ends while it tracks (`tracking-signed-out`), and shows it only when the shell's notice is not there.
- **A sign-in that did not finish** comes back from the gateway as `/?signin=failed` or `/?signin=cancelled` (`src/Gateway/Auth/SignInFailure.cs`). The shell reads the flag once (`app/use-sign-in-flag.ts`), replaces the address without it so a reload does not repeat it, and shows the `sign-in-notice` to a signed-out viewer: a warning with Sign in, or a quieter line for a cancel.
- **Until `ready`**, show neither a signed-in nor a signed-out control (the video page's Buy and "Sign in to buy" are both absent until then).
- **The guard** is `loader: requireSignedIn` on the route. It runs when the route is entered: a signed-out viewer is sent to the sign-in and comes back to the same address. It does not run again while the page is shown, so a session that ends later leaves the page where it is.

## The design system

One theme: dark. The tokens are in `src/styles/index.css` (`@theme`); Tailwind makes a utility of each. A component never writes a raw colour, radius, shadow or duration.

### Tokens

| Group    | Tokens (utility)                                                                                    | Use                                                                                                   |
| -------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Surfaces | `canvas`, `surface`, `raised`, `hover` (`bg-surface`)                                               | The page; cards; menus, dialogs, secondary buttons; the hover of a raised thing.                      |
| Lines    | `line`, `line-strong` (`border-line`)                                                               | Decoration (dividers, card edges); the edge of a control (3:1 on every surface).                      |
| Text     | `ink`, `ink-muted`, `ink-faint` (`text-ink-muted`)                                                  | Primary; secondary; labels and placeholders. All pass 4.5:1 on every surface.                         |
| Accent   | `accent`, `accent-hover`, `accent-ink`                                                              | **Only** the page's one main action (Buy, Pay, Confirm), the copies counter, the current step, focus. |
| Meaning  | `success`, `warning`, `danger`, `info`                                                              | A status or a message, always next to text that says the same. Tints: `bg-danger/12`.                 |
| Type     | `text-micro` 11, `xs` 12, `sm` 13, `base` 15, `lg` 17, `xl` 20, `2xl` 24, `3xl` 30, `4xl` 40 (px)   | Each size has its line height. Body is `base`. Inter Variable (`font-sans`); `tabular` for numbers.   |
| Spacing  | Tailwind's 4 px scale; `gutter` for the page's side padding (16 / 24 / 40 px)                       | Inside a card `p-4 sm:p-5`; between cards `gap-4`; between sections `mt-10` to `mt-12`.               |
| Radii    | `rounded-sm` 6, `md` 10, `lg` 14, `xl` 20, `full`                                                   | Small things; controls and notices; cards and covers; dialogs; pills and avatars.                     |
| Shadows  | `shadow-card`, `shadow-pop`, `shadow-glow`                                                          | Cards and primary buttons; what floats (menus, dialogs, toasts); an accent highlight.                 |
| Motion   | `duration-(--duration-fast)` 120 ms, `--duration-base` 200 ms, `--duration-slow` 320 ms; `ease-out` | Hover and press; fades; what enters (`animate-fade-in`, `rise-in`, `pop-in`, `sheet-in`, `shimmer`).  |

`build/tokens.test.ts` computes the contrast of the text, accent, status and control-edge tokens on every surface and fails under WCAG AA. Change a colour there, not in a component.

### Components (`src/ui/`)

Every component passes unknown props (`data-testid`, `aria-*`, `onClick`) to its main element. `className` on a shared component is for layout only (margin, width, grid placement): two classes for one property do not override each other by order, so restyling through `className` fails silently. Ask for a variant instead.

| Component                                                                         | Props                                                                                                                                       | For                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button`, `buttonClass()`                                                         | `variant` primary/secondary/ghost/danger, `size` sm/md/lg, `loading`, `block`, `leading`                                                    | Actions. `buttonClass()` styles a `<Link>` as a button. One `primary` per view.                                                                                                                                                                                                                                   |
| `Field`, `Input`, `Textarea`, `Select`, `SearchInput` (`Field`)                   | `Field`: `label`, `hint`, `error`, child is a function of the control's ARIA props                                                          | Form controls with a visible label, a hint and an announced error.                                                                                                                                                                                                                                                |
| `Card`                                                                            | `padding` none/md/lg                                                                                                                        | A surface that groups what belongs together.                                                                                                                                                                                                                                                                      |
| `Badge`                                                                           | `tone`                                                                                                                                      | A short fixed label: a format, "New".                                                                                                                                                                                                                                                                             |
| `StatusChip`, `ORDER_STATUS`, `SHIPMENT_STATUS`, `UPLOAD_STATUS`, `EDITION_STATE` | `tone`, `live`                                                                                                                              | A status that changes. The maps give each status its tone, the same on every page.                                                                                                                                                                                                                                |
| `Skeleton`                                                                        | `shape` md/lg/full (the radius, never a class); size by `className`                                                                         | The shape of what is loading.                                                                                                                                                                                                                                                                                     |
| `Notice`                                                                          | `tone` info/success/warning/danger, `action`, `role`                                                                                        | A message that stays in the page: a failed action, a slow status.                                                                                                                                                                                                                                                 |
| `ToastProvider`, `useToast()` (`Toast`)                                           | `toast({ title, description, tone })`                                                                                                       | "It happened" that needs no answer. Never for an error the user must act on.                                                                                                                                                                                                                                      |
| `Dialog`                                                                          | `open`, `onOpenChange`, `title`, `description`, `size`, `footer`, `initialFocus`, `fallbackFocus`                                           | A task that takes over the page. A sheet on a phone. Focus starts in its first field.                                                                                                                                                                                                                             |
| `ConfirmDialog`                                                                   | `title`, `description`, `confirmLabel`, `onConfirm`, `loading`, `error`, `fallbackFocus`, the three test ids                                | A question before what cannot be undone. The focus starts on Cancel; it stays open until the caller closes it. Lazy pages only (Radix).                                                                                                                                                                           |
| `Menu`, `MenuTrigger`, `MenuContent`, `MenuItem`, `MenuLabel`, `MenuSeparator`    | Radix DropdownMenu's                                                                                                                        | Actions behind a button.                                                                                                                                                                                                                                                                                          |
| `PageHeader`, `BackLink`                                                          | `title`, `description`, `back`, `actions`                                                                                                   | The page's `<h1>` and what you can do here; the link back, for a page whose `<h1>` is lower.                                                                                                                                                                                                                      |
| `EmptyState`, `ErrorState` (`States`)                                             | `icon`, `title`, `titleAs`, `description`, `action`; `onRetry`, `retrying`                                                                  | A list with nothing in it; a page or list that could not load.                                                                                                                                                                                                                                                    |
| `Price`                                                                           | `value`                                                                                                                                     | A price: two decimals, tabular digits. The services send no currency, so none is shown.                                                                                                                                                                                                                           |
| `CopiesLeft`                                                                      | `left`, `total`                                                                                                                             | "4 left of 10" in the accent with a bar; "Sold out" at zero.                                                                                                                                                                                                                                                      |
| `VideoCover`                                                                      | `src`, `seed`, `durationSeconds`, `imageTestId`                                                                                             | A 16:9 cover with a fallback when there is no picture.                                                                                                                                                                                                                                                            |
| `VideoCard`, `VideoCardSkeleton`, `VIDEO_GRID`                                    | `video`, `layout` grid/side, `edition` cheapest/scarcest, `channelLink` (false on its channel's page), `data-testid` (`video-card` default) | One video of a grid: the home page, a channel's page. Its title is the card's link; the channel's name is a second link, `channel-link`. Then the views and the age, then the cheapest edition on sale, if there is one ("DVD 19.99 · 3 left"), or with `edition="scarcest"` the scarcest ("DVD 29.00 · 2 left"). |
| `Pager`, `pageCountOf()`                                                          | `page`, `pageCount`, `onPage`                                                                                                               | Previous, "Page 2 of 3", Next under a list the API pages. Nothing for one page.                                                                                                                                                                                                                                   |
| `SegmentedControl`                                                                | `label`, `options` (`value`, `label`, `count`), `value`, `onValueChange`, `overflow` wrap/scroll                                            | One choice of a few, all visible: a filter by status with a count on each. A group of native radios. `overflow="scroll"` keeps the pills on one line that scrolls sideways inside the group, with the chosen pill in view (the studio's status filter on a phone).                                                |
| `StatTile`                                                                        | `label`, `value`, `hint`                                                                                                                    | One figure with its name ("Sold 37 of 100"), inside a `<dl>`. Only figures the API sent.                                                                                                                                                                                                                          |
| `Avatar`                                                                          | `name`, `size` sm/md/lg                                                                                                                     | Initials in a circle, for a channel or a user.                                                                                                                                                                                                                                                                    |
| `ProgressBar`                                                                     | a native `<progress>`'s                                                                                                                     | An upload.                                                                                                                                                                                                                                                                                                        |
| icons (`icons.tsx`), `Spinner`, `LogoMark`                                        | `className` for the size                                                                                                                    | Decoration; the control names itself.                                                                                                                                                                                                                                                                             |
| `format.ts`                                                                       | `formatPrice`, `formatCount`, `formatDate`, `formatDateTime`, `formatRelative`, `formatDuration`, `formatBytes`                             | Every number and date the app writes. `formatCount` is a card's count: 1.2K, 12K, 1.5M.                                                                                                                                                                                                                           |
| `formatLabel` (`format.ts`)                                                       | an edition's `format`                                                                                                                       | How a format reads: `Dvd` is "DVD", `Usb` is "USB". Every page that shows a format.                                                                                                                                                                                                                               |

`VideoCard`'s `layout="side"` is the same card below `lg` and, from `lg`, a row for the column beside a player (the watch page's "Up next"): a 168 px cover, then the title on two lines, the channel, "views · age" and the price. It only adds classes from `lg` up, so the grid card (the default) does not change with it; `VideoCardSkeleton` takes the same `layout`.

Also shared: `editions/edition-state.ts` (`editionState`, `canEdit`, `canEndSale`, `EDITION_STATE_LABELS`: Inventory's `state` and `canChange` as the page shows them), `maps/leaflet-map.ts` (`createMap`, `pinOptions` for a marker that is no keyboard stop, `COURIER_OPTIONS`, `PATH_OPTIONS`, dark tiles), `shipments/shipment-status.ts` (`SHIPMENT_STEPS`, `STATUS_LABELS`, `stepState`), `social/use-optimistic-write.ts` (`useOptimisticWrite`, `writeScope`: the reaction's and the subscription's scope ids, `reaction:<videoId>` and `subscription:<channelId>`) and `social/SubscribeButton.tsx` (`useSubscribe`, the subscription's write and its press, with each page's own `confirm`; `SubscribeButton`). Like `ui/` and `api/`, these folders are the base's: a page's task asks for a change there instead of making it.

The home page (`src/pages/home/`) is the reference for how a page is put together. `docs/creator-tools.md` is the design of the creator's pages (a video's editions, the studio's filters, a channel's page): their routes, their reads and writes, an edition's states and their `data-testid`s.

## The states every page handles

| State      | What the page shows                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading    | Skeletons in the shape of the content, inside one `role="status"` element with an `aria-label` ("Loading videos"). No spinner for a page.             |
| Optional   | A section that may turn out absent (a shelf, "Up next") shows nothing while loading, empty, failed or refused: a placeholder would only collapse.     |
| Empty      | `EmptyState`: what is missing and what to do next.                                                                                                    |
| Error      | A read that failed: `ErrorState` with "Try again". An action that failed: a `Notice tone="danger"` next to the action, with the spec's `data-testid`. |
| Not found  | A 404 is not an error: say what does not exist ("No such video.") with a way back.                                                                    |
| Signed out | A public page offers the sign-in where the action would be ("Sign in to buy"). A guarded page never renders signed out; after a 401 see "Auth".       |
| Busy       | While an action is on its way its button is `loading` (disabled), so it cannot be sent twice.                                                         |
| Stale      | While newer data loads behind what is shown, keep showing it (`placeholderData: keepPreviousData`) and dim it; never fall back to skeletons.          |

An optimistic control (a like, Subscribe) is the exception to Busy: it stays enabled and shows the click at once, and its calls go out one at a time ("The data layer", Writes).

## Accessibility

- **Keyboard:** everything works without a mouse, in the order it reads. Use `<button>` for an action and `<a>`/`<Link>` for a place; never a clickable `<div>`.
- **Focus:** the ring is global (`:focus-visible`: 2 px accent, 2 px offset). Never remove it. When a menu closes, Radix returns the focus to its trigger. A `Dialog` has no Radix trigger (a page opens it from state), so `Dialog` itself returns the focus to what had it when it opened, and to its `fallbackFocus` when the action removed that control (End sale removes "End sale": the focus goes to the edition's row).
- **Names:** an icon-only button has an `aria-label`. An input has a visible label (`Field`) or an `aria-label`. Icons and cover pictures are decoration (`aria-hidden`, `alt=""`).
- **Colour is never the only signal:** a status is a word; the colour repeats it.
- **Announcements:** `role="alert"` for a failure the user must know now, `role="status"` for the rest. `Notice` and `ErrorState` set them.
- **Contrast:** WCAG AA on the dark theme: 4.5:1 for text, 3:1 for the edge of a control. Use the tokens; the test holds the numbers.
- **Reduced motion:** `prefers-reduced-motion: reduce` switches every animation and transition off globally. Never signal something by motion alone.
- **One `<h1>` per page** (`PageHeader`), then `<h2>` for sections. A state that is the whole page (a 404, a page that did not load) has no header above it, so its title is the `<h1>`: `titleAs="h1"` on `EmptyState` or `ErrorState`.

## Responsive

Phone first: the unprefixed classes are the phone's (390 px wide), then `sm:` 640, `md:` 768, `lg:` 1024, `xl:` 1280, `2xl:` 1536.

- The content is at most 100 rem wide, with the `gutter`. A page that is a few lines or a list of rows (an order, My copies) puts every state in `NARROW_PAGE` (`ui/layout.ts`): a centred column of 64 rem.
- The left menu is one `<nav>` (`app/SideNav.tsx`): a tab bar fixed to the bottom edge under `md`, a column under the top bar from `md` up, which `menu-toggle` folds to icons. The followed channels show only in the open column. `<main>` has the bottom padding that keeps the last row clear of the phone's bar.
- The top bar keeps `studio-link` and `my-copies-link` from `lg` up (tests/e2e clicks them at 1280 px); below `lg` the menu is the way to those pages.
- A grid of cards goes 1, 2, 3, 4 columns (`sm`, `lg`, `2xl`). Two columns of content (a player and its editions) stack under `lg`.
- A table becomes a list of cards under `md`. Rows must keep their `data-testid` once: render one structure and restyle it, never two copies with one hidden.
- A touch target is at least 40 px high (`Button` `md`).

## Testing

Vitest in jsdom with React Testing Library; no browser. `npm test` runs everything; `npx vitest run src/pages/order` runs one folder.

- **A test file sits next to its code**: `OrderPage.test.tsx`. Test names have the form the Angular app's specs had, `Buy_shows_the_problem_title_on_a_409`, and a test ported from one kept its name: all 84 are here (`web/README.md` says where the old specs are in git).
- **Render** with `renderPage(<OrderPage />, { path: '/orders/:id', route: '/orders/o1' })` (`src/test/render.tsx`): a fresh query cache, the toasts and a memory router. It returns `user` (user-event) and `router` (to assert a navigation). `renderApp(route)` renders the whole app with the shell and the guard.
- **The API** is `fakeApi()` (`src/test/fake-api.ts`): `api.on('GET /api/orders/o1', json(order))` answers every call; `api.hold('POST /api/orders')` keeps one waiting so the test can look at the busy state, then `respond(...)`; `api.calls(route)` are the requests made. `problem(409, { title })` is a problem answer. A call no route answers rejects.
- **Leaving the app**: `const location = replaceBrowserLocation({ origin, pathname, search, href: '' })`, then assert `location.href`.
- **The session**: answer `GET /auth/user` in the fake and `await session.load()`, or render with `renderApp`.
- **Leaflet**: `vi.mock('leaflet', async () => (await import('../../test/fake-leaflet')).fakeLeafletModule())`, then read `leaflet.maps`, `leaflet.markers` and the rest from `src/test/fake-leaflet.ts`.
- **Find elements** as a user would (`getByRole`, `getByLabelText`); use `getByTestId` for the ids of the inventory. Wait with `findBy...` and `waitFor`, never with a sleep.
- **Timers**: `vi.useFakeTimers({ shouldAdvanceTime: true })` for polling, and `await vi.advanceTimersByTimeAsync(ms)`. `setup.ts` puts real timers back.
  - **A test that counts requests to the millisecond** (the order page's: none at 1999 ms, one at 2000) needs more: plain `vi.useFakeTimers()`, TanStack Query notifying through `queueMicrotask` for the file (`beforeEach(() => notifyManager.setScheduler(queueMicrotask))`, and `defaultScheduler` again after each test), and every move of the clock inside `act`, then `getBy...` instead of `findBy...`. Why: `shouldAdvanceTime` also moves the fake clock with real time, 20 ms at a step, which blurs a 1 ms boundary. And TanStack Query tells React about an answer in `setTimeout(callback, 0)` (its `notifyManager.setScheduler` reference), which the fake timers make due 1 ms later when it is created while the clock is being advanced (`clock.duringTick ? 1 : 0` in their code), so the render would trail the answer. In a microtask it lands in the same millisecond. `src/pages/order/OrderPage.test.tsx` does this.
  - **The order page's cadence**, ask again 1 s after each answer, rests on TanStack Query's observer clearing its interval and setting it again on every change of the query's state (`onQueryUpdate` in `@tanstack/query-core`'s `queryObserver.ts`). Its documentation says only that the query "will continuously refetch at this frequency". The ported order-page tests pin the cadence: an upgrade that changes it fails them.
- `src/test/setup.ts` resets everything after each test: the DOM, `fetch`, the location, the timers, the session, the Leaflet record.
- React runs effects twice in development (`StrictMode`). An effect that opens something (a connection, a player, a map, a timer) closes it in its cleanup.

Before a commit: `npm run lint && npm run format:check && npm test && npm run build`. CI's `web` job runs the same four.

## The data-testid inventory

From `tests/e2e` and the app's own unit tests. **e2e** marks what the Playwright specs use; the rest are used by the unit tests. An id is on exactly one element at a time (a list item's id once per item). FakePay's `fakepay-pay` is not ours.

### Shell (`src/app/`)

| Id                                                 | Element                                                                    | Notes                                                                                                                                                                              |
| -------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sign-in`                                          | the header's Sign in button                                                | **e2e** clicks it. Only when signed out and `ready`.                                                                                                                               |
| `user-name`                                        | the user's name in the header                                              | **e2e**: contains the token's name ("Ada").                                                                                                                                        |
| `studio-link`                                      | the top bar's link to `/studio`                                            | **e2e** clicks it: visible in the top bar on a desktop (from `lg`), never in a menu. The left menu's own entry is `nav-studio`.                                                    |
| `my-copies-link`                                   | the top bar's link to `/me/copies`                                         | **e2e** clicks it, same rule. The left menu's own entry is `nav-my-copies`.                                                                                                        |
| `upload-link`                                      | the top bar's Upload: a link to `/studio`                                  | Signed in only. Icon only on a phone.                                                                                                                                              |
| `search`                                           | the search `<input>`, a combobox                                           | **e2e** `fill`s it on `/` and expects the grid to follow. One on every page. On another page the text opens `/?q=`.                                                                |
| `search-suggestions`                               | the list of suggestions under the box, `role="listbox"`                    | From 2 characters, only while it has options. Closes when a grid shows the answer for the typed text, on Escape and on blur.                                                       |
| `search-suggestion`                                | each suggestion, `role="option"`                                           | Clicked or chosen with the arrows and Enter: searches for it at once.                                                                                                              |
| `menu-toggle`                                      | the button that folds the left menu                                        | `aria-expanded`, `aria-controls` the menu. From `md` up.                                                                                                                           |
| `nav-home`                                         | the left menu's Home                                                       | The only entry for a signed-out viewer. Current on `/`, a video and a channel the viewer does not follow.                                                                          |
| `nav-subscriptions`, `nav-my-copies`, `nav-studio` | the left menu's entries for `/feed/subscriptions`, `/me/copies`, `/studio` | Signed in only.                                                                                                                                                                    |
| `nav-channel`                                      | each followed channel in the left menu: a link to `/channels/{slug}`       | From `GET /api/me/subscriptions`, by name. Absent when that call fails, and in the folded menu and the phone's bar.                                                                |
| `sign-out`                                         | the user menu's Sign out item                                              | In the DOM while the menu is open.                                                                                                                                                 |
| `my-channel-link`                                  | the user menu's My channel item: a link to `/channels/{slug}`              | In the DOM while the menu is open, for a user whose `GET /api/me/channel` answered. The menu asks when it is first shown.                                                          |
| `session-notice`                                   | the "session ended" notice                                                 | New in React. `role="status"`.                                                                                                                                                     |
| `sign-in-notice`                                   | the "sign-in did not finish" notice                                        | `?signin=failed`: "Sign-in did not finish. Try again." with a Sign in button; `cancelled`: "Sign-in was cancelled.", no button. `role="status"`. Only when signed out and `ready`. |

### Home (`src/pages/home/`)

| Id                               | Element                                                    | Notes                                                                                                                                                                                                                                                                                                               |
| -------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `video-card`                     | each video's `<li>`                                        | **e2e**: `getByTestId('video-card').getByRole('link', { name: <title> })`, so one link per card, named by the title, and one card per title on the page. A list that can repeat a grid's video (a shelf) gives its cards another id, `shelf-card`, through `VideoCard`'s `data-testid`; the grid keeps the default. |
| `video-thumbnail`                | the cover's `<img>`                                        | Only when the video has a thumbnail.                                                                                                                                                                                                                                                                                |
| `channel-link`                   | the channel's name on a card: a link to `/channels/{slug}` | Not named by the video's title, so the card still has exactly one link that is. On a channel's own page the name is text and this id is absent. The same id is on the channel's name on the video page and, once per `copy-row`, on My copies.                                                                      |
| `card-views`                     | a card's views                                             | "1.2K views". Always there: Catalog sends the counts on every card, "0 views" for a video without stats.                                                                                                                                                                                                            |
| `card-price`, `card-copies-left` | the edition on sale a card names                           | The cheapest: "DVD 19.99" and "3 left"; on "Almost sold out" the scarcest: "DVD 29.00" and "2 left". Absent when that edition is null.                                                                                                                                                                              |
| `category-chip`                  | each chip, with `data-category`                            | All, then the ten categories: a link to `/?category=<name>` that keeps `q`. `data-category` is what Catalog is asked for, empty on All; the chosen one has `aria-current="true"`. An unknown category is All. On screen from the first render, while the grid loads too.                                            |
| `shelf`, with `data-shelf`       | each shelf: `scarce`, `new-editions`, `popular`            | Only without `q` and `category`. Shown when its answer has cards; absent while loading, when empty, and when the call fails.                                                                                                                                                                                        |
| `shelf-card`                     | each card on a shelf: a `VideoCard`                        | Not `video-card`: a shelf can show a video the grid shows too, and **e2e** must find one `video-card` per title.                                                                                                                                                                                                    |
| `load-more`                      | the button under the grid                                  | The next 20; also pressed when it scrolls into view. "Try again" with a notice after a page failed. Absent once every video is loaded.                                                                                                                                                                              |

### Video (`src/pages/video/`)

| Id                                                    | Element                                                          | Notes                                                                                                                                                                                                              |
| ----------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `edition`                                             | each edition, with `data-format`                                 | **e2e**: `getByTestId('edition').and(locator('[data-format=Dvd]'))`; text has "N left".                                                                                                                            |
| `buy`                                                 | the edition's Buy button, inside `edition`                       | **e2e** clicks it. Disabled while buying or when not on sale. Signed in only.                                                                                                                                      |
| `sign-in-to-buy`                                      | the edition's sign-in button                                     | Signed out only.                                                                                                                                                                                                   |
| `buy-error`                                           | the failed order's message                                       | `role="alert"`, the problem's title.                                                                                                                                                                               |
| `player`                                              | the `<video>` element itself                                     | **e2e** calls `play()` on it and reads `currentTime`.                                                                                                                                                              |
| `player-error`                                        | "This browser cannot play this video."                           | `role="alert"`.                                                                                                                                                                                                    |
| `quality`                                             | the quality `<select>`                                           | Option values `-1` (Auto) and the level's index.                                                                                                                                                                   |
| `speed`                                               | the speed `<select>`, in the player's bar                        | Values 0.5, 0.75, 1, 1.25, 1.5, 2: the `<video>`'s `playbackRate`. There from the start.                                                                                                                           |
| `wide-toggle`                                         | the wide mode button, in the player's bar                        | `aria-pressed`. From `lg` up: the player over both columns.                                                                                                                                                        |
| `next-countdown`                                      | "Up next in 5", over the player when it ends                     | Only when "Up next" has a card: opens the first one after 5 s. `role="status"`.                                                                                                                                    |
| `next-cancel`                                         | Cancel, under the countdown                                      | Playing the video again cancels it too.                                                                                                                                                                            |
| `channel-link`                                        | the channel's name under the title: a link to `/channels/{slug}` | Once in the channel row and once per "Up next" card: not unique on this page.                                                                                                                                      |
| `subscriber-count`                                    | "1.2K subscribers" under the channel's name                      | `channel.subscribers` of `GET /api/videos/{id}`; always there, as Catalog always sends it.                                                                                                                         |
| `subscribe`                                           | Subscribe / Subscribed                                           | Optimistic. Absent on the viewer's own channel (`GET /api/me/channel`).                                                                                                                                            |
| `like`, `dislike`                                     | the two halves of the reaction pill                              | `aria-pressed`. Optimistic; pressing the pressed one takes it back.                                                                                                                                                |
| `like-count`                                          | the likes, inside `like`                                         | `likes` of `GET /api/videos/{id}`; always there, as Catalog always sends it.                                                                                                                                       |
| `social-off`                                          | "Likes and subscriptions are not available right now."           | When `GET /api/videos/{id}/me` failed: `like`, `dislike` and `subscribe` are disabled.                                                                                                                             |
| `description-toggle`                                  | Show more / Show less under the description                      | `aria-expanded`. Only for a description over 240 characters or 3 lines.                                                                                                                                            |
| `up-next`                                             | the "Up next" section                                            | Catalog's related videos as `video-card`s, `layout="side"`: the same `<li>` and ids. Absent while loading, if failed or empty.                                                                                     |
| `video-tab`                                           | each tab, with `data-tab`: `comments`, `reviews`                 | A link to `?tab=` (none for `comments`) that keeps the scroll; the open one has `aria-current="true"`. An unknown `tab` is `comments`. From `lg` under the description; below it after the editions and "Up next". |
| `comments-count`                                      | the count in the Comments tab's label                            | `total` of the latest page of `GET /api/videos/{id}/comments`: visible comments, replies included. Absent until the list answered, and when comments are off.                                                      |
| `comment-sort`                                        | the comments' sort `<select>`                                    | `top` (the default, not in the address) and `newest` (`?sort=newest`). A change replaces the address. Only over a list.                                                                                            |
| `comment`, `reply`                                    | each top comment's `<li>`; each reply's, inside its comment's    | With `data-comment-id`. Each comment once, however the pages repeat it.                                                                                                                                            |
| `comment-author`                                      | the author's name, inside `comment` or `reply`                   | A link to `/channels/{channelSlug}` when the author has a channel; text otherwise.                                                                                                                                 |
| `comment-creator`, `comment-pinned`, `comment-edited` | "Creator", "Pinned", "(edited)"                                  | Only when `byCreator`, `pinned`, `edited`.                                                                                                                                                                         |
| `comment-like`, `comment-like-count`                  | the likes, and the number inside them                            | `likes`. Text, not a button: the like on a comment comes later in Phase 8b.                                                                                                                                        |
| `replies-toggle`                                      | "3 replies" under a top comment                                  | A disclosure: the name stays the count, `aria-expanded` carries the state, `aria-controls` names the replies' box. Only when `replies` is above 0. The replies are read when first opened.                         |
| `replies-more`                                        | More replies                                                     | The next 20, by the replies' cursor. Absent after the last.                                                                                                                                                        |
| `load-more`                                           | Load more under the comments                                     | The next 20 top comments, by Community's cursor; disabled while the list is read. Absent after the last page.                                                                                                      |
| `comments-empty`                                      | "No comments yet."                                               | The first page is empty and has no next.                                                                                                                                                                           |
| `comments-off`                                        | "Comments are turned off for this video."                        | `commentsEnabled` false: no list, no sort. `role="status"`.                                                                                                                                                        |
| `comments-error`                                      | the failed read's message, with Try again                        | In the list's place before any comment; where `load-more` was after, for a next page that failed. The player and buying go on.                                                                                     |

### Delivery form (`src/delivery/`)

| Id                 | Element               | Notes                                                                                                     |
| ------------------ | --------------------- | --------------------------------------------------------------------------------------------------------- |
| `delivery-form`    | the `<form>`          |                                                                                                           |
| `delivery-address` | the address `<input>` | **e2e** `fill`s it. `maxlength` 200.                                                                      |
| `delivery-map`     | the map's element     | **e2e** clicks it at x 200, y 150: at least that large, and the id is set only once the map takes clicks. |
| `delivery-pin`     | the pin's coordinates | **e2e**: matches `-?\d+\.\d+, -?\d+\.\d+` after the click. Before: "Click the map to drop a pin".         |
| `confirm-buy`      | Confirm and buy       | **e2e** clicks it. Disabled until an address (1 to 200 characters) and a pin.                             |
| `cancel-buy`       | Cancel                |                                                                                                           |

### Order (`src/pages/order/`)

| Id                 | Element                            | Notes                                                                                                                                                           |
| ------------------ | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `order-status`     | the status                         | Its text is the status as the API sends it ("Reserved").                                                                                                        |
| `reserved-until`   | the `<time>` of the hold           | In Reserved and Paying.                                                                                                                                         |
| `pay`              | Pay                                | **e2e** clicks it and waits for `POST /api/orders/{id}/pay`. Reserved only.                                                                                     |
| `copy-number`      | the copy number                    | **e2e**: its whole text is the digits (`/^\d+$/` after trim). No "#", no label.                                                                                 |
| `track-link`       | link to `/shipments/{id}`          | **e2e** clicks it. A completed DVD order whose shipment was found.                                                                                              |
| `shipment-pending` | "Preparing your shipment…"         | While looking for the shipment.                                                                                                                                 |
| `shipment-late`    | "Your shipment isn't listed yet…"  | After a minute of looking.                                                                                                                                      |
| `refresh-failed`   | "Couldn't refresh the status…"     | `role="status"`. "…; trying again." while the status is polled; otherwise a Try again that reads the order.                                                     |
| `poll-timeout`     | "Still processing, refresh later." | After two minutes of polling.                                                                                                                                   |
| `pay-error`        | the failed payment's message       | `role="alert"`. Under Pay; after a 409 the order is read again, and the 409's title stays under a Failed or Expired order's headline. No other status shows it. |

### Tracking (`src/pages/tracking/`)

| Id                    | Element                                                    | Notes                                                                                                                                                                                            |
| --------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tracking-status`     | the status, with `data-status`                             | **e2e** reads `data-status` (`InTransit`, `Delivered`). Text is the label.                                                                                                                       |
| `tracking-step`       | each of the four steps, with `data-step` and `data-state`  | **e2e**: four of them, all `data-state="done"` at the end.                                                                                                                                       |
| `courier-position`    | the position line, with `data-seq`, `data-lat`, `data-lng` | **e2e** reads `data-lat` and `data-lng` while InTransit.                                                                                                                                         |
| `tracking-map`        | the map's element                                          |                                                                                                                                                                                                  |
| `tracking-address`    | the delivery address                                       |                                                                                                                                                                                                  |
| `tracking-connection` | "Reconnecting…"                                            | While the hub connection is down.                                                                                                                                                                |
| `tracking-signed-out` | the signed-out message                                     | A 401 at the first read: "Sign in to follow this delivery." While tracking: the notice "Your session ended. … to keep tracking." (`role="alert"`), absent when the shell's session notice shows. |
| `tracking-sign-in`    | the Sign in button inside it                               | Absent when the shell's session notice has the Sign in.                                                                                                                                          |
| `tracking-not-found`  | "No such shipment."                                        |                                                                                                                                                                                                  |
| `tracking-load-error` | "The shipment didn't load. Trying again…"                  | `role="alert"`.                                                                                                                                                                                  |

### Studio (`src/pages/studio/`)

| Id                                                                                                                                                 | Element                                   | Notes                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new-video-title`                                                                                                                                  | the title `<input>`                       | **e2e** `fill`s it.                                                                                                                                             |
| `new-video-description`                                                                                                                            | the description `<textarea>`              |                                                                                                                                                                 |
| `create-video`                                                                                                                                     | Create video (submit)                     | **e2e** clicks it. Disabled while the title is blank.                                                                                                           |
| `studio-row`                                                                                                                                       | each video's row, with `data-video-id`    | **e2e**: filtered by the title's text; reads `data-video-id`.                                                                                                   |
| `upload-status`                                                                                                                                    | the row's status                          | **e2e**: its whole text is `Published` or `Failed` (`toHaveText`). Also Draft, Uploading, Processing, Expired.                                                  |
| `failure-reason`                                                                                                                                   | why a Failed upload failed                | **e2e**: its whole text is "The file isn't a video FFmpeg can read" for `unreadable`.                                                                           |
| `upload-file`                                                                                                                                      | the `<input type="file">` of a new upload | **e2e** `setInputFiles` on it: a real file input (it may be visually hidden).                                                                                   |
| `resume-file`                                                                                                                                      | the `<input type="file">` of a resume     |                                                                                                                                                                 |
| `cancel-upload`                                                                                                                                    | Cancel upload                             |                                                                                                                                                                 |
| `upload-progress`                                                                                                                                  | the `<progress>`                          | `max` is the file's size, `value` the bytes sent.                                                                                                               |
| `upload-error`                                                                                                                                     | the row's error                           | `role="alert"`.                                                                                                                                                 |
| `channel-step`                                                                                                                                     | the "Open your channel" `<fieldset>`      | Shown in the form from the start when `GET /api/me/channel` said `no-channel`, and when Catalog refused the video with `no-channel`. Its name is its legend.    |
| `channel-name`                                                                                                                                     | the channel's name `<input>`              | `maxlength` 80. Has the focus when the step appears after a refused Create video; not when it is there from the start.                                          |
| `channel-slug`                                                                                                                                     | the channel's slug `<input>`              | Suggested from the name until edited. `slug-taken` and the slug's validation message show at it.                                                                |
| `channel-description`                                                                                                                              | the channel's description `<textarea>`    | Optional.                                                                                                                                                       |
| `open-channel`                                                                                                                                     | Open channel and create video (submit)    | Disabled while the title, the name or the slug is blank.                                                                                                        |
| `cancel-channel`                                                                                                                                   | Not now                                   | Back to the video form, which then shows the problem's title when a create was refused.                                                                         |
| `channel-error`                                                                                                                                    | the step's error                          | `role="alert"`: a 4xx's title, or "Could not open the channel. Try again."                                                                                      |
| `manage-link`, `sell-link`, `view-video-link`, `studio-search`, `studio-filter`, `studio-sort`, `studio-count`, `studio-no-match`, `clear-filters` | the list's filters and a row's links      | Not used by **e2e**. `docs/creator-tools.md` describes each. `view-video-link` ("Watch", `/videos/{id}`) is also the management page's link to the public page. |

### The creator's pages and a channel's page

`docs/creator-tools.md` has the ids of `/studio/videos/:id` (`src/pages/manage/`), of the studio's filters and links, and of `/channels/:slug` (`src/pages/channel/`), each with its element and notes. None of them is used by `tests/e2e`. Added when the pages moved to the creator's own endpoints: `manage-description`, `edition-revenue`, `sales-total-sold`, `sales-total-revenue`, `sales-revenue-note`, `editions-refresh-error`, the video's edit (`edit-video`, `edit-video-form`, `edit-video-title`, `edit-video-description`, `save-video`, `cancel-edit-video`, `edit-video-error`), and the channel's owner (`channel-owner`, `edit-channel`, `edit-channel-form`, `edit-channel-name`, `edit-channel-description`, `save-channel`, `cancel-edit-channel`, `edit-channel-error`); `edition-load-error` went with the read per edition it reported.

The pages' own components stay in their folders: `src/pages/manage/` has the editions list and row, the form dialog shared by create and change (`EditionFormDialog`), `EndSaleDialog`, `SoldCopiesDialog`, `EditVideoDialog`, `DraftNotice` and `SignedOut`; `src/pages/studio/` has `StudioFilters`, `useStudioFilters` and the pure `filters.ts`; `src/pages/channel/` has `ChannelHeader`, `ChannelTabs`, `ChannelVideos`, `ChannelAbout`, `ChannelOwner` and `EditChannelDialog`.

What Phase 8a adds to a channel's page (`src/pages/channel/`):

| Id                 | Element                                                 | Notes                                                                                                                                    |
| ------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `channel-tab`      | each tab, with `data-tab`: `videos`, `on-sale`, `about` | A link to its address, `?tab=` (none for `videos`); the open one has `aria-current="true"`. An unknown `tab` is `videos`.                |
| `subscriber-count` | "1.2K subscribers" beside the video count               | `subscribers` of `GET /api/channels/{slug}`; always there, as Catalog always sends it. Moves with a click on Subscribe.                  |
| `subscribe`        | Subscribe / Subscribed                                  | Optimistic. "Subscribed" when the channel is in `GET /api/me/subscriptions`. Absent on the viewer's own channel (`GET /api/me/channel`). |
| `social-off`       | "Subscriptions are not available right now."            | When `GET /api/me/subscriptions` failed: `subscribe` is disabled.                                                                        |

### Subscriptions (`src/pages/feed/`)

| Id           | Element                                      | Notes                                                                                                                                             |
| ------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feed`       | the list of cards, a `<ul>` of `video-card`s | Community's order, newest first; an id Catalog left out is skipped, and a card shows once.                                                        |
| `feed-empty` | "No videos from your subscriptions yet."     | The first page is empty and has no next.                                                                                                          |
| `feed-error` | the failed read's message, with Try again    | Community's or Catalog's call failed: in the list's place before any card; where `load-more` was after, for a next page or a refresh that failed. |
| `load-more`  | the button under the list                    | The next page, by Community's cursor; busy while it loads, disabled while the feed is read again. Absent after the last page.                     |

### My copies (`src/pages/copies/`)

| Id                | Element                                                     | Notes                                                                                                                               |
| ----------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `copy-row`        | each copy                                                   | **e2e**: exactly one after the first purchase; contains `#<copy number>`.                                                           |
| `delivery-status` | the copy's delivery cell                                    | **e2e**: contains "Delivered". A dash when there is no shipment.                                                                    |
| `track-link`      | link to `/shipments/{id}`                                   | A DVD with a shipment.                                                                                                              |
| `download`        | Download                                                    | Digital copies only.                                                                                                                |
| `download-error`  | the failed download's message                               | `role="alert"`.                                                                                                                     |
| `channel-link`    | the channel's name in the row: a link to `/channels/{slug}` | Once per `copy-row`, when the video's read answered. It comes with the read of the video the row already makes: no call of its own. |
