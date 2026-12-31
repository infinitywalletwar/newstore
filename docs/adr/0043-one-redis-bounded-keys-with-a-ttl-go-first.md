# 0043. One Redis, bounded: keys with a TTL go first

## Status

Accepted.
- **The policy:** the owner, 2026-12-27.
- **Compose's bound:** the owner set its rule on 2026-12-30, "below 144 MiB, by measurement", and the number that rule gives, 128 MiB, is confirmed by merging.
- **The cluster:** the owner decided three points on 2026-12-31 (#345). Its bound is 80 MiB. An OOM kill of Redis is answered by a lower bound rather than a higher limit. Redis's memory request is raised if the budget holds; its number, 128Mi, is this task's proposal from the measurements, and merging confirms it (Consequences, "The cluster's number" and "The cluster's Redis memory request").

## Date

2026-12-30; the cluster's points 2026-12-31.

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

1. **A bound for Redis's data, below its container's limit:** `--maxmemory 128mb` in Compose (container 256m) and `--maxmemory 80mb` on the cluster (container 128Mi). The direction is the owner's (2026-12-27).
   - **Compose's number** follows the owner's answer of 2026-12-30, "below 144 MiB, by measurement": the largest measured bound at which no run swapped and the heaviest one left room under the limit (Consequences, "The numbers"). That number, 128 MiB, is confirmed by merging.
   - **The cluster's 80 MiB** is the owner's answer of 2026-12-31 (#345). Their first answer, 96 MiB on 2026-12-30, rested on one run. The runs after it showed that 96 MiB fails the rule that chose Compose's number (one run of four swapped, three reached the limit) and 80 MiB passes it (Consequences, "The cluster's number").
2. **At the bound, keys with a TTL go first:** `--maxmemory-policy volatile-ttl` in both. The policy evicts "keys with an associated expiration (TTL) that have the shortest remaining TTL value", and "The `volatile-xxx` policies behave like `noeviction` if no keys have an associated expiration" ([Key eviction](https://redis.io/docs/latest/develop/reference/eviction/#eviction-policies)). So Community's buffers and the gateway's key ring, which have no TTL, are never evicted.
3. **An OOM kill of Redis is answered by a lower bound first, not a higher limit** (the owner, 2026-12-31). Redis's memory follows its bound, and a higher limit counts against the cluster's budget all the time (Consequences, "The cluster's number"). AGENTS.md's memory rule says so.

Everything else stays as it was: Compose keeps the image's snapshot defaults (`CONFIG GET save` answers `3600 1 300 100 60 10000` with the new command), and the cluster keeps no snapshot.

## Alternatives considered

- **`noeviction`:** "the server will return an error when you try to execute commands that cache new data" ([Key eviction](https://redis.io/docs/latest/develop/reference/eviction/#eviction-policies)). Every write would fail as soon as Redis is full, including sign-ins, even with millions of expendable keys in memory.
- **`allkeys-lru` (or `-lfu`, `-lrm`, `-random`):** "Evict the least recently used (LRU) keys", among all keys. It could evict `views:pending` (lost views) or the key ring (everyone signed out).
- **`volatile-lru`:** LRU "Updates the access timestamp on both read and write operations" ([Key eviction, "LRM eviction"](https://redis.io/docs/latest/develop/reference/eviction/#lrm-eviction)). A session idle for over 30 minutes was touched longer ago than any viewer memory still alive, so it would go before all of them; under `volatile-ttl` only a session in its last 30 minutes can. That comparison is reasoned from the definitions, not measured. Here the TTL already ranks the cost of losing a key (cache 60 s, viewer memory 30 min, session 8 h), which is the documented case for this policy: "Use `volatile-ttl` if your code can estimate which keys are good candidates for eviction and assign short TTLs to them".
- **`volatile-lrm`:** LRM "only updates the timestamp on write operations, not read operations" ([Key eviction, "LRM eviction"](https://redis.io/docs/latest/develop/reference/eviction/#lrm-eviction)). It exists from Redis 8.6 ("Starting with Redis 8.6"), and both pins take it (`CONFIG SET maxmemory-policy volatile-lrm` answers OK on 8.12.0 and 8.12.1). The gateway writes a session at sign-in, at a sliding renewal and when it refreshes the access token (`Refresh_gives_the_next_call_a_newer_token_and_is_written_back_to_the_session`); requests in between only read it. So a session left alone for over 30 minutes would be older than every live viewer memory and go before them all, as under LRU. This is reasoned, not measured.
- **`volatile-lfu`:** it evicts the least frequently used keys with a TTL. Their counter decays: by default Redis is set to "Decay the counter every one minute" ([Key eviction, "LFU eviction"](https://redis.io/docs/latest/develop/reference/eviction/#lfu-eviction); `CONFIG GET lfu-decay-time` answers 1 on both pins). A session read on every request ranks high while in use, but once idle its counter falls each minute toward that of a viewer memory written once, and from then on it competes with them by sample. Under `volatile-ttl`, only a session in its last 30 minutes does. This is also reasoned, not measured.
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
- **What the bound costs.** About 918,000 viewer memories fit beside the other families in Compose's 128 MiB. The owner was told about 1.3 million for 192 MiB; 1,354,000 were measured. On the cluster, 571,000 fit in its 80 MiB (668,000 would in 96 MiB; both on `redis:8.12.0`). These are counted viewer-video pairs per 30 minutes. A `social.js` run adds 1,000, about 0.1% of what fits in 128 MiB. So at the planned load the lower bound costs nothing; it costs something only when more distinct pairs arrive within 30 minutes than fit.
- **Redis refuses a write that adds data only once no key with a TTL is left** ("OOM command not allowed when used memory > 'maxmemory'"). The policy behaves "like `noeviction` if no keys have an associated expiration" ([Key eviction](https://redis.io/docs/latest/develop/reference/eviction/#eviction-policies)), and the measurement agrees:
  - The setup: an 8 MiB Redis with `volatile-ttl`, holding 300 sessions (8 h TTL) and 9 MB of keys without a TTL.
  - All 300 sessions were evicted. Then all 2,000 writes of a viewer memory were refused, as was a new session. `INFO keyspace` said `expires=0`.
  - With 6 MB of keys without a TTL, every write succeeded, and 42 of the 300 sessions survived.

  So once writes are refused, every session has already been evicted: every user is signed out, and nobody can sign in. Measured, each client then:
  - **the gateway:** a browser that was signed in is anonymous (`/auth/user` answers `isAuthenticated: false`); a new sign-in's `/signin-oidc` answers 500 `application/problem+json`; an `RPUSH` to the key ring is refused (`redis-cli`), so a new Data Protection key cannot be stored.
  - **Catalog:** answers from PostgreSQL. `TolerantDistributedCache` skips Redis for 30 s after the first refusal.
  - **Community:** answers 202 and drops the view (`A_full_redis_answers_202_and_drops_the_view`).
  - **Delivery:** `PUBLISH`, which carries no `denyoom` flag (`COMMAND INFO publish`), was answered (`redis-cli`).
- **Community's buffer can grow until that happens** (ADR 0041, "Memory"). `views:pending` has one field per video id and is emptied every 5 s by the flush. While the flush fails, for example with PostgreSQL down, it grows by about 71.5 B for each distinct video id viewed. The view call accepts any GUID, so about 1.9 million distinct ids fill Compose's 128 MiB, and about 1.17 million the cluster's 80 MiB (computed from the 71.5 bytes an id). Once Redis is full, the take script's first write (`HSETNX` on a batch a failed pass left) is refused. Redis's documentation says so: "the first write command encountered in the script that uses additional memory will cause the script to abort" ([Scripting with Lua, "Execution under low memory conditions"](https://redis.io/docs/latest/develop/programmability/eval-intro/#execution-under-low-memory-conditions)). The flush then cannot take its batch, so the state does not clear by itself after PostgreSQL returns. Until #343 hardens the take, it needs an operator. Meanwhile every session has been evicted, so every user is signed out and nobody can sign in, and views are dropped.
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
- **The cluster's number: 80 MiB** (the owner, 2026-12-31). Both sets of runs, under the same write load, in a 128 MiB container, with no snapshot as on the cluster (on `redis:8.12.1`; the counts on the cluster's pin, `8.12.0`):

  | Bound | Runs | anon peak | container peak | swap in Docker | Viewer memories that fit |
  |---|---|---|---|---|---|
  | 96 MiB (the first answer) | 4 | 112 to 118 MiB | 128 MiB (the limit) in 3 | 5 MiB in 1 | 668,000 |
  | **80 MiB** (the cluster's bound) | 2 | 96 MiB | 107, 116 MiB | 0 | 571,000 |

  - **Pods on the cluster cannot swap.** Kubernetes' default behaviour is `NoSwap`: "Workloads running as Pods on this node do not and cannot use swap" ([Swap memory management, 1.34](https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/swap-memory-management/#swap-behaviors)). kind v0.33.0's kubelet configuration sets `failSwapOn: false` and no swap behaviour ([its template](https://github.com/kubernetes-sigs/kind/blob/v0.33.0/pkg/cluster/internal/kubeadm/config.go)), and `deploy/kind/cluster.yaml` sets only `system-reserved`.
  - **So the 5 MiB that went to swap in Docker would need room another way on the cluster.** A dirty anonymous page is reclaimed by swapping it out: "the dirty page will be swapped out" ([Memory management concepts, "Anonymous Memory"](https://docs.kernel.org/admin-guide/mm/concepts.html#anonymous-memory)). With no swap, the kernel would have to reclaim page cache instead, or kill Redis: "If a cgroup's memory usage reaches this limit and can't be reduced, the OOM killer is invoked in the cgroup" ([cgroup v2, `memory.max`](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files)). Which of the two would happen is not measured.
  - **By the rule that chose Compose's number, 96 MiB fails and 80 MiB passes.** "Holds at the planned loads" is no argument for either: the planned loads use a few MB.
  - **What 80 MiB buys:** anon peaked at 96 MiB, 32 MiB under the limit, with no swap. The margin matters only when Redis is full, and what it guards against is an OOM kill. On the cluster Redis keeps nothing on disk, so a restart empties it: every session is signed out, and the pending views are lost (ADR 0041, Consequences).
  - **What 80 MiB costs against 96:**
    - in keys Redis may evict, 571,000 viewer memories fit instead of 668,000 (measured);
    - in room for the keys it may not, Community's view buffer reaches the refusal at about 1.17 million video ids instead of 1.41 million (computed: the bound divided by the 71.5 bytes an id, before the other families take their share).

    Neither shows at the planned loads: 1,000 viewer memories from a `social.js` run on Compose, 250 on kind.
  - **An OOM kill of Redis is answered by a lower bound first** (the owner, 2026-12-31; AGENTS.md's memory rule now says so).
    - **Both answers buy the same room.** Redis's memory follows its bound: at the bound it "evicts keys according to the chosen eviction policy until the total memory used is back below the limit" ([Key eviction](https://redis.io/docs/latest/develop/reference/eviction/)). So a higher limit adds headroom above what the same bound holds, and a lower bound makes Redis hold less under the same limit.
    - **They differ in cost.** The higher limit counts against the cluster's budget of limits (`check-budget.sh`) all the time, whether Redis is full or not.
    - **The lower bound costs keys Redis may evict, and room for the keys it may not:** the two costs given above under "What 80 MiB costs against 96". A higher limit leaves that room as it is. Neither cost shows at the planned loads.
- **The cluster's Redis memory request.** It was 64Mi (`deploy/helm/platform/values.yaml`), while Redis uses 96 MiB of anonymous memory at its 80 MiB bound, and 107 and 116 MiB in all (112 to 118 MiB of anon at 96 MiB). On a node short of memory, a request below use puts Redis among the first to go:
  - The kubelet's first tier for eviction is "BestEffort or Burstable pods where the usage exceeds requests", ordered by priority and then by how far usage exceeds the request ([Node-pressure eviction, 1.34](https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#pod-selection-for-kubelet-eviction)).
  - This cluster's memory eviction threshold is zero (ADR 0028), so the kernel's OOM killer acts first. It scores each container by its share of memory plus an `oom_score_adj` that a low request raises, and "Containers in low QoS pods that consume a large amount of memory relative to their scheduling requests are killed first" ([Node out of memory behavior](https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#node-out-of-memory-behavior)).
  - A .NET pod using more memory could still score higher than Redis; that is reasoned, not measured.

  The owner decided on 2026-12-31 to raise the request if the budget holds. The number is this task's proposal from the measurements, and merging confirms it: **128Mi, equal to its limit**.
  - **Why 128Mi:** it follows the .NET pods' convention, a request equal to the limit (AGENTS.md, "The memory rule"), and it covers every measured total at 80 MiB: anon 96 MiB, and 107 and 116 MiB in all.
  - **The alternative, 112Mi.** It covers the anonymous peak (96 MiB) and the 107 MiB total, but not the 116 MiB one. The totals include page cache, which the kernel reclaimed at the limit in the Compose runs, so what Redis cannot give back is the 96 MiB. 112Mi would leave 32 MiB of slack in `data`'s quota.
  - **The price of 128Mi:** no slack in `data` (1,408 of 1,408 with the surge pod), and 16 MiB more of the cluster's requests than 112Mi.

  The budget, from `deploy/helm/tests/check-budget.sh`, in MiB:

  | | Request 64Mi | Request 128Mi | Ceiling |
  |---|---|---|---|
  | Requests at rest, with Kubernetes itself | 10,584 | 10,648 | 12,288 |
  | Requests with every autoscaler at its maximum | 11,992 | 12,056 | 12,288 |
  | Limits at rest | 15,052 | 15,052 | 15,053 |
  | `data`'s quota: at rest, then with Redis's surge pod | 1,216, then 1,280 | 1,280, then 1,408 | 1,408 |

  - **`data`'s quota now holds exactly, with no room left.** Postgres's 384, Kafka's 768 and Redis's 128 at rest, plus 128 for Redis's surge pod in a rollout, make 1,408 of 1,408. A pod added to `data` needs the quota raised first.
  - **`newstore`'s quota does not move:** 4,000 at rest of 5,120. `check-policies.sh`'s 60 probes in `newstore`, 16 MiB each (960 MiB), keep their 1,120 MiB of headroom. No probe and no `check-data.sh` pod runs in `data`.
  - **The drain proof's room check does not move.**
    - Redis ran on `newstore-worker2` in the four nightly drain runs of 2026-12-28 to 2026-12-31 (`kubectl get pods -o wide` in their logs).
    - The check compares the free requests on `newstore-worker` with the largest pod under a disruption budget on `newstore-worker2`. Redis has no disruption budget, and its request sits on the drained node, so the check's numbers stay the same (on 2026-12-31, 210 MiB free against orders' 320 MiB).
    - The drain itself must place Redis on `newstore-worker`: 128 MiB now, instead of 64.
    - A run in which the scheduler puts Redis on `newstore-worker` would have 64 MiB less free there than before.
- **Catalog's tag keys keep accumulating**, one per video or channel ever changed. With the longest TTL, they are the last keys with a TTL to go.
- **The measurements ran on Compose's pin, `redis:8.12.1`,** and the cluster's count on its pin, `8.12.0`; the tests' containers run `redis:8.10.3`.
