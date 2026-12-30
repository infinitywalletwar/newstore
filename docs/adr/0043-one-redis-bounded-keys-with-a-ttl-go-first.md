# 0043. One Redis, bounded: keys with a TTL go first

## Status

Accepted

## Date

2026-12-30

## Context

One Redis serves four consumers: Catalog's cache, the gateway's sign-in sessions, Delivery's SignalR backplane and Community's views (ADR 0041). Until now it had no `maxmemory`, and "Set `maxmemory` to zero to specify that you don't want to limit the memory for the dataset. This is the default behavior for 64-bit systems" ([Key eviction](https://redis.io/docs/latest/develop/reference/eviction/#maxmem)). So Redis could grow until its container's limit: 256 MiB in Compose and 128 MiB on the cluster. Nothing chose what to lose first.

Every key family, measured for #335. Catalog's, the gateway's and Delivery's keys come from their own code paths in temporary tests; Community's come from its own script on `redis:8.12.1`:

| Family | Writer | Key, type | TTL | `MEMORY USAGE` | What losing one costs |
|---|---|---|---|---|---|
| Catalog's entries | HybridCache's L2 | `video:{id}`, `channel:{slug}:{page}:{size}`, hash | 60 s | 1,035 B, 3,835 B | a cache miss: one PostgreSQL read |
| HybridCache's tag keys | Catalog's `RemoveByTagAsync` on every change | `__MSFT_HCT__{tag}`, hash | 86,400,000 s (1,000 days) | 116 to 135 B | possibly a stale entry for the rest of its 60 s (not verified) |
| Sessions | the gateway's `RedisTicketStore` | `newstore:session:{id}`, string of 4,819 B | 28,800 s at sign-in, renewed by sliding expiration | 5,198 B | that user is signed out |
| Data Protection key ring | the gateway | `newstore:data-protection-keys`, list | none | 943 B | every user is signed out |
| Viewer's memory | Community | `view:{video}:{viewer}`, string | 1,800 s | 103 / 107 B | that viewer's next play in 30 minutes counts again |
| Pending views, batch | Community | `views:pending`, `views:flushing`, hash | none | 69,340 B at 1,000 videos | up to 5 s of views |
| Backplane | Delivery | pub/sub channels only | | no keys (`DBSIZE` 0 while two hosts ran) | nothing stored |

The loads the project plans for use a few MB: a `social.js` run adds 1,000 viewer memories on Compose and 250 on kind, and the load tests sign in with bearer tokens, so they make no sessions.

## Decision

1. **A bound for Redis's data, below its container's limit:** `--maxmemory 128mb` in Compose (container 256m) and `--maxmemory 96mb` on the cluster (container 128Mi). The direction is the owner's (2026-12-27); the numbers are the owner's answers of 2026-12-30. Compose's is the largest bound at which no measured snapshot swapped and the heaviest one left room under the limit (Consequences, "The numbers").
2. **At the bound, keys with a TTL go first:** `--maxmemory-policy volatile-ttl` in both. The policy evicts "keys with an associated expiration (TTL) that have the shortest remaining TTL value", and "The `volatile-xxx` policies behave like `noeviction` if no keys have an associated expiration" ([Key eviction](https://redis.io/docs/latest/develop/reference/eviction/#eviction-policies)). So Community's buffers and the gateway's key ring, which have no TTL, are never evicted.

Everything else stays as it was: Compose keeps the image's snapshot defaults (`CONFIG GET save` answers `3600 1 300 100 60 10000` with the new command), and the cluster keeps no snapshot.

## Alternatives considered

- **`noeviction`:** "the server will return an error when you try to execute commands that cache new data" ([Key eviction](https://redis.io/docs/latest/develop/reference/eviction/#eviction-policies)). Every write would fail as soon as Redis is full, including sign-ins, even with millions of expendable keys in memory.
- **`allkeys-lru` (or `-lfu`, `-random`):** "Evict the least recently used (LRU) keys", among all keys. It could evict `views:pending` (lost views) or the key ring (everyone signed out).
- **`volatile-lru`:** LRU "Updates the access timestamp on both read and write operations" ([Key eviction, "LRM eviction"](https://redis.io/docs/latest/develop/reference/eviction/#lrm-eviction)). A session idle for over 30 minutes was touched longer ago than any viewer memory still alive, so it would go before all of them; under `volatile-ttl` only a session in its last 30 minutes can. That comparison is reasoned from the definitions, not measured. Here the TTL already ranks the cost of losing a key (cache 60 s, viewer memory 30 min, session 8 h), which is the documented case for this policy: "Use `volatile-ttl` if your code can estimate which keys are good candidates for eviction and assign short TTLs to them".
- **`BLESS SET key NO-EVICT`** (Redis 8.12; both pins have it: `COMMAND DOCS bless` says since 8.12.0). It protects chosen keys under any policy ([Key eviction, "Protecting keys from eviction"](https://redis.io/docs/latest/develop/reference/eviction/#bless)). Three costs:
  - Community's scripts would have to bless every new buffer.
  - "`BLESS SET` can itself be blocked with an out-of-memory error" ([BLESS SET](https://redis.io/docs/latest/commands/bless-set/)).
  - With blessed keys, "writes keep succeeding until `used_memory` would exceed 1.25 times `maxmemory`": 160 MiB at Compose's bound.
- **A Redis per consumer.** The documentation suggests it for a cache beside keys that must stay: "you should consider running two separate Redis instances in a case like this, if possible" ([Key eviction](https://redis.io/docs/latest/develop/reference/eviction/#eviction-policies)). Each would need its own container and its own limit in Compose's 12 GiB and the cluster's budget (AGENTS.md, "The memory rule"), and its own Secret and policy on the cluster. One shared bound is cheaper while the planned loads use a few MB.
- **192 MiB in Compose,** what the owner chose first. A snapshot under a heavy write load swapped 81 to 84 MiB (Consequences, "The numbers").
- **No snapshot in Compose either (`--save ""`),** as on the cluster. There would be no fork and no copy-on-write, so a higher bound would fit. But a restarted Redis would come back empty, and ADR 0041's account of Compose's restarts relies on its snapshots.

## Consequences

- **The order is by TTL, but only among the keys Redis samples.** The approximation "samples a small number of keys at random … the algorithm also tracks a pool of good candidates for eviction" ([Key eviction, "Approximated LRU algorithm"](https://redis.io/docs/latest/develop/reference/eviction/#apx-lru)); `maxmemory-samples` is 5. That section describes LRU; that `volatile-ttl` samples the same way is not stated there, and the run below behaves that way. Measured at 192 MiB with every family present and 1.7 million viewer memories written:

  | Family | Survived |
  |---|---|
  | Catalog's 60-s entries | 70 of 200 entries and 14 of 50 pages |
  | sessions with 10 minutes left | 6 of 10 |
  | sessions with 8 hours left | 40 of 40 |
  | tag keys | 100 of 100 |
  | key ring and both buffers | kept |
  | viewer memories | about 1.35 million |

  So Catalog's entries, and sessions within 30 minutes of their end, go alongside viewer memories, not strictly before them. Such a session belongs to a user idle for at least 3.5 hours: the cookie handler renews a ticket on "a request which is more than halfway through the expiration window" ([SlidingExpiration](https://learn.microsoft.com/dotnet/api/microsoft.aspnetcore.authentication.cookies.cookieauthenticationoptions.slidingexpiration)), which is "enabled by default" ([cookie authentication](https://learn.microsoft.com/aspnet/core/security/authentication/cookie#absolute-cookie-expiration)). A session with more than 30 minutes left goes only when almost nothing with a shorter TTL is left.
- **What the bound costs.** About 918,000 viewer memories fit beside the other families in Compose's 128 MiB. The owner was told about 1.3 million for 192 MiB; 1,354,000 were measured. On the cluster, 668,000 fit in 96 MiB (on `redis:8.12.0`). These are counted viewer-video pairs per 30 minutes. A `social.js` run adds 1,000.
- **When only keys without a TTL are left, Redis refuses every write that adds data** ("OOM command not allowed when used memory > 'maxmemory'"). Measured, each client then:
  - **the gateway:** the signed-in browser's session has a TTL, so it is evicted and that browser is signed out; a new sign-in's `/signin-oidc` answers 500 `application/problem+json`; an `RPUSH` to the key ring is refused (`redis-cli`), so a new Data Protection key cannot be stored.
  - **Catalog:** answers from PostgreSQL. `TolerantDistributedCache` skips Redis for 30 s after the first refusal.
  - **Community:** answers 202 and drops the view (`A_full_redis_answers_202_and_drops_the_view`).
  - **Delivery:** `PUBLISH`, which carries no `denyoom` flag (`COMMAND INFO publish`), was answered (`redis-cli`).
- **Community's buffer can grow until that happens** (ADR 0041, "Memory"). `views:pending` has one field per video id and is emptied every 5 s by the flush. While the flush fails, for example with PostgreSQL down, it grows by about 71.5 B for each distinct video id viewed. The view call accepts any GUID, so about 1.9 million distinct ids fill Compose's 128 MiB. Once Redis is full, the take script's first write (`HSETNX` on a batch a failed pass left) is refused. Redis's documentation says so: "the first write command encountered in the script that uses additional memory will cause the script to abort" ([Scripting with Lua, "Execution under low memory conditions"](https://redis.io/docs/latest/develop/programmability/eval-intro/#execution-under-low-memory-conditions)). The flush then cannot take its batch, so the state does not clear by itself after PostgreSQL returns. #343 hardens the take; until then, an operator clears it.
- **The numbers.** A snapshot forks Redis and relies on "copy-on-write semantics" ([Redis persistence, "How it works"](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/#how-it-works)). Every page the parent changes during the save is copied, so the container needs room beyond the data.
  - **Compose's runs:** a fresh `redis:8.12.1` in a 256 MiB container, with the families plus viewer memories past the bound, then `BGSAVE` under `redis-benchmark -c 10` writes. `instantaneous_ops_per_sec` read after the save was 39,000 to 121,000, and the one summary of `redis-benchmark` read said 139,334 a second. The cgroup's `memory.stat`, `memory.current` and `memory.swap.current` were sampled during the save, and the 128, 112 and 96 MiB runs also read `memory.peak` and `memory.swap.peak` at the end. "At the limit" means `memory.events` counted `max`:

    | Bound | Runs | anon peak | container peak | swap | copy-on-write |
    |---|---|---|---|---|---|
    | 192 MiB | 2 | 253, 254 MiB | at the limit | 81, 84 MiB | 97, 102 MB |
    | 160 MiB | 1 | 253 MiB | at the limit | 30 MiB | 91 MB |
    | 144 MiB | 1 | 251 MiB | at the limit | 3 MiB | 86 MB |
    | **128 MiB** | 4 | 220 to 222 MiB | 228 to 256 MiB | 0 | 69 to 77 MB |
    | 112 MiB | 2 | 195 MiB | 203, 218 MiB | 0 | 63, 64 MB |
    | 96 MiB | 2 | 164, 166 MiB | 172, 174 MiB | 0 | 53 MB |

  - **128 MiB leaves 34 MiB of anonymous memory under the limit.** In one of four runs, `memory.peak` touched 256 MiB: anonymous memory plus page cache reached the limit, and the kernel reclaimed cache without swapping. At a light load (about 1,000 writes a second) a snapshot at 192 MiB copied 3 MB and fitted.
  - **The cluster's 96 MiB, without snapshots,** under the same write load in a 128 MiB container: anon peaked at 112 to 118 MiB in four runs. The container reached its limit in three (`memory.peak` 128 MiB); one swapped 5 MiB. At 80 MiB, two runs peaked at 96 MiB of anon and 107 to 116 MiB in all, with no swap. So 96 MiB holds at the planned loads but is tight under that write load: if the cluster's Redis is ever OOM-killed, 80 MiB is the measured next step.
- **Catalog's tag keys keep accumulating**, one per video or channel ever changed. With the longest TTL, they are the last keys with a TTL to go.
- **The measurements ran on Compose's pin, `redis:8.12.1`,** and the cluster's count on its pin, `8.12.0`; the tests' containers run `redis:8.10.3`.
