# Phase 8c: The personal area and the studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. The `code-writer` agent builds each task and sees only that task's text and the Global Constraints, so every task carries the names its neighbours rely on.

**Goal:** A signed-in viewer has a personal area (a history that continues where they stopped, Watch later, Liked, Orders, Settings), and a creator has a fuller studio (numbers by day, a comments inbox, sales, the channel's appearance, visibility and removal), with a private or removed video showing in no list, feed or history; a private video's notifications are its creator's alone, and a removed one's are nobody's.

**Architecture:** No new service and no new topic. Community gains the library, the creator's analytics and the settings. Orders gains the buyer's list of orders and saved addresses. Catalog writes `visibility` and the new status `Removed` and obeys both in every list; its snapshot carries them to Community and, for the first time, to Inventory, which ends a removed video's sales. Media signs image uploads. Lists stay "ids from Community, cards from Catalog", so Catalog alone decides what a viewer may see.

**Tech Stack:** as Phase 8a. No new NuGet or npm package: a task that wants one stops and says "needs the owner's approval".

**Spec:** `.superpowers/sdd/phase-8-community/design.md` (a working file, ignored by git), approved by the owner on 2026-12-23. Removal and visibility continue `.superpowers/sdd/creator-admin/design.md`, section 2. This plan follows `docs/plans/2026-12-23-phase-8a-watch.md` and `docs/plans/2027-01-02-phase-8b-conversation.md` and was written against `main` at `9c5da47`. All paths are relative to the repository root, `example/newstore/`.

**Stops for the owner:** none that always happens: the design leaves no decision of 8c to a measurement. Four steps stop only when a check fails: a gate of the last-copy test or Inventory's memory (C4b), the signed image URL (C5), the inbox query's plan (C6), `kind-e2e` past its 60 minutes (EC). C4b and EC also stop once each for a CI run of their branch, which the main session starts.

## What this plan decided where the design left a choice

The owner can change any of these in this plan's pull request; its walkthrough gives each one's reason and alternative.

| # | Decision | Task |
|---|---|---|
| 1 | A task is one issue. One too large for a pull request is two to five ("parts"): C1 (2), C3 (2), C5 (3), C6 (2), WC1 (5), WC2 (2), WC3 (3), WC4 (3). 14 tasks, 28 pull requests against the outline's 14. No pull request passes about 500 changed lines of production code. Tests are not counted toward the bound; the pull request states both numbers in its first lines. Migrations, lock files and dashboard JSON are not counted. This is the main session's ruling of 2027-01-02 from 8a's record, which the owner confirms by merging this plan | those eight |
| 2 | Catalog gets two rules. **Listed** (Published and Public) decides every list, search, related list and suggestion. **Reachable** (Published and not Private) decides a video's own address and a lookup by `ids`. A private video's public address is a 404 for everyone, its creator included; the creator reads and plays it in the studio. A private or removed video's stream and thumbnail stay readable at their addresses for whoever kept them; the later task is Phase 6's: "Media denies or moves a non-public video's prefix; with the cloud's CDN, signed addresses" | C3, WC3 |
| 3 | A video that stops being listed leaves every list at once on every copy of Catalog: a channel's page checks its cached cards against the database. Its own page may be served from another copy's cache for up to 60 s (ADR 0009) | C3 |
| 4 | An unlisted video behaves as on a video site: the main session's ruling of 2027-01-02, which the owner confirms by merging this plan. It takes views, likes, comments, reviews, history and Watch later as a public one does, its views count in its creator's analytics, and a user's own History, Watch later and Liked keep it. It is in no public list, search, related list, suggestion or feed, and is announced to nobody. So Community gets a second rule, `Video.IsReachable`, and C3 part 2 changes code 8a and 8b built: `Videos/Video.cs`, `Reactions/ReactionWriter.cs`, `ReactionEndpoints.cs`, `Views/ViewFlush.cs`, and 8b's `Comments/`, `Reviews/`, `Reports/` and `Notifications/`. A notification is shown to a recipient who can open its video: it is public or unlisted, or it is private and their own (they open it in the studio); a removed video's are nobody's | C3, C1 |
| 5 | Removal is the creator's `DELETE /videos/{id}`: the terminal status `Removed`, 410 `video-removed` for viewers, and no `VideoRemoved` event, which the earlier design planned: the snapshot's `Status` says it. The admin's removal and its reason stay with Phase 7 | C4a |
| 6 | Inventory keeps no copy of videos: its handler acts on `Status` "Removed" alone, with a statement that is safe to repeat | C4b |
| 7 | Pausing history is C1's, as the profile's field `historyPaused`. A save while paused answers 204 and stores nothing | C1 |
| 8 | History, Watch later, Liked, my orders and the comments inbox answer like the feed: `items`, `nextCursor`, `limit` 1 to 50, default 20. Community's three lists leave out what is not reachable before Catalog does | C1, C2, C6 |
| 9 | A saved position is a whole number of seconds from 0 to 86,400, not checked against the video's length | C1 |
| 10 | A saved address is a copy the checkout form fills in: an order keeps its own. "At most 5" is enforced where two requests at once cannot pass it | C2 |
| 11 | Analytics cover 1 to 90 UTC days, 28 by default, and every day of the range is in the answer. The summary also lists each video's totals with its dislikes | C6 |
| 12 | A sold copy moves `copies_sold` only when its `owned_copies` row was inserted, so a replayed event cannot count twice | C6 |
| 13 | An image is one presigned PUT whose URL fixes its size and type, under a second public prefix, `images/{userId}/`. A service stores only a path under the caller's own prefix, and answers a URL. No image is ever deleted, an upload nothing refers to included: a sweep of those is a later task | C5 |
| 14 | The studio's list takes `visibility`, `views`, `likes` and `comments` from Catalog, dislikes from Community and copies sold from Inventory: three reads, each allowed to fail alone | C3, C6, WC3 |
| 15 | The two Watch later writes join the `social` limiter (60 a minute, unchanged). `POST /api/images` gets a policy of its own, `image`, 10 a minute per client. No other route of 8c names one | C5, C8 |
| 16 | `/studio/videos/:id` without `tab` opens Editions, as today; Details, Analytics and Comments are `?tab=` | WC3 |
| 17 | The web tasks of 8c are a chain, so each adds its own calls to `web/src/api/*` and `web/mock/*`, as in 8b: the files have one editor at a time | WC1 to WC4 |
| 18 | The browser specs upload a 20-second clip of their own: the seeded sample plays 10 s, too short for "more than 10 seconds" | EC |
| 19 | Shared documents change twice in the stage: C8 (`docs/architecture.md`, the README's events diagram and Services table, `docs/requirements.md`, `docs/decisions.md`) and EC (the status sentence, 8c's row of the phases, S-4) | C8, EC |
| 20 | V-5 (#19) and A-2 (#18) stay with Phase 7. E-4 (#20) stays open unless the owner closes it when WC4's Sales page merges | C4a, C4b, WC4 |
| 21 | History and Watch later hold at most 1,000 entries for a user, the subscriptions' number (`Subscriptions/SubscriptionWriter.cs:19`): history drops its oldest, Watch later refuses the next with 409 `watch-later-limit` | C1 |

## Where the design and the code differ

- The design's "What is not proven yet" has no row for 8c. The plan's own unproven points are first tests, in C5, C6 and WC1.
- The design writes `GET`, `PUT`, `DELETE /me/watch-later/{videoId}`. The list has no id: `GET /me/watch-later`.
- The outline names "ADR 0044"; a record is named here by its subject and takes the next free number on `main` when its task starts.
- `VideoStatus` has no `Removed`, which the earlier design meant to ship with the channel editing (`src/Services/Catalog/Videos/VideoStatus.cs:4-11`): C3 ships it, C4a writes it.
- One event type on one topic has one handler per service (`src/Shared/Messaging/MessagingRegistry.cs:36`, `MessagingBuilder.cs:41`). C6 extends 8b's handler of `CopyAssigned`; it cannot add a second one.
- The seeded videos say 240 to 1,720 s (`src/Services/Catalog/Seed/sample-catalog.json`) and each plays one 10-second sample (`src/Services/Media/Seed/MediaSeeder.cs:26`); the browser tests' own file is 8 s (`.github/workflows/ci.yml:857-865`).
- The mock-up's overview shows "7 videos" and "31 videos"; a list by cursor has no total, so those two tiles show none.
- The cluster has no Community until 8a's A2 merges (`deploy/kind/services.txt`), so EC waits for it. The outline gives `deploy/` to A2 alone; C5 part 3 adds one setting to Community's chart.

## Global Constraints

`AGENTS.md` binds every step, with the rules file of each area a task touches (`.claude/rules/dotnet.md`, `messaging.md`, `front-door.md`, `telemetry.md`, `local-stack.md`, `cluster.md`, `web.md`). From the design's Constraints, word for word where a value is named:

- Compose stays within 12 GiB (12,096 MiB today). **A quota, a bound or a threshold changes only with a measurement and the owner's word.**
- The existing browser specs pass unchanged, and existing `data-testid`s stay (`web/ARCHITECTURE.md`, "The data-testid inventory").
- The web app's first load stays under 500 kB; every new page is a lazy chunk.
- Contracts only grow: a new field is never `required`; an enum member ships before the code that writes it; a new event type on a shared topic lands with its `AddIgnoredType` lines.

What binds every task here:

- **Branch and pull request.** Branch `phase-8/<slug>` from the latest `main`. The last pull request of a task has `Closes #<issue>`, an earlier one `Refs #<issue>`; each ticks this plan's checkboxes for what it built.
- **Size.** No pull request passes about 500 changed lines of production code ("M"; "S" is about 150). Tests (`tests/`, `*.test.*`) are not counted toward the bound; the pull request states both numbers in its first lines. Migrations, lock files and dashboard JSON are not counted. One that grows stops, says where it would cut, and waits.
- **A new bound is named in the first lines of its pull request,** with its value and its source: the owner confirms it by merging.
- **Walkthrough** (`AGENTS.md`, "Teach while building"), with the task's interview questions. A statement about a framework or a tool links its documentation or the command that proved it; unchecked, it stays out.
- **Service code** (`.claude/rules/dotnet.md`). Errors are `application/problem+json` with `type` `urn:newstore:problem:<slug>`. A migration's index on a table with rows (`reactions` in C1 part 2, `orders` in C2, `editions` in C4b) "locks out writes (but not reads) on the table until it's done" ([CREATE INDEX](https://www.postgresql.org/docs/18/sql-createindex.html)); its walkthrough says so.
- **Community's conventions** (lane M). A path is the service's, without `/api`. An id in a path is bound as text, so a malformed one gets the typed 404 (`Reactions/ReactionEndpoints.cs:24`). A 400's errors key is the field's name (`:40`). "Public" is `Video.IsPublic`; "reachable", from C3 part 2 on, is `Video.IsReachable`: published, and public or unlisted. Neither is repeated in SQL (`Videos/Video.cs:12-22`), and a refusal by either keeps the slug `video-not-public`. No foreign key to `videos` or `channels`. Locks are taken in one order: the row written, `video_stats`, `video_daily_stats`, `channel_stats`, then `notifications`. One migration per part, named in it.
- **Tests** (`.claude/rules/dotnet.md`). A new handler in a service that runs as two copies gets a test with two hosts on one database (`tests/Shared/NewStore.TestSupport/TwoHosts.cs`). A step's tests fail first; after the step, `dotnet test --project tests/<the service's project>` passes. Every class 8c adds to `tests/Community.Tests` joins 8a's collection `reactions` (`ReactionsCollectionDefinition.cs`); a test app reads every earlier event of the run (`KafkaSettings.cs:6-14`), so a test asserts by its own ids.
- **8c adds no Redis key, no metric, no pod, no database role and no realm client.** It adds one background loop: Inventory's first event consumer, with a consumer group on `catalog.snapshots` and an inbox table (C4b). No service's consumer has a liveness check today (`src/Shared/Messaging/MessagingExtensions.cs:76-78`); a shared one is a task of its own, outside 8c. A task that finds it needs another loop stops: a loop comes with its liveness check and a test with two hosts on one database. Community stays at 256 MiB in Compose; PostgreSQL stays at 250 connections with 246 budgeted; the limiter policies are `checkout` (10 a minute), `view` (30), `social` (60), 8b's `comment` and `report` (10 each) and C8's `image` (10).
- **Web** (`.claude/rules/web.md`). Every web pull request passes the four commands in `web/`, `npm run lint && npm run format:check && npm test && npm run build`, and `cd tests/e2e && npm ci --ignore-scripts && npx tsc --noEmit` with no spec edited; the earlier specs pass in its browser job. It may edit the web's shared files for its own calls, routes and ids: `web/src/api/models.ts`, `endpoints.ts`, `queries.ts`; `web/mock/api.ts`, `world.ts`, `api.test.ts`; `web/src/app/routes.tsx`, `routes.test.ts`; `web/ARCHITECTURE.md` (the routing table, the inventory, and "Folders" when it creates a shared folder); `web/README.md` (the mock's addresses).
- **Service endpoints merge dark.** Only C8 edits `src/Gateway/Proxy/ProxyExtensions.cs`.
- **Shared documents.** A service task changes no shared document: it explains itself in its pull request and, where one is named, its decision record. C8 and EC bring the documents up to date. `.github/workflows/ci.yml` belongs to EC.
- **The Mac** (`AGENTS.md`, "On the Mac"). An implementer never starts, stops or restarts the owner's Compose stack. No task of 8c uses the Mac's cluster: a chart change is checked with `deploy/helm/tests/check-charts.sh` and CI. While the owner's rule of 2027-01-02 holds, no full-solution test run on the Mac: an implementer runs the test classes it writes, and its test project once before the last commit. CI proves the rest.
- **Stopping.** An implementer cannot reach the owner and does not push. Wherever a step says **stop**: write the measurement and the options into the report, reply NEEDS_CONTEXT, and touch nothing further until a later dispatch answers. Where a step needs a CI run of the task's branch, stop and name the run; the main session pushes and hands the numbers back.

## Review Focus

What the design implies and its own tests would not catch, most likely first.

1. **A video goes private while another copy of Catalog holds its channel's page in its cache.** Expected: it is in no list at once, on every copy. Test: `A_video_made_private_leaves_a_cached_channel_page_of_a_second_copy_at_once` (C3).
2. **Messages around a removal arrive late or out of order, and a buyer is paying.** Expected: `Removed` is final: a late message changes nothing, a reservation made before it still confirms, and a new edition is refused. Tests: `A_VideoPublished_after_the_removal_changes_nothing_and_is_not_dead_lettered` (C4a); `An_older_snapshot_after_the_removal_reopens_nothing`, `A_reservation_made_before_the_removal_still_confirms` (C4b).
3. **A list names a video that became private or was removed.** Expected: History, Watch later and Liked skip it, and an order still shows, with its status and copy number and no title. Tests: `A_video_that_went_private_leaves_my_history` (C1); `An_order_whose_video_is_gone_still_shows_without_a_title` (WC1).
4. **`CopyAssigned` is replayed after the inbox forgot it.** Expected: the day's copies sold do not grow. Test: `The_same_copy_under_a_new_message_id_counts_once` (C6).
5. **Positions from two tabs, after the end, or out of range.** Expected: one entry per video with the last position sent; a position near the end starts from the beginning; a bad value is a 400. Tests: `Two_saves_at_once_leave_one_entry`, `A_position_outside_0_to_86400_is_a_validation_problem` (C1); `A_position_past_95_percent_starts_from_the_beginning` (WC1).

## Running tasks at once

| Lane | Pull requests, in order | May start when |
|---|---|---|
| M (Community) | C3 part 2, C1 part 1, C1 part 2, C6 part 1, C6 part 2, C7, C5 part 3 | 8b's Community parts have merged (B1 to B7; B8 and B9 merged or dropped). C3 part 2 also waits for C3 part 1 |
| C (Catalog) | C3 part 1, C4a, C5 part 2 | 8b's Catalog pull request (B3 part 2 with B4 part 3) has merged, and 8a's A10 has merged or was dropped |
| O (Orders, Inventory, Media) | C2; C4b; C5 part 1 | C2: now. C4b and C5 part 1 need nothing of Phase 8 either and are later by choice: C4b after C4a, C5 part 1 last. They overlap in writing, not in running tests |
| G (gateway) | C8 | C1 to C4b, C6 and 8b's B10 (the same files) have merged; C5 and C7 have merged or were put off |
| W (web) | WC1 parts 1 to 5, WC2 parts 1 and 2, WC3 parts 1 to 3, WC4 parts 1 to 3 | 8b's lane W has finished: WB1 to WB3, and B8 part 2 and B9 part 2 merged or dropped. Built against the mock API, so it does not wait for the backend, except WC3 part 1, which waits for C3 part 2 |
| E (tests) | EC | C8, WC1 to WC4, 8a's A2 and EA and 8b's EB have merged |

One implementer runs Docker-backed tests at a time (the owner's rule of 2027-01-02); a web implementer runs beside it. C5 and C7 can wait: the stage is done without them.

## File structure

New folders: `src/Services/Community/Library/` (C1) and `Analytics/` (C6); `src/Services/Orders/Addresses/` (C2); `src/Services/Media/Images/` (C5); `web/src/library/`, `images/`, `charts/`, `studio/`, `player/` and `comments/` (shared; the last two moved there by WC3), and `web/src/pages/me/`, `orders/`, `settings/`, `studio-analytics/`, `studio-comments/`, `studio-sales/`, `studio-channel/`.

Names of classes, files and indexes inside these folders, the SQL of the keyset queries, the JSON beyond the fields a task names, a `data-testid` a task does not name, the layout within the mock-ups of `store.html` and the site's texts are left to the implementer, as the design says. A field the backend may not send yet is read with a default in the web app.

---

### Task C1: The library: history, Watch later and Liked

Issue #ISSUE-C1. Lane M. **Two pull requests:** part 1, history (`phase-8/history`, `Refs`), then part 2, Watch later and Liked (`phase-8/watch-later-and-liked`, `Closes`). After C3 part 2. If part 1 passes the bound, it cuts here: history and `/me` | the pause, which moves to part 2.

**Files, part 1:**
- Create: `src/Services/Community/Library/` (the history entity and endpoints; the three lists' cursor, a time and an id as `FeedCursor` holds), a migration `History`, `tests/Community.Tests/HistoryTests.cs`, `LibraryApi.cs`
- Modify: `src/Services/Community/CommunityDbContext.cs`, `Program.cs`, `Reactions/ReactionEndpoints.cs:18`, `:63-83`; B1's `Profiles/Profile.cs` and `ProfileEndpoints.cs`

**Files, part 2:**
- Create: in `Library/`, the Watch later entity and the endpoints of Watch later and Liked; a migration `WatchLater`; `tests/Community.Tests/WatchLaterTests.cs`, `LikedTests.cs`
- Modify: `CommunityDbContext.cs`, `Program.cs`, `Problems.cs`, `Reactions/ReactionEndpoints.cs`

**Interfaces:**
- **Consumes (A4 to A6, C3 part 2):** the rule `Video.IsReachable` (`Videos/Video.cs`); `reactions` (`value` 1 is a like, `updated_at`; `Reactions/Reaction.cs:10-21`); `GET /videos/{id}/me` (`ReactionEndpoints.cs:63-83`); the feed's paging (`Subscriptions/SubscriptionEndpoints.cs:83-115`, `FeedCursor.cs`, `FeedQuery.cs:15-17`).
- **Consumes (B1):** the table `profiles` (key `user_id`; `display_name`, `avatar_path`), which a user has only after a first write; `ProfileWriter.EnsureAsync`, which makes the row; `GET /me/profile` (`{"userId","displayName","avatarPath","channel"}`) and `PATCH /me/profile`. A user without a row is not paused.
- **Produces, endpoints**, all `Policies.SignedIn`; the user is the token's `sub`. A list takes `cursor` and `limit` (1 to 50, default 20) and answers `{"items":[…],"nextCursor":…}`; a cursor this service did not make, or a bad limit, is a 400.

  | Call | Answer |
  |---|---|
  | `PUT /me/history/{videoId}` with `{"positionSeconds":75}` | 204. One entry per user and video: it is created or replaced, and `watched_at` is set. In this order: 400 `validation` at `positionSeconds` unless a whole number from 0 to 86,400 (1.5, text or no value is that same problem); 404 `video-not-public` unless reachable; while history is paused, 204 and nothing is stored. Entries past the user's newest 1,000 are deleted in the same transaction |
  | `GET /me/history` | items `{"videoId","positionSeconds","watchedAt"}`, newest `watched_at` first, then `video_id` |
  | `DELETE /me/history/{videoId}` | 204, also without an entry |
  | `DELETE /me/history` | 204: every entry of the caller is gone |
  | `GET`, `PATCH /me/profile` | gain `historyPaused` (boolean, false by default). A `PATCH` with it alone is valid and makes the row first. Pausing keeps what is stored |
  | `PUT`, `DELETE /me/watch-later/{videoId}` (part 2) | 204, also when nothing changes. `PUT`: 404 `video-not-public` unless reachable; 409 `watch-later-limit` for a new entry past 1,000, two requests at once included |
  | `GET /me/watch-later` (part 2) | items are video ids, newest `added_at` first |
  | `GET /me/liked` (part 2) | items are the ids of the videos the caller likes, newest `updated_at` first. A dislike is not listed |
  | `GET /videos/{id}/me` | gains `positionSeconds` (a number or null) in part 1 and `watchLater` (boolean) in part 2 |

- **Produces, tables (the design, section 3):** `history` (key `(user_id, video_id)`; `position_seconds`; `watched_at`), `watch_later` (key `(user_id, video_id)`; `added_at`), `profiles.history_paused` (boolean, default false), which B1 left to 8c, and an index for each list's order, one on `reactions` among them.
- **All three lists leave out a video that is not reachable** by `Video.IsReachable`, so an unlisted one stays, and list it again when it is. Catalog's `ids` stays the second check.

- [ ] **Step 1 (part 1): Failing tests for history**

`HistoryTests`: `A_position_is_saved_and_replaced`; `The_video_page_carries_my_position_and_not_another_users`; `A_position_for_a_video_that_is_not_reachable_is_404` (unknown, draft, private, removed); `An_unlisted_video_is_saved_and_listed`; `A_position_outside_0_to_86400_is_a_validation_problem` (-1, 86,401, 1.5, text) and `Two_saves_at_once_leave_one_entry`, 50 rounds; `History_is_newest_watched_first_and_pages_do_not_repeat_or_skip` (45 entries: 20, 20, 5); `Watching_again_moves_the_video_to_the_top_once`; `A_video_that_went_private_leaves_my_history` and comes back with its position when public again; `Removing_one_entry_and_clearing_all_leave_other_users_alone`; `Paused_history_stores_nothing_and_answers_204`, and 404 for a private video; `The_1001st_entry_deletes_the_oldest`; `Pausing_keeps_what_is_there_and_unpausing_stores_again`; `A_user_without_a_profile_row_can_pause`; `A_cursor_that_is_not_ours_is_a_validation_problem`; `The_history_query_uses_its_index` (one user with 50,000 entries: `EXPLAIN` shows no sequential scan of `history` and no sort of all the user's rows); `History_needs_a_signed_in_user`.

- [ ] **Step 2 (part 1): Implement, run, pull request**

Commit: `feat(community): watch history with the position, pause and clear`. First lines: a position of 0 to 86,400 seconds, 20 a page and 1,000 entries (this plan). Walkthrough: a sequence diagram of a save (player, gateway, Community, one upsert) and of a page of history; why a position is a row and not a Redis key; where the pause lives. Interview questions: "Every viewer's player writes every 15 seconds. Where do you put that write, and when would you move it?"; "What makes `PUT` the right verb for a position?"

- [ ] **Step 3 (part 2): Failing tests for Watch later and Liked**

`WatchLaterTests`: `Saving_twice_keeps_one_entry`; `Taking_back_what_is_not_there_changes_nothing`; `A_private_video_cannot_be_saved_and_an_unlisted_one_can`; `The_1001st_saved_video_is_409`; `Watch_later_is_newest_added_first_by_pages`; `A_saved_video_that_went_private_leaves_the_list`; `The_video_page_says_whether_I_saved_it`. `LikedTests`: `Liked_lists_my_likes_newest_first_and_not_my_dislikes`; `A_like_taken_back_or_turned_into_a_dislike_leaves_the_list`; `A_liked_video_that_went_private_leaves_the_list`; `Two_users_lists_are_apart`; `The_liked_query_uses_its_index`.

- [ ] **Step 4 (part 2): Implement, run, pull request**

Commit: `feat(community): Watch later and Liked as lists of ids`. First lines: 1,000 saved videos (this plan). Walkthrough: a flowchart of one cursor serving three lists. Interview questions: "A list is ids from one service and cards from another. What must each side guarantee?"; "Why does Liked need an index that reactions did not need?"

---

### Task C2: Orders: my orders and saved addresses

Issue #ISSUE-C2. Branch `phase-8/my-orders-and-addresses`. Lane O. Size M; if it grows, the addresses are the second pull request. Can start now.

**Files:**
- Create: `src/Services/Orders/Addresses/` (the entity, the endpoints), a migration `OrdersListAndAddresses`, `tests/Orders.Tests/MyOrdersTests.cs`, `AddressTests.cs`
- Modify: `src/Services/Orders/Orders/OrderEndpoints.cs:17-26`, `OrderContracts.cs:18-24`, `src/Services/Orders/OrdersDbContext.cs:45-74`, `Program.cs:61`

**Interfaces:**
- **Consumes:** `orders` (`buyer_id`, `created_at`; `Orders/Order.cs`), `OrderResponse` (`OrderContracts.cs:18-24`), the delivery's rules (`OrderEndpoints.cs:177-205`: 1 to 200 characters without control characters, latitude -90 to 90, longitude -180 to 180), `tests/Orders.Tests/OrdersFixture.cs` (`BuyAsync`).
- **Produces, endpoints**, all `Policies.SignedIn` (`OrderEndpoints.cs:20`):

  | Call | Answer |
  |---|---|
  | `GET /me/orders?cursor=&limit=` | 200 `{"items":[…],"nextCursor":…}`: the caller's orders of every status, newest `created_at` first, then `id`. An item is `OrderResponse` with a new field `createdAt`. `limit` 1 to 50, default 20; a bad cursor or limit is a 400. The cursor is opaque, and its encoding is the implementer's (`src/Services/Community/Subscriptions/FeedCursor.cs` is one way) |
  | `GET /me/addresses` | 200, an array of `{"id","address","latitude","longitude","createdAt"}`, newest first |
  | `POST /me/addresses` with `{"address","latitude","longitude"}` | 201 with the address. 400 by the delivery's rules, at `address`, `latitude`, `longitude`. 409 `address-limit` when the caller has 5 |
  | `DELETE /me/addresses/{id}` | 204, also for an unknown id and for another buyer's, which stays |

- **Produces, tables:** `saved_addresses` (`id`, `buyer_id`, `address` up to 200 characters, `latitude`, `longitude`, `created_at`), and an index on `orders (buyer_id, created_at, id)`.
- **At most 5** (the design, section 6) must hold for requests that arrive together: the database or a lock decides, not a count read before the insert. How is the implementer's.
- **`POST /orders` does not change.** A saved address is what the form fills in; the order keeps its own copy (`Order.cs:38-43`). No line of `BuyAsync`, `PayAsync` or the saga changes.

- [ ] **Step 1: Failing tests**

`MyOrdersTests`: `My_orders_are_newest_first_of_every_status`; `Pages_do_not_repeat_or_skip` (45 orders); `Two_orders_created_in_the_same_instant_are_both_listed_once`; `Another_buyers_orders_are_not_mine`; `A_cursor_that_is_not_ours_is_a_validation_problem`; `The_orders_query_uses_its_index` (100 buyers, 50,000 orders); `My_orders_needs_a_buyer` (401; a service token 403). `AddressTests`: `A_saved_address_is_listed_newest_first`; `The_deliverys_rules_apply` (empty, 201 characters, a control character, latitude 91, longitude 181, a missing latitude); `The_sixth_address_is_refused`; `Six_addresses_at_once_leave_five`; `Deleting_makes_room`; `Another_buyers_address_stays_and_the_answer_is_204`; `An_order_keeps_its_address_when_the_saved_one_is_deleted`.

- [ ] **Step 2: Implement, run, pull request**

Expected: the saga's tests pass unchanged. Commit: `feat(orders): a buyer's orders by keyset and up to five saved addresses`. First lines: the bounds 5 addresses (the design) and 20 a page (this plan). Walkthrough: a flowchart of the keyset page; why an order copies the address. Interview questions: "How do you enforce 'at most five' when two requests arrive together?"; "When is a copy of data better than a reference to it?"

---

### Task C3: Catalog writes visibility and obeys it everywhere

Issue #ISSUE-C3. **Two pull requests.** Part 1, Catalog (`phase-8/visibility`, lane C, size M, `Refs`): after 8b's Catalog pull request (B3 part 2 with B4 part 3), and A10 merged or dropped; if it passes the bound, the studio's list fields are a pull request of their own. Part 2, Community (`phase-8/unlisted-videos`, lane M, size S, `Closes`): after part 1 and 8b's Community parts.

**Files, part 1:**
- Create: `tests/Catalog.Tests/VisibilityTests.cs`; `docs/adr/NNNN-a-videos-visibility-and-removal.md` (the next free number on `main`)
- Modify: `src/Services/Catalog/Videos/VideoStatus.cs`, `VideoVisibility.cs` (its comments say the rule as decided), `VideoModels.cs:23-42`, `VideoQueries.cs:120-194`, `VideoEndpoints.cs:21-44`, `:136-237`; `Editions/EditionEndpoints.cs:13-19`; `Channels/ChannelEndpoints.cs:28-55`; `tests/Catalog.Tests/CachingTests.cs`; A10's related and suggest queries, if they are on `main` (if they answer from the cache, they get the channel page's check)

**Files, part 2:**
- Create: `tests/Community.Tests/UnlistedVideoTests.cs`
- Modify: `src/Services/Community/Videos/Video.cs:12-22`, `Reactions/ReactionWriter.cs:25-31`, `ReactionEndpoints.cs:60-83`, `Views/ViewFlush.cs:96-103`; every `Video.IsPublic` in 8b's `Comments/`, `Reviews/` and, if B8 was built, `Reports/`; B5's filter in `Notifications/NotificationQueries.cs`; `tests/Community.Tests/ViewFlushTests.cs` and the tests of 8a and 8b with `Unlisted` among their refused cases; the decision record

**Interfaces:**
- **Consumes (A3):** `videos.visibility` (`Public` by default) and `VideoVisibility` (`Videos/VideoVisibility.cs:7-17`), which nothing writes yet; the snapshot already carries it (`Snapshots/CatalogSnapshots.cs:37`). Every public list starts from `VideoQueries.Published` (`VideoQueries.cs:188-194`).
- **Produces, the write:** `PATCH /videos/{id}` (`VideoEndpoints.cs:136-207`) accepts `visibility`: exactly `Public`, `Unlisted` or `Private`, else 400 at `visibility`. It applies to a published video: for a draft, 409 `video-not-published`, and nothing of the request is written. It is one more field of the same `UPDATE`, with `version + 1` and the snapshot in its transaction (`:162-199`), and the cache tags dropped after the commit (`:203`).
- **Produces, two rules, each written once in `VideoQueries`:**
  - **listed**, Published and Public: `GET /videos` with every filter and sort, a channel's page, related videos and suggestions.
  - **reachable**, Published and not Private: `GET /videos/{id}`, `GET /videos/{id}/editions` and `GET /videos?ids=`, a lookup by address, so a user's own lists keep an unlisted video. A private video is a 404 at the first two for everyone, its creator included, and left out of `ids`; the creator has `GET /me/videos/{id}`.
- **Produces, fields:** `GET /videos/{id}` gains `visibility`. `GET /me/videos` and `GET /me/videos/{id}` gain `visibility`; `GET /me/videos` also gains `views`, `likes` and `comments` from `video_stats`, zeros without a row.
- **A channel's page** is cached for 60 s (`Caching/CacheExtensions.cs:13`, `Channels/ChannelEndpoints.cs:211-231`), and another copy's in-process entry outlives a dropped tag (`CachingTests.A_copy_that_already_holds_the_pages_serves_the_old_text_until_its_own_entries_expire`). So before it answers, the page checks its cards against the database by the listed rule, where it already reads their editions (`ChannelEndpoints.cs:53`), and drops a card that fails. `total` may be one high for up to 60 s.
- **`VideoStatus.Removed`:** the member only. Nothing writes it; both rules treat it as neither listed nor reachable.
- **Part 2, Community:** `Video.IsReachable`, written once beside `Video.IsPublic` (`Status` "Published", and `Visibility` "Public" or "Unlisted"), replaces it wherever part 2's **Files** name it. `Video.IsPublic` stays where a video is announced to someone who did not open it: the feed (`Subscriptions/FeedQuery.cs:25`) and B6's announcement with its fan-out, made once, when it is first public (`videos.announced_at`). B5's filter, one for the notification list and the unread count, becomes "the recipient can open the video": it is reachable, or it is published and private (a third condition, written once beside the two rules and not repeated) and the recipient is its creator (`CreatorId`), who opens it in the studio; a removed video's are shown to nobody, its creator included, whatever its visibility was, because no page of it is left. An item's `video` gains `reachable` (a boolean, the video's `Video.IsReachable`), so that the web knows where an entry can lead.

- [ ] **Step 1 (part 1): Failing tests**

`VisibilityTests`: `Visibility_needs_a_published_video`, and a title sent with it is not written; `A_visibility_outside_the_three_is_a_validation_problem` (`public`, `Hidden`, 5); `Changing_visibility_enqueues_the_next_snapshot`, and with the outbox insert made to fail the column is unchanged; `An_unlisted_video_opens_by_its_address_and_is_in_no_list` (absent wherever the listed rule decides, a search for its title and its category among them; answered wherever the reachable rule does); `A_private_video_is_404_at_its_address_for_everyone_and_in_no_list` (anonymous, another user, its creator; its editions are 404 and `ids` leaves it out), while `GET /me/videos/{id}` answers 200 with its `playbackUrl`; `Back_to_Public_lists_it_again`; `Someone_elses_video_is_403_and_unchanged`; `My_videos_carry_visibility_and_counts`; `A_row_with_the_status_Removed_is_read_without_an_error_and_is_nowhere_public` (the row is written by SQL).

In `CachingTests`, with a second host: `A_video_made_private_leaves_a_cached_channel_page_of_a_second_copy_at_once`.

- [ ] **Step 2 (part 1): Implement, run**

Expected: `VideoTests`, `VideoIdsTests` and `ChannelTests` pass unchanged. Commit: `feat(catalog): visibility is written, and a list shows only what is public`.

- [ ] **Step 3 (part 1): The decision record, pull request**

**"A video's visibility and removal"**, which takes over the earlier design's 0039: the two rules; a 404 for the creator at the public address against reading the optional token there; lists exact at once against a page that may lag 60 s, with the cost of closing that too; Community's two rules and who is shown a notification; two accepted gaps: a private or removed video's stream and thumbnail stay readable at their addresses for whoever kept them (`hls/*` is public, `src/Services/Media/Storage/StorageSetup.cs:67-80`) until, in Phase 6, Media denies or moves the prefix or a CDN signs addresses, and an edition id someone kept still reserves a private video's copy until the video is removed (`src/Services/Inventory/Reservations/ConditionalUpdateStrategy.cs:73` checks no visibility); and, built in C4a: `Removed` is final and shared by the creator and, in Phase 7, the admin, sales end, files stay. Walkthrough: a flowchart of who sees a video, by visibility and by the way they ask; a sequence diagram of a video that goes private, down to Community's copy. Interview questions: "Two services must agree that a video is private. Which one enforces it, and what if their copies disagree?"; "You cache a page for 60 seconds. What may be stale, and what may never be?"

- [ ] **Step 4 (part 2): Tests, implement, pull request**

`UnlistedVideoTests`, on a snapshot with `Visibility` "Unlisted". Failing today: `An_unlisted_video_takes_a_like_a_comment_a_reply_and_a_review`; `Its_me_answer_and_its_comment_and_review_lists_are_200`; `Its_creators_and_a_commenters_notifications_are_listed_and_counted`; `A_private_videos_notifications_are_listed_and_counted_for_its_creator_alone_and_a_removed_ones_for_nobody` (the removed video was private); `An_item_says_whether_its_video_is_reachable`; in `ViewFlushTests`, `A_view_of_an_unlisted_video_is_counted_in_its_day`. Guards: `An_unlisted_video_is_in_no_feed_and_announces_nothing`; `Once_public_it_is_announced_to_every_subscriber_once`; `A_draft_a_private_and_a_removed_video_are_refused_as_before` (a theory over the moved calls). Expected: in 8a's and 8b's tests only `Unlisted` among refused cases changes, and a private video's creator among B5's left-out recipients. Commit: `feat(community): an unlisted video takes what a public one takes`. Walkthrough: a before-and-after flowchart of which call asks which rule. Interview question: "One rule became two. How do you find every place that must choose?"

---

### Task C4a: Catalog removes a video

Issue #ISSUE-C4a. Branch `phase-8/video-removal`. Lane C. Size M. After C3 part 1. It does not close #19: V-5, the admin's removal in Phase 7, reuses this transition.

**Files:**
- Create: `src/Services/Catalog/Videos/VideoRemoval.cs` (the one transition), a migration `VideoRemoval`, `tests/Catalog.Tests/VideoRemovalTests.cs`
- Modify: `src/Services/Catalog/Videos/Video.cs`, `VideoEndpoints.cs`, `VideoQueries.cs:138-182`, `Editions/EditionEndpoints.cs:13-19`, `Problems.cs`; the decision record "A video's visibility and removal" (C3's)

**Interfaces:**
- **Consumes (C3):** `VideoStatus.Removed`; the listed and reachable rules, which already leave it out.
- **Produces:** `DELETE /videos/{id}`, `Policies.SignedIn`: 204 for the caller's draft or published video, and 204 again when it is already removed, with no second snapshot. 403 `not-your-video` for someone else's; 404 `not-found` for an unknown id.
- **One statement,** guarded by the owner and by `status <> 'Removed'`, sets `status`, `removed_at`, `removed_by` (`creator`; `admin` arrives with V-5) and `version + 1`. When it changed a row, the snapshot is enqueued in the same transaction (`Snapshots/CatalogSnapshots.cs:17-50`, which needs one, `:85-92`). After the commit the tags `video:{id}` and `channel:{slug}` are dropped.
- **`Removed` is final.** `VideoPublishedHandler` changes a draft only (`Videos/VideoPublishedHandler.cs:36`) and does not dead-letter, because the row exists (`:40-51`).
- **Viewers:** `GET /videos/{id}` and `GET /videos/{id}/editions` answer **410** `video-removed`, with no title in the body. **The creator:** `GET /me/videos` no longer lists it, `GET /me/videos/{id}` is a 404, `PATCH /videos/{id}` is 409 `video-removed`.
- **Other services:** `GET /videos/{id}/owner` answers `Status` "Removed" (it sends the enum's name, `VideoEndpoints.cs:70`), so Media refuses a file (`src/Services/Media/Uploads/UploadEndpoints.cs:67-69`). The snapshot's `Status` is "Removed": Community's copy stops being public by its own rule, and Inventory acts on it in C4b.
- **What stays:** the files in S3 (`docs/decisions.md`, "No files are deleted in Phase 2, V-5 included"), and sold copies with their buyers: Orders is not told.

- [ ] **Step 1: Failing tests**

`VideoRemovalTests`: `A_draft_and_a_published_video_are_removed`; `Removing_twice_is_204_and_one_snapshot`; `The_removal_and_its_snapshot_commit_together`; `A_VideoPublished_after_the_removal_changes_nothing_and_is_not_dead_lettered`; `A_removed_video_is_410_at_its_address_and_in_no_list`, and the 410 carries no title; `A_removed_video_leaves_my_videos_and_cannot_be_edited`; `Someone_elses_video_is_403_and_stays`; `The_owner_lookup_says_Removed`; `The_migration_applies_to_a_database_with_videos`.

- [ ] **Step 2: Implement, run, pull request**

Commit: `feat(catalog): a creator removes a video, for good`. The record gains what was built and the accepted gaps: up to 60 s of the page from another copy's cache, and an upload in flight for a removed draft that is still processed. Walkthrough: a state diagram (Draft, Published, Removed); a sequence diagram from the `DELETE` to Community's copy and Inventory's editions. Hands-on change for the owner: take `status <> 'Removed'` out of the statement and see which test fails. Interview questions: "Soft delete or hard delete: what breaks with each here?"; "Why is 'removed' a state in a snapshot and not an event of its own?"

---

### Task C4b: Inventory ends a removed video's sales

Issue #ISSUE-C4b. Branch `phase-8/removed-video-sales`. Lane O. Size M. After C4a, by choice: its tests make their own snapshots. It does not close #19.

**Files:**
- Create: `src/Services/Inventory/Editions/VideoSnapshotHandler.cs`, a migration `InboxAndEditionsByVideo`, `tests/Inventory.Tests/VideoRemovedTests.cs`
- Modify: `src/Services/Inventory/InventoryDbContext.cs:66-67`, `Program.cs:42-44`, `Editions/EditionEndpoints.cs:96-101`, `Clients/CatalogClient.cs:48-52`; `tests/Inventory.Tests/InventoryFixture.cs`, `TwoHostTests.cs`, `MigrationTests.cs`; a dated note in `docs/adr/0042-catalog-publishes-snapshots.md`

**Interfaces:**
- **Consumes (A3, C4a), from `NewStore.Contracts.Catalog`:** `CatalogEvents.Topic` ("catalog.snapshots"), `CatalogEvents.Partitions` (3), `VideoSnapshot` with `VideoId` and `Status` ("Removed" from C4a), and `ChannelSnapshot` on the same topic. `GET /videos/{id}/owner` with `Status` "Removed".
- **Produces, Inventory's first consumer:** the model calls `AddInbox()` and the migration creates `inbox_messages` and an index on `editions (video_id)`. Registration: `AddTopic(CatalogEvents.Topic, CatalogEvents.Partitions)`, `AddHandler<VideoSnapshot, VideoSnapshotHandler>(CatalogEvents.Topic)`, `AddIgnoredType<ChannelSnapshot>(CatalogEvents.Topic)`.
- **The handler:** for `Status` "Removed" it ends every open edition of the video as the creator's own "end sale" does (`Editions/EditionEndpoints.cs:206-210`): `ended_at` set, `copies_left` 0, where `ended_at` is null. Any other status changes nothing. It keeps no copy of videos and compares no version.
- **From code that exists:** a reservation made earlier still confirms (`:204-205`); a new reserve needs `ended_at IS NULL` (`Reservations/ConditionalUpdateStrategy.cs:73`); the snapshot pass publishes the ended editions (`Editions/Snapshots/EditionSnapshots.cs:40-52`), so Catalog's cards follow.
- **`POST /editions`** for a removed video: 409 `video-removed`, beside `video-not-published` (`:97-101`).
- **Tests' consumers:** each fixture gets its own `Messaging:ClientId`, which is the consumer group (`src/Shared/Messaging/Kafka/KafkaConsumerService.cs:80`), as `tests/Catalog.Tests/KafkaSettings.cs:14` does; the two hosts of a two-host test share one.
- **The cluster:** Inventory scales to 3 copies (`deploy/helm/services/inventory/values.yaml`) and the topic has 3 partitions, so no chart changes. A new group starts at the earliest message (`KafkaConsumerService.cs:83`): its first start reads every snapshot Kafka still holds, one inbox row each.

- [ ] **Step 1: Failing tests**

`VideoRemovedTests` (snapshots produced to real Kafka): `A_removed_snapshot_ends_every_open_edition_of_the_video_and_no_other`; `A_snapshot_of_any_other_status_ends_nothing`; `An_older_snapshot_after_the_removal_reopens_nothing`; `The_same_removal_under_two_message_ids_changes_nothing_more`; `A_reservation_made_before_the_removal_still_confirms`; `A_new_reserve_is_409_sale_ended`; `The_next_edition_snapshot_says_ended`; `A_channel_snapshot_is_skipped_without_a_warning`; `An_edition_of_a_removed_video_is_refused`. `TwoHostTests.Two_hosts_end_a_removed_videos_editions_once`: 10 runs in a row. `MigrationTests.The_migration_adds_the_inbox_to_a_database_with_editions`.

- [ ] **Step 2: Implement, run**

Commit: `feat(inventory): a removed video's sales end, from Catalog's snapshot`.

- [ ] **Step 3: The money path's numbers**

Inventory decides the last copy and has never run a consumer. Commit, then **stop** with NEEDS_CONTEXT: "C4b needs the `compose-smoke` and `kind-smoke` runs of this branch". From the next dispatch, write into the pull request, beside `main`'s last three runs: the last-copy test's reserve p99 and burst p99 on each stack, and Inventory's memory (`compose-smoke`, "Every container's memory"), which there follows its first start and the read of the seed's snapshots. If a gate fails, a number is worse than all three of `main`'s, or a pod is OOM-killed, **stop** with the numbers: a limit, a bound and the consumer's shape are the owner's.

- [ ] **Step 4: Pull request**

First lines: Inventory's first consumer loop, with its consumer group (`Messaging:ClientId`) on `catalog.snapshots`. The note in ADR 0042: Inventory consumes the snapshots, why it keeps no copy, the replay for a removal older than Kafka's 7 days (reset `snapshot_version`, as that record describes), and an accepted race, which the walkthrough names too: an edition created while its video is being removed can stay on sale for whoever has its id (`POST /editions` asks Catalog, then inserts: `Editions/EditionEndpoints.cs:77-115`); closing it needs a row of removed videos checked in that insert. Walkthrough: a sequence diagram from Catalog's outbox to the ended editions and back to the cards; what a buyer who is paying sees. Interview questions: "A consumer is the first in its service. What does the service gain besides a handler?"; "The sale ends while a buyer is on the payment page. What are your options, and which did we take?"

---

### Task C5: Images (can wait)

Issue #ISSUE-C5. **Three pull requests:** part 1, Media (`phase-8/image-uploads`, lane O, `Refs`, last by choice: it needs nothing of Phase 8); part 2, Catalog (`phase-8/channel-and-video-images`, lane C, `Refs`, after part 1 and C4a); part 3, Community (`phase-8/profile-avatar`, lane M, `Closes`, after part 1, the rest of lane M and 8a's A2). Without it the web app's picture pickers say so, and nothing else changes.

**Files, part 1:**
- Create: `src/Services/Media/Images/` (the endpoint and its contracts), `tests/Media.Tests/ImageTests.cs`
- Modify: `src/Services/Media/Storage/ObjectKeys.cs`, `MediaStorage.cs`, `StorageSetup.cs:44`, `:67-80`; `src/Services/Media/Program.cs:51-57`; `tests/Media.Tests/EmulatorContractTests.cs` (its own copy of the policy too, `:62`, `:68`), `MediaStartupTests.cs:100-101`; a dated note in `docs/adr/0018-local-s3-and-the-upload-path.md`

**Files, part 2:**
- Create: a migration `Images`, `tests/Catalog.Tests/ImageFieldTests.cs`
- Modify: `src/Services/Catalog/Channels/Channel.cs`, `ChannelContracts.cs`, `ChannelEndpoints.cs:111-161`, `:233-249`, `ChannelPage.cs`; `Videos/Video.cs`, `VideoModels.cs`, `VideoQueries.cs`, `VideoEndpoints.cs:136-237`; `Snapshots/CatalogSnapshots.cs:24-42`, `:59-71`; `CatalogDbContext.cs`

**Files, part 3:**
- Create: `tests/Community.Tests/AvatarTests.cs`
- Modify: `src/Services/Community/Profiles/ProfileEndpoints.cs`, `AuthorResolver.cs` and its callers, `Subscriptions/SubscriptionEndpoints.cs:11`; `Program.cs`, `appsettings.Development.json`; `compose.yaml` (community); `deploy/helm/services/community/values.yaml` and `deploy/helm/tests/community.assert.jq`; `tests/Community.Tests/CommunityAppFactory.cs`

**Interfaces:**
- **Part 1 produces** `POST /images`, `Policies.SignedIn`, body `{"contentType","sizeBytes"}`: 201 `{"path","uploadUrl","expiresAt"}`. `contentType` is `image/jpeg`, `image/png` or `image/webp`; `sizeBytes` is 1 to 2,097,152 (the design's 2 MB, read as 2 MiB like V-1's 2 GB, `src/Services/Media/MediaOptions.cs:17`); otherwise 400. `path` is `images/{the caller's sub}/{a new uuid, 36 characters}.jpg`, `.png` or `.webp`. `uploadUrl` takes one `PUT` of exactly that size and type for 15 minutes, signed for the browser's host as a part's URL is (`Storage/MediaStorage.cs:40-54`, ADR 0018). Media stores no row.
- **The bucket:** anyone may read `hls/*` and `images/*` and nothing else; the browser's `PUT` is already allowed by CORS (`StorageSetup.cs:46-64`).
- **Part 2 produces:** `channels.avatar_path`, `channels.banner_path`, `videos.own_thumbnail_path`, all nullable. `PATCH /me/channel` accepts `avatarPath` and `bannerPath`, `PATCH /videos/{id}` accepts `thumbnailPath`: a path, or `""` to clear. A path must be exactly Media's shape under the caller's own id, `images/{sub}/{uuid}.jpg`, `.png` or `.webp`, else 400 at its field. `GET /me/channel` and `GET /channels/{slug}` gain `avatarUrl` and `bannerUrl`; a card's and a video page's `channel` gains `avatarUrl`; every `thumbnailUrl` is the own thumbnail when there is one. `ChannelSnapshot.AvatarPath` carries the avatar and `VideoSnapshot.ThumbnailPath` the thumbnail in use.
- **Part 3 produces:** `PATCH /me/profile` accepts `avatarPath` by the same rule, into `profiles.avatar_path`. A new setting `Community:MediaBaseUrl`, checked at start as Catalog's is (`src/Services/Catalog/Program.cs:27-36`), with Catalog's value: `http://localhost:4566/newstore-media` in Compose, `{{ .Values.env.s3PublicUrl }}/newstore-media` in the chart. Every answer with `avatarPath` gains `avatarUrl` beside it (the profile, a followed channel, and B1's author, `{"id","name","avatarPath","channelSlug"}`, wherever one shows): the base, a slash and the path, or null. B1's `Author` record gains a last member `string? AvatarUrl = null`, which `AuthorResolver.ResolveAsync` fills from a new parameter, the media base URL, that each of its callers passes.

- [ ] **Step 1 (part 1): The first test is the signed URL**

`EmulatorContractTests.An_image_url_signed_with_a_length_and_a_type_takes_only_that_length_and_type`: a presigned `PUT` of a whole object (not a part) answers 200 for the exact body, and 403 for a body one byte shorter and for `Content-Type: text/html`. ADR 0018 measured the signed length for a part's URL only (`Signed_content_length_fixes_the_part_size`), and the SDK's page for `GetPreSignedUrlRequest` says nothing about the type. If either is accepted, **stop** with the answers: the fallback, Media reading the object after the upload, needs a second call and a record, and is the owner's.

- [ ] **Step 2 (part 1): Tests, implement, pull request**

`ImageTests`: `An_image_url_takes_the_file_and_anyone_can_read_its_path`; `The_path_is_under_the_callers_id`; `A_type_outside_jpeg_png_and_webp_is_a_validation_problem`; `A_size_of_0_or_over_2_MiB_is_a_validation_problem`; `An_image_needs_a_signed_in_user`. `EmulatorContractTests.Anonymous_reads_only_the_hls_prefix` (`:340`) becomes `Anonymous_reads_hls_and_images_and_nothing_else`. `MediaStartupTests.Seed_configures_the_bucket_and_can_run_twice` asserts the policy with both prefixes. Commit: `feat(media): a presigned upload for a picture of up to 2 MiB`. First lines: the bounds 2 MiB and three types (the design), 15 minutes (this plan), 10 uploads a minute per client (the gateway's `image` policy, which C8 adds), and the second public prefix. The note in ADR 0018 says the same, that an upload nothing refers to is never deleted in 8c (a sweep of unreferenced images is a later task), and that Phase 6's storage (Azure, the owner's choice of 2026-12-27) must refuse a wrong size and type as well. Interview questions: "How do you limit the size of a file that never passes through your API?"; "What can go wrong when users upload files to a public bucket?"

- [ ] **Step 3 (part 2): Tests, implement, pull request**

`ImageFieldTests`: `An_avatar_and_a_banner_reach_the_channels_page_and_its_cards`; `A_path_outside_my_own_prefix_is_a_validation_problem` (another user's, `hls/…`, `images/{mine}/../{theirs}/x.png`, a deeper folder, no extension); `An_empty_path_clears_the_picture`; `My_thumbnail_replaces_the_generated_one_and_clearing_brings_it_back`; `The_snapshots_carry_the_avatar_and_the_thumbnail_in_use`; `The_migration_applies_to_a_database_with_channels_and_videos`. Commit: `feat(catalog): a channel's avatar and banner and a video's own thumbnail`.

- [ ] **Step 4 (part 3): Tests, implement, pull request**

`AvatarTests`: `My_avatar_shows_where_my_name_shows`; `A_path_outside_my_own_prefix_is_a_validation_problem` (part 2's cases, `..` among them); `A_channels_avatar_comes_from_its_snapshot`; `No_avatar_is_a_null_url`; `The_service_does_not_start_without_a_media_base_url`. Expected: `docker compose config --quiet` and `deploy/helm/tests/check-charts.sh` pass too. Commit: `feat(community): a profile's avatar, and URLs for every avatar`. Walkthrough, in each part: a sequence diagram of an upload (browser, Media, the bucket, then the owner's service) marking who checks what. Interview question for parts 2 and 3: "Why a path in the event and a URL in the API?"

---

### Task C6: The creator's analytics and the comments inbox

Issue #ISSUE-C6. Lane M. **Two pull requests:** part 1, the numbers (`phase-8/analytics`, `Refs`), then part 2, the inbox (`phase-8/comments-inbox`, `Closes`). After C1. If part 1 passes the bound, it cuts here: copies sold and the summary | `GET /me/analytics/videos/{id}`, which moves to part 2.

**Files, part 1:**
- Create: `src/Services/Community/Analytics/` (the endpoints and their queries), `tests/Community.Tests/AnalyticsTests.cs`, `CopiesSoldTests.cs`
- Modify: `src/Services/Community/Copies/CopyAssignedHandler.cs` (B4's, which B6 extended); `Program.cs`, `Problems.cs`

**Files, part 2:**
- Create: in `Analytics/`, the inbox's endpoint and query; a migration if the query needs an index; `tests/Community.Tests/CommentInboxTests.cs`
- Modify: `Program.cs`

**Interfaces:**
- **Consumes (A4 to A7):** `videos.creator_id`, `channels.owner_id`; `video_stats` (`views`, `likes`, `dislikes`, `comments`); `video_daily_stats` (`views`, `likes`, `dislikes`, `comments`, and `copies_sold`, which exists and nothing writes: `Stats/VideoDailyStats.cs:23`); `channel_stats.subscribers`; `channel_daily_stats` (`subscribers_gained`, `subscribers_lost`). A day is a UTC date, and a day's number is that day's net change (`Stats/VideoDailyStats.cs:4-6`).
- **Consumes (B2 to B4, B6):** `comments`, a comment's JSON (`{"id","videoId","parentId","text","author","byCreator","likes","replies","pinned","edited","createdAt","likedByMe"}`) and its cursor (`Comments/CommentCursor.cs`); `owned_copies` (key `(owner_id, video_id, edition_id)`) and `Copies/CopyAssignedHandler.cs`, the one handler of `CopyAssigned`, which notifies only when its insert wrote a row.
- **Produces, copies sold:** in that handler, on the same condition: when its insert into `owned_copies` wrote a row, the day's `copies_sold` grows by one for `(VideoId, the UTC day of OccurredAt)`, as `Reactions/ReactionWriter.cs:97-106` writes a day, after the copy's row and before the notifications (the lane's lock order). A message that writes no row adds nothing. It counts for a video Community has not heard of and for one that is no longer public.
- **Produces, endpoints**, all `Policies.SignedIn`:

  | Call | Answer |
  |---|---|
  | `GET /me/analytics/summary?days=` | 200 `{"channelId","subscribers","days":[{"day","views","likes","comments","copiesSold","subscribersGained","subscribersLost"}],"videos":[{"videoId","views","likes","dislikes","comments"}]}`. `days` is 1 to 90, default 28, else 400: exactly that many entries, oldest first, ending today, zeros for a day without a row. The days add up every video of the caller; `videos` lists those that are not removed, with their totals. 404 `no-channel` |
  | `GET /me/analytics/videos/{id}?days=` | 200 `{"videoId","totals":{"views","likes","dislikes","comments"},"days":[{"day","views","likes","dislikes","comments","copiesSold"}]}`. 404 `not-found` unless the caller is the video's creator |
  | `GET /me/comments?videoId=&filter=&cursor=&limit=` (part 2) | 200 `{"items":[…],"nextCursor":…}`: the visible comments on the caller's videos (B2's rule: not deleted, and not a reply under a deleted top comment), newest first, whatever the video's visibility and comments switch say. With `videoId`, that video's only: 404 `not-found` unless the caller is its creator. An item is a comment's JSON plus `videoTitle` and `canReply`, false when the video is not reachable or its comments are off: only a delete succeeds there (B2's rule). `filter` is `all` (default) or `unanswered`: top comments by someone else with no live reply of the caller's. Another value is a 400 |

- [ ] **Step 1 (part 1): Failing tests**

`CopiesSoldTests`: `A_sold_copy_counts_on_the_day_it_was_assigned`; `Two_buyers_on_one_day_count_two`; `The_same_copy_under_a_new_message_id_counts_once`; `A_copy_of_a_video_Community_has_not_heard_of_is_counted`. `AnalyticsTests`: `The_summary_adds_up_my_videos_by_day`; `Every_day_of_the_range_is_there_with_zeros`; `Days_outside_1_to_90_are_a_validation_problem`; `Subscribers_gained_and_lost_are_my_channels`; `The_summary_lists_each_videos_totals_with_its_dislikes`; `A_private_video_is_in_my_numbers_and_a_removed_one_is_not_listed`; `Another_creators_numbers_are_not_mine`; `A_user_without_a_channel_gets_no_channel`; `A_videos_days_carry_dislikes_and_copies_sold`; `Someone_elses_video_is_404`.

- [ ] **Step 2 (part 1): Implement, run, pull request**

Commit: `feat(community): a creator's numbers by day, with copies sold`. First lines: the bound 1 to 90 days (this plan). Walkthrough: a flowchart of where each number of the studio comes from (Community, Catalog's copy, Inventory); a sequence diagram from a confirmed order to the day's count. Interview questions: "Why keep a table of days beside the totals?"; "An event is delivered twice, a year apart. What keeps your count right?"

- [ ] **Step 3 (part 2): The first test is the query's plan**

`CommentInboxTests.The_inbox_query_uses_an_index_per_video` (the feed's shape, `Subscriptions/FeedQuery.cs:23-49`: per video of mine, walk an index of `comments` backwards from the cursor, then keep the newest page): 200 videos of one creator with 100,000 comments; `EXPLAIN` of one page shows no sequential scan of `comments` and no sort of all of them. If no index of B2's serves it, add one; if the plan still reads every comment, **stop** with both plans.

- [ ] **Step 4 (part 2): Tests, implement, pull request**

`The_inbox_lists_comments_on_my_videos_only_newest_first`; `Pages_do_not_repeat_or_skip`; `A_deleted_comment_is_not_listed`; `Unanswered_leaves_out_what_I_replied_to_and_my_own_comments`; `A_reply_I_deleted_makes_it_unanswered_again`; `An_unknown_filter_is_a_validation_problem`; `A_removed_videos_comments_are_not_listed`; `A_videoId_lists_that_video_only_and_someone_elses_is_404`; `An_item_says_whether_a_reply_can_succeed` (a private video, comments off). Commit: `feat(community): every comment on my videos, in one list`. First lines: 20 a page. Interview questions: "One list over many parents: how do you page it without reading everything?"; "What does 'unanswered' cost to compute, and when would you store it?"

---

### Task C7: Settings: notification types (can wait)

Issue #ISSUE-C7. Branch `phase-8/notification-settings`. Lane M. Size M. After C6.

**Files:**
- Create: a migration `NotificationSettings`, `tests/Community.Tests/NotificationSettingsTests.cs`
- Modify: `src/Services/Community/Profiles/Profile.cs`, `ProfileEndpoints.cs`; `Notifications/NotificationWriter.cs`; `CommunityDbContext.cs`

**Interfaces:**
- **Consumes (B1, B5, B6):** `profiles` and its endpoints; `NotificationTypes`, the seven strings `copy-assigned`, `copy-sold`, `shipment-delivered`, `new-video`, `comment-reply`, `new-comment`, `new-subscriber`; `NotificationWriter`, through which every notification is written: `AddAsync`, `CollapseAsync`, and `AddForSubscribersAsync` with its statements of 500 rows.
- **Produces:** `profiles.notification_settings` (jsonb, nullable), which B1 left to 8c. `GET /me/profile` gains `notifications`, an object with each of the seven types and a boolean. `PATCH /me/profile` accepts `notifications` with any of them; an unknown type or a value that is not a boolean is a 400. A type that is not stored is on.
- **The check lives in `NotificationWriter`,** the one place every notification passes: `AddAsync` and `CollapseAsync` write nothing for a user who turned the type off, and `AddForSubscribersAsync` leaves such subscribers out of each statement, so a batch is still one statement. A notification already stored stays.

- [ ] **Step 1: Failing tests**

`A_type_turned_off_gets_no_new_notification` (a theory over the seven); `A_type_that_is_not_stored_is_on`; `Turning_it_back_on_brings_new_ones_and_not_the_missed`; `The_fan_out_skips_subscribers_who_turned_new_video_off` (1,200 subscribers, 200 of them off: 1,000 rows); `An_unknown_type_is_a_validation_problem`; `My_settings_are_mine_alone`.

- [ ] **Step 2: Implement, run, pull request**

Expected: B6's fan-out tests pass unchanged. Commit: `feat(community): each kind of notification can be turned off`. Walkthrough: a flowchart of a notification from its trigger to the row, with the check marked. Interview questions: "Do you filter when you write a notification or when you read it, and what does each cost?"; "Why is a missing setting 'on'?"

---

### Task C8: The gateway's routes of 8c, and the documents

Issue #ISSUE-C8. Branch `phase-8/gateway-library`. Lane G. Size M. After C1 to C4b, C6 and 8b's B10; C5 and C7 merged or put off.

**Files:**
- Modify: `src/Gateway/Proxy/ProxyExtensions.cs:29-76`; `src/Gateway/RateLimiting/RateLimitingExtensions.cs:11-21`, `:40-45`, `src/Gateway/Auth/GatewayOptions.cs:48-70`, `:117-119` (the policy `image`; `social`'s comments); `tests/Gateway.Tests/ProxyTests.cs`, `RateLimitingTests.cs`; `docs/architecture.md` (Services, Cross-cutting's rate limits, Community); `README.md` ("Events between services", the short Services table); `docs/requirements.md` (V-7, the term "Visibility", the anti-goal "A private video leaks", L-3 to L-5); `docs/decisions.md` ("Decisions so far"); a dated note in `docs/adr/0025-rate-limits-live-in-the-gateway.md`

**Interfaces:**
- **Routes** (`Route(id, cluster, policy, method, path, limiter)`, `ProxyExtensions.cs:98-106`), all `Policies.SignedIn`:

  | Id | Cluster | Method and path | Limiter |
  |---|---|---|---|
  | `my-history` | community | `GET /api/me/history` | |
  | `history-set`, `history-remove` | community | `PUT`, `DELETE /api/me/history/{videoId}` | |
  | `history-clear` | community | `DELETE /api/me/history` | |
  | `my-watch-later` | community | `GET /api/me/watch-later` | |
  | `watch-later-set`, `watch-later-clear` | community | `PUT`, `DELETE /api/me/watch-later/{videoId}` | `social` |
  | `my-liked` | community | `GET /api/me/liked` | |
  | `my-analytics-summary` | community | `GET /api/me/analytics/summary` | |
  | `my-analytics-video` | community | `GET /api/me/analytics/videos/{id}` | |
  | `my-comments` | community | `GET /api/me/comments` | |
  | `my-orders` | orders | `GET /api/me/orders` | |
  | `my-addresses`, `addresses-create` | orders | `GET`, `POST /api/me/addresses` | |
  | `addresses-delete` | orders | `DELETE /api/me/addresses/{id}` | |
  | `videos-delete` | catalog | `DELETE /api/videos/{id}` | |
  | `images-create` | media | `POST /api/images` | `image` |

  `PATCH /api/videos/{id}`, `PATCH /api/me/channel` and 8b's `GET`, `PATCH /api/me/profile` are routed already. `images-create` reaches an endpoint C5 may add later; until then Media answers 404.
- **The limiters:** `social` stays 60 a minute per user; the two Watch later writes join the writes it counts after 8b's B10. New, as B10 added `comment`: `RateLimitPolicies.Image = "image"`, a sliding window of **10 a minute** per client, setting `Gateway:RateLimiting:Image`, validated as `Social`'s is. Saving a position, every 15 seconds from each player, is under the general limit only.
- **No chart changes:** `/api` is one route of the cluster's Gateway (`deploy/helm/services/gateway/values.yaml`, `gateway-api`).

- [ ] **Step 1: Failing tests**

In `ProxyTests`: a row per route in `SignedInRoutes` (`:202-223`), which feeds `New_routes_reach_their_service_with_the_users_token` and `New_routes_need_a_signed_in_user`. In `RateLimitingTests`: `Watch_later_shares_the_social_limit` (60 likes, then a Watch later write is a 429); `Saving_a_position_is_not_under_the_social_limit`; `The_eleventh_image_upload_in_a_minute_is_a_429`; rows for `Image` in `Bad_limits_fail_startup` (`:329-341`); the two Watch later writes and the upload in `Disabled_limiter_lets_the_social_routes_through` (`:267`).

- [ ] **Step 2: Implement, run**

Commit: `feat(gateway): the routes of the personal area and the studio`.

- [ ] **Step 3: Documents, pull request**

Read this plan's "What this plan decided" first. `docs/architecture.md`: the rows of the services 8c changed say what it built, the rate limits name the Watch later writes and `image`, and the Community section loses "planned" where it is built. The README: Inventory reads `catalog.snapshots` in the events diagram, and the short Services table names what Orders, Media and Community own now. `docs/requirements.md`: V-7 and the term "Visibility" say what "unlisted" and "private" mean (decisions 2 and 4), the anti-goal "A private video leaks" gains one exception and no other, a notification of their own private video shown to its creator (a removed video, a feed, history, "Up next" and search keep no exception), and L-5 names the copy (decision 10). `docs/decisions.md`: this plan's decisions that the owner confirmed by merging it, a line each. Name only what has merged. First lines: `social` now counts the two Watch later writes; the new policy `image`, 10 a minute (the ruling of 2027-01-02). Walkthrough: the route table by service as a flowchart. Interview questions: "Which of these routes would you rate-limit, and by what key?"; "Why does the gateway hold no rule about who may see a video?"

---

### Task WC1: The personal area and "continue watching"

Issue #ISSUE-WC1. Lane W. **Five pull requests:** part 1, the watch page (`phase-8/web-continue-watching`, `Refs`); part 2, History, Watch later and Liked (`phase-8/web-library`, `Refs`); part 3, the overview and Orders (`phase-8/web-me-and-orders`, `Refs`); part 4, Settings (`phase-8/web-settings`, `Refs`); part 5, saved addresses at the checkout (`phase-8/web-saved-addresses`, `Closes`). After 8b's lane W: WB1 to WB3, and B8 part 2 and B9 part 2 merged or dropped. If part 1 passes the bound, it cuts here: continue watching | Save and Share, a pull request of their own. If part 2 passes the bound, it cuts here: History and Watch later | Liked, which moves to part 3.

**Files:**
- Part 1. Create: `web/src/pages/video/useWatchPosition.ts`, `SaveButton.tsx`, `ShareButton.tsx` and their tests. Modify: `web/src/pages/video/VideoPage.tsx`, `VideoPlayer.tsx` and their tests; `web/src/social/use-optimistic-write.ts:9-12` (`writeScope.watchLater(videoId)`)
- Part 2. Create: `web/src/library/VideoList.tsx`, `web/src/pages/me/HistoryPage.tsx`, `WatchLaterPage.tsx`, `LikedPage.tsx` and their tests. Modify: `web/src/ui/VideoCard.tsx`, `VideoCover.tsx`, `web/src/app/SideNav.tsx`, `AppShell.test.tsx`
- Part 3. Create: `web/src/pages/me/MePage.tsx`, `web/src/pages/orders/OrdersPage.tsx` (beside `order/`, one order's page) and their tests
- Part 4. Create: `web/src/pages/settings/SettingsPage.tsx`, `web/src/images/ImagePicker.tsx` and their tests
- Part 5. Modify: `web/src/delivery/DeliveryForm.tsx` and its test

**Interfaces:**
- **Consumes, the JSON of C1, C2 and C5** (camelCase; a route's browser path has `/api` in front):
  - `GET /api/videos/{id}/me` gains `positionSeconds: number | null` and `watchLater: boolean`. `PUT /api/me/history/{videoId}` with `{ positionSeconds }`: 204. `PUT`, `DELETE /api/me/watch-later/{videoId}`: 204.
  - `GET /api/me/history`: `{ items: { videoId; positionSeconds; watchedAt }[]; nextCursor }`. `GET /api/me/watch-later`, `GET /api/me/liked`: `{ items: string[]; nextCursor }`. `DELETE /api/me/history/{videoId}`, `DELETE /api/me/history`: 204. `GET`, `PATCH /api/me/profile`, which 8b built and no page calls yet: `{ userId; displayName; avatarPath; channel: { id; slug; name } | null; historyPaused: boolean }`, a name of 1 to 50 characters; with C7 also `notifications: Record<type, boolean>` for the seven types, with C5 `avatarUrl`.
  - `GET /api/me/orders`: `{ items: (Order & { createdAt })[]; nextCursor }`. `GET /api/me/addresses`: `{ id; address; latitude; longitude; createdAt }[]`. `POST`: 201, or 409 `address-limit`. `DELETE /api/me/addresses/{id}`: 204.
  - `POST /api/images` with `{ contentType; sizeBytes }`: `{ path; uploadUrl; expiresAt }`; then one `PUT` of the file to `uploadUrl`, outside `http.ts`, as a part goes (`web/src/pages/studio/put-part.ts`). A 404 means pictures are not built yet.
  - History, Watch later and Liked are ids joined with Catalog's cards as the feed is (`web/src/api/queries.ts:70-79`, `:129-136`): an id Catalog left out is skipped. An order's title is read as My copies reads it, `queries.video(id)` for each video (`web/src/pages/copies/CopiesPage.tsx:55`), so an unlisted video keeps its title.
  - The mock answers each call of Community through `community(handler)` (`web/mock/api.ts:319-328`), so `?mock=community-down` fails it too; a new flag, `images-off`, answers 404 to `POST /api/images`.
- **Produces, `queries`:** `history()` `['me','history']`, `watchLater()` `['me','watch-later']`, `liked()` `['me','liked']`, `myOrders()` `['me','orders']`, all infinite by cursor; `myAddresses()` `['me','addresses']`.
- **Produces, routes**, lazy, with `requireSignedIn`: `me`, `me/history`, `me/watch-later`, `me/liked`, `me/orders`, `me/settings`.
- **Ids that stay:** `player`, `quality`, `delivery-address`, `delivery-map`, `delivery-pin` and `confirm-buy` among the inventory's.
- **New ids.** Part 1: `save` (`aria-pressed`), `share`, `share-at-time` (a checkbox), `share-copied`, `resume-note`, `resume-restart`. Part 2: `nav-you`, `nav-history`, `nav-watch-later`, `nav-liked`; `history`, `watch-later` and `liked` (each the `<ul>` of `video-card`s), with `history-empty`, `history-error` and their like; `card-progress` on a card with a position; `history-remove`, `history-clear`, `history-pause`; `watch-later-remove`; `load-more`. Part 3: `nav-orders`; `me-history`, `me-tile` with `data-tile`; `orders`, `order-row` with `data-order-id`, `order-row-status`, `order-row-copy`, `order-link`. Part 4: `settings-name`, `settings-save`, `settings-error`; `address-row`, `address-delete`; `notify-toggle` with `data-type`; `image-file`, `image-error`, `images-off`. Part 5, in the delivery form: `saved-address`, `save-address`, `address-limit-note`.
- **Rules (the design, sections 4 and 8):**
  - The player reports the position **every 15 seconds** of the clock while it plays (at double speed too), on pause and at the end, for a signed-in viewer whose `/me` answered; one call at a time; a failure shows nothing.
  - The video starts from the saved position when it is **more than 10 seconds and less than 95 %** of the video's length (Catalog's `durationSeconds`); `resume-note` says from where, and `resume-restart` goes to the start. A position that arrives after the viewer has played past the first second is ignored. The player never waits for `/me`.
  - Save is optimistic, as a like is (`web/src/social/use-optimistic-write.ts`: its calls go out one at a time), and off with the other social controls when `/me` failed.
  - `share` copies the video's address, `/videos/{id}` on the page's origin, and `share-copied` says so; with `share-at-time` ticked it ends in `?t=` and the current whole second. A page opened with `?t=`, a whole number below `durationSeconds`, starts there, not at the saved position, and shows no `resume-note`.
  - A list that fails shows its own notice with Try again in the list's place, never the route's error page. Orders is Orders': it shows with Community down. `VideoList` avoids a fault the feed still has (8a's ledger; `web/src/pages/feed/Feed.tsx:52`): when Catalog left out every id of a page, it asks for the next page instead of showing an empty list over Load more.
  - The left menu gains a group labelled "You", without an id, with History, Watch later, Liked and Orders beside My copies; the phone's bar gets one entry, `nav-you`, to `/me`, hidden from `md` up.
  - The overview shows up to 4 history cards and a tile each for Watch later, Liked, My copies, Orders, Subscriptions and Notifications, with a count only where a read has one.
  - An order's row shows the video's title, or "Video unavailable" as My copies says, its status, price, date and copy number, and links to `/orders/{id}`.
  - The delivery form (part 5) offers the saved addresses: choosing one fills the address and the pin. `save-address` shows only while fewer than 5 are saved, and saves what was typed when the order is placed; with 5, `address-limit-note` says to delete one in Settings. A failed save shows nothing and does not stop the order. A failed read of the addresses (a 404 until C8 merges) shows none, and the form works as today. Its props do not change (`web/src/delivery/DeliveryForm.tsx:17-24`).
  - Settings: the display name and avatar (8b's profile), the saved addresses, which it lists and deletes and never adds, and with C7 the notification types. Pausing history is on the History page.

- [ ] **Step 1 (part 1): The first test is the resume**

`VideoPlayer.test.tsx`, `A_saved_position_is_where_the_video_starts`: with the test's hls.js double, a player given a start of 42 seconds begins there. hls.js documents `startPosition`: "if set to -1, playback will start from initialTime=0 for VoD … Otherwise, playback will start from predefined value" ([API](https://github.com/video-dev/hls.js/blob/master/docs/API.md)); a position that arrives after the source was attached is set on the element instead. A real browser confirms it in EC. Fallback, if neither holds in Chrome: set `currentTime` on the element's `loadedmetadata`.

- [ ] **Step 2 (part 1): Tests, implement, pull request**

`The_position_is_saved_every_15_seconds_while_it_plays_on_pause_and_at_the_end`; `A_paused_video_saves_nothing_more`; `A_signed_out_viewer_saves_nothing`; `A_failed_save_shows_nothing`; `A_position_of_10_seconds_or_less_starts_from_the_beginning`; `A_position_past_95_percent_starts_from_the_beginning`; `Start_over_goes_to_the_beginning`; `A_position_that_arrives_late_does_not_move_a_playing_video`; `Save_changes_at_once_and_goes_back_on_a_failure`; `Community_down_turns_save_off_and_the_player_still_plays`; `Share_copies_the_address_with_the_second_when_asked`; `An_address_with_t_starts_there_and_not_at_the_saved_position`. Commit: `feat(web): a video continues where it stopped, and can be saved for later`. First lines: every 15 seconds, and from 10 seconds to 95 % (the design).

- [ ] **Step 3 (part 2): Tests, implement, pull request**

`History_shows_cards_in_its_order_with_their_progress`; `An_id_Catalog_left_out_is_skipped`; `A_page_Catalog_emptied_asks_for_the_next_one`; `Load_more_follows_the_cursor`; `Removing_an_entry_takes_its_card_away`; `Clearing_asks_first_and_empties_the_list`; `Pausing_says_so_and_sends_the_profile`; `Community_down_shows_a_notice_with_try_again` (each of the three pages); `Watch_later_and_Liked_show_their_cards`; `The_menu_has_You_with_its_entries_and_the_phone_bar_has_one`. Commit: `feat(web): History, Watch later and Liked`.

- [ ] **Step 4 (part 3): Tests, implement, pull request**

`The_overview_shows_four_history_cards_and_its_tiles`; `A_tile_without_a_count_shows_none`; `Community_down_keeps_the_copies_and_orders_tiles`; `Orders_are_listed_with_their_titles_and_statuses`; `An_order_whose_video_is_gone_still_shows_without_a_title`; `An_order_row_opens_the_order`; `Orders_show_with_Community_down`. Commit: `feat(web): the personal area's overview and Orders`.

- [ ] **Step 5 (part 4): Tests, implement, pull request**

`The_name_is_saved_and_its_problem_shows_at_the_field`; `A_saved_address_is_listed_and_deleted`; `A_picture_is_put_to_its_url_and_its_path_sent`; `Without_the_images_route_the_picker_says_so`; `A_notification_type_is_switched_off`. Commit: `feat(web): Settings`.

- [ ] **Step 6 (part 5): Tests, implement, pull request**

`A_saved_address_fills_the_delivery_form_and_its_pin`; `Save_this_address_posts_it_with_the_order`; `With_five_saved_the_form_says_where_to_delete_one`; `A_failed_address_save_does_not_stop_the_order`; `Without_the_addresses_route_the_form_works_as_before`. Commit: `feat(web): saved addresses at the checkout`. Walkthrough, in each part its own: a state diagram of the position (saved, resumed, ignored); a sequence diagram of a list built from two services. Interview questions: "How does a player continue across devices, and what do you store for it?"; "A page joins two services in the browser. What does it show when one of them is down?"

---

### Task WC2: The studio's summary and the Analytics page

Issue #ISSUE-WC2. Lane W. **Two pull requests:** part 1, the strip (`phase-8/web-studio-summary`, `Refs`); part 2, the charts and the page (`phase-8/web-analytics`, `Closes`). After WC1.

**Files:**
- Part 1. Create: `web/src/studio/StudioNav.tsx`, `web/src/pages/studio/SummaryStrip.tsx` and their tests. Modify: `web/src/pages/studio/StudioPage.tsx` and its test
- Part 2. Create: `web/src/charts/LineChart.tsx`, `scale.ts`, `web/src/pages/studio-analytics/AnalyticsPage.tsx` and their tests

**Interfaces:**
- **Consumes (C6):** `GET /api/me/analytics/summary?days=`: `{ channelId; subscribers; days: { day; views; likes; comments; copiesSold; subscribersGained; subscribersLost }[]; videos: { videoId; views; likes; dislikes; comments }[] }`, `days` 1 to 90, oldest first, every day there; 404 `no-channel`. Inventory's `GET /api/me/editions` without `videoId`: every edition of the creator, with `totals: { copiesSold; revenue }` (`src/Services/Inventory/Editions/EditionEndpoints.cs:126-134`).
- **Produces, `queries`:** `analyticsSummary(days)` `['me','analytics','summary',days]`; `allMyEditions()` `['me','editions',{}]`.
- **Ids that stay** on `/studio` (`tests/e2e/video.spec.ts`): `new-video-title`, `create-video`, `studio-row`, `upload-file`, `upload-status`, `failure-reason`.
- **New ids.** Part 1: `studio-tab` with `data-tab` (`content`; part 2 adds `analytics`); `studio-strip`; `strip-views` and `strip-views-today`; `strip-subscribers`; `strip-sold` and `strip-sold-today`; `strip-revenue`; `strip-off`. Part 2: `analytics-range`; `chart` with `data-chart` (`views`, `likes`, `sales`, `subscribers`); `chart-table`; `analytics-error`.
- **The strip (the mock-up):** views of the last 28 days with today's, the UTC day, which the strip says; subscribers with the net change of those days; copies sold (Inventory's total) with today's (Community's); test revenue (Inventory's). When the summary fails, the two Community tiles are absent and `strip-off` says so; when Inventory fails, the other two are. A user without a channel sees no strip.
- **The page:** `/studio/analytics`, lazy, `requireSignedIn`; the range is 7, 28 or 90 days, in the address as `?days=`; one chart each for views, likes, copies sold and subscribers gained less lost. Days are UTC, and the page says so.
- **A chart** is an `<svg>` drawn by the app's code with `role="img"` and a name. Beside it, for a screen reader, a table of the same days and numbers (`chart-table`).

- [ ] **Step 1 (part 1): Tests, implement, pull request**

`The_strip_shows_28_days_and_today`; `Community_down_keeps_sold_and_revenue`; `Inventory_down_keeps_views_and_subscribers`; `A_user_without_a_channel_sees_no_strip`; `The_form_and_the_rows_keep_their_ids` (the six ids above); `The_studios_tabs_mark_the_current_page`. Commit: `feat(web): the studio's numbers at a glance`. First lines: 28 days (the mock-up); part 2's: the ranges 7, 28 and 90 days (this plan).

- [ ] **Step 2 (part 2): Tests, implement, pull request**

`scale.test.ts`: `A_flat_series_draws_a_flat_line`, `A_negative_day_is_below_zero`, `One_day_is_a_point`. `The_chart_has_a_table_with_the_same_numbers`; `The_range_lives_in_the_address_and_asks_again`; `An_unknown_range_is_28_days`; `No_channel_offers_to_open_one`; `A_failed_read_shows_try_again`. Commit: `feat(web): the studio's analytics, drawn in SVG`. Walkthrough: a flowchart of where each tile's number comes from and what a failure hides. Interview questions: "When is a chart library worth its weight, and when is not having one?"; "How does a screen reader read a chart?"

---

### Task WC3: The studio's table and a video's tabs

Issue #ISSUE-WC3. Lane W. **Three pull requests:** part 1, the table (`phase-8/web-studio-table`, `Refs`); part 2, the tabs and Details (`phase-8/web-video-details`, `Refs`); part 3, a video's Analytics and Comments (`phase-8/web-video-analytics`, `Closes`). After WC2; part 1 also after C3 part 2.

**Files:**
- Part 1. Modify: `web/src/pages/studio/StudioRow.tsx`, `StudioPage.tsx` and their tests
- Part 2. Create: `web/src/pages/manage/ManageTabs.tsx`, `Details.tsx`, `RemoveVideoDialog.tsx` and their tests. Modify: `ManageVideoPage.tsx`, `VideoHeader.tsx` and their tests. Move, unchanged: the player (`web/src/pages/video/VideoPlayer.tsx`, its test and what it imports from its folder) to `web/src/player/`
- Part 3. Create: `web/src/pages/manage/VideoAnalytics.tsx`, `VideoComments.tsx` and their tests. Move, unchanged: `web/src/pages/video/comments/` to `web/src/comments/`. Modify: `web/src/pages/notifications/NotificationItem.tsx` and its test, `web/src/api/models.ts` and the mock (`reachable`)

**Interfaces:**
- **Consumes (C3, C4a, C6):** `GET /api/me/videos` and `GET /api/me/videos/{id}` with `visibility: 'Public' | 'Unlisted' | 'Private'`, and the list with `views`, `likes`, `comments`. `PATCH /api/videos/{id}` with `{ visibility }`: 409 `video-not-published`. `DELETE /api/videos/{id}`: 204; 403 `not-your-video`. `GET /api/me/analytics/videos/{id}?days=`: `{ videoId; totals: { views; likes; dislikes; comments }; days: { day; views; likes; dislikes; comments; copiesSold }[] }`. The summary's `videos` for dislikes, and `allMyEditions()` for copies sold by video (WC2).
- **Consumes (8b):** `web/src/pages/video/comments/` (`CommentsTab`, `CommentItem`, `Replies`, `CommentForm`), where the video's creator already has `comment-delete`, and on a top comment `comment-pin`, in `comment-menu` and replies through `comment-reply`. `GET /api/me/comments?videoId=&cursor=` (C6 part 2): `{ items; nextCursor }`, an item being 8b's `Comment` with `videoTitle` and `canReply: boolean`; the tab reads this list, not the public one, which fails for a private video. `GET /api/me/videos/{id}` with `commentsEnabled`, and `PATCH /api/videos/{id}` with `{ commentsEnabled }`, which no page calls yet. Two pages use the folder from part 3 on, so it moves (`web/ARCHITECTURE.md`, "Folders").
- **Consumes (WC1, WC2):** `ImagePicker`, `LineChart`.
- **Produces (part 3), for WC4 too:** `queries.myComments({ videoId, filter })` `['me','comments',{ videoId, filter }]`, infinite by cursor.
- **Ids that stay:** those of `/studio` that `tests/e2e/video.spec.ts` uses (`studio-row` among them), and every id of `/studio/videos/:id` in `web/docs/creator-tools.md`.
- **New ids.** Part 1, in a published `studio-row`: `row-visibility` (a `<select>`), `row-views`, `row-likes`, `row-dislikes`, `row-comments`, `row-sold`, `visibility-error`. Part 2: `manage-tab` with `data-tab` (`details`, `editions`, `analytics`, `comments`); `details-visibility`; `remove-video`, `confirm-remove-video`, `cancel-remove-video`, `remove-video-error`; `details-thumbnail`. Part 3: `video-totals`; `chart` with `data-chart`; `comments-switch`.
- **Rules:**
  - A row's numbers come from three reads: a number whose read failed is absent, and the row stays.
  - Changing visibility is a write with a busy state, not optimistic; a refusal shows the problem's title in `visibility-error` and the select goes back.
  - The tabs live in the address: none is Editions, as today, so every existing address and test of the page holds.
  - Details: the text (today's Edit dialog), the visibility, the thumbnail, and Remove. "View public page" stays for a public or unlisted video; a private one is played on Details instead, from `playbackUrl`, by the watch page's player.
  - The Comments tab lists the video's comments, newest first, with `CommentItem`; where an item's `canReply` is false it offers Delete only.
  - A notification of any type whose `video.reachable` is false leads to `/studio/videos/{id}?tab=comments`, not to the watch page, which is a 404 for a private video; only its creator can have such an entry. A missing `reachable` counts as true, so 8b's items and test rows lead where they did.
  - Remove asks first and says what happens: the video's page stops working for everyone, the sale of its editions ends for good, and sold copies stay with their buyers. Afterwards the studio's list opens, without the video.

- [ ] **Step 1 (part 1): Tests, implement, pull request**

`A_published_row_shows_its_numbers_and_visibility`; `A_draft_row_has_neither`; `Changing_visibility_sends_one_patch_and_shows_the_new_value`; `A_refused_change_goes_back_with_the_problems_title`; `Community_down_hides_dislikes_only`; `Inventory_down_hides_sold_only`; `The_rows_keep_their_ids`. Commit: `feat(web): the studio's list with numbers and visibility`.

- [ ] **Step 2 (part 2): Tests, implement, pull request**

`No_tab_is_editions_and_the_tabs_live_in_the_address`; `An_unknown_tab_is_editions`; `Details_changes_the_visibility`; `A_private_video_plays_on_Details_and_has_no_public_link`; `Remove_asks_first_and_says_what_happens`; `After_removal_the_studio_opens_without_the_video`; `A_refused_removal_stays_open_with_the_problems_title`; `A_draft_has_no_visibility_and_can_be_removed`. Commit: `feat(web): a video's tabs, its visibility and its removal`.

- [ ] **Step 3 (part 3): Tests, implement, pull request**

`The_video_analytics_tab_shows_totals_with_dislikes_and_the_days`; `The_comments_tab_lists_this_videos_comments_with_the_creators_actions`; `A_comment_that_cannot_be_answered_offers_delete_only`; `A_notification_of_a_private_video_leads_to_the_studio`, and one without `reachable` where 8b sends it; `Turning_comments_off_sends_the_patch`; `Community_down_shows_a_notice_in_both_tabs_and_keeps_the_page`. Commit: `feat(web): a video's analytics and comments in the studio`. Walkthrough: a state diagram of a video as its creator sees it (Draft, Public, Unlisted, Private, Removed) with what each action calls. Interview questions: "Which writes would you make optimistic, and which not?"; "A destructive action: what must the confirmation say?"

---

### Task WC4: The studio's Comments, Sales and Channel pages

Issue #ISSUE-WC4. Lane W. **Three pull requests:** part 1, Comments (`phase-8/web-studio-comments`, `Refs`); part 2, Sales (`phase-8/web-studio-sales`, `Refs`, and `Refs #20`); part 3, Channel (`phase-8/web-studio-channel`, `Closes`). After WC3.

**Files:**
- Part 1. Create: `web/src/pages/studio-comments/CommentsPage.tsx` and its test
- Part 2. Create: `web/src/pages/studio-sales/SalesPage.tsx` and its test
- Part 3. Create: `web/src/pages/studio-channel/ChannelSettingsPage.tsx` and its test
- All: `web/src/studio/StudioNav.tsx` (one entry each)

**Interfaces:**
- **Consumes (C6, 8b, WC3):** `GET /api/me/comments?filter=&cursor=`: `{ items; nextCursor }`, an item being 8b's `Comment` with `videoTitle` and `canReply`; `filter` is `all` or `unanswered`; WC3 part 3's `queries.myComments({ videoId, filter })`. `web/src/comments/CommentItem` with its menu and reply form, and `api.comments.*`.
- **Consumes (Inventory, built):** `allMyEditions()`: each edition's `videoId`, `format`, `price`, `copiesTotal`, `copiesLeft`, `copiesHeld`, `copiesSold`, `revenue`, `state` (`web/src/api/models.ts`, `MyEdition`), and `totals`. Titles come from `GET /api/me/videos`; editions of a video it no longer lists (removed) show under "Removed video".
- **Consumes (Catalog; C5):** `GET`, `PATCH /api/me/channel`, with C5 also `avatarUrl`, `bannerUrl` and the writes `avatarPath`, `bannerPath`. `ImagePicker` (WC1).
- **Produces, routes**, lazy, `requireSignedIn`: `studio/comments`, `studio/sales`, `studio/channel`.
- **New ids.** Part 1: `inbox`, `inbox-filter`, `inbox-video`, `inbox-empty`, `inbox-error`, `load-more`; an item is 8b's `comment` or `reply` with its own ids. Part 2: `sales-sold`, `sales-revenue`, `sales-left`; `sales-video` with `data-video-id`; `sales-edition`; `sales-error`. Part 3: `channel-form-name`, `channel-form-description`, `channel-avatar`, `channel-banner`, `save-channel-settings`, `channel-form-error`.
- **Rules:**
  - Comments: every comment on my videos, newest first, each with its video's title as a link to that video's Comments tab, and the filter "unanswered" in the address as `?filter=`. Reply, Pin and Delete are 8b's, in place, and Delete alone where `canReply` is false; after a reply under "unanswered" the comment leaves the list.
  - Sales: three tiles for the channel (sold, test revenue, left), then each video with its editions, all from Inventory's one call, with the note that revenue is copies sold × price (ADR 0038). It reads again every 10 seconds while the page is visible.
  - Channel: the name and the description with Catalog's limits (`CHANNEL_NAME_MAX`, `CHANNEL_DESCRIPTION_MAX`), as Edit channel on the channel's page has them, and the two pictures. A user without a channel is offered to open one.

- [ ] **Step 1 (part 1): Tests, implement, pull request**

`The_inbox_lists_comments_with_their_videos`; `Unanswered_lives_in_the_address_and_asks_again`; `A_reply_under_unanswered_takes_the_comment_off_the_list`; `A_deleted_comment_leaves_the_list_at_once`; `Load_more_follows_the_cursor`; `Community_down_shows_a_notice_with_try_again`. Commit: `feat(web): the studio's comments inbox`.

- [ ] **Step 2 (part 2): Tests, implement, pull request**

`The_tiles_add_up_the_editions`; `A_video_lists_its_editions_with_their_states`; `A_video_without_editions_is_not_listed`; `The_page_reads_again_every_10_seconds_while_visible`; `Inventory_down_shows_try_again`. Commit: `feat(web): the studio's sales page`. First lines: a read every 10 seconds (the earlier design). Its body has `Refs #20` and says that closing E-4 here is the owner's choice: the page shows the story's three figures, and Phase 7 keeps the read model (`docs/phases.md`, row 7).

- [ ] **Step 3 (part 3): Tests, implement, pull request**

`The_form_saves_only_what_changed`; `A_validation_problem_shows_at_its_field`; `A_new_avatar_is_uploaded_then_saved`; `Without_the_images_route_the_pictures_say_so_and_the_text_still_saves`; `A_user_without_a_channel_is_offered_to_open_one`. Commit: `feat(web): the channel's settings in the studio`. Walkthrough: a flowchart of the studio's pages and the service behind each. Interview questions: "One page, three services behind it: where do the joins live, and why there?"; "What does 'revenue' mean on this page, exactly?"

---

### Task EC: The stage's proofs

Issue #ISSUE-EC. Branch `phase-8/library-and-studio-proofs`. Lane E. Size M. After C8, WC1 to WC4, 8a's A2 and EA, and 8b's EB. Every proof runs in CI on this branch.

**Files:**
- Create: `tests/e2e/library.spec.ts`, `tests/e2e/studio.spec.ts`
- Modify: `tests/e2e/helpers.ts`, `playwright.config.ts:19-24` (both specs join the `chrome` project: they play a video), `tests/e2e/README.md` (the specs table); `.github/workflows/ci.yml:857-865` and `.github/workflows/nightly.yml:155-164` (the 20-second clip); `web/ARCHITECTURE.md` (the ids the specs use are marked **e2e**); `docs/phases.md` ("Where each phase stands"; 8c's row in "Phases"), `README.md` ("Where it stands"), `docs/requirements.md` (S-4)

**Interfaces:**
- **Consumes, ids,** beside those the steps name: `search`, `player`, `subscribe`, `edition`, `buy`, `pay`, `copy-number`, `studio-link`, `new-video-title`, `create-video`, `studio-row`, `upload-file`, `upload-status`, `manage-link`, `new-edition`, `edition-format`, `edition-price-input`, `edition-copies-input`, `save-edition`; of 8c: `history`, `watch-later`, `order-row-status`, `order-row-copy`, `manage-tab`, `remove-video`, `confirm-remove-video`; of 8a and 8b: `nav-subscriptions`, `feed`, `notifications`.
- **Consumes, helpers and data:** `registerBuyer` (`tests/e2e/helpers.ts:18-33`) and 8b's `signInAs(page, username)`; the creator `orbital-kitchen`, whose password is its name; the way `video.spec.ts:6-31` creates a video and waits for `Published`.
- **The clip:** `tests/e2e/fixtures/long.mp4`, 20 seconds, made like `sample.mp4` in the same step of both workflows. The seeded sample plays 10 s, and the rule needs more than 10.
- **New helpers:** `publishVideo(page, file, title)`, which returns the video's id once its row says Published and Catalog answers for it; `sellDigital(page, videoId, price, copies)`.

- [ ] **Step 1: `library.spec.ts`**

The creator publishes `long.mp4` under a unique title, with a Digital edition. A new buyer opens the video, plays it muted until `currentTime` passes 12, pauses, and waits for the answer of `PUT /api/me/history/<id>`. After a reload the player's `currentTime` reaches at least 10 without a click, and `resume-note` shows. `nav-history` opens a list whose card for the video has `card-progress`. `save` becomes pressed, and `nav-watch-later` lists the video. The buyer buys the Digital copy and pays on FakePay; `nav-orders` shows an `order-row` with the status Completed and the copy number the order page showed. Expected: `npx tsc --noEmit` passes on the Mac.

- [ ] **Step 2: `studio.spec.ts`**

Two browser contexts. A new buyer subscribes to `orbital-kitchen`. The creator reads `strip-views-today` and `strip-sold-today`, then publishes `long.mp4` with a Digital edition. The buyer finds it in Subscriptions and, behind `bell`, as a `notification`, plays it for 12 seconds, saves it and buys the copy. Within 60 s the creator's strip shows each of the two numbers at least one higher, and the video's row shows `row-views` 1 and `row-sold` 1. (A run across midnight UTC fails here once; CI's retry covers it.)

Then the creator sets `row-visibility` to Unlisted: within 30 s the buyer's search has no `video-card` with the title, and neither have the channel's page and Subscriptions. Only after Subscriptions has lost the card, which is when Community's copy says Unlisted, the spec checks that the video's page takes a `like` and that History and Watch later keep the card.

Then the creator sets it to Private, and for the buyer, polled for up to 30 s: the search, the channel's page, Subscriptions, History and Watch later have no card with the title; no `notification` has the title; `GET /api/videos?ids=<id>` has no item. `GET /api/videos/<id>` is polled for up to 70 s until it is a 404, and the spec says why: another copy of Catalog may answer from its cache for 60 s (ADR 0009), and the cluster runs two. Last, the creator removes the video on its Details tab: its editions answer 410 at once, and `GET /api/videos/<id>` within 70 s.

- [ ] **Step 3: The workflows**

Both workflows make `long.mp4` (name its 20 seconds in the pull request's first lines). The nightly pass with Community stopped keeps to the four old specs: these two need Community. Commit, then **stop** with NEEDS_CONTEXT: "EC needs the `kind-e2e` run of this branch". From the next dispatch, write into the pull request: `kind-e2e`'s minutes on `main` and on this branch, and each new spec's time. If the job no longer fits its 60 minutes, **stop**: the limit is the owner's. If the resume fails in Chrome, apply WC1's fallback in this branch (set `currentTime` on the element's `loadedmetadata`) and say so.

- [ ] **Step 4: Documents, pull request**

`docs/phases.md` and the README say 8c is built and waits for the owner's checks; 8c's row in the phases table (`docs/phases.md:22`) ends "or notification but its creator's". S-4 in `docs/requirements.md` loses 8b's "from Phase 8c": the studio has the comments switch (WC3 part 3) and Settings the name (WC1 part 4). Walkthrough: this plan's dependency diagram with the proof that covers each task; the "private video" check as a table of where it looked (notifications: a private video's only to its creator, a removed one's to nobody), with a row for what it leaves out: the stream's and the thumbnail's addresses, which stay readable until Phase 6's task (Media denies or moves the prefix; signed addresses). Interview questions: "How do you prove that something appears nowhere?"; "Which of these checks belong in a browser test, and which lower down?"

---

## 8c is done when

1. On `main`, CI is green with `library.spec.ts` and `studio.spec.ts` beside the earlier specs: a video watched in part continues where it stopped, the order shows in Orders, and the studio shows today's view and today's sale.
2. A private video appears in no list, feed or history and in no notification but its creator's, a removed one in no notification at all, and an unlisted one only in its viewers' own lists: `studio.spec.ts`'s second half, the tests of Review Focus 1 and 3, and C3's `UnlistedVideoTests`.
3. The numbers are in the pull requests: the last-copy test with Inventory's consumer (C4b) and `kind-e2e`'s minutes (EC).
4. The owner has confirmed the new bounds by merging, has decided whether WC4's Sales page closes #20, and has merged or put off C5 and C7.
5. The owner has made a video private and removed one by hand, has looked at their own history and orders, and has read the walkthroughs of C3 and C4b.
