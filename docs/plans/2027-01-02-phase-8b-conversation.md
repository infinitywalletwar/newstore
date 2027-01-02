# Phase 8b: The conversation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. The `code-writer` agent builds each task and sees only that task's text and the Global Constraints, so every task carries the names its neighbours rely on.

**Goal:** A viewer can talk on a video's page: comments with one level of replies, likes and a pin on comments, reviews with 1 to 5 stars, and a bell that tells a buyer and a creator what happened. None of it stands in the way of watching or buying.

**Architecture:** Everything new lives in Community, in tables written in the transaction that moves their counter, as 8a's likes are. Community learns who owns which copy from `inventory.copies`, and that a shipment arrived from a new topic of Delivery's, `delivery.shipments`. A notification is one row per recipient, written where the thing happens: in the request's transaction, or in the inbox transaction of the event, which is what makes "a new video tells 10,000 subscribers exactly once" hold. Catalog gains one writable field and one sort.

**Tech Stack:** as 8a. No new NuGet or npm package: a task that wants one stops and says "needs the owner's approval".

**Spec:** `.superpowers/sdd/phase-8-community/design.md` (a working file, ignored by git). Stage 8a has `docs/plans/2026-12-23-phase-8a-watch.md`; 8c gets its own plan. All paths are relative to the repository root, `example/newstore/`. Written against `main` at `9c5da47`.

**Stops for the owner:** none that always happens. Four steps stop only when a check fails: the user's name is not in the token (B1), `sort=rating` cannot be served from an index (B4 part 3), the fan-out of 10,000 takes over 30 s (B6), Community's memory passes 205 MiB of its 256 (EB). Any part also stops when it passes the size bound; the four most likely to pass it carry their seam.

## What this plan decided where the design left a choice

The owner can change any of these in this plan's pull request; its walkthrough gives each one's reason and alternative.

| # | Decision | Task |
|---|---|---|
| 1 | A task is one issue, in one to three parts, `Refs` until the last `Closes`: 14 tasks, 26 parts, 25 pull requests (Catalog's two parts are one). **No pull request passes about 500 changed lines of production code; tests are stated, not counted, nor are migrations, lock files and dashboard JSON.** This is the main session's ruling of 2027-01-02 from 8a's record (the outline's M counted tests); the owner confirms it by merging this plan | all |
| 2 | A profile's row is written by the first write that shows a name. Without `preferred_username` the name is `user-` and 8 characters of the `sub`. A name is 1 to 50 characters | B1 |
| 3 | An author's name is read when a list is read (the channel first), never stored on a comment or a review | B1 |
| 4 | A video's comment count is its visible comments, replies included. Deleting a top comment takes its replies off the count and leaves their rows | B2 |
| 5 | With comments off, a new comment is refused and the list is empty and says so; the rows stay. The switch is the studio's (8c); 8b's web shows the state | B2, B3 |
| 6 | One pinned comment per video: pinning another unpins the first | B3 |
| 7 | A review's five bars are one grouped read. A review has an `id`, so a report can name it. The copy mark names the earliest copy | B4 |
| 8 | `sort=rating` lists reviewed videos only: the average, then the count, then the id, all descending | B4 |
| 9 | A notification stores ids, never a title. The list reads titles and names when it answers, and leaves out one whose video is not public then | B5 |
| 10 | Collapsing is an upsert on a partial unique index over unread rows. `POST /me/notifications/read` marks all of the caller's, or with `before` those up to that time | B5 |
| 11 | Shown for 90 days, with no background loop: no read returns an older row, and a write for one recipient deletes that recipient's older rows (a fan-out deletes none, so a viewer who only follows channels keeps those rows, unseen) | B5, B6 |
| 12 | "Public for the first time" is a column, `videos.announced_at`; its migration marks the videos that are public already | B6 |
| 13 | The fan-out's line: 10,000 subscribers inside 30 s, or the design's fallback goes to the owner | B6 |
| 14 | `ShipmentDelivered` has a topic of its own, `delivery.shipments`. The stream handler enqueues it in the transaction that first stores the delivery time | B7 |
| 15 | A report has one of five reasons, and one user reports one thing once. Its web control is B8's second part | B8 |
| 16 | The hub sends a nudge without data to the user's group, which the server joins on connect; the browser then reads the count over HTTP. Its browser side is B9's second part | B9 |
| 17 | Limits: `comment` 10 a minute (the design), `report` 10 a minute; the other new writes join `social` (60). B10 routes B9's hub ahead of it | B10 |
| 18 | The web lane runs one pull request after another, and each adds its own calls to `web/src/api/*` and `web/mock/*`: a base with all of 8b's calls and their mock would be twice M. This narrows `web/ARCHITECTURE.md`'s "Folders" rule: a page's task changes `api/`, `ui/` and `social/` itself | WB1 to WB3, B8 |
| 19 | The README and `docs/` change once for the stage, in B10, which narrows `AGENTS.md`'s "in the same change". B9 part 2 adds the hub's sentences after it; the decision record is B5's | B5, B9, B10 |

## Where the design and the code differ

- The design names "ADR 0043" for notifications; 0043 is the Redis bound now. A record is named here by its subject and takes the next free number on `main` when its task starts.
- The design writes event fields in camelCase. On the wire they are the record's property names (`src/Shared/Messaging/Outbox/Outbox.cs:30`): `ShipmentId`.
- The design speaks of "the consumer's handler timeout". The consumer has none: a handler runs with `CancellationToken.None` (`src/Shared/Messaging/Kafka/KafkaConsumerService.cs:199`) inside one transaction (`Inbox/IdempotentDispatcher.cs:23-47`). Two things bound it. librdkafka's `max.poll.interval.ms`, left at its default of 300000 ms (`:76-84`), after which the group rebalances ([CONFIGURATION.md](https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md)). And Npgsql's `Command Timeout`, 30 s for one statement ([connection string parameters](https://www.npgsql.org/doc/connection-string-parameters.html)).
- The design's "a `VideoSnapshot` that is Published and Public for the first time" needs a memory Community's copy lacks: the handler overwrites the row (`src/Services/Community/Videos/VideoSnapshotHandler.cs:26-47`).
- A service has one handler per event type: `AddHandler` registers it with `TryAddScoped`, and the registry keeps one per topic and type (`src/Shared/Messaging/MessagingBuilder.cs:41`, `MessagingRegistry.cs:36`). So notifications from `VideoSnapshot` and `CopyAssigned` extend the handlers that exist.
- "Delivery publishes through its outbox when a shipment reaches Delivered": Delivery's outbox is empty today (`src/Services/Delivery/DeliveryDbContext.cs:43`), and the one place that writes `Delivered` is a stream handler, which has no inbox (`Tracking/CourierPositionHandler.cs:101-114`).
- `VideoStats` already carries `Comments`, `RatingCount` and `RatingSum` (`src/Services/Community/Stats/StatsPublisher.cs:143-176`), Catalog stores them (`src/Services/Catalog/Stats/VideoStatsHandler.cs:23-40`), and cards return `rating` and `ratingCount` (`Videos/VideoModels.cs:17-20`). So Catalog's part of B4 is only the sort.
- The design's `profiles` has `history_paused` and `notification_settings`; 8c's tasks add them. Its "8b's profile avatar" needs Media's image upload, which the outline puts in 8c (C5): `avatarPath` is null in 8b.

## Global Constraints

`AGENTS.md` and the rules files it names bind every step. From the design's Constraints, word for word where a value is named:

- Compose stays within about 12 GB. **A quota, a bound or a threshold changes only with a measurement and the owner's word.**
- The existing browser specs pass unchanged, and existing `data-testid`s stay (`web/ARCHITECTURE.md`, "The data-testid inventory").
- The web app's first load stays under 500 kB; every new page is a lazy chunk.
- Contracts only grow: a new field is never `required`; an enum member ships before the code that writes it; a new event type on a shared topic lands with its `AddIgnoredType` lines.
- Version pins are releases at least 14 days old.

What binds every task here:

- **Branch and pull request.** Branch `phase-8/<slug>` from the latest `main`. The body has `Closes #<issue>` (`Refs` for a part that is not the task's last) and ticks this plan's checkboxes.
- **Size.** No pull request passes about 500 changed lines of production code ("M"; "S" is about 150). Tests (`tests/`, `*.test.*`) are not counted toward the bound; the pull request states both numbers in its first lines. Migrations, lock files and dashboard JSON are not counted. One that grows stops, says where it would cut, and waits.
- **New bounds.** A pull request that introduces a limit, a size, a count, a retention or a batch size names it in its first lines with its value and its source. The owner confirms it by merging.
- **Walkthrough** (`AGENTS.md`, "Teach while building"), with the task's interview questions. A statement about a framework or a tool links its documentation or shows the command that proved it; unchecked, it stays out.
- **Shared files.** A task touches only the files its **Files** names. Only B10 edits `src/Gateway/Proxy/ProxyExtensions.cs`, `README.md` and `docs/architecture.md`, `phases.md`, `requirements.md` and `decisions.md`; B9 part 2, after B10, adds the hub's sentences. Until B10 merges, a new endpoint is reachable on the service's own port only.
- **Service code** (`.claude/rules/dotnet.md`, `messaging.md`, `telemetry.md`). Errors are `application/problem+json` with `type` `urn:newstore:problem:<slug>`. **A new background loop comes with its liveness check and a test that runs two hosts on one database.** This plan adds none.
- **Community's conventions** (lane M). A path is the service's, without `/api`. An endpoint needs `Policies.SignedIn` unless its row says anonymous; the user is the token's `sub`. An id in a path is bound as text, so a malformed one gets the typed 404 (`Reactions/ReactionEndpoints.cs:24`). A 400's errors key is the field's name (`:40`). A text is stored trimmed and otherwise as sent; its length is .NET's `string.Length`, the UTF-16 units a browser's `maxLength` counts (both sources are in this plan's pull request). A list by cursor follows the feed: an opaque cursor (`Subscriptions/FeedCursor.cs`), `limit` 1 to 50 with default 20 (`SubscriptionEndpoints.cs:83-115`), `nextCursor` null after the last page. **A counter moves in the transaction of the row it counts, by the difference the write made, never by `count(*)`, and sets `changed_at`** (`Reactions/ReactionWriter.cs:84-107`). Locks are taken in one order: the row written (a parent comment before its reply), `video_stats`, `video_daily_stats`, `channel_stats`, then `notifications`. "Public" is `Video.IsPublic` and is never repeated in SQL (`Videos/Video.cs:12-22`). No foreign key to `videos` or `channels`. One migration per part, named in it.
- **Tests.** Community's tests use `CommunityAppFactory` and `Viewer.New()` (`tests/Community.Tests/CommunityAppFactory.cs`, `ReactionApi.cs:12-19`); a class that asserts a metric shares a collection with every class that moves it, so every class this plan adds to `tests/Community.Tests` joins 8a's `reactions` (`ReactionsCollectionDefinition.cs`). Each test app also reads every earlier event of the run (`KafkaSettings.cs:6-14`): assert by the test's own ids. A task may add a helper or an optional parameter to the test project's `…Api.cs` files and to its factory. A step's tests are run by class, `dotnet test --project tests/<Project> --filter-class "*<Class>"`: they fail first, and after the step the whole project passes. "The four web commands" are `npm run lint && npm run format:check && npm test && npm run build`, in `web/`; every web part ends with them passing.
- **The Mac.** **The owner's Compose stack is theirs:** no task starts, stops or wipes it, and no task uses the Mac's cluster. While the owner's rule of 2027-01-02 holds, no full-solution test run on the Mac: an implementer runs the test classes it writes, and its test project once before the last commit. CI proves the rest.
- **Stopping.** An implementer cannot reach the owner and does not push. Wherever a step says **stop**: write the numbers and the options into the report, reply NEEDS_CONTEXT, and touch nothing further until a later dispatch brings the answer. Where a step needs a CI run of the task's branch, stop and name the run; the main session pushes and hands the numbers back.
- **The budgets in force.** Community's memory limit in Compose is 256 MiB. PostgreSQL has `max_connections` 250 and the cluster budgets 248 since Phase 8a Task A2: no task adds a container, a pod or a pool. Redis is bounded (128 MiB in Compose, 80 MiB on the cluster, keys with a TTL evicted first, ADR 0043): a new key family says whether it has a TTL and why, and this plan adds none.

## Review Focus

What the design implies and its own tests would not catch, most likely first.

1. **The thing went away between the page and the click.** A reply to a comment deleted a second ago, a like on a hidden reply, a comment on a video whose comments were just turned off. Expected: a 404 or a 409 problem, never a 500, and no counter moved. Tests: `A_reply_to_a_deleted_or_unknown_comment_is_404_and_counts_nothing` (B2), `A_like_on_a_deleted_comment_or_a_hidden_reply_is_404` (B3).
2. **One user, two requests at once.** A double click, two tabs. Expected: one row, and counters that match the rows. Tests: `A_delete_and_a_reply_at_once_leave_counters_that_match_the_rows` (B2), `Two_puts_of_one_users_review_at_once_leave_one_review_and_matching_counters` (B4).
3. **A notification outlives its subject.** The video is no longer public, or the actor has no profile. Expected: the list leaves it out or still names the actor, and the count agrees with the list. Tests: `A_notification_whose_video_is_no_longer_public_is_left_out_and_not_counted`, `An_actor_without_a_profile_row_still_has_a_name` (B5).
4. **A video is announced twice.** An edited title an hour later, or every snapshot sent again by Catalog's replay. Expected: nobody is told again. Tests: `A_later_snapshot_of_an_announced_video_notifies_nobody`, `The_same_snapshot_twice_announces_once` (B6).
5. **Text that is not plain.** Only spaces, 2,001 characters, markup. Expected: a validation problem, or the same characters back, shown as text. Tests: `Text_of_only_spaces_or_of_2_001_characters_is_a_validation_problem`, `Markup_comes_back_as_the_same_text` (B2), `A_comment_with_markup_is_shown_as_text` (WB1).

## Running tasks at once

| Lane | Pull requests, in order | May start when |
|---|---|---|
| M (Community) | B1; B2 parts 1, 2; B3 part 1; B4 parts 1, 2; B5 parts 1, 2; B6 parts 1, 2; B7; B8 part 1; B9 part 1 | Now: it needs 8a's Community as it is on `main`, not A2, A10 or EA. |
| C (Catalog) | B3 part 2 with B4 part 3, one pull request | A10 has merged (the same files). It needs nothing of Community. |
| O (Delivery) | B7 (one pull request with lane M) | B5 part 1 has merged; lane M's order puts it after B6. |
| G (gateway) | B10 | B2 to B8's Community parts have merged. |
| W (web) | WB1 parts 1 to 3; WB2 parts 1, 2; WB3 parts 1, 2; B8 part 2; B9 part 2 | Now, one at a time, against the mock API. B9 part 2 also needs B10. |
| E (tests) | EB | B10, WB1 to WB3, A2 (Community on the cluster) and EA (the dashboard's row) have merged; B9 part 1 too, when B9 is built. |

One implementer runs Docker-backed tests at a time (the owner's rule of 2027-01-02); a web implementer runs beside it. B8 and B9 can wait: dropping either breaks nothing, and "8b is done when" does not need them.

## File structure

New folders: `Profiles/`, `Comments/`, `Reviews/`, `Copies/`, `Notifications/` and `Reports/` in `src/Services/Community/`; `src/Shared/Contracts/Delivery/`; `comments/` and `reviews/` in `web/src/pages/video/`; `web/src/pages/notifications/`.

Names of classes, files and indexes inside these folders, the SQL of the keyset queries, the JSON beyond the fields a task names, the layout within the mock-ups of `store.html` and the site's texts are left to the implementer, as the design says.

---

### Task B1: Profiles and whose name shows

Issue #357. Branch `phase-8/profiles`. Lane M. Size M. After: 8a's Community on `main`.

**Files:**
- Create: `src/Services/Community/Profiles/` (`Profile.cs`, `ProfileEndpoints.cs`, `ProfileWriter.cs`, `AuthorResolver.cs`), a migration `Profiles`, `tests/Community.Tests/ProfileTests.cs`, `ProfileApi.cs`
- Modify: `src/Services/Community/CommunityDbContext.cs`, `Program.cs`; `tests/Shared/NewStore.TestSupport/TestTokens.cs:22-23` (an optional last parameter `string? preferredUsername = null` on `User`, which adds the claim); `tests/Gateway.Tests/ProxyTests.cs` (one test)

**Interfaces:**
- **Consumes (8a):** `channels` with `owner_id`, `slug`, `name`, `avatar_path` (`Videos/Channel.cs`); a user's claims keep their JWT names (`src/Shared/ServiceDefaults/Security/AuthExtensions.cs:30`), so the name is `user.FindFirstValue("preferred_username")`.
- **Produces, table:** `profiles` (key `user_id`; `display_name`; `avatar_path` nullable, null in 8b; `created_at`, `updated_at`), and an index on `channels (owner_id)`.
- **Produces, endpoints:**

  | Call | Answer |
  |---|---|
  | `GET /me/profile` | 200 `{"userId","displayName","avatarPath","channel":{"id","slug","name"} or null}`. Without a row, `displayName` is the default, and nothing is written. |
  | `PATCH /me/profile` with `{"displayName":"…"}` | 200 with the same JSON. 400 validation unless 1 to 50 characters after trimming, without control characters or direction controls (U+202A to U+202E, U+2066 to U+2069). |

- **The default name:** the token's `preferred_username`, held to a chosen name's rules: control characters and direction controls removed, then trimmed, cut to 50 characters and trimmed again; without the claim, or with nothing left, `user-` and the first 8 hex characters of the `sub`.
- **Produces, for every later task** (namespace `NewStore.Community.Profiles`):

  ```csharp
  public sealed record Author(Guid Id, string Name, string? AvatarPath, string? ChannelSlug);
  // ProfileWriter (scoped): writes the caller's row with the default name when there is none; never changes a row.
  Task EnsureAsync(ClaimsPrincipal user, DateTimeOffset now, CancellationToken ct);
  // AuthorResolver: one read for a page of ids. The user's channel when Community holds one they own (its name, avatar and
  // slug); else the profile's name with ChannelSlug null; else, without a row, the default made from the id alone.
  static Task<IReadOnlyDictionary<Guid, Author>> ResolveAsync(CommunityDbContext db, IReadOnlyCollection<Guid> userIds, CancellationToken ct);
  ```

  In JSON an author is always `{"id","name","avatarPath","channelSlug"}`. A write that shows its author calls `EnsureAsync` first.

- [x] **Step 1: The first test is the claim**

In `ProxyTests`, beside `Signed_in_api_call_reaches_the_service_with_the_users_access_token` (`:25-40`), which already reads the forwarded token: `The_forwarded_token_carries_the_users_preferred_username` asserts the claim equals `Users.OrbitalKitchen`. This plan did not check Keycloak's documentation; the test against the real container decides. If it fails, **stop**: the fix is a mapper on the realm's `gateway` client, and a changed realm needs the owner's Keycloak recreated.

- [x] **Step 2: Failing tests**

`ProfileTests`: `A_new_users_profile_is_the_tokens_name_and_writes_no_row`; `Without_the_claim_the_name_is_made_from_the_sub`; `A_tokens_name_over_50_characters_is_cut`; `A_chosen_name_wins_over_the_tokens`; `A_name_of_spaces_of_51_characters_or_with_a_direction_control_is_a_validation_problem`; `A_profile_needs_a_signed_in_user`; `Ensure_writes_the_row_once_and_keeps_a_chosen_name`; `Two_first_writes_at_once_leave_one_row`; `An_author_is_the_channel_first_then_the_profile_then_the_default` (three users in one call).

- [x] **Step 3: Implement, run, pull request**

Implement with the migration `Profiles`. Commit: `feat(community): profiles, and one rule for whose name shows`. First lines of the pull request: the new bound, a name of 1 to 50 characters (this plan). Walkthrough: a flowchart of the name rule; why the name is read at list time and not stored with each comment; that a comment is signed with Keycloak's username (`buyer-…`) while the header shows the `name` claim (`src/Gateway/Auth/AuthEndpoints.cs:51`). Interview questions: "Where do you keep a user's display name when the identity provider owns the account?"; "Denormalise the author's name onto each comment, or join at read: what does each cost?"

---

### Task B2: Comments

Issue #358. Lane M. **Two pull requests:** part 1 (`phase-8/comments-write`, `Refs`) after B1; part 2 (`phase-8/comments-read`, `Closes`) after part 1. If part 1 passes the bound, it cuts here: create and reply | edit and delete.

**Files, part 1:**
- Create: `src/Services/Community/Comments/` (`Comment.cs`, `CommentWriter.cs`, `CommentEndpoints.cs`, `CommentMetrics.cs`), a migration `Comments`, `tests/Community.Tests/CommentWriteTests.cs`, `CommentApi.cs`
- Modify: `CommunityDbContext.cs`, `Program.cs`, `Problems.cs` (`NotYours()`, `NotFound()`, `CommentsOff()`: 403 `not-yours`, 404 `not-found`, 409 `comments-off`), `tests/Community.Tests/ReactionsCollectionDefinition.cs` (its summary, which names who shares the collection)

**Files, part 2:**
- Create: `Comments/CommentCursor.cs`, `CommentQueries.cs`, a migration only if an index is added, `tests/Community.Tests/CommentListTests.cs`
- Modify: `Comments/CommentEndpoints.cs`

**Interfaces:**
- **Consumes:** `videos` with `creator_id` and `comments_enabled`, which is true until B3's Catalog part writes it (`Videos/Video.cs:29`, `:43`); `video_stats.comments` and `video_daily_stats.comments`, which exist and are already published (`Stats/StatsPublisher.cs:150`); B1's `ProfileWriter.EnsureAsync` and `AuthorResolver`.
- **Produces, table:** `comments` (key `id`, a version 7 uuid; `video_id`, `author_id`, `parent_id` null for a top comment, `text`, `likes` and `replies` default 0, `pinned` default false, `edited_at`, `deleted_at`, `created_at`).
- **Produces, a comment in JSON:** `{"id","videoId","parentId","text","author":{…},"byCreator","likes","replies","pinned","edited","createdAt"}`. `byCreator` is true when the author is the video's creator. B3 adds `likedByMe`.
- **Produces, endpoints:**

  | Call | Answer |
  |---|---|
  | `POST /videos/{id}/comments` with `{"text":"…","parentId":null or an id}` | 201 with the comment. 400 validation unless the text is **1 to 2,000 characters** after trimming (key `text`), or for a `parentId` that is not an id (key `parentId`). 404 `video-not-public`. 409 `comments-off`. 404 `not-found` when `parentId` names no visible comment of this video. A reply to a reply is stored under that reply's top comment. |
  | `PATCH /comments/{id}` with `{"text":"…"}` | 200 with the comment, `edited` true. The text's rule is the create's. 403 `not-yours` for another author's. 404 `not-found` for an unknown, deleted or hidden one. |
  | `DELETE /comments/{id}` | 204: the author, or the creator of the video. 204 again, and nothing moves, when it is already deleted or hidden. 403 `not-yours` for anyone else, after the rule below for a video that is not public or has comments off. 404 `not-found` for an id that never existed. |
  | `GET /videos/{id}/comments?sort=&cursor=&limit=` (part 2), **anonymous** | 200 `{"commentsEnabled","total","items":[comment…],"nextCursor"}`: top comments, `sort=newest` (also when absent): `created_at` then `id`, descending. `total` is `video_stats.comments`. With comments off: `commentsEnabled` false, no items, `total` 0. 404 `video-not-public`. 400 validation for another `sort` (B3 adds `top`), a cursor that is not ours, a bad `limit`. |
  | `GET /comments/{id}/replies?cursor=&limit=` (part 2), **anonymous** | 200 `{"items":[comment…],"nextCursor"}`, oldest first. 404 `not-found` for an unknown, deleted or hidden parent. |

- **Rules:** a deleted comment keeps its row with `deleted_at` and is never returned; a reply under a deleted top comment is hidden with it, its own row unchanged. `video_stats.comments` counts visible comments, replies included: a comment adds 1; a reply adds 1 there and 1 to its parent's `replies`; deleting a reply takes both back; deleting a top comment takes off 1 and its `replies`. The day's row gets the same difference. A reply and the delete of its parent meet on the parent's row: whichever commits first decides. Locks go in one order: the parent comment, the comment, `video_stats`, `video_daily_stats`.
- **A video that is not public, or whose comments are off:** nothing about its comments can be read or changed, except that a comment's author and the video's creator can still delete one. Every other call by comment id (replies, `PATCH`, anyone else's `DELETE`, B3's like and pin) first answers 404 `not-found` when the video is not public by `Video.IsPublic`, as for an unknown comment, or 409 `comments-off` when its comments are off.
- **Metric:** counter `community.comments`, tag `outcome`: `created`, `replied`, `edited`, `deleted`, `refused`. A 400 is not counted (as `Reactions/ReactionEndpoints.cs:37-41`).

- [ ] **Step 1 (part 1): Failing tests for the writes**

`CommentWriteTests`:
- `A_comment_is_stored_and_counted_once`: `comments` is 1 in the total and in today's row, `changed_at` is set, the text is stored trimmed, the author's profile row exists.
- `A_reply_counts_on_the_video_and_on_its_parent`, and `A_reply_to_a_reply_joins_the_same_top_comment`.
- `Text_of_only_spaces_or_of_2_001_characters_is_a_validation_problem`; `Markup_comes_back_as_the_same_text`.
- `A_video_that_is_not_public_is_404_and_comments_off_is_409`: the second from a snapshot with `CommentsEnabled` false.
- `A_reply_to_a_deleted_or_unknown_comment_is_404_and_counts_nothing`, also for a comment of another video.
- `Only_the_author_edits_and_the_comment_then_says_edited`.
- `The_author_and_the_videos_creator_delete_and_nobody_else`.
- `Its_author_can_still_delete_a_comment_of_a_video_that_is_not_public`, and the same `…_with_comments_off`: so can the creator; an edit or a stranger's delete is the 404, or the 409.
- `Deleting_a_top_comment_takes_it_and_its_replies_off_the_count`: with three replies the count falls by 4, and a second delete changes nothing.
- `A_delete_and_a_reply_at_once_leave_counters_that_match_the_rows`: 30 rounds; after each, `comments` equals the visible rows.
- `A_comment_needs_a_signed_in_user`; `The_comments_metric_counts_by_outcome` (as `ReactionMetricsTests`; a 400 counts nothing).

Implement with the migration `Comments`. Commit: `feat(community): comments and replies with their counters`.

- [ ] **Step 2 (part 2): Failing tests for the lists**

`CommentListTests`:
- `Newest_lists_top_comments_with_their_authors`: a channel's owner under the channel's name and slug, another user under the profile's; `byCreator` on the creator's.
- `A_deleted_comment_and_the_replies_under_it_are_never_listed` (the design's anti-goal), in both lists.
- `Pages_do_not_repeat_or_skip`: 45 comments as 20, 20 and 5; `A_comment_posted_between_two_pages_does_not_shift_the_next_page`; `Two_comments_of_the_same_instant_are_both_listed_once`.
- `Replies_are_listed_oldest_first_by_cursor`; `Replies_of_a_deleted_parent_are_404`; `Replies_of_a_video_that_is_not_public_are_404`; `Replies_of_a_video_with_comments_off_are_409`.
- `With_comments_off_the_list_is_empty_and_says_so`; `The_list_of_a_video_that_is_not_public_is_404`; `The_total_is_the_videos_counter`.
- `An_anonymous_reader_gets_the_list`; `A_foreign_cursor_an_unknown_sort_and_a_limit_of_51_are_validation_problems`.
- `The_list_query_uses_an_index`: 50,000 comments on 100 videos; the `EXPLAIN` of one page has no sequential scan of `comments` and sorts no more rows than a page.

Implement. Commit: `feat(community): the comment lists by keyset`.

- [ ] **Step 3: Pull requests**

First lines of part 1: the bound 1 to 2,000 characters (the design, section 4); of part 2: 20 a page, at most 50. Walkthrough, part 1: a sequence diagram of a reply racing the delete of its parent, with who waits for which row; part 2: a flowchart of the page query with its `EXPLAIN`. Interview questions: "Soft delete or hard delete for a comment: what does each cost you later?"; "A counter and the rows it counts disagree. How did that happen, and how do you stop it?"

---

### Task B3: Comment likes, the pin, the "top" order, and the switch

Issue #359. **Two parts:** part 1 (`phase-8/comment-likes-pins`, lane M, size M) after B2; part 2, Catalog's switch, is in the section after B4, one pull request with B4 part 3. The last to merge says `Closes`, the other `Refs`. If part 1 passes the bound, it cuts here: likes and `likedByMe` | the pin and `top`.

**Files, part 1 (Community):**
- Create: `src/Services/Community/Comments/CommentLike.cs`, `CommentLikeWriter.cs`, a migration `CommentLikes`, `tests/Community.Tests/CommentLikeTests.cs`, `CommentPinTests.cs`, `CommentTopTests.cs`
- Modify: `Comments/CommentEndpoints.cs`, `CommentQueries.cs`, `CommentCursor.cs`, `CommentWriter.cs`; `CommunityDbContext.cs`, `Program.cs`, `AdvisoryLocks.cs` (only if the pin takes a lock)

**Interfaces:**
- **Consumes (B2):** `comments` with `likes` and `pinned`; the list endpoints and their cursor; `Problems.NotYours`, `NotFound`, `CommentsOff`. **B2's rule holds for the like and the pin:** first, 404 `not-found` when the comment's video is not public by `Video.IsPublic`, or 409 `comments-off` when its comments are off.
- **Produces, table:** `comment_likes` (key `(user_id, comment_id)`; `created_at`).
- **Produces, endpoints (part 1):**

  | Call | Answer |
  |---|---|
  | `PUT`, `DELETE /comments/{id}/like` | 204, also when nothing changed. 404 `not-found` for an unknown, deleted or hidden comment. `comments.likes` moves by the difference in the same transaction. |
  | `PUT`, `DELETE /comments/{id}/pin` | 204, also when nothing changed. Only the video's creator: 403 `not-yours`. Only a top comment: 400 validation for a reply. A video has **one** pinned comment: pinning another unpins the first in the same transaction, also when two pins arrive at once. |
  | `GET /videos/{id}/comments?sort=top` | The pinned comment first, then `likes`, then `created_at`, then `id`, all descending. A cursor made for one sort is a 400 with the other. |

  Every comment in both lists gains `"likedByMe"`: true when the call carries a valid token whose user liked it, else false. The lists stay anonymous: the gateway sends a signed-in browser's token on an anonymous route too (`src/Gateway/Proxy/AccessTokenTransform.cs:29-45`), and the endpoint reads the optional user as `Views/ViewEndpoints.cs:37-47` does.
- **A count moves under the reader.** `likes` is part of the `top` cursor and changes between two pages, so a comment can show twice or be skipped. The web drops a repeat by `id`; say so in the walkthrough.

- [ ] **Step 1 (part 1): Failing tests**

`CommentLikeTests`: `A_like_counts_once_and_a_second_changes_nothing`; `Taking_a_like_back_lowers_the_count`; `Two_hundred_users_like_one_comment_at_once` (`likes` is 200); `A_like_on_a_deleted_comment_or_a_hidden_reply_is_404`; `An_edit_a_like_or_a_pin_on_a_comment_of_a_video_that_is_not_public_is_404`, and the same `…_with_comments_off_is_409`; `The_lists_say_which_comments_I_liked_and_nothing_for_an_anonymous_reader`; `A_like_needs_a_signed_in_user`.

`CommentPinTests`: `Only_the_videos_creator_pins`; `Pinning_a_second_comment_unpins_the_first`; `A_reply_cannot_be_pinned`; `Unpinning_twice_changes_nothing`; `Two_pins_at_once_leave_one_pinned` (20 rounds).

`CommentTopTests`: `Top_is_the_pinned_comment_then_likes_then_newest`; `Top_pages_do_not_repeat_or_skip_while_nothing_changes`; `A_cursor_of_the_other_sort_is_a_validation_problem`; `The_top_query_uses_an_index` (as B2's, for `sort=top`).

Implement with the migration `CommentLikes`. Commit: `feat(community): likes and one pin on comments, and the top order`.

- [ ] **Step 2: Pull request**

First lines: one pinned comment per video (`store.html`: the creator "pins one"). Walkthrough: a sequence diagram of two pins at once. Interview questions: "You page by a key that changes while the reader pages. What can go wrong, and what do you promise?"; "How do you keep 'at most one' true when two requests arrive together?"

---

### Task B4: Reviews, owned copies and the rating sort

Issue #360. **Three parts:** part 1 (`phase-8/reviews-write`, lane M) after B3 part 1; part 2 (`phase-8/reviews-read`, lane M) after part 1; part 3, Catalog's sort, is in the next section, one pull request with B3 part 2. The last to merge says `Closes`, the others `Refs`.

**Files, part 1:**
- Create: `src/Services/Community/Reviews/` (`Review.cs`, `ReviewWriter.cs`, `ReviewEndpoints.cs`), a migration `Reviews`, `tests/Community.Tests/ReviewWriteTests.cs`, `ReviewApi.cs`
- Modify: `CommunityDbContext.cs`, `Program.cs`, `Problems.cs`, `Reactions/ReactionEndpoints.cs:18`, `:63-83` (`/me` gains `review`)

**Files, part 2:**
- Create: `src/Services/Community/Copies/` (`OwnedCopy.cs`, `CopyAssignedHandler.cs`), `Reviews/ReviewQueries.cs`, a migration `OwnedCopies`, `tests/Community.Tests/OwnedCopyTests.cs`, `ReviewListTests.cs`
- Modify: `Reviews/ReviewEndpoints.cs`, `CommunityDbContext.cs`, `Program.cs:28-32`

**Interfaces:**
- **Consumes:** `video_stats.rating_count` and `rating_sum`, which exist and are already published (`Stats/StatsPublisher.cs:151-152`); B1's `EnsureAsync` and `AuthorResolver`; `CopyAssigned` on `inventory.copies`, with `EditionId`, `VideoId`, `Format` ("Digital" or "Dvd"), `OwnerId`, `CopyNumber`, `OccurredAt` (`src/Shared/Contracts/Inventory/CopyAssigned.cs`); a buyer has at most one copy of an edition (C-1).
- **Produces, tables:** `reviews` (key `(user_id, video_id)`; `id`, a unique version 7 uuid, so a report can name one; `stars` 1 to 5 with a check; `text` nullable; `created_at`, `updated_at`; an index on `(video_id, created_at, id)` for the list). `owned_copies` (key `(owner_id, video_id, edition_id)`; `format`, `copy_number`, `assigned_at`).
- **Produces, endpoints:**

  | Call | Answer |
  |---|---|
  | `PUT /videos/{id}/review` with `{"stars":1 to 5,"text":"…" or null}` | 204. One review per user per video: a second `PUT` replaces it. 400 validation for other stars (key `stars`) or a text over **1,000 characters** (key `text`). 404 `video-not-public`. 409 `own-video` for the video's creator. |
  | `DELETE /videos/{id}/review` | 204, also when there was none. |
  | `GET /videos/{id}/me` | gains `"review":{"stars","text"}` or null. |
  | `GET /videos/{id}/reviews?cursor=&limit=` (part 2), **anonymous** | 200 `{"summary":{"average","count","stars":{"1":n,"2":n,"3":n,"4":n,"5":n}},"items":[{"id","author":{…},"stars","text","copy":{"number","format"} or null,"createdAt","edited"}],"nextCursor"}`, newest first by `created_at`, then `id`. `average` is null while `count` is 0. `summary` is null on a page asked for with a cursor. 404 `video-not-public`. |

- **Rules:** the counters move by the difference: a new review `+1` and `+stars`; a changed one `0` and the difference of the stars; a deleted one `-1` and `-stars`. The old stars are read under the row's lock, as `Reactions/ReactionWriter.cs:59-69` reads the old value. `summary` is one grouped read of the video's reviews, made for the first page only, so its three parts agree with each other. `copy` is the reviewer's copy of this video with the earliest `assigned_at`, from `owned_copies`.
- **Produces, the consumer (part 2):** `AddTopic(CopyAssigned.Topic, CopyAssigned.Partitions)` and `AddHandler<CopyAssigned, CopyAssignedHandler>(CopyAssigned.Topic)`: one insert, `ON CONFLICT DO NOTHING`, with `assigned_at` the event's `OccurredAt`. It does not ask whether Community holds the video. **B6 adds the buyer's and the creator's notifications to this same handler.**

- [ ] **Step 1 (part 1): Failing tests for the writes**

`ReviewWriteTests`: `A_review_counts_once`; `Changing_the_stars_moves_the_sum_and_not_the_count`; `Deleting_takes_both_back_and_deleting_nothing_changes_nothing`; `Stars_outside_1_to_5_or_a_text_of_1_001_characters_is_a_validation_problem`; `The_videos_creator_cannot_review_it`; `A_video_that_is_not_public_is_404`; `Two_puts_of_one_users_review_at_once_leave_one_review_and_matching_counters` (30 rounds of 2 and 5 stars sent together; the sum is the row's stars); `A_hundred_users_review_at_once` (the count is 100 and the sum is the stars' sum); `My_review_is_on_the_videos_me_answer`; `A_review_marks_the_stats_for_publishing`; `A_review_needs_a_signed_in_user`.

Implement with the migration `Reviews`. Commit: `feat(community): one review per user per video`.

- [ ] **Step 2 (part 2): Failing tests for the copies and the list**

`OwnedCopyTests`: `A_copy_assigned_is_stored_once` (the same event twice, and the same copy under a new event id); `A_copy_of_a_second_edition_is_a_second_row`; `A_copy_of_a_video_Community_does_not_hold_is_stored`.

`ReviewListTests`: `Reviews_are_listed_newest_first_with_their_authors`; `Pages_do_not_repeat_or_skip`; `The_summary_has_the_average_the_count_and_five_bars`; `A_video_without_reviews_has_a_null_average`; `The_summary_equals_the_counters` after writes, changes and deletes; `A_buyers_review_names_the_earliest_copy`; `A_review_without_a_copy_names_none`; `The_list_of_a_video_that_is_not_public_is_404`; `A_page_asked_for_with_a_cursor_has_no_summary`; `The_list_query_uses_an_index` (built as `CommentListTests`' own, on 50,000 reviews).

Implement with the migration `OwnedCopies`. Commit: `feat(community): owned copies, and the reviews list`.

- [ ] **Step 3: Pull requests**

First lines of part 1: stars 1 to 5 and a text of up to 1,000 characters (the design, section 4); of part 2: the copy named is the earliest (this plan), and 20 reviews a page, at most 50. Walkthrough, part 1: a sequence diagram of a changed review's transaction; part 2: a sequence diagram from Inventory's outbox to the mark on a review, and what a buyer from before Community's first day sees (ADR 0039). Interview questions: "An average over many rows: store a sum and a count, or compute it on read?"; "Why does `owned_copies` exist in Community when Inventory already knows?"

---

### Tasks B3 part 2 and B4 part 3: Catalog's one pull request

Issues #359 and #360: for each, `Closes` once its Community parts have merged, else `Refs`. Branch `phase-8/catalog-conversation`. Lane C. Size M. After A10 (the same files); it needs nothing of Community.

**Files:**
- Create: `tests/Catalog.Tests/RatingSortTests.cs`, a migration `RatingSort`
- Modify: `src/Services/Catalog/Videos/VideoModels.cs:36-42`, `VideoEndpoints.cs:136-237`, `VideoQueries.cs:58-71`, `:160-182`, `VideoFilter.cs:6-22`, `:79-90`, `CatalogDbContext.cs`; `tests/Catalog.Tests/VideoEditTests.cs`, `SnapshotTests.cs`, `StatsTests.cs`

**Interfaces:**
- **Produces, the switch (B3):** `PATCH /videos/{id}` takes an optional `"commentsEnabled"` (a boolean; alone it is a valid request), writes it in the same `UPDATE` that adds 1 to `version`, and its snapshot carries it (`Snapshots/CatalogSnapshots.cs:38` reads the row). `GET /me/videos/{id}` and the `PATCH`'s answer gain `"commentsEnabled"`. Nothing in 8b's web calls it: the studio's switch is 8c's.
- **Produces, the sort (B4):** `sort=rating` on `GET /videos`: only videos with at least one review; the average descending, then `rating_count`, then `video_id`. The 400's message names all four sorts.

- [ ] **Step 1: Failing tests, then the field**

`VideoEditTests`: `Turning_comments_off_is_a_valid_edit_on_its_own`; `My_video_says_whether_comments_are_on`; `Another_creator_cannot_turn_my_comments_off` (403 `not-your-video`, unchanged). `SnapshotTests`: `Turning_comments_off_enqueues_the_next_version_that_says_so`.

Implement. Commit: `feat(catalog): a creator turns comments on and off for a video`.

- [ ] **Step 2: The first test is the sort at 100,000 videos**

`RatingSortTests.Sorting_by_rating_does_not_sort_every_stats_row_at_100_000_videos`, built as `PopularSortTests` is by then, on A10's helpers `QueryPlans` and `CatalogRows` (today `tests/Catalog.Tests/PopularSortTests.cs:26-103`): 100,000 published videos with stats, 60,000 of them reviewed; `EXPLAIN (ANALYZE, FORMAT JSON)` of the page query. First run it with no new index and copy the plan and its time into the pull request. The assertion: no `Sort` node, and fewer stats rows read than there are. Which index serves the order is the implementer's, an expression index first: a stored generated column "will cause the entire table and its indexes to be rewritten" ([ALTER TABLE](https://www.postgresql.org/docs/18/sql-altertable.html)). If none does, **stop** with both plans: the design names no fallback, so the next step is the owner's.

In `StatsTests`: `Rating_orders_by_the_average_then_the_count_then_the_id`; `Rating_lists_only_reviewed_videos`; `An_unknown_sort_is_a_validation_problem` names the fourth sort.

Commit: `feat(catalog): the rating order, served from an index`.

- [ ] **Step 3: Pull request**

Walkthrough: a sequence diagram from the `PATCH` through the snapshot to Community's 409, with how long the old state can still accept a comment; the two plans; and the raw average's flaw. Interview questions: "A setting lives in one service and is enforced in another. How stale can it be?"; "One review of 5 stars outranks a thousand averaging 4.9. What would you rank by instead?"

---

### Task B5: Notifications, and the three Community triggers itself

Issue #361. Lane M. **Two pull requests:** part 1 (`phase-8/notifications`, `Refs`) after B4 part 2; part 2 (`phase-8/notification-triggers`, `Closes`) after part 1. If part 1 passes the bound, it cuts here: the table, the writer and the count | the list with what it resolves.

**Files, part 1:**
- Create: `src/Services/Community/Notifications/` (`Notification.cs`, `NotificationTypes.cs`, `NotificationWriter.cs`, `NotificationQueries.cs`, `NotificationEndpoints.cs`, `NotificationOptions.cs`, `NotificationMetrics.cs`), a migration `Notifications`, `tests/Community.Tests/NotificationApiTests.cs`, `NotificationApi.cs`
- Modify: `CommunityDbContext.cs`, `Program.cs`, `appsettings.json`

**Files, part 2:**
- Create: `tests/Community.Tests/NotificationTriggerTests.cs`; the decision record "Notifications are written when the thing happens", with the next free number in `docs/adr/`
- Modify: `Comments/CommentWriter.cs`, `Subscriptions/SubscriptionWriter.cs:55-69`, `SubscriptionEndpoints.cs:38-52` (it calls `EnsureAsync` for the subscriber); `tests/Community.Tests/SubscriptionTests.cs`, `FeedTests.cs` (they join `reactions`: a subscription now notifies)

**Interfaces:**
- **Consumes:** B1's `AuthorResolver`; `videos` and `Video.IsPublic`; `channels`; B2's `CommentWriter`.
- **Produces, table:** `notifications` (key `id`, a version 7 uuid; `user_id`, `type`, `video_id` nullable, `collapse_key` nullable, `count` default 1, `payload` jsonb, `created_at`, `read_at`). Indexes: the list's, on `(user_id, created_at, id)`; and a unique one on `(user_id, collapse_key)` over unread rows only, which the collapse names, with its predicate, as the conflict target of `ON CONFLICT DO UPDATE` ([INSERT](https://www.postgresql.org/docs/18/sql-insert.html)).
- **Produces, for B6, B7 and B9** (`NewStore.Community.Notifications`; each runs in the caller's transaction and opens none):

  ```csharp
  public static class NotificationTypes   // the seven strings: "copy-assigned", "copy-sold", "shipment-delivered",
  { … }                                   // "new-video", "comment-reply", "new-comment", "new-subscriber"
  // NotificationWriter (scoped). `at` is when it happened: the request's clock, or an event's OccurredAt.
  Task AddAsync(Guid userId, string type, Guid? videoId, object payload, DateTimeOffset at, CancellationToken ct);
  // Adds 1 to the user's unread row with this key and moves its created_at and payload to this one's; inserts one when none is unread.
  Task CollapseAsync(Guid userId, string type, string collapseKey, Guid? videoId, object payload, DateTimeOffset at, CancellationToken ct);
  ```

- **Produces, endpoints:**

  | Call | Answer |
  |---|---|
  | `GET /me/notifications?cursor=&limit=` | 200 `{"items":[…],"nextCursor"}`, newest first. An item: `{"id","type","createdAt","read","count","video":{"id","title"} or null,"actor":{author} or null,"channel":{"id","slug","name"} or null,"data":{…}}`. |
  | `GET /me/notifications/unread-count` | 200 `{"count":n}`. |
  | `POST /me/notifications/read`, no body or `{"before":"…"}` | 204: every unread notification of the caller is read; with `before` (the newest shown item's `createdAt`), only rows created at or before it. 400 validation for a `before` that is no timestamp. |

- **What a row stores and what an item shows.** The payload holds ids only: never a title or a name. `video`, `actor` and `channel` are read when the list answers, from `videos`, `AuthorResolver` and `channels`. `data` by type: `copy-assigned` and `copy-sold` `{"format","copyNumber"}`; `shipment-delivered` `{"shipmentId","orderId","copyNumber"}`; `comment-reply` `{"commentId","replyId"}`; `new-comment` `{"commentId"}`; the other two `{}`.
- **Rules:** a user sees only their own rows. The list and the count leave out a row older than **90 days** (`Community:Notifications:Retention`, `90.00:00:00`, validated as positive) and a row whose video is not public now; both apply the same filter, so they agree. `AddAsync` and `CollapseAsync` first delete their one recipient's rows older than the retention, in the same transaction; B6's fan-out deletes none. No background pass.
- **The three triggers (part 2),** each in the transaction of the write it reports, its row locked last:

  | Type | To | When | Written with |
  |---|---|---|---|
  | `comment-reply` | the author of the top comment | a reply by someone else | `AddAsync`, payload `commentId`, `replyId`, `actorId` |
  | `new-comment` | the video's creator | a top comment by someone else | `CollapseAsync`, key `new-comment:{videoId}`, payload `commentId`, `actorId` |
  | `new-subscriber` | the channel's owner | `SubscribeOutcome.Subscribed` | `CollapseAsync`, key `new-subscriber:{channelId}`, payload `channelId`, `actorId`, no video |

  An unsubscribe and a delete take no notification back.
- **Metric:** counter `community.notifications`, tag `type`, one per row written or collapsed into.

- [ ] **Step 1 (part 1): Failing tests for the store and the API**

`NotificationApiTests` (rows written through `NotificationWriter` in a scope of the app, on `ViewsAppFactory`'s clock):
- `My_notifications_are_listed_newest_first_by_cursor`, and `Another_users_are_not_mine`.
- `The_count_is_of_unread_rows_and_reading_marks_all_of_mine_only`; `Reading_with_before_leaves_later_rows_unread` (a newer row, and a collapsed row that grew since).
- `A_notification_shows_its_videos_title_as_it_is_now` (after a snapshot with a new title).
- `A_notification_whose_video_is_no_longer_public_is_left_out_and_not_counted`.
- `An_actor_without_a_profile_row_still_has_a_name`.
- `A_notification_older_than_90_days_is_not_listed_not_counted_and_deleted_by_the_next_write`.
- `Collapsing_adds_to_the_unread_row_and_starts_a_new_one_after_a_read`; `Two_collapses_at_once_make_one_row_with_count_2` (30 rounds).
- `Notifications_need_a_signed_in_user`; `The_notifications_metric_counts_by_type` (exact for the three types a request makes; at least the test's own for the others, which other classes' events move too).

Implement with the migration `Notifications`. Commit: `feat(community): notifications, their list, their unread count and 90 days`.

- [ ] **Step 2 (part 2): Failing tests for the triggers**

`NotificationTriggerTests`: `A_reply_tells_the_top_comments_author`; `A_reply_to_a_reply_tells_the_top_comments_author_only`; `A_top_comment_tells_the_videos_creator_and_five_collapse_into_one` (one row, `count` 5, the newest comment's id); `A_subscription_tells_the_channels_owner_and_collapses`; `My_own_comment_and_my_own_reply_tell_nobody`; `A_refused_comment_tells_nobody`; `A_notification_and_its_comment_commit_together` (with the notification's insert made to fail, as `ReactionAtomicityTests` makes a statement fail, the comment is not stored and no counter moved); `Unsubscribing_takes_nothing_back`.

`SubscriptionTests` (but for its attribute) and `CommentWriteTests` pass unchanged. Commit: `feat(community): notify on a reply, a comment and a subscriber`.

- [ ] **Step 3: The decision record, pull requests**

**The record:** fan-out on write against reading "what is new" from the subscriptions at read time, and why an unread count wants rows; ids in the payload and names at read time, with the anti-goal it serves (a private video's title in a notification); collapsing by a partial unique index; three ways to end a row's life in PostgreSQL (a pass with batched deletes, partitions by time, delete on write with a filter on read) and why the third here; polling every 30 s first, a hub later. B6 adds the fan-out's numbers, B9 the hub. First lines of part 1: shown for 90 days (the design, section 4) and 20 a page. Walkthrough: a sequence diagram of five comments collapsing into one row, and of the list resolving a title. Interview questions: "Fan-out on write or on read: which do you choose for a notification feed, and when does it flip?"; "PostgreSQL has no TTL. How do you expire rows?"

---

### Task B6: Notifications from events, and the fan-out

Issue #362. Lane M. **Two pull requests:** part 1 (`phase-8/copy-notifications`, size S, `Refs`) after B5; part 2 (`phase-8/new-video-fanout`, size M, `Closes`) after part 1. Part 2 gets the deeper walkthrough: it is this stage's "idempotent consumer".

**Files, part 1:**
- Create: `tests/Community.Tests/CopyNotificationTests.cs`
- Modify: `src/Services/Community/Copies/CopyAssignedHandler.cs`

**Files, part 2:**
- Create: a migration `VideoAnnouncements`, `tests/Community.Tests/NewVideoFanOutTests.cs`
- Modify: `src/Services/Community/Videos/Video.cs`, `VideoSnapshotHandler.cs:26-47`, `Notifications/NotificationWriter.cs`, `NotificationMetrics.cs`, `CommunityDbContext.cs:85-86` (only if the batches need another index); `tests/Community.Tests/FlushHooks.cs` (a hook that fails a chosen statement once); B5's decision record (the numbers)

**Interfaces:**
- **Consumes:** B4's `CopyAssignedHandler` and whether its insert wrote a row; B5's `NotificationWriter`, whose `at` is here the event's `OccurredAt`; `subscriptions` (key `(user_id, channel_id)`, an index on `channel_id`); the inbox transaction around a handler (`src/Shared/Messaging/Inbox/IdempotentDispatcher.cs:23-47`).
- **Part 1:** when the `owned_copies` insert wrote a row, the handler also writes `copy-assigned` to the event's `OwnerId` and `copy-sold` to the video's `creator_id`, both with the video's id and `{"format","copyNumber"}`. No `copy-sold` when Community does not hold the video, or when the buyer is the creator.
- **Part 2, the column:** `videos.announced_at`, nullable. The migration sets it on every row that is published and public when it runs, so no old video is announced later (a migration is a frozen script and may write the rule's two literals). The handler's upsert never writes it.
- **Part 2, the rule:** after its upsert, in the same transaction, `VideoSnapshotHandler` announces a video whose row is public by `Video.IsPublic` and has no `announced_at`: it sets `announced_at`, then writes one `new-video` notification (the video's id, payload `channelId`) for every subscriber of the video's channel:

  ```csharp
  // NotificationWriter: statements of 500 rows each, in user_id order. It deletes no expired row: those locks would block the
  // recipients' other writes until the fan-out commits. Returns the rows written.
  Task<int> AddForSubscribersAsync(Guid channelId, Guid videoId, DateTimeOffset at, CancellationToken ct);
  ```

  The whole fan-out is one transaction with the inbox row: a failure anywhere leaves no notification and no `announced_at`, and the message comes again.
- **Metrics:** histogram `community.notifications.fanout.duration`; the counter `community.notifications` counts the rows.
- **The cost to name:** the service has one consumer thread (`Kafka/KafkaConsumerService.cs:16`): every other event Community consumes waits while a fan-out runs.

- [ ] **Step 1 (part 1): Copy notifications**

`CopyNotificationTests`: `A_copy_assigned_tells_the_buyer_and_the_creator` (each `created_at` is the event's `OccurredAt`); `The_same_copy_under_a_new_event_id_tells_nobody_again`; `A_creator_who_buys_their_own_copy_gets_one_notification`; `A_copy_of_a_video_Community_does_not_hold_tells_the_buyer_only` (read from the table: the list hides a row whose video is not there). `OwnedCopyTests` pass unchanged. Commit: `feat(community): a copy assigned tells its buyer and the video's creator`.

- [ ] **Step 2 (part 2): The first test is the time (design, "not proven" row 4)**

`NewVideoFanOutTests.Ten_thousand_subscribers_are_told_inside_one_handler_run`: 10,000 subscriptions to one channel, inserted with `generate_series`; a Draft snapshot of one of its videos, then the Published one. Assert that each of the 10,000 users has exactly one `new-video` row, and write the time from the second snapshot to its inbox row into the pull request. **The line is 30 s**: a tenth of `max.poll.interval.ms`, and the longest one statement may run. Over it on the Mac or in CI, **stop**: the design's fallback (the handler writes a `fanout_jobs` row and a background pass does the batches) adds a loop and rewrites the record, so it is the owner's.

- [ ] **Step 3 (part 2): Failing tests for the rule**

- `A_fan_out_killed_halfway_leaves_exactly_one_notification_per_subscriber` (the stage's proof): the hook fails the statement of the 11th batch once. Right after the failure no `new-video` row of the video exists and `announced_at` is null; after the consumer's next attempt each of the 10,000 has exactly one. The consumer retries after 1 s (`src/Shared/Messaging/Kafka/KafkaConsumerService.cs:39`, `:234`), so the test holds the retry's first statement with `FlushHooks.Hold` while it reads.
- `A_draft_a_private_and_an_unlisted_video_announce_nothing`; `A_video_is_announced_when_it_first_becomes_public` (each row's `created_at` is the snapshot's `OccurredAt`).
- `A_later_snapshot_of_an_announced_video_notifies_nobody`, and `The_same_snapshot_twice_announces_once`.
- `The_migration_marks_the_videos_that_are_public_already`, as Catalog's `VideoMigrationTests` tests a migration on a database with rows.
- `Someone_who_unsubscribed_before_the_video_gets_nothing`; `A_channel_without_subscribers_is_announced_and_tells_nobody`; `A_fan_out_deletes_no_expired_row`.
- `The_fan_out_records_its_duration` (at least one measurement after its own fan-out, not an exact count).

`SnapshotHandlerTests` pass unchanged. Commit: `feat(community): a new public video tells each subscriber once`.

- [ ] **Step 4: Pull requests**

First lines of part 2: the batch of 500 (the design) and the 30 s line (this plan), with the measured time. Add to B5's record: the time for 10,000, how it grows, and the subscriber count at which 300 s would be reached. Walkthrough, step by step: the handler's transaction from the inbox row to the commit; what the killed run leaves and why; why the fan-out deletes no expired row; the `EXPLAIN` of one batch; a sequence diagram of the first run, the failure and the next attempt. Hands-on change for the owner: commit after every batch, run the killed test, and count the duplicates. Interview questions: "What makes this consumer safe to run twice?"; "Ten thousand rows in one transaction or in twenty: what does each risk?"

---

### Task B7: Delivery publishes `ShipmentDelivered`; Community tells the buyer

Issue #363. Branch `phase-8/shipment-delivered`. Lanes O and M, one pull request. Size M. After B5 part 1: it uses only `AddAsync`. In lane M's order it follows B6.

**Files:**
- Create: `src/Shared/Contracts/Delivery/ShipmentDelivered.cs`; `src/Services/Community/Notifications/ShipmentDeliveredHandler.cs`; `tests/Community.Tests/ShipmentDeliveredTests.cs`
- Modify: `src/Services/Delivery/Tracking/CourierPositionHandler.cs:14`, `:101-116`; `src/Services/Delivery/Program.cs:23-26`; `DeliveryDbContext.cs:43` (its comment); `tests/Delivery.Tests/CourierPositionHandlerTests.cs`, `TwoHostTests.cs`; `src/Services/Community/Program.cs:28-32`; `docs/adr/0022-positions-are-a-stream.md` (a dated note)

**Interfaces:**
- **Consumes:** Delivery's shipment with `OrderId`, `BuyerId`, `VideoId`, `CopyNumber` (`Shipments/Shipment.cs:10-15`); the one statement that writes `status` and `delivered_at` (`CourierPositionHandler.cs:104-113`); B5's `NotificationWriter.AddAsync`.
- **Produces, in `NewStore.Contracts.Delivery`** (a topic to itself, so the constants are on the record, as on `CopyAssigned`):

  ```csharp
  public sealed record ShipmentDelivered : IIntegrationEvent   // key: ShipmentId
  { public const string Topic = "delivery.shipments"; public const int Partitions = 3;
    // EventId, OccurredAt (the delivery time), ShipmentId, OrderId, BuyerId, VideoId (Guid), CopyNumber (int): all required
  }
  ```

- **Delivery:** `AddTopic(ShipmentDelivered.Topic, ShipmentDelivered.Partitions)` in every role. In `StoreAsync`'s transaction, the statement that moves a shipment also tells whether it set `delivered_at` for the first time, under the row's lock and not by a read before it. For each such shipment the handler enqueues one event through `IOutbox` and saves before the commit. A batch read twice and a later position change no row (`WHERE last_seq < seq`), so they enqueue nothing. The stream has no inbox: the row's lock is what makes the event single, also with two API copies.
- **Community:** the same `AddTopic`, and `AddHandler<ShipmentDelivered, ShipmentDeliveredHandler>(ShipmentDelivered.Topic)`; the handler writes `shipment-delivered` to `BuyerId` with the video's id and `{"shipmentId","orderId","copyNumber"}`, at the event's `OccurredAt`.
- No chart or policy changes: both services reach Kafka already, and a topic is made at start by `AddTopic`.

- [ ] **Step 1: Failing tests**

`CourierPositionHandlerTests`: `The_first_delivered_position_enqueues_one_ShipmentDelivered` (its fields are the shipment's, `OccurredAt` the delivery time); `A_repeated_batch_and_a_later_position_enqueue_nothing_more`; `The_event_and_the_delivery_time_commit_together` (with the outbox insert made to fail, `delivered_at` stays null, and the retried batch delivers and enqueues once). `TwoHostTests`: `Two_hosts_deliver_one_shipment_with_one_event`. `ShipmentDeliveredTests`: `A_delivered_shipment_tells_the_buyer` (`created_at` is the delivery time); `The_same_event_twice_tells_once`.

- [ ] **Step 2: Implement, run, pull request**

Commit: `feat(delivery): ShipmentDelivered, and Community tells the buyer`. **The note in ADR 0022:** the stream handler now enqueues one event; why there and not in the courier, which only learns that Kafka took its last position; why the stream stays without an inbox. First lines of the pull request: 3 partitions, as every event topic has. Walkthrough: a sequence diagram from the courier's last position to the buyer's notification, marking the one transaction that holds the position, the delivery time and the outbox row. Interview questions: "Where do you publish 'delivered' from: the component that finished the trip, or the one that stored it?"; "A consumer without an inbox writes to an outbox. What keeps the event single?"

---

### Task B8: Reports (can wait)

Issue #364. **Two pull requests**, both size M: part 1 (`phase-8/reports`, lane M, `Refs`) after B7; part 2 (`phase-8/web-report`, lane W, `Closes`) after WB3 and part 1.

**Files, part 1:**
- Create: `src/Services/Community/Reports/` (`Report.cs`, `ReportEndpoints.cs`), a migration `Reports`, `tests/Community.Tests/ReportTests.cs`
- Modify: `CommunityDbContext.cs`, `Program.cs`

**Files, part 2:**
- Create: `web/src/social/ReportDialog.tsx` and its test
- Modify: `web/src/api/models.ts`, `endpoints.ts`; `web/mock/api.ts`, `api.test.ts`; the menus of a comment and of a review (`web/src/pages/video/comments/`, `reviews/`) and `web/src/pages/video/VideoPage.tsx:231-248`; `web/ARCHITECTURE.md` (the inventory)

**Interfaces:**
- **Consumes:** B2's `comments`, B4's `reviews.id`, `videos` with `Video.IsPublic`.
- **Produces, table:** `reports` (key `id`; `reporter_id`, `target_type`, `target_id`, `reason`, `created_at`; unique on `(reporter_id, target_type, target_id)`).
- **Produces, the endpoint:** `POST /reports` with `{"targetType":"comment", "review" or "video","targetId":"…","reason":"spam", "abuse", "inappropriate", "copyright" or "other"}`: 204, also for a repeat, which stores nothing new. 400 validation for another type, another reason or a `targetId` that is not an id. 404 `not-found` when the target is not there to see: a comment must be visible (on a public video with comments on), a review must exist, a video must be public.
- Nothing reads a report in Phase 8: the admin's queue is Phase 7's.
- **Web ids (part 2):** `comment-report` and `review-report` in their menus, `video-report` by the video's actions, each for a signed-in viewer only; they open `report-dialog` with `report-reason` (one choice of the five) and `report-submit`; `report-error` shows a failed call's problem title. `api.reports.create({ targetType, targetId, reason })`.

- [ ] **Step 1 (part 1): Failing tests, then the endpoint**

`ReportTests`: `A_report_of_a_comment_of_a_review_and_of_a_video_is_stored`; `The_same_report_twice_is_stored_once`; `An_unknown_reason_or_target_type_is_a_validation_problem`; `A_report_of_something_that_is_not_there_is_404` (a deleted comment, an unknown review, a video that is not public); `A_report_needs_a_signed_in_user`.

Commit: `feat(community): a report of a comment, a review or a video is stored`.

- [ ] **Step 2 (part 2): Failing tests, then the dialog**

`ReportDialog.test.tsx`: `Report_sends_the_target_and_the_reason_and_closes`; `A_failed_report_shows_the_problems_title`; `Report_is_absent_when_signed_out`. `mock/api.test.ts`: `The_mock_stores_a_report_once`.

Commit: `feat(web): report a comment, a review or a video`.

- [ ] **Step 3: Pull requests**

First lines of part 1: the five reasons and "one report per user per target" (this plan). Walkthrough: a flowchart of what a report checks before it is stored. Interview questions: "Why store reports before anyone can read them?"; "How do you make a `POST` safe to send twice?"

---

### Task B9: The bell goes live (can wait)

Issue #365. **Two pull requests:** part 1 (`phase-8/notifications-hub`, lane M, size M, `Refs`) after B8 part 1, or after B7 when B8 is dropped; part 2 (`phase-8/web-live-bell`, lane W, size M, `Closes`) after WB3, B10 and part 1.

**Files, part 1:**
- Create: `src/Services/Community/Notifications/NotificationsHub.cs`, `NotificationNudges.cs`; `tests/Community.Tests/NotificationHubTests.cs`, `HubClient.cs`
- Modify: `src/Services/Community/NewStore.Community.csproj` and `tests/Community.Tests/NewStore.Community.Tests.csproj` (a `PackageReference` each to a package `Directory.Packages.props:43-44` lists already); `Program.cs`; `Notifications/NotificationWriter.cs`; B5's decision record (a dated note)

**Files, part 2:**
- Create: `web/src/app/notifications-hub.ts` and its test
- Modify: `web/src/app/Bell.tsx` and its test; `web/mock/hub.ts` (it answers the new hub's upgrade with 404, so the mock's bell keeps polling); `web/ARCHITECTURE.md` ("The structure"); `web/README.md`; the hub's sentences in `docs/architecture.md` ("Caching": Community's backplane), `README.md` (the system diagram's label on Community's arrow to Redis) and `.claude/rules/front-door.md` ("Live updates": this hub's client has no subscribe method to call again and no sequence to drop by)

**Interfaces:**
- **Consumes:** B5's `NotificationWriter` (every row it writes or collapses into names a recipient); B6's fan-out; `.claude/rules/front-door.md`, "Live updates".
- **Produces, the hub:** `NotificationsHub.Path` is `/hubs/notifications`; it needs `Policies.SignedIn` and is mapped as the tracking hub is (`src/Services/Delivery/Tracking/TrackingExtensions.cs:45-53`): WebSockets only, `CloseOnAuthenticationExpiration`. No method is called by a client. `OnConnectedAsync` adds the connection to the group `user:{sub}`; after a reconnect "the connection looks entirely new to the server" ([JavaScript client](https://learn.microsoft.com/aspnet/core/signalr/javascript-client#reconnect-clients)), so it joins again.
- **Produces, the message:** the client method `changed`, without arguments, to the recipient's group, for every notification written or collapsed for them, **after its transaction has committed**. It carries no number, so a lost or repeated one cannot show a wrong count, and there is nothing to drop by sequence. How the send waits for the commit is the implementer's: `AddPostgresDatabase`'s `configure` can add an EF Core interceptor (`src/Shared/ServiceDefaults/Data/PostgresExtensions.cs:30-32`; `tests/Community.Tests/FlushHooks.cs:47` uses `TransactionCommittedAsync`). A failed send is logged once, the rest of that transaction's sends are skipped (as Delivery's `CourierPositionHandler.cs:33-41` does), and the write never fails for it. **Nor does it wait for it:** after the commit it hands the recipients to `NotificationNudges` (a singleton), which starts one send for that commit and does not await it (no queue and no loop; its failure is logged), since with Redis down a send takes about 5 s to fail (`tests/Delivery.Tests/CourierPositionHandlerTests.cs:224`).
- **The backplane:** `AddStackExchangeRedis` with `AbortOnConnectFail = false` and the channel prefix `newstore-community` (`TrackingExtensions.cs:17-30` has `newstore-delivery`). It forwards messages by Redis publish/subscribe ([scaling](https://learn.microsoft.com/aspnet/core/signalr/scale#redis-backplane)): no key is added to Redis.
- **What the hub adds:** a Redis connection for each Community pod, the backplane's own (its documented hook, `ConnectionFactory`, is shown only connecting anew, [Redis backplane](https://learn.microsoft.com/aspnet/core/signalr/redis-backplane#custom-behavior-for-connection-failures), and the manager disposes what it holds: `RedisHubLifetimeManager.cs:341-346` at aspnetcore's tag `v10.0.16`); a Redis channel for each connection and each connected user's group (`:89-108`, `:293-297`); a WebSocket for each signed-in tab.
- **The route** `GET /api/hubs/notifications` is B10's; both front doors pass `/api/hubs` already (`web/nginx/nginx.conf:68`; `gateway-hubs` in the gateway's chart).
- **Part 2, the browser:** `notifications-hub.ts` is the second file that imports `@microsoft/signalr` (`web/package.json:23`). The bell loads it with `import()`, for a signed-in viewer only, so the client stays out of the first load. It connects as `web/src/pages/tracking/tracking-client.ts:111-112` does: WebSockets only, `skipNegotiation`. On `changed`, and after every connect and reconnect, the bell invalidates `queries.unreadCount()` and `queries.notifications()`. While the hub is connected the 30 s poll is off; otherwise (Community down, the mock, no WebSockets) it goes on.

- [ ] **Step 1 (part 1): Failing tests**

`NotificationHubTests` (a client built as `tests/Delivery.Tests/HubClient.cs` builds its own): `A_notification_nudges_its_users_connections_and_nobody_elses`; `The_nudge_comes_after_the_commit` (50 rounds: on `changed` the client reads the count and gets the new one); `A_nudge_from_the_other_host_reaches_the_client` (as `tests/Delivery.Tests/TwoHostTests.cs:43`); `A_fan_out_nudges_its_connected_subscribers_once_each`, with the time the sends of a fan-out of 10,000 take written into the pull request; `With_Redis_down_the_comment_is_stored_and_the_failed_nudge_is_logged_once`, which also asserts the request's time: the `201` comes before the send has failed; `Two_hundred_connected_users_are_each_nudged`, which writes the process's memory before the 200 clients connect and with them into the report: an observation for the owner, not a threshold (the process holds the clients too); `The_hub_refuses_a_connection_without_a_user_token`; `The_server_refuses_long_polling`; `The_connection_closes_when_the_token_expires` (the last three as `TrackingHubTests`).

Commit: `feat(community): a hub that tells a user their notifications changed`.

- [ ] **Step 2 (part 2): Failing tests, then the client**

`Bell.test.tsx` and `notifications-hub.test.ts`: `A_nudge_reads_the_count_again`; `While_the_hub_is_connected_the_bell_does_not_poll`; `Without_the_hub_the_bell_keeps_polling_every_30_seconds`; `A_reconnect_reads_the_count_again`; `A_signed_out_viewer_opens_no_hub`.

Expected: `npm run build` still refuses the SignalR client in the first load. Commit: `feat(web): the bell listens to the hub and polls only without it`.

- [ ] **Step 3: Pull requests**

**The note in B5's record:** a nudge against a message with the count; a group per user joined on connect against `Clients.User`, whose default id is a claim this project's tokens do not map (`src/Shared/ServiceDefaults/Security/AuthExtensions.cs:30`). First lines of part 1: what the hub adds, and the two memory numbers. Walkthrough: a sequence diagram of a reply on one copy of Community reaching a browser on the other; a state diagram of the bell. Interview questions: "Push the data or push a nudge: what does each make you handle?"; "How does a message reach a user whose socket is on another instance?"

---

### Task B10: The gateway's routes and limits of 8b

Issue #366. Branch `phase-8/gateway-conversation`. Lane G. Size M. After the Community parts of B2 to B8 (B8's only when B8 is built).

**Files:**
- Modify: `src/Gateway/Proxy/ProxyExtensions.cs:29-76`; `src/Gateway/RateLimiting/RateLimitingExtensions.cs:11-21`, `:40-45`; `src/Gateway/Auth/GatewayOptions.cs:48-70`, `:117-119`; `tests/Gateway.Tests/ProxyTests.cs:202-233`, `RateLimitingTests.cs`, `TrackingRouteTests.cs`; `README.md`, `docs/architecture.md`, `phases.md`, `requirements.md` and `decisions.md` (step 3 says where)

**Interfaces:**
- **Routes** (`Route(id, cluster, policy, method, path, limiter)`, `ProxyExtensions.cs:98-106`), all to the cluster `community`:

  | Id | Policy | Method and path | Limiter |
  |---|---|---|---|
  | `my-profile`, `my-profile-update` | signed-in | `GET`, `PATCH /api/me/profile` | |
  | `comments-list` | anonymous | `GET /api/videos/{id}/comments` | |
  | `comment-replies` | anonymous | `GET /api/comments/{id}/replies` | |
  | `comment-create` | signed-in | `POST /api/videos/{id}/comments` | `comment` |
  | `comment-edit`, `comment-delete` | signed-in | `PATCH`, `DELETE /api/comments/{id}` | `social` |
  | `comment-like-set`, `comment-like-clear` | signed-in | `PUT`, `DELETE /api/comments/{id}/like` | `social` |
  | `comment-pin-set`, `comment-pin-clear` | signed-in | `PUT`, `DELETE /api/comments/{id}/pin` | `social` |
  | `reviews-list` | anonymous | `GET /api/videos/{id}/reviews` | |
  | `review-set`, `review-clear` | signed-in | `PUT`, `DELETE /api/videos/{id}/review` | `social` |
  | `my-notifications` | signed-in | `GET /api/me/notifications` | |
  | `my-notifications-unread` | signed-in | `GET /api/me/notifications/unread-count` | |
  | `my-notifications-read` | signed-in | `POST /api/me/notifications/read` | |
  | `reports-create` | signed-in | `POST /api/reports` | `report` |
  | `hubs-notifications` | signed-in | `GET /api/hubs/notifications` | |

  The last two reach endpoints that B8 and B9 may add later; until then Community answers 404. `PATCH /api/videos/{id}` with `commentsEnabled` needs no change: `videos-update` routes it (`:51`).
- **Limiter policies:** `RateLimitPolicies.Comment = "comment"`, a sliding window of **10 a minute** (the design, section 4), and `RateLimitPolicies.Report = "report"`, **10 a minute** (this plan); settings `Gateway:RateLimiting:Comment` and `:Report`, validated as `Social`'s are. `social` keeps its 60 a minute and now also counts the eight routes above. The key is `ClientKey` (`RateLimitingExtensions.cs:92-95`). With the limiter disabled all names stay registered and refuse nothing.
- **Already there:** the token goes to an anonymous route too when the browser is signed in (`AccessTokenTransform.cs:29-45`); a hub's upgrade passes by its `Origin` under any path below `/api/hubs` (`src/Gateway/Auth/CsrfMiddleware.cs:51-55`).

- [ ] **Step 1: Failing tests**

`ProxyTests`: a row per new route in `SignedInRoutes` or `AnonymousRoutes`, which feed `New_routes_reach_their_service_with_the_users_token` and `New_routes_need_a_signed_in_user`; `An_anonymous_reader_gets_the_comment_and_review_lists_without_a_token`. `RateLimitingTests`: `The_eleventh_comment_in_a_minute_is_a_429`; `The_eleventh_report_in_a_minute_is_a_429`; `Reading_comments_is_never_counted_by_the_comment_limit`; `A_comment_like_and_a_reaction_share_the_social_budget`; rows for the two settings in `Bad_limits_fail_startup` (`:329-341`); the new routes in `Disabled_limiter_lets_the_social_routes_through`. `TrackingRouteTests`: `The_notifications_hub_upgrade_passes_by_its_origin_and_reaches_community`, and is 401 without a session.

- [ ] **Step 2: Implement, run**

Commit: `feat(gateway): the routes and limits of the conversation`.

- [ ] **Step 3: The documents, once for the stage; pull request**

`README.md`: in the events diagram `inventory.copies` also goes to Community, and `ShipmentDelivered` goes from Delivery through `delivery.shipments` to Community; the Services table's Community row names what it owns now; "Where it stands" says 8b's backend is built and that the plan's boxes show the rest. `docs/architecture.md`: the Services table's rows of Community, Delivery and the Gateway, the two new limits in "Rate limits", and "Community (from Phase 8)" with its planned arrow made solid. `docs/phases.md`: the Phase 8 line of "Where each phase stands". `docs/requirements.md`: in S-4, turning comments off and changing the name say "from Phase 8c"; in N-1, a notification is "shown for 90 days", and the collapse names its two kinds (new comments of one video, new subscribers). `docs/decisions.md`: this plan's decisions as lines under "Decisions so far", with who made each. Name only what has merged. First lines of the pull request: the two new limits and `social`'s wider reach. Walkthrough: the route table grouped by who may call; a flowchart of which limiter a request meets. Interview questions: "Which writes deserve a limit of their own, and which can share one?"; "Why does an anonymous read still carry the user's token here?"

---

### Task WB1: The watch page's tabs and the Comments tab

Issue #367. Lane W. **Three pull requests**, one after another: part 1 (`phase-8/web-comments-list`, `Refs`), part 2 (`phase-8/web-comments-write`, `Refs`), part 3 (`phase-8/web-comments-actions`, `Closes`). After 8a's web, which is on `main`. If part 1 passes the bound, it cuts here: the tabs and the list | replies.

**Files:**
- Create: `web/src/pages/video/VideoTabs.tsx`; `web/src/pages/video/comments/` (`CommentsTab.tsx`, `CommentItem.tsx`, `Replies.tsx` in part 1, `CommentForm.tsx` in part 2) with their tests; `web/src/pages/video/reviews/ReviewsTab.tsx` (an empty state; WB2 fills it)
- Modify, each part for its own calls: `web/src/api/models.ts`, `endpoints.ts`, `queries.ts`; `web/mock/api.ts`, `api.test.ts`, `world.ts`; `web/ARCHITECTURE.md` (the Video inventory, the data layer); `web/README.md` (the mock's addresses). Part 1 also: `web/src/pages/video/VideoPage.tsx:231-248` and its test. Part 3 also: `web/src/social/use-optimistic-write.ts:9-12`

**Interfaces:**
- **Consumes, the JSON** (camelCase; the types go in `models.ts`):
  - `Author`: `{ id; name; avatarPath: string | null; channelSlug: string | null }`.
  - `Comment`: `{ id; videoId; parentId: string | null; text; author: Author; byCreator: boolean; likes: number; replies: number; pinned: boolean; edited: boolean; createdAt: string; likedByMe: boolean }`.
  - `GET /api/videos/{id}/comments?sort=top|newest&cursor=`: `{ commentsEnabled: boolean; total: number; items: Comment[]; nextCursor: string | null }`, 20 top comments a page; anyone may read. `GET /api/comments/{id}/replies?cursor=`: `{ items; nextCursor }`, oldest first.
  - `POST /api/videos/{id}/comments` with `{ text, parentId? }`: 201 and the comment. `PATCH /api/comments/{id}` with `{ text }`: 200 and the comment. `DELETE /api/comments/{id}`, `PUT` and `DELETE /api/comments/{id}/like`, `PUT` and `DELETE /api/comments/{id}/pin`: 204.
  - Problems: `video-not-public` and `not-found` (404), `comments-off` (409), `not-yours` (403), a 400 with `errors.text`, the gateway's 429 after 10 comments in a minute.
- **Produces:** `api.comments.*`, one function per call; `queries.comments(videoId, sort)`, an infinite query by cursor with key `['videos','detail',videoId,'comments',sort]`, whose every call sends `sort`: without it the server, and so the mock, answers `newest`; `queries.replies(commentId)`, key `['comments',commentId,'replies']`. The mock answers each call through `community(handler)` (`web/mock/api.ts:323-328`): `/videos/v1` has a pinned comment by its creator with three replies and a second page; `/videos/v2` has comments off.
- **The tabs:** `video-tab` with `data-tab` `comments` and `reviews`, under the description: a link to `?tab=` (none for `comments`), the open one with `aria-current="true"`, as `channel-tab` works. The Comments tab's label carries `comments-count`, the list's `total`.
- **Ids of the list (part 1):** `comment-sort` (`top`, the default, and `newest`, kept as `?sort=newest`); `comment` on each top comment's `<li>` and `reply` on each reply's, both with `data-comment-id`; inside either `comment-author` (a link to the channel when `channelSlug` is set), `comment-creator`, `comment-pinned`, `comment-edited`, `comment-like` with `comment-like-count`; `replies-toggle`, `replies-more`, `load-more`; `comments-empty`, `comments-off`, `comments-error` (with Try again).
- **Ids of writing (part 2):** `comment-form` with `comment-text` (`maxLength` 2,000) and `comment-submit`; `sign-in-to-comment`; `comment-reply`, which opens `reply-form` with `reply-text` and `reply-submit`; `comment-menu` with `comment-edit` and `comment-delete` on the viewer's own; `comment-form-error`.
- **Ids of the actions (part 3):** `comment-like` works, with `aria-pressed`; for the video's creator (`queries.myChannel()` is the video's channel) the menu has `comment-delete` on every comment and `comment-pin` on every top comment.
- **Rules (the design, sections 4 and 8):** the list is read signed in or not; its failure shows `comments-error` in the tab and nothing else. Text is shown as text, line breaks kept. A posted comment, the 201's body, goes first in the cached list and the count grows; a deleted one leaves the cache at once. A 409 `comments-off` from any call turns the tab to `comments-off`. The like is optimistic through `useOptimisticWrite` with `writeScope.commentLike(id)`, so one comment's calls go out one at a time. A comment never shows twice: under `top` one whose likes moved can come again.

- [x] **Step 1 (part 1): Failing tests, then the tabs and the list**

`Tabs_switch_and_live_in_the_address`; `Comments_show_their_author_and_the_creator_pin_and_edited_marks`; `The_first_call_asks_for_sort_top`; `Sort_asks_for_the_other_order_and_lives_in_the_address`; `Load_more_follows_the_cursor_and_drops_a_repeat`; `Replies_open_and_load_more`; `A_comment_with_markup_is_shown_as_text`; `Comments_off_shows_the_note_and_no_list`; `Community_down_shows_a_notice_in_the_tab_and_keeps_the_page`; `A_signed_out_reader_sees_the_comments`; in `mock/api.test.ts`, `The_mock_lists_comments_in_both_orders_and_their_replies`.

Commit: `feat(web): the watch page's tabs and the list of comments`.

- [ ] **Step 2 (part 2): Failing tests, then writing**

`A_posted_comment_shows_first_and_the_count_grows`; `A_reply_shows_under_its_parent`; `A_signed_out_click_starts_the_sign_in_and_comes_back`; `A_409_turns_the_tab_off_and_a_429_shows_at_the_form`; `An_edited_comment_says_edited`; `A_deleted_comment_is_gone_at_once_and_stays_gone_when_the_list_is_read_again` (the design's anti-goal).

Commit: `feat(web): write, reply to, edit and delete a comment`.

- [ ] **Step 3 (part 3): Failing tests, then the actions**

`Like_changes_at_once_and_goes_back_on_a_failure`; `Two_clicks_send_their_calls_one_at_a_time`; `Only_the_videos_creator_sees_pin_and_may_delete_any_comment`; `Pinning_another_comment_moves_the_pin`.

Commit: `feat(web): like a comment, and a creator's pin and delete`.

- [ ] **Step 4: Pull requests**

Walkthrough: a state diagram of the tab (loading, list, empty, off, failed); a sequence diagram of a post that the gateway limits. Interview questions: "A list pages by a cursor while its items move. What does the page owe the reader?"; "Where does user-written text become dangerous, and what keeps it plain here?"

---

### Task WB2: The Reviews tab and the stars on cards

Issue #368. Lane W. **Two pull requests:** part 1 (`phase-8/web-reviews`, `Refs`) after WB1; part 2 (`phase-8/web-review-form`, `Closes`) after part 1.

**Files:**
- Create: in `web/src/pages/video/reviews/`, `ReviewSummary.tsx` and `ReviewList.tsx` (part 1), `ReviewForm.tsx` (part 2), with their tests
- Modify: `reviews/ReviewsTab.tsx`; `web/src/pages/video/VideoTabs.tsx` (the tab's label); `web/src/ui/VideoCard.tsx` and its test (part 1); each part for its own calls: `web/src/api/models.ts`, `endpoints.ts`, `queries.ts`, `web/mock/api.ts`, `api.test.ts`, `world.ts`; `web/ARCHITECTURE.md`; `web/README.md`

**Interfaces:**
- **Consumes, the JSON:** `Review`: `{ id; author: Author; stars: number; text: string | null; copy: { number: number; format: EditionFormat } | null; createdAt: string; edited: boolean }`. `GET /api/videos/{id}/reviews?cursor=`: `{ summary: { average: number | null; count: number; stars: Record<'1' | '2' | '3' | '4' | '5', number> } | null; items: Review[]; nextCursor: string | null }`, where `summary` is null on a page asked for with a cursor; anyone may read. `VideoMe` gains `review: { stars: number; text: string | null } | null`. `PUT /api/videos/{id}/review` with `{ stars, text }` and `DELETE`: 204. Problems: `own-video` (409), a 400 with `errors.stars` or `errors.text`.
- **Produces:** `api.reviews.list`, `put`, `remove`; `queries.reviews(videoId)`, an infinite query with key `['videos','detail',videoId,'reviews']`; the mock's reviews through `community(handler)`, with a buyer's review on `/videos/v1`.
- **Ids (part 1):** the Reviews tab's label shows `rating` and `ratingCount` of `GET /api/videos/{id}`; `review-summary` with `review-average`, `review-count` and five `review-bar` (`data-stars`); `review` on each item with `review-author`, `review-stars` (`data-stars`), `review-copy` ("Owner of copy 37, DVD"), `review-edited`; `reviews-empty`, `reviews-error`, `load-more`. On a card, `card-rating` ("★ 4.6") when `ratingCount` is above 0, else absent.
- **Ids (part 2):** `review-form` with five `review-star` (one radio group), `review-text` (up to 1,000 characters), `review-submit` and, when the viewer has a review, `review-delete`; `sign-in-to-review`; `review-own-video` in the form's place on the viewer's own video; `review-form-error`.
- **Rules:** the summary on screen is Community's and current, from the first page; the tab's label and the card are Catalog's, seconds behind. The form starts from `videoMe.review`. Saving or deleting invalidates `queries.reviews` and `queries.videoMe`. When `/me` failed there is no form, and the list still shows.

- [ ] **Step 1 (part 1): Failing tests, then the list**

`The_summary_shows_the_average_the_count_and_five_bars`; `A_buyers_review_shows_its_copy_and_another_shows_none`; `A_video_without_reviews_shows_the_empty_state`; `Community_down_shows_a_notice_in_the_tab`; `The_tabs_label_shows_Catalogs_rating`; `A_card_shows_its_rating_only_when_it_has_reviews`; `VideoCard.test.tsx`'s `A_card_has_exactly_one_link_named_by_the_title` passes unchanged.

Commit: `feat(web): the reviews of a video, and the stars on its card`.

- [ ] **Step 2 (part 2): Failing tests, then the form**

`Saving_sends_the_stars_and_the_text_and_refreshes_the_summary`; `My_review_is_prefilled_and_can_be_deleted`; `My_own_video_has_a_note_and_no_form`; `A_signed_out_click_starts_the_sign_in`; `A_validation_problem_shows_at_its_field`.

Commit: `feat(web): leave, change and delete a review`. Walkthrough: a sequence diagram of a review on its way from the form to the card (Community, the stats event, Catalog), and why the two numbers differ for a few seconds. Interview questions: "One number, two sources, a few seconds apart. Which do you show where?"; "How do you make a star rating usable with a keyboard?"

---

### Task WB3: The Notifications page and the bell

Issue #369. Lane W. **Two pull requests:** part 1 (`phase-8/web-notifications`, `Refs`) after WB2; part 2 (`phase-8/web-bell`, `Closes`) after part 1.

**Files:**
- Create: `web/src/pages/notifications/` (`NotificationsPage.tsx`, `NotificationItem.tsx`) with tests (part 1); `web/src/app/Bell.tsx` with its test (part 2)
- Modify: `web/src/app/routes.tsx`, `routes.test.ts` (one route, part 1); `web/src/app/AppShell.tsx:78-91` and its test (part 2); each part for its own calls: `web/src/api/models.ts`, `endpoints.ts`, `queries.ts`, `web/mock/api.ts`, `api.test.ts`, `world.ts`; `web/ARCHITECTURE.md` (the routing table, the Shell inventory, a Notifications section); `web/README.md`

**Interfaces:**
- **Consumes, the JSON:** `Notification`: `{ id; type; createdAt: string; read: boolean; count: number; video: { id; title } | null; actor: Author | null; channel: { id; slug; name } | null; data: { format?; copyNumber?; shipmentId?; orderId?; commentId?; replyId? } }`, where `type` is one of `copy-assigned`, `copy-sold`, `shipment-delivered`, `new-video`, `comment-reply`, `new-comment`, `new-subscriber`. `GET /api/me/notifications?cursor=`: `{ items; nextCursor }`, newest first. `GET /api/me/notifications/unread-count`: `{ count }`. `POST /api/me/notifications/read` with `{ before }`, a `createdAt`: 204, and later rows stay unread.
- **Produces:** `api.me.notifications`, `api.me.unreadCount`, `api.me.markNotificationsRead(before)`; `queries.notifications()`, an infinite query with key `['me','notifications']`; `queries.unreadCount()`, key `['me','notifications','unread']`; the mock's three unread notifications for its visitor. The route `me/notifications`: lazy, with `requireSignedIn`.
- **Where an item leads:** `copy-assigned` to `/me/copies`; `copy-sold` to `/studio/videos/{video.id}`; `shipment-delivered` to `/shipments/{data.shipmentId}`; `new-video` to `/videos/{video.id}`; `comment-reply` and `new-comment` to `/videos/{video.id}?tab=comments`; `new-subscriber` to `/studio`. A collapsed one says its `count` ("5 new comments").
- **Ids (part 1):** `notifications`, the list; `notification` on each item, with `data-type` and `data-unread`; `mark-all-read`; `notifications-empty`; `notifications-error` (with Try again); `load-more`.
- **Ids (part 2):** `bell`, a link to `/me/notifications` in the top bar for a signed-in viewer; `bell-count` inside it, absent at 0 and "99+" above 99.
- **Rules:** the bell asks for the count every **30 seconds** (the design; `refetchInterval`) while signed in. A failed count shows no badge and no error; after a 401 it stops, because the session store has signed the viewer out. `mark-all-read` posts the `createdAt` of the newest item shown as `before`, as the string the list gave, then invalidates both queries. An item shows its actor's name when it has an actor and its video's title when it has a video. The bell is in the first load and imports nothing heavy.

- [ ] **Step 1 (part 1): Failing tests, then the page**

`Notifications_show_newest_first_with_the_unread_marked`; `Each_type_leads_where_it_should` (seven rows); `A_collapsed_notification_says_its_count`; `An_item_names_its_actor_and_its_video_where_it_has_them`; `Mark_all_read_sends_the_newest_items_time_and_clears_the_marks_and_the_count`; `No_notifications_shows_the_empty_state`; `Community_down_shows_a_notice_with_try_again`; `routes.test.ts`: the new route is lazy and guarded.

Commit: `feat(web): the notifications page`.

- [ ] **Step 2 (part 2): Failing tests, then the bell**

`The_bell_shows_the_count_and_asks_again_after_30_seconds`; `No_badge_at_zero_and_99_plus_above_99`; `A_failed_count_shows_no_badge_and_no_error`; `The_bell_is_absent_signed_out_and_stops_asking_after_a_401`; in `AppShell.test.tsx`, `The_top_bar_keeps_studio_link_and_my_copies_link_beside_the_bell`.

Commit: `feat(web): the bell with its unread count`. First lines of the pull request: a poll every 30 s (the design) and "99+" above 99 (this plan). Walkthrough: a state diagram of the bell; what a poll every 30 seconds costs with 1,000 viewers, and what the hub (B9) changes. Interview questions: "Polling, long polling or a socket for a badge: how do you choose?"; "A background request fails every 30 seconds. What should the user see?"

---

### Task EB: The stage's proof in a browser

Issue #370. Branch `phase-8/conversation-proofs`. Lane E. Size M. After B10, WB1 to WB3, A2 (Community on the cluster, where a pull request's browser tests run) and EA (the dashboard's Community row). Every proof runs in CI on this branch.

**Files:**
- Create: `tests/e2e/conversation.spec.ts`
- Modify: `tests/e2e/playwright.config.ts:20` (the spec joins the `chromium` project), `tests/e2e/helpers.ts` (`signInAs(page, username)` for a sample user, from `video.spec.ts:19-23`), `tests/e2e/README.md` (the specs table), `deploy/compose/grafana/dashboards/checkout.json` (panels in the Community row), `deploy/compose/grafana/metrics-may-be-absent.txt`

**Interfaces:**
- **Consumes, ids:** `sign-in`, `user-name`, `search`, `video-card`, `video-tab`, `comment-sort`, `comment-text`, `comment-submit`, `comment`, `comment-reply`, `reply-text`, `reply-submit`, `replies-toggle`, `reply`, `comment-menu`, `comment-pin`, `comment-pinned`, `comment-creator`, `bell`, `bell-count`, `notification`, `review-star`, `review-submit`, `card-rating`. **Calls:** `GET /api/videos?ids=<id>`, whose card has `rating` and `ratingCount`. **Data:** the seeded video `00000000-0000-7000-8001-000000000011`, "Sourdough in Zero Gravity", of the channel "Orbital Kitchen" (`src/Services/Catalog/Seed/sample-catalog.json:3-11`), whose creator signs in as `orbital-kitchen` with that password.
- **The design's "done when" for 8b,** word for word: with two users, one comments, the creator replies and pins, the first one's bell shows the reply; a review changes the average on the card. The third proof, the fan-out, is B6's test.
- Two users in one test are two [browser contexts](https://playwright.dev/docs/browser-contexts).

- [ ] **Step 1: `conversation.spec.ts`**

1. The viewer (`registerBuyer`, a new person every run) opens the video, chooses `newest` and posts a comment whose text is unique to the run. It is the first `comment`.
2. The creator, in a second context (`signInAs`), opens the video, replies to that comment with a unique text, and pins it.
3. The viewer's `bell-count` shows within 45 s (the bell asks every 30; if that page counts as hidden beside the second context, the spec calls `bringToFront`, and the bell stays as it is). `bell` opens the page; a `notification` with `data-type="comment-reply"` names "Orbital Kitchen" and leads to the video. There, under `top`, the viewer's comment is the first `comment`, has `comment-pinned`, and its `reply`, shown by `replies-toggle`, has `comment-creator`.
4. The viewer reads the video's `rating` and `ratingCount`, leaves 5 stars in the Reviews tab, and polls up to 30 s until `ratingCount` is one more and `rating` is the new average to two decimals. The video's card on the home page then shows `card-rating`.

Expected: `cd tests/e2e && npm ci --ignore-scripts && npx tsc --noEmit` passes on the Mac. The spec runs in CI only, with the gateway's limiter on, and the other specs stay untouched.

- [ ] **Step 2: The dashboard's panels**

In the Community row: comments by outcome, notifications by type, the fan-out's duration. `check-dashboards.sh` also runs where nobody comments and no subscribed channel publishes a video (`compose-smoke`, `kind-smoke`): list in `metrics-may-be-absent.txt`, one line each with its reason, every name a panel queries of the comments counter and of the fan-out's histogram. A misspelt name is still not on the list.

- [ ] **Step 3: The runs, and Community's memory**

Commit (`test(e2e): two users talk, and a review moves the card's rating`), then **stop** with NEEDS_CONTEXT: "EB needs the `kind-e2e` and `compose-smoke` runs of this branch". From the next dispatch, write into the pull request: the spec's time; and Community's line of `compose-smoke`'s `docker stats`, beside the number in ADR 0039 (with B9's hub in the run, when B9 is built). Above **205 MiB**, 80 % of its 256, **stop**: the limit and the sum of the stack are the owner's.

- [ ] **Step 4: Pull request**

First lines: the line of 205 MiB (this plan). Walkthrough: this plan's dependency diagram with the proof that covers each task; a sequence diagram of the spec's two users. Hands-on change for the owner: `docker compose stop community`, then open a video: both tabs show their notice, the bell has no badge, buying works. Interview questions: "How do you test a feature that needs two users at once?"; "A test waits for something that arrives by polling. How do you keep it from being flaky?"

---

## 8b is done when

1. On `main`, CI is green with `conversation.spec.ts` beside the other specs, and with `NewVideoFanOutTests` in `build-test`: 10,000 subscribers, the handler killed halfway, exactly one notification each.
2. The numbers are in the pull requests: the fan-out's time (B6), the rating sort's plan (B4 part 3), the comment lists' plans (B2, B3), Community's memory (EB; B9's with 200 connections when it is built).
3. Every new bound was named in the first lines of its pull request and confirmed by the owner's merge.
4. The owner has commented, replied as a creator, pinned, reviewed and read the bell by hand, and has read B6's walkthrough.
