# Creator tools: the design

What the web app adds for a creator, on APIs the services already have: selling a video's editions, finding a video in the studio, and a channel's page. `ARCHITECTURE.md` holds the rules every page follows; this note holds what is particular to these three. Every contract below was read from the service's code, named with its file and line (paths from the repository's root).

## The three pages

| Page              | Route                        | Folder               | Guard             | Stories       |
| ----------------- | ---------------------------- | -------------------- | ----------------- | ------------- |
| A video, managed  | `/studio/videos/:id`         | `src/pages/manage/`  | `requireSignedIn` | E-1, E-2, E-3 |
| The studio's list | `/studio?status=&q=&sort=`   | `src/pages/studio/`  | `requireSignedIn` | V-1           |
| A channel         | `/channels/:slug?tab=&page=` | `src/pages/channel/` | none              | V-4           |

All three are lazy chunks. The home page changes in one thing: a card's channel name is a link (`src/ui/VideoCard.tsx`).

## Navigation

```mermaid
flowchart LR
    studio["/studio<br/>my videos, filtered"] -->|"a row's title, or Sell copies"| manage["/studio/videos/:id<br/>the video and its editions"]
    manage -->|"Studio (back link)"| studio
    studio -->|"Watch (a published row)"| video
    manage -->|"View public page (published only)"| video["/videos/:id"]
    video -->|"the channel's name"| channel["/channels/:slug"]
    home["/"] -->|"a card's channel name"| channel
    menu["account menu"] -->|"My channel"| channel
    channel -->|"a card's title"| video
```

A creator opens the studio from the header, finds the video with the filters, and opens its management page by the row's title; a published row also has a "Sell copies" button to the same place and "Watch", straight to its public page. The management page's back link returns to `/studio`. The header's Studio link stays the current one on `/studio/videos/:id`, and Videos on `/channels/:slug` (`NavItem`'s `also`, `src/app/AppShell.tsx`).

A user with a channel opens it from the account menu (My channel, `my-channel-link`), which asks Catalog's `GET /api/me/channel` (below).

## Reads, writes and cache keys

| Call                                     | `api.*`            | `queries.*` and its key                                             | Used by                                   |
| ---------------------------------------- | ------------------ | ------------------------------------------------------------------- | ----------------------------------------- |
| `GET /api/me/videos`                     | `me.videos`        | `myVideos()` `['me','videos']`                                      | studio                                    |
| `GET /api/me/channel`                    | `me.channel`       | `myChannel()` `['me','channel']`                                    | studio, account menu, channel (signed in) |
| `PATCH /api/me/channel`                  | `me.updateChannel` | a mutation                                                          | channel (its owner)                       |
| `GET /api/me/videos/{id}`                | `me.video`         | `myVideo(id)` `['me','videos',id]`                                  | manage                                    |
| `GET /api/me/editions?videoId=`          | `me.editions`      | `myEditions(videoId)` `['me','editions',{videoId}]`                 | manage                                    |
| `GET /api/me/uploads`                    | `me.uploads`       | `myUploads()` `['me','uploads']`                                    | studio, manage (draft)                    |
| `GET /api/videos/{id}/editions`          | `videos.editions`  | `editions(videoId)` `['videos','detail',id,'editions']`             | video                                     |
| `GET /api/editions/{id}/copies`          | `editions.copies`  | `editionCopies(id)` `['editions',id,'copies']`                      | manage (sold copies)                      |
| `PATCH /api/videos/{id}`                 | `videos.update`    | a mutation                                                          | manage                                    |
| `POST /api/editions`                     | `editions.create`  | a mutation                                                          | manage                                    |
| `PATCH /api/editions/{id}`               | `editions.update`  | a mutation                                                          | manage                                    |
| `POST /api/editions/{id}/end-sale`       | `editions.endSale` | a mutation                                                          | manage                                    |
| `GET /api/channels/{slug}?page=&onSale=` | `channels.get`     | `channel({ slug, page, onSale })` `['channels',slug,{page,onSale}]` | channel                                   |

### One read for a video's editions

The page reads a published video's editions in one call to the service that owns them: Inventory's `GET /api/me/editions?videoId=` (`src/Services/Inventory/Editions/EditionEndpoints.cs`, `ListMineAsync`; ADR 0038). It answers every edition the token's subject created, only those of `videoId`, newest first, each with its state and figures, and `totals` for the answer. A video that is not the caller's matches nothing. The video itself is Catalog's `GET /api/me/videos/{id}` (`src/Services/Catalog/Videos/VideoEndpoints.cs`), read straight from Catalog's database, a draft included; someone else's video is a 404, the same answer as an unknown id.

Every write to an edition goes to Inventory too, so the list has the change as soon as the write answers. After **create**, **change** and **end sale** the dialog invalidates `queries.myEditions(videoId).queryKey` and awaits it in the mutation's `onSuccess`, so the dialog stays busy until the list is back and closes with the row already showing Inventory's figures. TanStack Query's documentation: "Returning a Promise on `onSuccess` makes sure the data is updated before the mutation is entirely complete (i.e., isPending is true until onSuccess is fulfilled)" ([Invalidations from Mutations](https://tanstack.com/query/latest/docs/framework/react/guides/invalidations-from-mutations)). After a **refusal** that says the edition moved on (`edition-locked`, `sale-ended`) the list is invalidated without waiting, so the row behind the frozen dialog turns Locked or Ended.

Until this change the page read Catalog's copy of the list (`GET /api/videos/{id}/editions`, about two seconds behind Inventory, ADR 0011) and then one `GET /api/editions/{id}` per edition, and it kept the ids it had created in its own state so a Refresh inside those two seconds would not drop a new row. None of that is needed now: an edition created a moment ago is in the list after a reload.

`['me', 'editions', …]` is not under `['videos']` on purpose: invalidating the catalogue does not refetch Inventory, and the other way round. A read after the first that fails (Refresh, or the read after a write) keeps the editions on the page and says so in `editions-refresh-error`.

## An edition's states

Inventory says the state: `state` is `OnSale`, `SoldOut` or `SaleEnded`, and `canChange` is true while its PATCH could change the price and the copies (`MyEditionResponse.From` uses the same condition as the PATCH's `WHERE`). `editionState()` (`src/editions/edition-state.ts`) only splits `OnSale` into Open and Locked by `canChange`; nothing in the page works a state out of the figures.

```mermaid
stateDiagram-v2
    [*] --> Open: creator creates it (POST /api/editions)
    Open --> Open: creator changes price or copies (PATCH)
    Open --> Locked: a buyer reserves the first copy (lockedAt is set)
    Locked --> SoldOut: the last free copy is reserved (copiesLeft = 0)
    SoldOut --> Locked: a reservation expires or is released (copiesLeft > 0)
    Open --> Ended: creator ends the sale
    Locked --> Ended: creator ends the sale
    SoldOut --> Ended: creator ends the sale
    Ended --> [*]
```

- **Open** (`lockedAt` and `endedAt` are null): on sale, and nobody has reserved a copy. Only here can the price and the number of copies change: Inventory's PATCH is one `UPDATE … WHERE locked_at IS NULL AND ended_at IS NULL` (`EditionEndpoints.UpdateAsync`).
- **Locked** (`lockedAt` set, copies left): on sale with a fixed price and run. A buyer causes this, not the creator, and it never goes back: `lockedAt` is "Set by the first successful reserve and never cleared" (`Edition.LockedAt`, `src/Services/Inventory/Editions/Edition.cs`), also when that reservation expires.
- **SoldOut** (`copiesLeft` is 0, not ended): every copy is sold or held by a buyer who has not paid yet. Not final: `copiesLeft` goes "up on release and expiry" (`Edition.CopiesLeft`), which is the arrow back to Locked.
- **Ended** (`endedAt` set): final. Ending sets `ended_at` and `copies_left = 0` (`EditionEndpoints.EndSaleAsync`); there is no call that reopens a sale. "Pending reservations made earlier stay valid" (its comment), so `copiesSold` can still grow by the copies that were being paid for.

The chip says "On sale" for Open and Locked, "Sold out" and "Sale ended" (`EDITION_STATE_LABELS`); `data-state` carries the exact state. `canEdit` is Inventory's `canChange`; `canEndSale` is everything but Ended. Held copies (reserved, not paid) are Inventory's `copiesHeld`, counted from the reservations, so they are known after the sale ended too: a buyer who reserved before the end still pays and gets a number.

## What the creator sees when a service refuses

`problemTitle(error)` is the service's own sentence; the page decides by `isProblem(error, slug)` or the status.

| Call      | Answer                                         | Where from (`EditionEndpoints`)                                                | What the page shows                                                                                                                                                                         |
| --------- | ---------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| create    | 400 `validation`: `format`, `price`, `copies`  | `Validate(CreateEditionRequest)`, `ValidatePrice`                              | Each message at its field (`fieldErrors`). The form checks the same rules first, so this is the second line of defence.                                                                     |
| create    | 400 `validation`: `videoId`                    | `Validate(CreateEditionRequest)`; `CreateAsync` when Catalog has no such video | `edition-error` with the message: the video is gone.                                                                                                                                        |
| create    | 403 `not-your-video`                           | `CreateAsync`                                                                  | `edition-error` with the title. The page already refuses a video that `/api/me/videos/{id}` does not answer, so this is a race only.                                                        |
| create    | 409 `video-not-published`                      | `CreateAsync`                                                                  | `edition-error` with the title. A draft's page has no "New edition" at all (`manage-draft` says what the draft waits for).                                                                  |
| create    | 503 `dependency-unavailable`                   | `CreateAsync`                                                                  | `edition-error`: "Could not create the edition. Try again." The form keeps its values.                                                                                                      |
| change    | 400 `validation`: `price`, `copies`, `request` | `Validate(UpdateEditionRequest)`, `ValidatePrice`                              | At the fields; `request` ("price or copies is required.") cannot happen: Save is disabled until a value changed.                                                                            |
| change    | 409 `edition-locked`                           | `UpdateAsync`                                                                  | `edition-error` with the title; the list is read again and the row turns Locked; the form's fields are disabled, only Close is left.                                                        |
| change    | 409 `sale-ended`                               | `UpdateAsync`                                                                  | The same, and the row turns Ended.                                                                                                                                                          |
| end sale  | 200, also the second time                      | `EndSaleAsync`                                                                 | The row turns Ended, a toast says so.                                                                                                                                                       |
| any write | 404 `not-found`, 403 `not-your-edition`        | `AuthorizeCreatorAsync`                                                        | The title, in the dialog that sent it (`edition-error`, `end-sale-error`).                                                                                                                  |
| copies    | 404, 403                                       | `GetCopiesAsync` (`AuthorizeCreatorAsync`)                                     | `copies-error` with the title.                                                                                                                                                              |
| any write | 401                                            | the gateway                                                                    | Nothing from the page: the shell's session notice (ARCHITECTURE.md, "Auth and the guard").                                                                                                  |
| any read  | 401                                            | the gateway                                                                    | One sign-in state for the page ("Sign in to manage your videos."), whichever read met it: the video or the list of editions. Never the ordinary error with a retry, which would fail again. |
| any       | 5xx, or no answer                              |                                                                                | The page's own sentence ("Could not … Try again."), never a raw status.                                                                                                                     |

### A draft

A draft's page reads no edition: a draft cannot be sold. `manage-draft` says what the draft waits for, from the video's latest upload in `GET /api/me/uploads` (the studio has usually cached it):

| The latest upload                           | What the page says                                 | What it offers                |
| ------------------------------------------- | -------------------------------------------------- | ----------------------------- |
| none                                        | "This video has no file yet."                      | a link to the studio          |
| `Uploading`                                 | "Its upload stopped partway."                      | a link to the studio (resume) |
| `Processing`                                | "Its file is being converted."                     | Check again                   |
| `Published`, while Catalog still says Draft | "Its file is ready; the video is being published." | Check again                   |
| `Failed`                                    | "Its file could not be processed."                 | a link to the studio          |
| `Expired`                                   | "Its upload ended before it finished."             | a link to the studio          |
| not loaded                                  | "Publish this video to sell copies of it."         | a link to the studio          |

The fourth row is a real moment, not an error: Media publishes the upload, and Catalog publishes the video when it has consumed `VideoPublished` (ADR 0019). The studio shows "Sell copies" by the upload's status, so a click in that moment lands here; Check again reads the video again.

### Keyboard and focus in the dialogs

Each dialog starts in its first field (the create form in Format, the change form in Price), the question before End sale on Cancel. Enter in a field sends the form; Escape closes. When a dialog closes, the focus returns to the button that opened it. Three actions remove that button, and then the focus goes where the page says (`Dialog`'s `fallbackFocus`), never to the top of the page: after End sale and after a refused change, to the edition's row; after the first edition, to the header's New edition. `src/pages/manage/DialogFocus.test.tsx` holds each of these, and they were also run in Chrome 159 through its debugging port (`.superpowers/sdd/creator-tools/screens/final/keyboard-in-chrome.json`, outside the worktree).

A locked or sold-out row has no Edit button; `edition-locked-note` says why: "The price and the number of copies are fixed: the first copy was reserved on {date}." That is E-2 told before the creator tries.

### The form mirrors the service

| Field  | Rule                                                                                                      | Where from                                                                                                                    |
| ------ | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| format | `Digital` or `Dvd` (`EDITION_FORMATS`); cannot change later                                               | the enum `EditionFormat` (`Edition.cs`); `UpdateEditionRequest` has no format (`EditionContracts.cs`)                         |
| price  | more than 0 (an edition is never free), at most two decimals, at most 99,999,999.99 (`MAX_EDITION_PRICE`) | `EditionEndpoints.ValidatePrice` and `MaxPrice`: the most the column `numeric(10,2)` holds (`InventoryDbContext`)             |
| copies | a whole number, 1 to 10,000 (`MAX_EDITION_COPIES`)                                                        | `EditionEndpoints.MaxCopies` and both `Validate` methods; the table's check `ck_editions_copies_total` (`InventoryDbContext`) |

Inventory refuses each price rule with a 400 `validation` at `price` (`ValidatePrice`, since commit `ca75c89`): "price must be greater than 0.", "price must be at most 99999999.99." and "price must have at most two decimal places.". The first refused only a negative price until 2026-12-24; since then it refuses 0 too, because Payments refuses an amount that is not positive, so nobody could pay for a free edition (the owner's decision of that day). An edition saved at 0 before then stays as it was and cannot be bought; its creator ends the sale, or changes the price while no copy has been reserved. Its comment says why the last two are there: PostgreSQL "would round a third decimal away without a word and refuse a ninth digit before the point with an error, which reached the caller as a 500", as its manual describes for `numeric` ("If the scale of a value to be stored is greater than the declared scale of the column, the system will round the value to the specified number of fractional digits. Then, if the number of digits to the left of the decimal point exceeds the declared precision minus the declared scale, an error is raised.", [PostgreSQL, Arbitrary Precision Numbers](https://www.postgresql.org/docs/current/datatype-numeric.html#DATATYPE-NUMERIC-DECIMAL)). The form checks the same rules first, in the creator's words; a refusal from Inventory still shows at the field (`fieldErrors`). The mock refuses them the same way.

### Figures

Only what Inventory sends, and a figure is on the page only when it sent it. Each row: copies sold, left (of the total), test revenue, and held when above 0. The video: Inventory's `totals` (copies sold and test revenue), never a sum the page makes, shown while the video has an edition; for each sold copy, its number and when it was sold (the sold copies dialog).

"Test revenue" is E-4's word (`docs/requirements.md`) for Inventory's `revenue`: `copiesSold × price`, "worked out by Inventory" (its OpenAPI description). ADR 0038 says why it equals the sum of the completed orders today: the price is fixed from the first reservation, and a completed order is never refunded. A copy is sold when its reservation is confirmed after the buyer's payment succeeded; a held copy is not a sale. `sales-revenue-note` says this once, under the totals. There is no money per day, no refund and no currency: no API sends them (`backend-gaps.md`). A copy's `ownerId` is a bare user id and is not shown.

### The video's text

Edit opens a dialog with the title and the description (`EditVideoDialog`). Its limits are Catalog's for creating a video, which a change follows too (`VideoEndpoints.Validate`; `Video.TitleMaxLength` 120 and `Video.DescriptionMaxLength` 5000): the inputs' `maxlength`, and Save disabled while the title is blank ("A video needs a title." at the field) or nothing differs from the video. Only what changed is sent (`PATCH /api/videos/{id}`, Catalog's `UpdateVideoRequest`: a field left out stays as it is), trimmed as the create form trims. Catalog stores a description as it was sent, spaces around it included, so the dialog compares descriptions without those spaces: a stored one with a trailing line break opens with nothing to save. Catalog answers the video as it is now, and the page puts that answer in `queries.myVideo(id)`'s cache, so it shows the new text without another read.

| Answer                                   | What the page shows                                                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400 `validation`: `title`, `description` | Each message at its field until that field changes. `request` (nothing sent) cannot happen: Save is disabled; it would show in `edit-video-error`. |
| 403 `not-your-video`, 404 `not-found`    | The title in `edit-video-error`.                                                                                                                   |
| 401                                      | Nothing from the page: the shell's session notice.                                                                                                 |
| 5xx, or no answer                        | "Could not save the video. Try again." The form keeps what was typed.                                                                              |

The public pages can lag behind. Catalog keeps a video's page and its channel's pages for 60 seconds (`CacheExtensions.EntryLifetime`) in each copy's memory and in Redis. An edit drops them in Redis and in the memory of the copy it reached; another copy that already holds a page serves the old text until its own entry expires (ADR 0009, Consequences). `CachingTests.A_copy_that_already_holds_the_pages_serves_the_old_text_until_its_own_entries_expire` measures it and bounds it by the entry's lifetime. So the dialog of a published video says, once: "The public page can show the old text for up to a minute." The management page's own read is straight from Catalog's database and shows the edit at once.

## The studio's list

The rows are `GET /api/me/videos` joined with `GET /api/me/uploads` by `videoId`, as now. Both arrive whole (no paging, no parameters: `VideoQueries.cs:68-84`), so filtering in the browser is honest here.

- **A row's status** is what the row already shows: Uploading while a run of this page is on its way, otherwise the latest upload's status, otherwise Draft. One function decides it for the chip, the filter and the counts.
- **The address is the state**: `status` (one of the six, or absent for all), `q` (the title contains it, whatever the case), `sort` (`title`; absent is newest first, the API's own order by `createdAt`). A value that is not known reads as absent. The search box keeps its own text while the user types, as the home page's does.
- **A count per status**, counted after the search and before the status filter, so each pill says how many rows it would show.
- **Empty states**: no videos at all (as now); nothing matches the filters (`studio-no-match`, with `clear-filters`).
- A row that is filtered out keeps uploading: the runs live in the page (`useUploadRuns`), not in the row.
- **A row links to its management page** by its title (`manage-link`). A published row also links straight to its public page (`view-video-link`, "Watch"); a draft has no public page, because `GET /api/videos/{id}` answers 404 for it, "its creator's included" (`src/Services/Catalog/Videos/VideoQueries.cs:56-65`).

## My channel

Catalog's `GET /api/me/channel` (`src/Services/Catalog/Channels/ChannelEndpoints.cs`) answers the signed-in user's channel, read straight from its database, or 404 `no-channel` for a user who has not opened one. `queries.myChannel()` (`['me','channel']`) is the one read of it, shared by the studio, the account menu and a channel's page, and asked once per load of the app (a reload, a sign-in and a sign-out are full-page navigations, so each starts an empty cache). Two settings make that so:

- `staleTime: Infinity`: "If set to `Infinity`, the data will never be considered stale" ([useQuery reference](https://tanstack.com/query/latest/docs/framework/react/reference/useQuery)), so a page that mounts later uses the cached answer. The writes that change the answer still reach it: opening a channel invalidates it, and an invalidated query "is marked as stale. This stale state overrides any `staleTime` configurations being used in `useQuery` or related hooks", and is refetched when a page shows it ([Query Invalidation](https://tanstack.com/query/latest/docs/framework/react/guides/query-invalidation)); Edit channel puts Catalog's answer into the cache.
- The 404 `no-channel` is an answer, not an error: the query function returns `null` for it. An error leaves the query with no data, and "A query with no data is always stale" ([Query reference, `isStaleByTime`](https://tanstack.com/query/latest/docs/framework/react/reference/classes/Query)), so with `staleTime` alone a user without a channel, every buyer, was asked again on each page (measured: `A_user_without_a_channel_is_asked_once_and_the_studio_does_not_ask_again` failed with two calls).

**The studio asks first.** A creator without a channel sees the channel step (`channel-step`) in the new-video form from the start, not after a refused Create video. While the answer is on its way, and when it failed, the video form is ready, and the 409 `no-channel` of `POST /api/videos` still opens the step: the answer can change between the two calls. The channel's name takes the focus only when a refused create brought the step; a step that the first read brought appears without moving the focus, because the creator may be typing the title. After the channel is opened the studio reads `myChannel()` again.

**The account menu** has My channel, a link to `/channels/{slug}`, for a user whose read answered; a user without a channel, and a read that failed, get no item. `UserMenu` is a lazy chunk mounted for a signed-in user, and it asks when it is first shown rather than when it opens, so the item is there when the menu is; a signed-out visitor asks nothing. The item is Radix's `DropdownMenu.Item` rendered as the router's `<Link>` (`asChild`): Enter on the trigger opens the menu on it ("opens the dropdown menu and focuses the first item", [Radix, Dropdown Menu, Keyboard Interactions](https://www.radix-ui.com/primitives/docs/components/dropdown-menu#keyboard-interactions)), and Enter follows it (`AppShell.test.tsx`, `My_channel_opens_with_the_keyboard`).

**A channel's page for its owner.** For a signed-in visitor the channel's page also reads `myChannel()`; when it is this channel (by id), the header says "Your channel" (`channel-owner`) and offers Edit channel and a link to the studio. A signed-out visitor asks nothing, and a user without a channel or with another one sees the page as anyone does. For the owner the header's name and description come from `myChannel()`, read straight from Catalog's database, not from the channel's page, which a Catalog copy can hold for up to a minute (ADR 0009): the owner sees their own edit at once.

Edit channel is a dialog with Catalog's limits for opening a channel (`ChannelEndpoints.Validate`; `Channel.NameMaxLength` 80, `Channel.DescriptionMaxLength` 1000): the inputs' `maxlength`, "A channel needs a name." when the name is emptied, and Save disabled until something differs. Only what changed is sent (`PATCH /api/me/channel`, Catalog's `UpdateChannelRequest`), and a description is compared without the spaces around it, as in Edit video; there is no slug, because a channel's address never changes. Catalog answers the channel as it is now: it goes into `myChannel()`'s cache, and the channel's pages (`['channels', slug]`) are read again for their cards. A validation problem shows at its fields; 404 `no-channel`, any other 4xx's title, or "Could not save the channel. Try again." show in `edit-channel-error`; a 401 shows nothing of its own. The dialog says once that the header shows the change at once and that elsewhere (the cards under it, the videos' pages) and for visitors the old text can show for up to a minute.

## A channel's page

`GET /api/channels/{slug}?page=` (`src/Services/Catalog/Channels/ChannelEndpoints.cs:25-52`) answers the channel (`id`, `name`, `slug`, `description`) and `videos`, a `PagedResult` of its published videos, newest first (`VideoQueries.cs:44-54`), 20 to a page (`Paging.cs:9`). An unknown slug is a 404 "Channel not found." (line 48). The page keeps `page` in the address and shows the grid with `VideoCard channelLink={false}` and `Pager`, as the home page did until Phase 8a gave it a grid that grows.

Phase 8a (WA4) puts the videos under three tabs, kept in the address as `?tab=` (none for Videos; an unknown value is Videos): Videos, On sale (the same call with `onSale=true`, which Catalog reads each time instead of from its cache, `ChannelEndpoints.cs:41-46`) and About (the description). The header reads the whole channel under every tab, so its count is never the On sale tab's. It also gets a banner, the subscriber count and Subscribe: `ARCHITECTURE.md`'s inventory lists their ids.

Catalog caches each page of a channel for 60 seconds and drops a channel's entries when one of its videos is published (`src/Services/Catalog/Videos/VideoPublishedHandler.cs:56`). With more than one Catalog instance, another instance's in-process cache "still serve[s] the old entry until the 60 seconds pass" (ADR 0009, Consequences), so a video published a moment ago can be missing for up to a minute. The page does not poll for it.

**The home list gets no new filter or sort.** `GET /api/videos` takes `q`, `page` and `pageSize` and nothing else (`src/Services/Catalog/Videos/VideoEndpoints.cs:17-22`); it orders by text rank for a search and by `publishedAt` otherwise (`VideoQueries.cs:26-36`). Sorting or filtering one page of 20 in the browser would misorder the whole list, so the home page offers only what the service does. Its search already finds a channel by name (`VideoQueries.cs:25`). This held until Phase 8a: its task A9 adds `category`, `onSale`, `format`, `copiesLeftUnder`, `sort` and `ids` to Catalog's list (`VideoFilter.cs`), and the home page's chips and shelves use four of them (`src/pages/home/`): the chips `category` (`HomePage.tsx:32`), the shelves `onSale`, `sort` and `copiesLeftUnder` (`Shelf.tsx:18-28`). The chips show at once, and a shelf shows when its answer has cards. `ids` is the subscriptions feed's (`src/api/queries.ts:125-136`), and no page sends `format`.

## data-testid

None of these is used by `tests/e2e`. Every existing id stays where it is.

### A video, managed (`src/pages/manage/`)

| Id                       | Element                                                                    | Notes                                                                                                                                 |
| ------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `manage-status`          | the video's status chip                                                    | Its text is Catalog's status: `Draft` or `Published`.                                                                                 |
| `manage-not-found`       | "No such video in your studio."                                            | `/api/me/videos/{id}` answered 404: someone else's video or no video.                                                                 |
| `manage-description`     | the video's description                                                    | Three lines at most. Absent when the description is empty.                                                                            |
| `edit-video`             | Edit video, in the header                                                  | Drafts too. Opens the dialog below; the focus returns here when it closes.                                                            |
| `edit-video-form`        | the edit `<form>`                                                          | In a `Dialog`, which starts in the title.                                                                                             |
| `edit-video-title`       | the title `<input>`                                                        | `maxlength` 120.                                                                                                                      |
| `edit-video-description` | the description `<textarea>`                                               | `maxlength` 5000.                                                                                                                     |
| `save-video`             | Save                                                                       | Disabled while the title is blank or nothing changed; busy while it is sent.                                                          |
| `cancel-edit-video`      | Cancel                                                                     | Disabled while the edit is sent.                                                                                                      |
| `edit-video-error`       | the failed edit's message                                                  | `role="alert"`.                                                                                                                       |
| `manage-draft`           | what a draft waits for before it can be sold                               | Instead of the editions; a link to the studio, or Check again.                                                                        |
| `view-video-link`        | link to `/videos/{id}`                                                     | Published only.                                                                                                                       |
| `new-edition`            | New edition                                                                | Published only. The page's one primary action.                                                                                        |
| `refresh-editions`       | Refresh                                                                    | Reads Inventory's list again.                                                                                                         |
| `editions-refresh-error` | a read of the list after the first that failed                             | `role="alert"`. The editions shown stay, from the last answer.                                                                        |
| `sales-total-sold`       | the video's Copies sold tile                                               | Inventory's `totals.copiesSold`. Only while the video has an edition.                                                                 |
| `sales-total-revenue`    | the video's Test revenue tile                                              | Inventory's `totals.revenue`.                                                                                                         |
| `sales-revenue-note`     | what test revenue is                                                       | "Test revenue is copies sold × price, as Inventory counts it: …"                                                                      |
| `creator-edition`        | each edition's `<li>`, with `data-edition-id`, `data-format`, `data-state` | `data-state` is `Open`, `Locked`, `SoldOut` or `Ended`. It can take the focus (`tabindex="-1"`): "Keyboard and focus in the dialogs". |
| `edition-state`          | the edition's chip                                                         | "On sale", "Sold out", "Sale ended".                                                                                                  |
| `edition-price`          | the price                                                                  | `Price`.                                                                                                                              |
| `edition-sold`           | the Sold tile                                                              | `copiesSold`.                                                                                                                         |
| `edition-left`           | the Left tile                                                              | `copiesLeft`, "of {copiesTotal}".                                                                                                     |
| `edition-revenue`        | the Test revenue tile                                                      | Inventory's `revenue`, always shown (0.00 before the first sale).                                                                     |
| `edition-held`           | the Held tile                                                              | Inventory's `copiesHeld`, when above 0; also after the sale ended.                                                                    |
| `edition-locked-note`    | why the price and the copies are fixed                                     | Locked and SoldOut rows.                                                                                                              |
| `edit-edition`           | Edit                                                                       | Open rows only.                                                                                                                       |
| `end-sale`               | End sale                                                                   | Every row but Ended.                                                                                                                  |
| `show-copies`            | Sold copies                                                                | Rows with `copiesSold` above 0.                                                                                                       |
| `edition-form`           | the create or change `<form>`                                              | In a `Dialog`.                                                                                                                        |
| `edition-format`         | the format `<select>`                                                      | Create only.                                                                                                                          |
| `edition-price-input`    | the price `<input>`                                                        |                                                                                                                                       |
| `edition-copies-input`   | the copies `<input>`                                                       |                                                                                                                                       |
| `save-edition`           | the form's submit                                                          | "Create edition" or "Save".                                                                                                           |
| `cancel-edition`         | Cancel, or Close after a refusal                                           |                                                                                                                                       |
| `edition-error`          | the failed write's message                                                 | `role="alert"`.                                                                                                                       |
| `confirm-end-sale`       | End sale, in the confirm dialog                                            |                                                                                                                                       |
| `cancel-end-sale`        | Cancel, in the confirm dialog                                              | Has the focus when the dialog opens.                                                                                                  |
| `end-sale-error`         | the failed end's message                                                   | `role="alert"`.                                                                                                                       |
| `edition-copy`           | each sold copy                                                             | "#3" and when it was sold.                                                                                                            |
| `copies-error`           | the copies that did not load                                               | `role="alert"`.                                                                                                                       |

### The studio's list (`src/pages/studio/`), added

| Id                | Element                                        | Notes                                                                                                                                    |
| ----------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `studio-search`   | the search `<input>`                           |                                                                                                                                          |
| `studio-filter`   | the status `SegmentedControl`                  | Radios named "All 7", "Draft 2", …; each pill has `data-value` and `[data-count]`. One line that scrolls sideways (`overflow="scroll"`). |
| `studio-sort`     | the sort `<select>`                            | Values `newest` and `title`.                                                                                                             |
| `studio-count`    | "3 of 7 videos"                                | Replaces the plain count when a filter is on; a Clear filters button stands beside it then.                                              |
| `studio-no-match` | nothing matches the filters                    |                                                                                                                                          |
| `clear-filters`   | Clear filters                                  | Inside `studio-no-match`.                                                                                                                |
| `manage-link`     | the row's title, a link to its management page | Every row.                                                                                                                               |
| `sell-link`       | Sell copies                                    | Published rows: the same address.                                                                                                        |
| `view-video-link` | Watch                                          | Published rows: `/videos/{id}`.                                                                                                          |

### A channel (`src/pages/channel/`) and the links to it

| Id                         | Element                                        | Notes                                                                                                                |
| -------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `channel-title`            | the channel's name, the page's `<h1>`          | `channel-name` is taken: it is the studio's input.                                                                   |
| `channel-about`            | the channel's description                      | On the About tab. Absent when the description is empty: the tab says so.                                             |
| `channel-video-count`      | "24 videos"                                    | `videos.total` of the whole channel, under every tab.                                                                |
| `channel-not-found`        | "No such channel."                             | A 404.                                                                                                               |
| `channel-owner`            | "Your channel", beside Edit channel and Studio | Only for the signed-in owner (`GET /api/me/channel` is this channel, by id).                                         |
| `edit-channel`             | Edit channel                                   | Opens the dialog below; the focus returns here when it closes.                                                       |
| `edit-channel-form`        | the edit `<form>`                              | In a `Dialog`, which starts in the name.                                                                             |
| `edit-channel-name`        | the name `<input>`                             | `maxlength` 80. "A channel needs a name." when emptied.                                                              |
| `edit-channel-description` | the description `<textarea>`                   | `maxlength` 1000.                                                                                                    |
| `save-channel`             | Save                                           | Disabled while the name is blank or nothing changed; busy while it is sent.                                          |
| `cancel-edit-channel`      | Cancel                                         | Disabled while the edit is sent.                                                                                     |
| `edit-channel-error`       | the failed edit's message                      | `role="alert"`.                                                                                                      |
| `channel-first-page`       | link to the first page                         | On a page number past the last one. Keeps the tab.                                                                   |
| `video-card`               | each video                                     | The shared card, with no `channel-link` here.                                                                        |
| `channel-link`             | a channel's name that leads to its page        | On a home card, on the video page, and once per row of My copies (from the read of the video the row already makes). |

## The mock

`web/README.md` ("The mock API") lists the addresses. In short: `/studio/videos/s-published` has an edition in every state, `s-unsold` none, `s-draft` is a draft, `v1` is not the visitor's; `/channels/long-take` has two pages, `quiet-room` no videos, `ada-workshop` what the visitor published, `nope` is a 404. `?mock=reserved` makes a buyer reserve a copy just before every change (the `edition-locked` race); `?mock=catalog-down` makes creating an edition a 503. In the mock Catalog's copy never lags.

## Not in this slice

What a full creator admin needs and no API offers is listed in `.superpowers/sdd/creator-tools/backend-gaps.md` (outside the worktree): sales beyond Inventory's count (money per day, refunds, a currency), deleting a video, a channel's picture, server-side filters.
