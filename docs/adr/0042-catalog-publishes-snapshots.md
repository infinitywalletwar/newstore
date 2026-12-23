# 0042. Catalog publishes snapshots; lists are ids from Community and cards from Catalog

## Status

Accepted

## Date

2026-12-23

## Context

Phase 8 adds Community, which owns likes, subscriptions and views. It must know, for every video, its channel, its creator, its title and whether it is public, and for every channel its owner and name: to refuse a like on a video that is not public, to notify a creator and to build a subscriptions feed. Catalog owns videos and channels. Until now Catalog published nothing; it only consumed `inventory.editions` and `media.videos`.

Three facts shape the answer. Catalog already holds rows that no future write may touch: the 48 seeded videos and 6 channels, and every row created before this change. The seed runs in the migrate job (`migrate seed`), a host that never starts its hosted services (ADR 0005). And Kafka keeps a message 7 days by default (`log.retention.hours`, "The number of hours to keep a log file before deleting it", default 168, [Kafka, broker configs](https://kafka.apache.org/42/configuration/broker-configs/)), so a consumer that first starts later has missed older messages.

## Decision

1. **Catalog publishes the whole row, not the change.** `VideoSnapshot` (key `VideoId`) and `ChannelSnapshot` (key `ChannelId`) share the topic `catalog.snapshots` (`CatalogEvents`, 3 partitions) and live in `NewStore.Contracts.Catalog`. A snapshot carries every field the design names from its first version: `Status` and `Visibility` travel as strings, `Visibility` is always `Public` and `CommentsEnabled` always true until the creator's settings arrive, and `AvatarPath` is null until channels get avatars. This is Fowler's "Event-Carried State Transfer": the receiver keeps its own copy, so "they don't need to contact the source system in order to do further work" ([Fowler, "What do you mean by Event-Driven?"](https://martinfowler.com/articles/201701-event-driven.html)).
2. **Every write enqueues its row's snapshot in its own transaction.** A video and a channel have `version` (1 for a new row) and `snapshot_version` (the version whose snapshot is in the outbox). The five writes (create and edit of a video and of a channel, and `VideoPublished`) add 1 to `version` in the statement that changes the row, then call `CatalogSnapshots.EnqueueVideoAsync` or `EnqueueChannelAsync`, which read the row, enqueue its snapshot with the row's version through the outbox (ADR 0008) and set `snapshot_version` to that version. The two edits ran their `ExecuteUpdateAsync` outside a transaction, and EF Core starts none for it: "each execute within their own transaction. To wrap multiple operations in a single transaction, explicitly start a transaction" ([EF Core, ExecuteUpdate and ExecuteDelete, Transactions](https://learn.microsoft.com/ef/core/saving/execute-insert-update-delete#transactions)). Each now runs in one.
3. **A pass sends the rows whose snapshot is behind.** `SnapshotPass` runs every `Catalog:SnapshotPassInterval` (10 s) and enqueues, in batches of 100 and through the same two methods, every row whose `snapshot_version` is below its `version`: the rows from before this change and the seed's (the migration's defaults give them version 1 and `snapshot_version` 0), and a row reset for a replay. It takes `pg_try_advisory_xact_lock(42001)` first, which will "either obtain the lock immediately and return `true`, or return `false` without waiting", and holds it "until the current transaction ends" ([PostgreSQL, Advisory Lock Functions](https://www.postgresql.org/docs/current/functions-admin.html#FUNCTIONS-ADVISORY-LOCKS)), so with two copies one pass runs and the other skips the tick, as Inventory's does (ADR 0011).
4. **The order is a version, not a time.** An edit's `UPDATE` holds the row's lock until its commit, and a second edit of the same row "will wait for the first updating transaction to commit or roll back", then applies its operation "to the updated version of the row" ([PostgreSQL, Read Committed Isolation Level](https://www.postgresql.org/docs/current/transaction-iso.html#XACT-READ-COMMITTED)). So two edits at once get versions n+1 and n+2, each once, and the higher one is the later state. A consumer keeps a snapshot only when its version is higher than the one it holds.
5. **Lists are ids from Community and cards from Catalog.** Community decides which videos a list shows and in which order (a feed, Watch later) and answers ids; Catalog turns them into cards and leaves out any video that is not public, so a stale copy in Community cannot show a private or removed video. Catalog's half of that, an `ids` filter on `GET /videos`, comes with a later task of Phase 8a; this change only publishes.

The replay. A consumer that starts after Kafka has dropped a row's messages, or one that lost its copy, gets every row again with its current version:

```sql
-- In Catalog's database. The pass sends 100 rows a transaction and goes on without a pause while batches are full.
UPDATE channels SET snapshot_version = 0;
UPDATE videos SET snapshot_version = 0;
```

The resent snapshots have new event ids, so a consumer's inbox lets them through, and their versions equal what an up-to-date consumer already holds, so its version guard changes nothing.

## Alternatives considered

- **An event per kind of change** (`VideoCreated`, `VideoRetitled`, and the `VideoRemoved` on `catalog.videos` that the earlier creator-admin design planned, which a snapshot with `Status` replaces). Each consumer would rebuild a row from a sequence of events, so it would need all of them and in order. Kafka keeps order within a partition, since "Events with the same event key … are written to the same partition" and a consumer reads it "in exactly the same order as they were written" ([Kafka, Introduction](https://kafka.apache.org/42/getting-started/introduction/)), but our relay can send one row's outbox rows out of order (ADR 0011: a failed send goes again on a later loop, after later rows went), and the relay sends in `id` order, where a version 7 GUID's time part is a millisecond ("Unix Epoch timestamp in milliseconds", [RFC 9562, 5.7](https://www.rfc-editor.org/rfc/rfc9562.html#name-uuid-version-7)) and .NET fills the rest "with random data" ([Guid.CreateVersion7](https://learn.microsoft.com/dotnet/api/system.guid.createversion7)). A snapshot needs no history: the newest one is the row. Per-change events stay the right tool for a fact a consumer acts on, such as "copy assigned".
- **Community asks Catalog on each write** (`GET /videos/{id}/owner` exists). No copy and no lag, but every like waits for Catalog, a Catalog outage stops likes, and a subscriptions feed of many channels cannot be built from one call per video. The cost of the snapshot is Fowler's: "there's lots of data schlepped around and lots of copies", and "more complexity on the receiver, since it has to sort out maintaining all the state" (same article).
- **A timestamp instead of a version.** On the cluster Catalog runs as two or three copies (its HPA, ADR 0035), each with its own clock, so the later write can carry the earlier time. PostgreSQL's `now()` does not help: these functions "return values based on the start time of the current transaction" ([PostgreSQL, Current Date/Time](https://www.postgresql.org/docs/current/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT)), so the transaction that commits second may have started first. A version under the row lock grows by exactly 1, so a consumer can also tell that it missed one.
- **Only the pass, as Inventory does (ADR 0011).** One place that publishes, but a viewer's new title would wait up to an interval, and every write would still need to mark its row changed. Inventory chose the pass because `copies_left` changes on every reserve; a video changes a few times in its life, so a snapshot per write is cheap. The pass stays for what no write touches: the rows that exist before the first write and the seed's.

## Consequences

- A write's snapshot reaches Kafka about one relay interval after its commit (`Messaging:RelayInterval`, 1 s); a row the pass sends, within one pass interval more.
- Each write costs two more statements (the read and the mark) and an outbox insert, all in the transaction it already has.
- Every new write to `videos` or `channels` must add 1 to `version` in its statement and call `CatalogSnapshots` before its commit. A write that adds 1 and forgets the snapshot is sent by the pass within an interval; a write that forgets both is sent by nothing, and the tests of the five writes are the guard.
- The pass compares `snapshot_version` and `version` on every row each interval, with no index. That is nothing at today's thousands of rows; at hundreds of thousands, a partial index `WHERE snapshot_version < version` would keep it small.
- A consumer must keep the highest version and treat a video whose channel it has not seen yet as valid: the two have different keys, so either can arrive first.
