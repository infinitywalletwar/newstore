# 0040. Counts reach Catalog as a snapshot; the viewer's own state is asked for separately

## Status

Accepted

## Date

2026-12-27

## Context

Phase 8a shows counts on Catalog's pages: views, likes and the rating on every card and on the video page, subscribers on a channel page, and a "popular" order of `GET /videos` by the views of the last seven days. Community owns those counts (ADR 0039): likes and subscriptions are rows with a counter moved in the same transaction (A5, A6), and views reach `video_stats` through a 5-second buffer (ADR 0041). Catalog and Community never call each other (the design, section 1), and watching must work while Community is down (the design's anti-goal "Community down breaks watching"). The video page also shows what is the viewer's own: whether they liked the video and whether they follow its channel.

Every write that moves a counter already marks its row: it sets `changed_at` on `video_stats` or `channel_stats` in its transaction, and each row has a `published_version`, 0 until its first snapshot (A5 to A7).

## Decision

1. **Community publishes a snapshot of each video's and channel's public counters, and Catalog keeps the newest** (the design's option B). `VideoStats` (key `VideoId`: `Views`, `Likes`, `Comments`, `RatingCount`, `RatingSum`, `ViewsLast7Days`) and `ChannelStats` (key `ChannelId`: `Subscribers`) share the topic `community.stats` (`CommunityEvents`, 3 partitions) in `NewStore.Contracts.Community`. Each carries the whole current state and a `Version`, as Catalog's snapshots do (ADR 0042), so Catalog keeps the one with the highest version and an old or repeated one changes nothing. This is Fowler's "Event-Carried State Transfer": the receiver keeps its own copy, so "they don't need to contact the source system in order to do further work" ([Fowler, "What do you mean by Event-Driven?"](https://martinfowler.com/articles/201701-event-driven.html)). `Comments`, `RatingCount` and `RatingSum` are 0 until Phase 8b. The dislike count is not in it: only the video's creator sees it, from Community.
2. **At most once an interval, not on every write.** A pass on every copy of Community, every `Community:Stats:PublishInterval` (1 second), enqueues through the outbox (ADR 0008) the stats of each row whose `changed_at` is set, with `Version = published_version + 1`, raises `published_version` and clears `changed_at`, in one transaction (`StatsPublisher`). A hundred likes of one video inside a second make one event. It is the pass of ADR 0011, reused: one copy at a time by `pg_try_advisory_xact_lock(3, 0)`, class 3 of Community's list (`AdvisoryLocks.cs`); a copy that does not get the lock skips the tick.
3. **`changed_at` is a flag, cleared under the rows' locks.** The pass locks the rows it publishes, then reads their counters, then clears the flag, before its commit. A write that changes a locked row waits for that commit and sets the flag again, so the next pass publishes it. The flag is never cleared by comparing times: a write's `changed_at` is its request's start, read before it waits, so a later commit can carry an earlier or the same time (`VideoStatsRow.ChangedAt`). `A_change_during_the_pass_is_published_by_the_next_pass` fails on a pass that reads without locks and clears `WHERE changed_at <= ` its time: the second like is lost.
4. **`ViewsLast7Days`** is the sum of `video_daily_stats.views` for today and the six UTC days before it, read when the pass publishes. On a new UTC day the pass also publishes every video with views on a day that has left the window since its last run, so the number falls without a new view. The day of the last run is one row of `stats_windows`, moved in the pass's transaction under its lock, so this happens once across copies and restarts, and a pass after days with every copy down still knows every day that left.
5. **The lock order is ADR 0041's.** The pass locks `video_stats` rows in ascending `video_id` with `SELECT … ORDER BY video_id FOR UPDATE` before its one `UPDATE … WHERE video_id = ANY(…)`, then `channel_stats` rows in ascending `channel_id` the same way. It locks only rows that are there and committed, and no `video_daily_stats` row. A pass that PostgreSQL rolls back with 40P01 to break a deadlock runs again at once, up to three passes a tick: "deadlocks can be handled on-the-fly by retrying transactions that abort due to deadlocks" ([Deadlocks](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-DEADLOCKS)).
6. **The viewer's own state is a call of its own,** `GET /videos/{id}/me` on Community (A5, A6): the signed-in viewer's reaction and whether they follow the channel. The video page makes it beside Catalog's call and shows the buttons off when it fails.

## Alternatives considered

The design's three options, by what a page costs:

| | A. The page asks Community for the counts | B. Community publishes a stats snapshot, Catalog stores it (chosen) | C. Catalog calls Community when it builds a card |
|---|---|---|---|
| Requests for a home page of 20 cards | 1 to Catalog + 1 batch to Community | 1 to Catalog | 1 to Catalog, which makes 1 to Community |
| Community down | cards without counts, and a second error path in the web app | cards with the last known counts | Catalog's list fails or needs a fallback |
| Sorting by popularity | not possible in Catalog's query | a column in Catalog's database | not possible |
| Freshness | now | seconds behind | now |

- **A. The page asks Community.** Two requests a page, and Catalog cannot order or page a list by a number it does not hold, so "popular" would need Community to own the list as well.
- **C. Catalog calls Community.** A call between the two services, which the design rules out, on Catalog's busiest read: its lists would wait for Community and fail or degrade with it.
- **B's cost** is Fowler's: "there's lots of data schlepped around and lots of copies", and "it does involve more complexity on the receiver" (same article), and a count on a card is seconds old (Consequences). What it buys: "the recipient systems can function if the customer system is becomes unavailable" [sic] (same article).

Within B:

- **A snapshot on every write,** as Catalog sends its videos' (ADR 0042). A video changes a few times in its life; a counter changes with every viewer, and the phase's load test has 1,000 users like one video at once: 1,000 events, each replaced by the next. Inventory chose a pass for the same reason, because `copies_left` "changes on every reserve" (ADR 0011). The cost of the pass is up to one interval more lag.
- **The last sent state in a table of its own,** as Inventory keeps `edition_snapshots` (ADR 0011), so the pass never locks a row a write needs. The pass would compare every counter row with its last snapshot on every tick instead of reading only the rows a write marked, and the counter rows already carry `changed_at` and `published_version` (A5 to A7). The price of the flag is that the pass locks the rows it publishes for its transaction, so a like of one of them waits for its commit; each statement of a pass of two videos took 0 to 2 ms in the tests' log (`A_pass_that_loses_a_deadlock_is_tried_again`).
- **A stream instead of the outbox** (ADR 0022). A snapshot is "a high-frequency message that the next one replaces and that its producer can make again from its own state" (AGENTS.md, "Streams"), but a stream is produced outside the pass's transaction, so the pass could clear its flags only after Kafka's acknowledgement, and "a new stream needs its own decision record that says why losing one message is harmless" (same section). At one event per changed row per interval, the outbox keeps the flag and the event in one commit.
- **The day of the last run in each copy's memory** instead of `stats_windows`. Each copy would publish the window's videos again at its own first pass of a day and after every restart, and after days with every copy down it would know only the last day.

## Why `GET /videos/{id}/me` is a call of its own

A snapshot is per video and the same for every viewer; "I liked it" is per viewer and video. For Catalog to answer it, it would either call Community on each request (option C) or keep a copy of every user's reactions and subscriptions, a second owner of Community's busiest tables. It would also make a page differ per viewer: Catalog keeps a video's entry for 60 seconds (`CacheExtensions.EntryLifetime`), shared by all viewers. So the video page asks Community once, for this video, with the viewer's token, and Catalog's answer stays the same for everyone. When that call fails the page still shows the counts, which are Catalog's, and only the buttons show as off. It costs a signed-in viewer's video page one request more; an anonymous viewer has no own state to ask for (the endpoint is for signed-in users only).

## Consequences

- **How old a count on Catalog can be.** A like or a subscription waits up to one pass interval (1 s) for the pass; its event then waits up to one relay interval (`Messaging:RelayInterval`, 1 s, the pause after a loop that found less than a full batch) to leave the outbox; then Catalog's consumer and its write (part 2 of A8). A view first waits for the view flush, up to 5 s (ADR 0041). So about 2 s for a like and 7 s for a view, plus Kafka and Catalog.
- **The first pass after this change publishes every counter row.** A5 to A7 set `changed_at` and nothing cleared it, so every row with a count is marked, and one pass locks and publishes them all in one transaction, holding their locks until it commits. Today that is a row for each video someone has liked or viewed on a local stack; with hundreds of thousands of rows it would be one long transaction, and the pass would need a batch size.
- **The pass reads `changed_at IS NOT NULL` with no index, every second.** A scan of `video_stats` and `channel_stats`: nothing at today's thousands of rows. At hundreds of thousands, a partial index `WHERE changed_at IS NOT NULL` would keep it small, at the cost of an index entry on every write that marks a row (not measured).
- **Midnight (UTC) publishes again every video with views on the day that left the window**, in the day's first pass. That is a burst of events once a day, as many as the videos viewed seven days before.
- **A failed pass loses nothing.** It cleared nothing, so the next tick publishes the same rows with their newer counts. After three lost deadlocks in one tick the pass logs an error and waits for the next tick. A deadlock needs a writer that breaks ADR 0041's rule; `A_pass_beside_a_writer_that_locks_in_ascending_order_does_not_deadlock` shows the pass keeps it, and fails on a pass without the `ORDER BY` (the pass lost a deadlock in 5 runs of 5).
- **Catalog's half is part 2 of A8**: its two tables with the version guard, the counts on cards and channels, the cache tags dropped on new stats, and `sort=popular`. Until it merges, nothing consumes `community.stats`; the relay sends the events, and Kafka keeps them for the broker's default retention, since `AddTopic` sets none: `log.retention.hours`, "The number of hours to keep a log file before deleting it", default 168 ([Kafka, broker configs](https://kafka.apache.org/42/configuration/broker-configs/)).
