# 0041. Views are counted through Redis with a 5-second buffer; likes are rows

## Status

Accepted

## Date

2026-12-26

## Context

Phase 8a shows a view count on every video and needs it right under a burst: its load test has 1,000 users report a view of one video at once, and the video must show exactly 1,000, with a second pass by the same users changing nothing (the design's "How it proves itself"). The player reports a view after 10 seconds of playback, and one view counts per viewer per video per 30 minutes. A view is the most frequent write of the site: one per play, on the busiest path, from signed-in and anonymous viewers alike.

Likes are rows (A5): `PUT /videos/{id}/reaction` writes the user's row in `reactions` and moves `video_stats.likes` by the difference in the same transaction, so the counter always matches the rows. The question is whether views should work the same way.

## Decision

1. **Redis decides whether a play counts, and Redis buffers the counts.** `POST /videos/{id}/views` runs one Lua script: `SET view:{video}:{viewer} 1 NX EX 1800` and, only when that set the key, `HINCRBY views:pending {video} 1`. `NX` sets the key "only … if it does not already exist", and the reply is OK when "The key was set" and null otherwise ([SET](https://redis.io/docs/latest/commands/set/), "Return information"); `HINCRBY` creates the hash and the field when they are missing ([HINCRBY](https://redis.io/docs/latest/commands/hincrby/)). "Redis guarantees the script's atomic execution" ([Scripting with Lua](https://redis.io/docs/latest/develop/programmability/eval-intro/)), so the two commands are one step, sent as one script call. The call reads nothing from PostgreSQL and always answers 202 with no body; Redis down drops the view.
2. **A flush moves the counts into PostgreSQL every 5 seconds** (`Community:Views:FlushInterval`), on every copy of Community. A pass takes the pending counts as one batch (a script that renames `views:pending` to `views:flushing` and stores a new flush id in the batch), then in one transaction takes the flush's advisory lock, inserts the flush id into `view_flushes`, and adds the views of the batch's public videos to `video_stats.views` and today's `video_daily_stats.views`, setting `changed_at`. After the commit it deletes the batch, and only if the batch still carries its id. A count for a video that is not public in Community's copy is dropped there.
3. **A flush is applied once.** Its id commits with its counts. A pass that finds a batch in Redis whose id is already in `view_flushes` only deletes it.
4. **One pass at a time across copies** is `pg_try_advisory_xact_lock(2, 0)`: a lock of the second class in Community's one list of advisory lock classes (`src/Services/Community/AdvisoryLocks.cs`; class 1 is a user's subscribes, A6). A transaction-level lock is "held until the current transaction ends; there is no provision for manual release", and the two-key form and the one-key form are separate key spaces ([Advisory Lock Functions](https://www.postgresql.org/docs/18/functions-admin.html#FUNCTIONS-ADVISORY-LOCKS)). A pass that does not get it skips the tick.
5. **Likes stay rows**, written in a transaction with their counter (A5), and so will comments and reviews.

## Alternatives considered

The three options of the design's "Counting views", by what each costs per play:

| | A. A row per view in PostgreSQL | B. Redis memory and a 5-second buffer (chosen) | C. A Kafka stream of view events |
|---|---|---|---|
| Per play | a transaction: a check of the viewer's last 30 minutes, an insert, and the video's counter row updated in the same transaction | one script in Redis (`EVAL` on the first call, `EVALSHA` after it: measured, see the walkthrough) | one produce that waits for Kafka's acknowledgement, then a consumer that still needs a 30-minute memory |
| PostgreSQL per play | a row, its index entries and a lock on the video's counter row | none; one transaction per batch, every 5 seconds, for all videos | none at the produce; the consumer's batches |
| What a crash or restart loses | nothing | the buffer: at most one interval's views while the flush works (Consequences) | the messages Kafka has not acknowledged, and the consumer's memory if it is Redis |

- **A. A row per view.** Exact and simple, and it is how likes work. But it is a write per play on the busiest path, and every play of one video waits for the same counter row: the design keeps that risk for likes as its "not proven yet" row 1, and a view is far more frequent than a like. The table also grows by one row per play, for a number nobody reads one row at a time.
- **C. A Kafka stream.** ADR 0022's stream path would carry a view without the outbox: `IStreamProducer.ProduceAsync` "awaits Kafka's acknowledgement (the idempotent producer, `acks=all`)" (AGENTS.md, "Streams"). But the consumer would still need the 30-minute memory, so it adds a hop and keeps Redis. And a view is not a stream under ADR 0022: a stream is "a high-frequency message that the next one replaces and that its producer can make again from its own state" (AGENTS.md, "Streams"). The next view does not replace a view, and nothing can make a lost play again. So this decision sends no message at all: the counts reach Catalog later as `VideoStats` through the outbox (A8), as every event does.

Within B, two smaller choices:

- **One pass at a time with a Redis lock** (`SET lock NX PX …`) instead of the advisory lock. A Redis lock whose holder dies stays until its expiry: "The lock will be auto-released after the expire time is reached" ([SET](https://redis.io/docs/latest/commands/set/), "Patterns"), so a crashed flush would hold back every copy's next ticks for the lock's lifetime. The advisory lock ends with the transaction, and the pass needs a PostgreSQL transaction anyway.
- **Deleting the batch with a plain `DEL`.** A pass that deletes late, after another copy's pass took a newer batch under the same name, would delete counts nobody has applied. The delete is a script that compares the batch's id first, the pattern Redis gives for releasing a lock: "send a script that only removes the key if the value matches" ([SET](https://redis.io/docs/latest/commands/set/), "Patterns").

## Why 5 seconds of views may be lost and a like may not

A view count is a public estimate of popularity. Nobody is told that their own view counted, no page shows a viewer which plays were counted, and a count that is a few views short looks the same as one read a few seconds earlier. A like is the user's own state: the video page shows it back to them (`GET /videos/{id}/me`), they can take it back, and its counter must match the rows (Review Focus 3). A lost like is a button the user pressed that later says they did not; a lost view is invisible.

## Consequences

- **What a Redis restart loses.** Everything in Redis: the pending counts (at most one interval's views while the flush works; more if the flush has been failing since, for example while PostgreSQL is down), a batch taken and not yet committed, and every viewer's 30-minute memory, so a viewer who plays again within their 30 minutes counts once more. The cluster's Redis runs with `--save "" --appendonly no` (`deploy/helm/platform/templates/redis.yaml`), the "No persistence" option ([Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)), so a restart there empties it; it also holds the gateway's sessions, which the same restart signs out. `compose.yaml` sets no persistence option for its Redis; whether a snapshot survives a restart of that container was not checked.
- **What a crash of the flush loses: nothing.** A crash before the commit leaves no trace in PostgreSQL ("if some failure occurs that prevents the transaction from completing, then none of the steps affect the database at all", [Transactions](https://www.postgresql.org/docs/18/tutorial-transactions.html)) and leaves the batch in Redis with its id, so the next pass applies it. A crash after the commit and before the delete leaves the batch too; the next pass's insert of the same id into `view_flushes` adds no row (`ON CONFLICT DO NOTHING`, [INSERT](https://www.postgresql.org/docs/18/sql-insert.html#SQL-ON-CONFLICT)), so it only deletes the batch. `A_flush_that_crashes_after_the_commit_does_not_count_twice` proves it.
- **Who may send `X-Viewer-Key`.** The header names an anonymous viewer, and only the gateway should set it, from the address its trusted proxy reported and the `User-Agent` (the plan's decision 10, built in A11). Until A11 nothing removes a client's own header, and Community is reachable only on its own port: in Compose `127.0.0.1:8108` and `community:8080` on Compose's network, in the cluster whatever A2's NetworkPolicy lets in. Anyone who can reach that port can send any key, and each new key is a new viewer: a script can add one view per key per video per 30 minutes without limit, and each key it sends also leaves a memory key in Redis for 30 minutes. The rate limit (the plan's decision 9) and the stripping of a client's header are A11's; this change trusts every caller that can reach the port.
- **Memory.** One remembered viewer costs 103 bytes by `MEMORY USAGE` for an anonymous key and 107 for a signed-in one, and 153.9 bytes of `used_memory` each over 100,000 keys, with the dictionary and expiry overheads (measured on `redis:8.10.3`, the tests' image; the walkthrough has the run). Compose gives Redis a 256 MiB limit and the cluster 128 MiB, with no `maxmemory`, shared with the gateway's sessions and Catalog's cache: at most about 1.74 million and 0.87 million counted viewer-video pairs per 30 minutes, before anything else. Phase 8a's load test adds 1,000.
- **`view_flushes` grows** by one row per applied batch: at most 17,280 a day at one batch every 5 seconds, none while nobody watches. Nothing deletes old rows yet; a row is needed only until its batch is deleted from Redis.
- **The counts are late by up to one interval**, then by Catalog's stats path (A8). `changed_at` marks a flushed video for A8's publisher, as a like does.
