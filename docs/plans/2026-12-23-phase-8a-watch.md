# Phase 8a: Watch like on a video site Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. The `code-writer` agent builds each task and sees only that task's text, so every task carries the names its neighbours rely on. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A viewer's video page, home page and channel page work like a video site's: a view count, like and dislike, Subscribe, a subscriptions feed, categories, shelves and "Up next", with counts that are right under a burst and with watching and buying untouched when the new service is down.

**Architecture:** One new service, Community, owns reactions, subscriptions and views in its own database and the shared Redis. Catalog and Community never call each other: Catalog publishes `VideoSnapshot` and `ChannelSnapshot` on `catalog.snapshots`, Community keeps a copy, and Community publishes `VideoStats` and `ChannelStats` on `community.stats`, which Catalog stores and returns on cards. The gateway sends the browser's social calls to Community; the web app turns a social control off when its call fails.

**Tech Stack:** as Phase 5. No new NuGet or npm package: a task that wants one stops and says "needs the owner's approval". Community uses `StackExchange.Redis` the way the gateway does, through a package already in `Directory.Packages.props` (`src/Gateway/NewStore.Gateway.csproj:10`, `src/Gateway/Redis/RedisExtensions.cs:3`).

**Spec:** `.superpowers/sdd/phase-8-community/design.md` (a working file, ignored by git). The owner approved it on 2026-12-23. Stages 8b and 8c get their own plans. All paths are relative to the repository root, `example/newstore/`.

## What this plan decided where the design left a choice

The owner can change any of these in this plan's pull request; its walkthrough gives each one's reason and alternative.

| # | Decision | Task |
|---|---|---|
| 1 | Community is built from Catalog's template (one role, PostgreSQL, Redis, Kafka in both directions) and, like Delivery, has no Keycloak client | A1 |
| 2 | A video and a channel get a `version`; every write enqueues its snapshot in its own transaction, and a periodic pass publishes any row whose snapshot is behind (the existing rows, the seed) | A3 |
| 3 | The events carry all the design's fields from their first version; what 8a cannot fill holds a default (`AvatarPath` null, `Comments`, `RatingCount` and `RatingSum` 0) | A3, A8 |
| 4 | The view call never reads PostgreSQL; a view of a video that is not public is dropped at the flush | A7 |
| 5 | A flush is applied once: its id commits with the counts, so a crash before Redis's delete cannot add them twice | A7 |
| 6 | Catalog drops a video's and a channel's cache entry when their stats arrive, so a count is seconds old, not up to 60 s | A8 |
| 7 | `GET /me/subscriptions` answers every followed channel at once; a user follows at most 1,000 (409 `subscription-limit`) | A6 |
| 8 | Two additions to Catalog's API that the design's pages need and its list does not name: `sort=scarce` (the shelf "Almost sold out") and `onSale` on `GET /channels/{slug}` (the tab "On sale") | A9 |
| 9 | Rate limits: 30 view calls a minute per viewer, 60 reaction and subscription writes a minute per user | A11 |
| 10 | The anonymous viewer key is the first 32 hex characters of SHA-256 over the client's address and `User-Agent`, sent to Community as `X-Viewer-Key`; the gateway removes any such header a client sends | A11 |
| 11 | The suggestions list closes when the grid shows the typed text, so it never covers the card the old specs click | WA1 |
| 12 | The gateway does not wait for Community in Compose; A11 adds A10's two routes ahead of it, because only A11 edits the route table and A10 runs last | A11 |
| 13 | The four specs with Community stopped run nightly on Compose and once on EA's branch; every pull request runs a smoke script | EA |
| 14 | A8 is two pull requests (Community, then Catalog) under one issue, so that neither passes size M | A8 |

## Where the design and the code differ

- The design and the brief name `docker-compose.yml`; the file is `compose.yaml`.
- The design writes event fields in camelCase. On the wire they are the record's property names, PascalCase: the outbox serialises with `JsonSerializer.Serialize(integrationEvent)` and default options (`src/Shared/Messaging/Outbox/Outbox.cs:30`), and the consumer reads the same way (`src/Shared/Messaging/MessagingBuilder.cs:47`). This plan writes `VideoId`.
- The design's `ChannelSnapshot` has `ownerId` and `avatarPath`. Catalog's channel has `CreatorId` and no avatar (`src/Services/Catalog/Channels/Channel.cs:10-20`). The event's `OwnerId` is the channel's `CreatorId`, and `AvatarPath` is null until 8c adds the column.
- The design's `VideoSnapshot.status` lists Draft, Published and Removed. Catalog's enum has Draft and Published (`src/Services/Catalog/Videos/VideoStatus.cs:4-11`). `Status` is a string; Community treats every value but `Published` as not public, so `Removed` needs no change there when 8c adds it.
- The design's "What is not proven yet" names A9 for the viewer key and A7 for the popular sort; in the outline they are A11 and A8.
- The design says the search box filters "as it does today". Today the box is the home page's (`web/src/pages/home/HomePage.tsx:84`), not the shell's. WA1 moves it and keeps the behaviour.
- The quality menu the design lists for WA3 exists (`web/src/pages/video/VideoPlayer.tsx:63`, `:93-96`, `:130`). WA3 adds speed, the wide mode and the countdown.
- The Compose limits of the 22 services that keep running add up to 11,840 MiB (`compose.yaml`; this plan first wrote 11,872 for 23, counting `web-files`, which only builds under `profiles: [kind]`, as A1 found). 12 GiB is 12,288 MiB, so a container at 256 or 384 MiB fits and one at Catalog's 512 MiB, the size the design tried, does not. A1 measures before anyone chooses.

## Global Constraints

`AGENTS.md` binds every step. From the design's Constraints, word for word where a value is named:

- A service reads and writes only its own database; every event goes through the outbox; every consumer is idempotent through the inbox; a stream needs its own decision record; a new gateway route for a costly action names a rate limiter policy; metric tags are small fixed sets.
- Compose and the cluster never run at the same time. Compose stays within about 12 GB. On the cluster the `newstore` namespace has a requests quota of 5,120 MiB with 4,000 MiB used at rest since `media-worker`'s request went from 512 to 256 MiB on 2027-01-02 (ADR 0035); it was 5,280 with 4,256 from Task A2, which put Community's one copy there, until then, and 5,120 with 4,000 before. **A quota, a bound or a threshold changes only with a measurement and the owner's word.**
- The four existing browser specs pass unchanged, and existing `data-testid`s stay (`web/ARCHITECTURE.md`, "The data-testid inventory").
- The web app's first load stays under 500 kB; every new page is a lazy chunk.
- Contracts only grow: a new field is never `required`; an enum member ships before the code that writes it; a new event type on a shared topic lands with its `AddIgnoredType` lines.
- Version pins are releases at least 14 days old. No new npm or NuGet package is assumed.

From `AGENTS.md`, what binds every task here:

- **Branch and pull request.** Branch `phase-8/<slug>` from the latest `main`. Conventional Commits. The body has `Closes #<issue>` and ticks this plan's checkboxes for the task. It merges only when CI is green.
- **Walkthrough.** What the code does, how to run it, why this approach, the main alternative, at least one Mermaid diagram with a few sentences under it, and the interview questions the task names. A statement about a framework or a tool links its documentation or shows the command that proved it; unchecked, it stays out.
- **Size.** No task passes M, about 500 changed lines with tests (migrations, lock files and exported dashboard JSON not counted). One that grows stops and splits, and says so.
- **Service code.** `Program.cs` keeps ADR 0005's shape. Errors are `application/problem+json` with `type` `urn:newstore:problem:<slug>`. Package versions live only in `Directory.Packages.props`. Every project is in `NewStore.slnx`. A `Meter` is named `NewStore.<Something>`; an id never goes on a metric; a duration is a histogram in seconds with declared buckets.
- **Tests.** Real PostgreSQL, Kafka and Redis through Testcontainers with the image tag passed (`postgres:18.6`, as `tests/Shared/NewStore.TestSupport/PostgresServer.cs` does; `redis:8.10.3`, as `tests/Catalog.Tests/RedisCatalogAppFactory.cs:8` does). `NewStore.TestSupport`, never a copied factory. `TestContext.Current.CancellationToken` on every call that takes a token. **A new background loop comes with a test that runs two hosts on one database** (`TwoHosts.StartSecondHost`, `tests/Shared/NewStore.TestSupport/TwoHosts.cs:17`).
- **Service endpoints merge dark.** Only A11 edits `src/Gateway/Proxy/ProxyExtensions.cs`. Until it merges, a new endpoint is reachable on the service's own port only.
- **The Mac.** No browser. No `sudo`, no install. Other projects' containers (`sql-labs`, `azure-local`) are never touched. **The owner's Compose stack is theirs:** an implementer never starts, stops or restarts it and never runs `docker compose down -v`, which wipes their data. A step that needs a fresh stack is done by the main session with the owner; a task's own proof comes from its tests and from CI.
- **Stopping for the owner.** An implementer cannot reach the owner. Wherever a step says **stop**: write the measurement and the options into the report, reply NEEDS_CONTEXT, and touch nothing further until a later dispatch says the owner agreed.
- **CI runs.** An implementer does not push. Where a step needs a CI run of the task's own branch, the implementer commits, **stops** with NEEDS_CONTEXT naming the run it needs, and the main session pushes the branch and hands the run's numbers back in the next dispatch.
- **README and `docs/`.** A task that changes what the README or a document under `docs/` describes updates it in the same pull request.

## Review Focus

What the design implies and its own tests would not catch, most likely first. Each has its test in the task that owns the code.

1. **A snapshot is missing or out of order.** A video's snapshot and its channel's have different keys, so either can arrive first; a like can arrive before both. Expected: the video is kept without its channel, and a like for a video Community has not heard of is a 404 `video-not-public`, never a 500. Tests: `A_video_snapshot_before_its_channel_is_kept` (A4), `A_like_for_an_unknown_video_is_404` (A5).
2. **The view flush dies between PostgreSQL's commit and Redis's delete.** Expected: the counts are added once. Test: `A_flush_that_crashes_after_the_commit_does_not_count_twice` (A7).
3. **One user, two tabs: like and dislike at the same moment.** Expected: one row, and counters that match it. Test: `Two_requests_of_one_user_at_once_leave_one_reaction_and_matching_counters` (A5).
4. **The suggestions list covers the first card.** `tests/e2e/checkout.spec.ts:30-31` and `helpers.ts:39-40` type into `search` and click a card at once. A list that stays open on top of the card makes that click wait until its timeout; and the larger risk to the same locator is two cards with one title on the page (a shelf and the grid), which it refuses. Test: `Suggestions_close_when_the_grid_shows_the_typed_text` (WA1), and the four specs in WA1's and WA2's CI runs.
5. **Stats for a video Catalog does not hold, and a video with no stats yet.** Expected: the row is stored and nothing fails; a card without stats shows zeros. Tests: `Stats_for_an_unknown_video_are_stored`, `A_video_without_stats_shows_zeros` (A8).

## Running tasks at once

| Lane | Tasks, in order | May start when |
|---|---|---|
| M (Community) | A1, A4, A5, A6, A7, A8 part 1 | A1: #233 has merged. A4: A1 and A3 have merged. |
| K (cluster) | A2 | A1, #259 and #233 have merged. It owns the Mac's cluster. |
| C (Catalog) | A3, A9, A8 part 2, A10 | A3: #233 has merged. A8 part 2: part 1 and A9. A10 runs last in the stage, after EA. |
| G (gateway) | A11 | A2 and A5 to A9 have merged. |
| W (web) | WA1, then WA2, WA3 and WA4 in any order | S1 (`ui/creator-wiring`, the creator endpoints in the web app) has merged. Built against the mock API, so it does not wait for the backend. |
| E (tests) | EA | A11 and WA2 to WA4 have merged. |

Two tasks at a time. No task starts or stops the owner's Compose stack, and only A2 uses the Mac's cluster; every task checks Compose with `docker compose config --quiet`, Testcontainers and CI. `web/src/api/*`, `web/mock/*` and `web/src/app/*` belong to WA1.

## File structure

New folders: `src/Services/Community/` with `Videos/`, `Reactions/`, `Subscriptions/`, `Views/` and `Stats/` (A1, A4 to A8); `src/Shared/Contracts/Catalog/` (A3) and `Contracts/Community/` (A8); `src/Services/Catalog/Snapshots/` (A3) and `Stats/` (A8); `tests/Community.Tests/`, one test class per feature folder; `deploy/helm/services/community/` (A2); `web/src/pages/feed/` (WA1, WA4). Each task lists its files.

Names of classes, files and indexes inside these folders, the SQL of the keyset queries, the JSON beyond the fields a task names, the layout within the mock-ups of `store.html` and the site's texts are left to the implementer, as the design says.

---

### Task A1: Community, the service's skeleton

Issue #274. Branch `phase-8/community-skeleton`. Lane M. Size M. It never touches the owner's Compose stack.

**Files:**
- Create: `src/Services/Community/` (`NewStore.Community.csproj`, `Program.cs`, `CommunityDbContext.cs`, `Problems.cs`, `Redis/RedisExtensions.cs`, `appsettings.json`, `appsettings.Development.json`, `Properties/launchSettings.json`, `Dockerfile`, `Migrations/`); `tests/Community.Tests/` (`NewStore.Community.Tests.csproj`, `AssemblyFixtures.cs`, `CommunityAppFactory.cs`, `HealthEndpointTests.cs`, `DatabaseCommandTests.cs`, `AuthSettingsTests.cs`, `RedisDownTests.cs`); `docs/adr/0039-community-is-one-service.md`
- Modify: `NewStore.slnx`; `compose.yaml` (services `community-migrate` and `community`); `deploy/compose/postgres/init.sql`; `deploy/helm/platform/files/newstore-realm.json` (the mapper `audience-community` on the client `gateway`, after `audience-delivery` at lines 70-81); `AGENTS.md` (the port table and Community's local credentials); `.github/workflows/ci.yml` (`compose-smoke` prints `docker stats --no-stream` once the stack is up)

**Interfaces:**
- **The template is Catalog:** one role and one workload with PostgreSQL, Redis and Kafka (`src/Services/Catalog/Program.cs:16-56`, its `Dockerfile`, `compose.yaml` `catalog-migrate` and `catalog`). Leave out its seeder, its client policy and its cache. Like Delivery, Community calls no service, so it has no Keycloak client and no `Auth__ClientId` (`src/Services/Delivery/Program.cs:43-44`).
- **Produces, for every later task:** project `NewStore.Community`, namespace `NewStore.Community`, context `CommunityDbContext` with `AddOutbox()` and `AddInbox()`, connection string `Community`, database and role `community`/`community`, `Auth:Audience` `community`, `OTEL_SERVICE_NAME` `community`, image `newstore/community:local`, ports **8108** in Compose and **5108** with `dotnet run`, `Meter` and `ActivitySource` `NewStore.Community`.
- **Redis:** `ConnectionStrings:Redis`, one `IConnectionMultiplexer` registered as the gateway's is (`src/Gateway/Redis/RedisExtensions.cs:16-35`: `AbortOnConnectFail = false`, one-second timeouts, a readiness check that reports Degraded). Community stays ready when Redis is down.
- **`Program.cs`:** `AddServiceDefaults`, `AddNewStoreAuth()` (no client policy), `AddPostgresDatabase<CommunityDbContext>("Community")`, `AddMessaging<CommunityDbContext>(m => { })` with no topic yet, the Redis registration, `RunDatabaseCommandsAsync`, `MapDefaultEndpoints`. No endpoint of its own and no gateway change.
- **Compose:** `community` has `init: true`, `depends_on` postgres, `community-migrate`, kafka, redis and keycloak, Catalog's health check, and **a memory limit the owner chooses in step 5**; until then the file holds `256m`, which fits under 12 GiB (11,840 + 256 = 12,096).

- [x] **Step 1: The first test is the measurement's baseline (design, "not proven" row 7)**

Before any code, with the owner's stack as it runs: `docker stats --no-stream` for the project `newstore`, and the sum of the memory limits of the services that keep running in `compose.yaml` (expected: 11,840 MiB; see "Where the design and the code differ"). Keep both for step 5. If the owner's stack is not running, write that down and go on; do not start it.

- [x] **Step 2: Failing tests for the skeleton**

`CommunityAppFactory` derives from `NewStoreAppFactory<Program>` with `PostgresServer`, `KafkaServer` and a Redis container, as `tests/Catalog.Tests/RedisCatalogAppFactory.cs` does.
- `Health_live_and_ready_answer_200` and `Ready_is_unhealthy_without_the_database` (as Catalog's `HealthEndpointTests` and `HealthWithoutDatabaseTests`).
- `Migrate_creates_the_outbox_and_the_inbox`: after `migrate`, the tables `outbox_messages` and `inbox_messages` exist and the command exits 0.
- `A_token_for_another_audience_is_refused`: a route added by the test with `Policies.SignedIn` answers 401 for `TestTokens.User(id, "catalog")` and 200 for `TestTokens.User(id, "community")`.
- `Redis_down_leaves_the_service_ready`: with `ConnectionStrings:Redis` at a closed port, `/health/ready` is 200 and names `redis` Degraded.
- `OpenApi_document_is_served`: `/openapi/v1.json` is 200.

Run `dotnet test --project tests/Community.Tests`. Expected: the project does not compile, then the tests fail.

- [x] **Step 3: The service, the migration, the solution**

`ASPNETCORE_ENVIRONMENT=Development dotnet ef migrations add Initial --project src/Services/Community`. Expected: `dotnet build NewStore.slnx` and `dotnet test --project tests/Community.Tests` pass; CI's solution check (`.github/workflows/ci.yml:22`) finds both projects. Commit: `feat(community): the service's skeleton with its database, outbox and inbox`.

- [x] **Step 4: Compose, the role, the audience**

Add the two Compose services, the three `init.sql` lines for `community`, and the audience mapper. The Dockerfile copies the same four `.csproj` files as Catalog's with Community's in place of Catalog's (`src/Services/Catalog/Dockerfile:3-8`). Expected: `docker compose config --quiet` exits 0, and `docker compose build community` succeeds. Commit: `feat(community): a container in Compose, a database role and the token audience`.

- [x] **Step 5: Measure, propose, stop for the owner**

The numbers with Community come from CI: `compose-smoke` on this branch starts the whole stack, and its new `docker stats --no-stream` line gives every container's usage. Commit, then **stop** with NEEDS_CONTEXT: "A1 needs `compose-smoke`'s run of this branch". When the next dispatch brings that run's output, write into the report and the pull request:
1. a table: container, limit, and two columns that stay apart: usage on the Mac before this change (step 1), and usage in CI with Community. They are two machines: never subtract one from the other, and say so under the table;
2. Community's own usage in CI at rest;
3. the options, each with its new sum against 12,288 MiB: (a) Community at 256 MiB, sum 12,096; (b) Community at 384 MiB, sum 12,224; (c) Community at 512 MiB with a named container lowered by at least 128 MiB, naming the one whose measured usage leaves the most room; (d) a new sum above 12 GiB;
4. what the main session must do with the owner before the merge, because this change adds a database role and a realm mapper: `docker compose down -v` once (it wipes local data), `docker compose up -d --wait`, and `docker stats --no-stream` after five minutes. The implementer runs none of these.

**Stop** again: reply NEEDS_CONTEXT with the table and the options. No limit of another container and no rule in `AGENTS.md` or the README changes before a later dispatch brings the owner's choice. Then set the chosen numbers and, if the rule's sentence changes, the README's Constraints and `AGENTS.md`'s "Local stack" in the same pull request.

- [x] **Step 6: ADR 0039, AGENTS.md, pull request**

1. **ADR 0039, "Community is one service":** the three options of the design's "Where the new data lives" with their numbers; what Community may be asked (social reads and writes from the browser) and what it may never be (anything on the reserve, pay or confirm path; a call from another service); that it calls no service; and the accepted gap that copies sold more than 7 days before its first start are unknown to it (the design's call 10).
2. **`AGENTS.md`:** rows 8108 and 5108 in the port table; one line for Community's local credentials (`community/community`, no Keycloak client).
3. **Walkthrough:** a flowchart of the services with Community and the two topics that will join them, marking what this pull request adds (a container that does nothing yet). Interview questions: "When do you split a new feature into its own service, and what does it cost?"; "Your new service is down. What still works, and how do you know?"

---

### Task A2: Community on the cluster

Issue #275. Branch `phase-8/community-chart`. Lane K. Size M. **Owns the Mac's cluster.** Starts after A1, #259 (autoscaling) and #233 (Phase 5 done) have merged; read the files below on `main` at that time. This plan read them on `origin/phase-5/autoscaling`.

**Files:**
- Create: `deploy/helm/services/community/` (`Chart.yaml`, `values.yaml`, `templates/all.yaml`: Catalog's three files with Community's values), `deploy/helm/tests/community.assert.jq`
- Modify: `deploy/kind/services.txt` (a line `community newstore deploy/helm/services/community`, after `catalog`), `deploy/helm/platform/values.yaml` (`postgres.roles`, and only after the owner's word `quotas` and `maxConnections`), `deploy/kind/paths.txt`, `deploy/helm/services/gateway/values.yaml` (`Services__Community: http://community:8080`), `deploy/helm/tests/gateway.assert.jq`, `.github/workflows/ci.yml` (`kind-smoke`: "Community runs on the cluster"), `docs/architecture.md` ("On Kubernetes": Community in the diagram's `Svc` line, and the sentence under the diagram that says Community is not on the cluster yet)

**Interfaces:**
- **Consumes (A1):** image `community`, port 8080, `ConnectionStrings__Community` from the Secret `community-db` (key `connection-string`), `ConnectionStrings__Redis` from `redis-connection`, `Messaging__BootstrapServers`, `Auth__Issuer`, `Auth__MetadataAddress`, migration args `[migrate]`.
- **Produces:** the Service `community.newstore:8080`; `callers: { workloads: [gateway], envoy: false, k6: false, anyone: false }`; `clients: { postgres: true, kafka: true, redis: true }`; `autoscaling: { mode: none }` with a fixed replica count (no autoscaler in 8a: an HPA's extra copies would need connections nobody has measured).
- **`paths.txt` lines:** `newstore/gateway community.newstore:8080 allow`, `newstore/catalog community.newstore:8080 deny`, and Community's own lines to Keycloak, Postgres, Kafka and Redis next to the other services' in each of those sections.
- **The gateway's address only.** `Services__Community` is a setting the gateway ignores until A11 adds the cluster entry in code (`src/Gateway/Proxy/ProxyExtensions.cs:61-68`); it must be there first, because a cluster entry without an address stops the gateway (`:120-127`).
- **The numbers this plan read** (`origin/phase-5/autoscaling`): `quotas.list.newstore` requests 5,120 MiB and limits 7,616 MiB; `postgres.maxConnections` 250 with 246 budgeted (`deploy/helm/tests/check-budget.sh`, the connection rule: pool size plus 2 per pod, at the most pods plus one surge pod); Catalog's pod 256 MiB with pool 5; `kind-smoke`'s limit 60 minutes.

- [x] **Step 1: The first test is the budget, and it must fail (design, "not proven" row 2)**

Add the chart with `replicas: 2`, `resources: { requests: { cpu: 100m, memory: 256Mi }, limits: { memory: 256Mi } }` and a `postgres.roles` row `{ name: community, workloads: [{ name: community, poolSize: 5 }] }`. Run `deploy/helm/tests/check-budget.sh`. Expected: it fails, and its output is the measurement: which of its rules refuse (the quota at rest plus its headroom; the connection sum against 250) and by how much. Copy the output into the pull request. Do not change a quota, a ceiling or `maxConnections` to make it pass.

- [x] **Step 2: Chart assertions**

`community.assert.jq`, one line per fact, as `catalog.assert.jq` has them: the Deployment's probes, `preStop` sleep and rollout strategy from the library; the NetworkPolicy admits the gateway's pods and nobody else; the pod carries the three client labels; the migration hook Job runs `migrate`; no `HorizontalPodAutoscaler` and no `ScaledObject`; requests equal limits. In `gateway.assert.jq`: the ConfigMap has `Services__Community`. Run `deploy/helm/tests/check-charts.sh`. Expected: lint, kubeconform and every assertion pass. Commit: `feat(deploy): Community's chart, its database role and its network paths`.

- [x] **Step 3: Measure on the cluster**

The cluster needs the owner's Compose stack stopped. If the project `newstore` is running, **stop** with NEEDS_CONTEXT and go on only when a later dispatch says the owner has stopped it. Then `deploy/kind/up.sh --values load` from this branch with the quota **as it is**. Record: whether both Community pods are admitted and scheduled (`kubectl -n newstore get pods,events`); `kubectl top pods -n newstore` at rest; each worker's allocated memory (`kubectl describe node`) against the fence's 5,120 MiB; the connections in use per role (`pg_stat_activity`); the time `up.sh` printed for its services step, before and after. Then `deploy/kind/check-policies.sh --values load` (expected: the new `allow` and `deny` lines hold) and `deploy/kind/check-cluster.sh`.

- [x] **Step 4: Propose, stop for the owner**

Write into the pull request the measurements and these options, each with its arithmetic from `check-budget.sh`:
1. **Two replicas:** the new requests quota and limits quota for `newstore`, the pool size, and either a new `maxConnections` or the named pools that shrink to stay inside 250.
2. **One replica with a small pool on kind, two on AWS** (the design's fallback), as `replicas: 1` in `values.yaml` with a comment and the count as a value for Phase 6; what that costs (no second copy of Community in the rollout and two-host proofs on kind).
3. Whether the fence is touched. This plan expects not: the fence caps nodes, and `.claude/rules/cluster.md` says never to raise a node's share.

**Stop:** reply NEEDS_CONTEXT with the measurements and the options, and change no quota, pool or count before a later dispatch brings the owner's choice. Then set the chosen numbers in `values.yaml` and `platform/values.yaml`, and the budget table wherever the Phase 5 plan's Global Constraints are quoted (`.claude/rules/cluster.md`, "The memory rule", and the Constraints in `docs/requirements.md`) in the same pull request. Expected afterwards: `check-budget.sh` and `check-charts.sh` pass.

- [x] **Step 5: CI**

Add to `kind-smoke`, after "Catalog runs on the cluster", a step that waits for Community's Deployment to be Available with the chosen copies and reads `/health/ready` through `kubectl port-forward`. Commit, then **stop** with NEEDS_CONTEXT: "A2 needs the `charts` and `kind-smoke` runs of this branch". Expected, from the next dispatch: both green. Write `kind-smoke`'s duration on `main` and on this branch into the pull request; if it no longer fits its 60 minutes, **stop** and reply NEEDS_CONTEXT with the two durations: the limit is the owner's.

- [x] **Step 6: Docs, pull request**

Walkthrough: a flowchart of the namespace `newstore` with the new pods and each allowed path into and out of them; the budget arithmetic as a table. Interview questions: "A new service needs memory and connections your cluster does not have. What are your options, in order?"; "What does a ResourceQuota protect you from that a limit does not?"

---

### Task A3: Catalog publishes snapshots of videos and channels

Issue #276. Branch `phase-8/catalog-snapshots`. Lane C. Size M.

**Files:**
- Create: `src/Shared/Contracts/Catalog/CatalogEvents.cs`, `VideoSnapshot.cs`, `ChannelSnapshot.cs`; `src/Services/Catalog/Snapshots/CatalogSnapshots.cs`, `SnapshotPass.cs`; `src/Services/Catalog/Videos/VideoVisibility.cs`; a migration `Snapshots`; `tests/Catalog.Tests/SnapshotTests.cs`, `SnapshotPassTests.cs`; `docs/adr/0042-catalog-publishes-snapshots.md`
- Modify: `src/Services/Catalog/Videos/Video.cs`, `Channels/Channel.cs`, `CatalogDbContext.cs`, `CatalogOptions.cs`, `Program.cs:32-36`; the five places that write a video or a channel: `Videos/VideoEndpoints.cs:97-107` (create) and `:136-149` (edit), `Videos/VideoPublishedHandler.cs:25-35`, `Channels/ChannelEndpoints.cs:87` (create) and `:115` (edit)

**Interfaces:**
- **Catalog publishes nothing today** (`Program.cs:32-36` declares two topics it consumes); its model already has the outbox (`CatalogDbContext.cs:23-24`).
- **Produces, in `NewStore.Contracts.Catalog`** (records as `EditionSnapshot` is written, `src/Shared/Contracts/Inventory/EditionSnapshot.cs`; enums travel as strings):

  ```csharp
  public static class CatalogEvents { public const string Topic = "catalog.snapshots"; public const int Partitions = 3; }
  // VideoSnapshot, key VideoId: EventId, OccurredAt, VideoId, ChannelId, CreatorId (Guid), Title, ThumbnailPath (string?),
  //   DurationSeconds (int), Status ("Draft", "Published"; "Removed" from 8c), Visibility ("Public", "Unlisted", "Private"),
  //   CommentsEnabled (bool), PublishedAt (DateTimeOffset?), Version (long). Every property is required but the two nullable ones.
  // ChannelSnapshot, key ChannelId: EventId, OccurredAt, ChannelId, OwnerId (Guid), Slug, Name, AvatarPath (string?), Version (long)
  ```

  `CreatorId` and `OwnerId` are the channel's `CreatorId`. `AvatarPath` is null in 8a. `Version` starts at 1 and grows by one with every change of the row.
- **New columns:** `videos.visibility` (text, default `Public`), `videos.comments_enabled` (boolean, default true), and on both `videos` and `channels`: `version` (bigint, default 1) and `snapshot_version` (bigint, default 0, the version last published). Nothing writes `visibility` or `comments_enabled` yet.
- **`CatalogSnapshots.EnqueueVideoAsync(CatalogDbContext db, IOutbox outbox, Guid videoId, DateTimeOffset now, CancellationToken ct)`** and **`EnqueueChannelAsync(…, Guid channelId, …)`**: called after the write, inside the write's transaction. Each reads the row, enqueues its snapshot with the row's `version` and sets `snapshot_version = version`. A write that changes a row adds 1 to `version` in the same statement.
- **`SnapshotPass`:** every `Catalog:SnapshotPassInterval` (default 10 s) it publishes, in batches of 100, each row whose `snapshot_version` is below its `version`, through the same two methods. It is what sends the rows that existed before this migration and the rows the seed adds (`Seed/CatalogSeeder.cs:61` runs in the migrate job, where no host runs). One pass at a time across copies, by `pg_try_advisory_xact_lock` as Inventory's pass takes it (`src/Services/Inventory/Editions/Snapshots/EditionSnapshots.cs:14`, `:30-36`). It is also the replay: Kafka keeps a message 7 days (`src/Shared/Messaging/MessagingOptions.cs:53-59`), so a consumer that first starts later has missed it, and setting `snapshot_version` to 0 sends the row again with its current version.

- [x] **Step 1: Failing tests for a write**

`SnapshotTests` (real PostgreSQL and Kafka; read the outbox table, then the topic):
- `Creating_a_video_enqueues_a_draft_snapshot`: one `VideoSnapshot` with `Status` "Draft", `Visibility` "Public", `CommentsEnabled` true, `Version` 1, and the creator's id.
- `Editing_a_title_enqueues_the_next_version`: `Version` 2 with the new title.
- `Publishing_a_video_enqueues_a_published_snapshot`: after `VideoPublished`, `Status` "Published", `PublishedAt` set, `ThumbnailPath` and `DurationSeconds` from the event.
- `A_second_VideoPublished_enqueues_nothing` (the handler changes nothing then, `VideoPublishedHandler.cs:37-48`).
- `Opening_and_renaming_a_channel_enqueue_channel_snapshots`: versions 1 and 2, `OwnerId` the creator.
- `An_edit_that_fails_its_owner_check_enqueues_nothing`.
- `A_snapshot_and_its_change_commit_together`: with the outbox insert made to fail, the title is unchanged.
- `Two_edits_at_once_get_versions_in_order`: 20 parallel edits of one video leave versions 2 to 21, each once.

Run `dotnet test --project tests/Catalog.Tests --filter-class "*SnapshotTests"`. Expected: they fail to compile.

- [x] **Step 2: Contracts, columns, the five write sites**

Declare the topic with `AddTopic(CatalogEvents.Topic, CatalogEvents.Partitions)`. The two edits use `ExecuteUpdateAsync` outside a transaction today; wrap each in one. Expected: step 1 passes, and `dotnet test --project tests/Catalog.Tests` passes. Commit: `feat(catalog): a snapshot of a video and of a channel with every change`.

- [x] **Step 3: The pass, with two hosts**

`SnapshotPassTests`:
- `Existing_rows_are_published_once`: 50 videos and 5 channels inserted with `snapshot_version` 0; after the pass each has exactly one snapshot, `Version` 1.
- `Two_hosts_publish_each_existing_row_once`: the same with `TwoHosts.StartSecondHost`; 10 runs in a row.
- `A_row_that_is_up_to_date_is_left_alone`: a second pass enqueues nothing.
- `Resetting_snapshot_version_sends_the_row_again_with_the_same_version`.
- `The_seeded_catalog_is_published`: after `migrate seed`, every seeded video (48) and channel has a snapshot.

Expected: all pass. Commit: `feat(catalog): a pass that publishes the rows whose snapshot is behind`.

- [x] **Step 4: ADR 0042, pull request**

**ADR 0042, "Catalog publishes snapshots; lists are ids from Community and cards from Catalog":** a snapshot against an event per kind of change (`VideoRemoved`, which the earlier creator-admin design planned and this replaces); against Community asking Catalog on each write; why a version and not a timestamp; why the pass exists next to the write path, and the replay with its SQL. Walkthrough: a sequence diagram of an edit (the UPDATE, the outbox row, the relay, the topic) and of the pass. Hands-on change for the owner: remove `version + 1` from one write and see which test fails. Interview questions: "Event-carried state transfer against asking the owner on every request: what do you pay for each?"; "How does a consumer cope with snapshots that arrive out of order?"; "You add an event to a system with a year of rows. How do the old rows reach the new consumer?"

---

### Task A4: Community keeps videos and channels

Issue #277. Branch `phase-8/community-videos`. Lane M. Size S.

**Files:**
- Create: `src/Services/Community/Videos/` (the two entities, `VideoSnapshotHandler.cs`, `ChannelSnapshotHandler.cs`), a migration `VideosAndChannels`, `tests/Community.Tests/SnapshotHandlerTests.cs`
- Modify: `src/Services/Community/CommunityDbContext.cs`, `Program.cs`

**Interfaces:**
- **Consumes (A3), from `NewStore.Contracts.Catalog`:** `CatalogEvents.Topic` ("catalog.snapshots"), `CatalogEvents.Partitions` (3); `VideoSnapshot` with `VideoId`, `ChannelId`, `CreatorId`, `Title`, `ThumbnailPath?`, `DurationSeconds`, `Status`, `Visibility`, `CommentsEnabled`, `PublishedAt?`, `Version`; `ChannelSnapshot` with `ChannelId`, `OwnerId`, `Slug`, `Name`, `AvatarPath?`, `Version`.
- **Produces, tables (the design's section 3):** `videos` (`video_id` key; `channel_id`, `creator_id`, `title`, `thumbnail_path`, `duration_seconds`, `status`, `visibility`, `comments_enabled`, `published_at`, `version`) and `channels` (`channel_id` key; `owner_id`, `slug`, `name`, `avatar_path`, `version`). No foreign key between them. An index for the feed on `videos (channel_id, published_at, video_id)`.
- **Produces, the one rule every later task uses:** a video is public when `status = 'Published'` and `visibility = 'Public'`. Write it once, as a query filter or a method, and name it in the pull request.
- **Registration:** `AddTopic(CatalogEvents.Topic, CatalogEvents.Partitions)`, `AddHandler<VideoSnapshot, VideoSnapshotHandler>(CatalogEvents.Topic)`, `AddHandler<ChannelSnapshot, ChannelSnapshotHandler>(CatalogEvents.Topic)`. Both types of the topic are handled, so no `AddIgnoredType`.
- Each handler is one upsert guarded by the version, as `src/Services/Catalog/Editions/EditionSnapshotHandler.cs:24-40` is.

- [x] **Step 1: Failing tests**

`SnapshotHandlerTests` (events produced to real Kafka):
- `A_video_snapshot_creates_the_row` and `A_newer_snapshot_replaces_it`.
- `An_older_snapshot_changes_nothing`: version 3, then version 2; the row holds version 3's title.
- `The_same_snapshot_twice_changes_nothing`: the same `EventId` twice, and the same content under a new `EventId`.
- `A_video_snapshot_before_its_channel_is_kept` (Review Focus 1): the video row exists while `channels` is empty; the channel's snapshot then creates its row.
- `A_status_this_build_does_not_know_is_stored_and_is_not_public`: `Status` "Removed" is stored as it came, and the public rule answers false.
- `A_draft_and_a_private_video_are_not_public`.

Run `dotnet test --project tests/Community.Tests --filter-class "*SnapshotHandlerTests"`. Expected: fail.

- [x] **Step 2: Implement, run, pull request**

Expected: `dotnet test --project tests/Community.Tests` passes. Commit: `feat(community): a copy of Catalog's videos and channels from their snapshots`. Walkthrough: a sequence diagram from Catalog's outbox to Community's upsert, with the version check marked; why there is no foreign key. Interview questions: "What makes this consumer idempotent twice over, and why is the inbox alone not enough?"; "A read model is behind its source. Where in this design does that show?"

---

### Task A5: Reactions

Issue #278. Branch `phase-8/reactions`. Lane M. Size M. Deeper walkthrough: this is the phase's "a counter under a burst".

**Files:**
- Create: `src/Services/Community/Reactions/` (the entity, the endpoints, the metrics), `src/Services/Community/Stats/` (`VideoStatsRow`, `VideoDailyStats`), a migration `Reactions`, `tests/Community.Tests/ReactionBurstTests.cs`, `ReactionTests.cs`, `VideoMeTests.cs`
- Modify: `CommunityDbContext.cs`, `Program.cs`, `Problems.cs`

**Interfaces:**
- **Consumes (A4):** the tables `videos` and `channels`, and the public rule (`status = 'Published'` and `visibility = 'Public'`).
- **Produces, endpoints** (the service's paths; the browser's get `/api` in A11). All need `Policies.SignedIn`; the user is the token's `sub`.

  | Call | Body | Answer |
  |---|---|---|
  | `PUT /videos/{id}/reaction` | `{"value":"like"}` or `{"value":"dislike"}` | 204. 400 validation for another value. 404 `video-not-public` when Community has no public video of that id. |
  | `DELETE /videos/{id}/reaction` | none | 204, also when there was none. 404 `video-not-public`. |
  | `GET /videos/{id}/me` | none | 200 `{"reaction":…}` with `"like"`, `"dislike"` or null. 404 `video-not-public`. A6 adds `subscribed`; 8b and 8c add more fields. |

- **Produces, tables:** `reactions` (key `(user_id, video_id)`; `value` 1 for a like and -1 for a dislike; `updated_at`). `video_stats` (key `video_id`; `views`, `likes`, `dislikes`, `comments`, `rating_count`, `rating_sum`, all default 0; `changed_at` nullable, null meaning "nothing to publish"; `published_version` default 0). `video_daily_stats` (key `(video_id, day)`, `day` a UTC date; `views`, `likes`, `dislikes`, `comments`, `copies_sold`, default 0).
- **The counter rule (the design, section 3):** a counter changes in the same transaction as the row it counts, by the difference the write made, never by `count(*)`. A like that replaces a dislike is `likes + 1`, `dislikes - 1`. The day's row gets the same difference. Every write that changes a counter sets `video_stats.changed_at`. Lock `video_stats` before `video_daily_stats`, always, so two transactions cannot wait on each other.
- **Metric:** counter `community.reactions`, tags `value` (like, dislike, none) and `outcome` (changed, unchanged, refused).
- The dislike count is in `video_stats` only; it never leaves Community in 8a.

- [x] **Step 1: The first test is the burst (design, "not proven" row 1)**

`ReactionBurstTests.A_thousand_users_like_one_video_at_once`: one public video; 1,000 users, each with its own token, send `PUT /videos/{id}/reaction` with `like` through the test server, all started together (`Task.WhenAll`). Assert: every answer is 204; `video_stats.likes` is exactly 1,000; `reactions` has 1,000 rows; today's `video_daily_stats.likes` is 1,000; no log line at Error (`LogCapture`). Then the same 1,000 send it again: `likes` is still 1,000. Record the wall time and the slowest answer in the pull request.

Run it against an empty implementation: expected FAIL. If, once implemented, it fails with timeouts on the Mac, **stop**: the design's fallback is to count likes as views are counted (a buffer and a pass, with the row in `reactions` still written in a transaction), and that changes ADR 0041, so it goes to the owner.

- [x] **Step 2: Failing tests for the rules**

`ReactionTests`:
- `A_like_counts_once`, `The_same_like_twice_changes_nothing`, `Taking_a_like_back_lowers_the_count`, `Taking_back_nothing_changes_nothing`.
- `A_like_that_becomes_a_dislike_moves_one_count_down_and_the_other_up`.
- `Two_requests_of_one_user_at_once_leave_one_reaction_and_matching_counters` (Review Focus 3): 50 rounds of a `like` and a `dislike` sent together; after each, `likes + dislikes` is 1 and equals the row.
- `A_counter_never_goes_below_zero`.
- `A_like_for_an_unknown_video_is_404` (Review Focus 1), `A_like_for_a_draft_or_a_private_video_is_404`; each with `type` `urn:newstore:problem:video-not-public`.
- `A_reaction_needs_a_signed_in_user`: 401 without a token.
- `An_unknown_value_is_a_validation_problem`.
- `A_change_marks_the_stats_for_publishing`: `changed_at` is set by a change and left alone by a repeat.

`VideoMeTests`: `My_reaction_is_null_then_like_then_null`; `Another_users_reaction_is_not_mine`.

- [x] **Step 3: Implement, run**

Expected: `dotnet test --project tests/Community.Tests` passes; the burst test passes 5 times in a row. Commit: `feat(community): like and dislike, counted once in the transaction that writes them`.

- [x] **Step 4: Pull request**

Walkthrough, step by step: the transaction of one like, with its SQL; what PostgreSQL does when 1,000 transactions want one row (link the documentation you rely on); the burst's numbers. A sequence diagram of two users liking at the same moment. Hands-on change for the owner: replace the difference with `count(*)` and run the burst. Interview questions: "How do you keep a counter right under concurrent writes, and what does it cost?"; "Why is this `PUT` and not `POST`, and what makes it safe to repeat?"; "When would you stop counting in the database?"

---

### Task A6: Subscriptions and the feed

Issue #279. Branch `phase-8/subscriptions`. Lane M. Size M.

**Files:**
- Create: `src/Services/Community/Subscriptions/` (the entity, the endpoints, the feed query, the cursor), a migration `Subscriptions`, `tests/Community.Tests/SubscriptionTests.cs`, `FeedTests.cs`
- Modify: `CommunityDbContext.cs`, `Program.cs`, `Problems.cs`, `Reactions/` (`GET /videos/{id}/me` gains `subscribed`)

**Interfaces:**
- **Consumes (A4, A5):** `videos`, `channels`, the public rule; `GET /videos/{id}/me`.
- **Produces, endpoints**, all `Policies.SignedIn`:

  | Call | Answer |
  |---|---|
  | `PUT /channels/{id}/subscription` | 204, also when already subscribed. 404 `not-found` for a channel Community does not hold. 409 `own-channel` when the caller owns it. 409 `subscription-limit` at 1,000 subscriptions. |
  | `DELETE /channels/{id}/subscription` | 204, also when not subscribed. |
  | `GET /me/subscriptions` | 200 `{"items":[{"channelId","slug","name","avatarPath"}]}`: every channel the caller follows, by name. |
  | `GET /me/feed?cursor=&limit=` | 200 `{"items":["<videoId>",…],"nextCursor":…}` (a string or null): the public videos of the caller's channels, newest first. `limit` 1 to 50, default 20. 400 validation for a cursor this service did not make. |
  | `GET /videos/{id}/me` | now `{"reaction":…,"subscribed":…}`, a boolean: whether the caller follows the video's channel. |

- **Produces, tables:** `subscriptions` (key `(user_id, channel_id)`; `created_at`; an index on `channel_id`), `channel_stats` (key `channel_id`; `subscribers` default 0; `changed_at` nullable; `published_version` default 0), `channel_daily_stats` (key `(channel_id, day)`; `subscribers_gained`, `subscribers_lost`).
- The feed returns ids only: Catalog turns ids into cards and leaves out what is not public (A9's `ids`). The order is `published_at` descending, then `video_id` descending; the cursor holds both and is opaque to the client. Its encoding and the SQL are the implementer's.
- The subscriber counter follows A5's counter rule and sets `channel_stats.changed_at`.

- [x] **Step 1: Failing tests**

`SubscriptionTests`: `Subscribing_counts_once`; `Subscribing_twice_changes_nothing`; `Unsubscribing_lowers_the_count_and_the_days_lost`; `Unsubscribing_without_a_subscription_changes_nothing`; `A_creator_cannot_subscribe_to_their_own_channel` (409 `own-channel`); `An_unknown_channel_is_404`; `Two_hundred_users_subscribe_at_once` (`subscribers` is 200); `The_thousand_and_first_subscription_is_refused` (409 `subscription-limit`); `My_subscriptions_are_sorted_by_name`; `The_video_page_says_whether_I_follow_its_channel`.

`FeedTests`:
- `The_feed_is_my_channels_public_videos_newest_first`.
- `A_draft_a_private_and_a_removed_video_are_not_in_the_feed`.
- `Pages_do_not_repeat_or_skip`: 45 videos; pages of 20, 20 and 5; every id once.
- `A_video_published_between_two_pages_does_not_shift_the_next_page`.
- `Two_videos_published_in_the_same_instant_are_both_listed_once`: equal `published_at`, page size 1.
- `A_cursor_that_is_not_ours_is_a_validation_problem`; `An_empty_feed_has_no_cursor`.
- `The_feed_query_uses_the_index`: with 100 channels and 50,000 videos, `EXPLAIN` of one page has no sequential scan of `videos`.

- [x] **Step 2: Implement, run, pull request**

Expected: `dotnet test --project tests/Community.Tests` passes. Commit: `feat(community): subscriptions, their counter and the feed by keyset`. Walkthrough: a flowchart of the feed query (my channels, their public videos, the cursor's cut), with the `EXPLAIN` output; why keyset and not `OFFSET`, with the test that shows the difference. Interview questions: "Why does `OFFSET` pagination repeat and skip rows, and what does a keyset cursor need to avoid it?"; "The feed returns ids, not cards. Who decides what a viewer may see, and why there?"

---

### Task A7: Views

Issue #280. Branch `phase-8/views`. Lane M. Size M.

**Files:**
- Create: `src/Services/Community/Views/` (the endpoint, the Redis memory and buffer, the flush with its loop, heartbeat and options, the metrics), a migration `ViewFlushes`, `tests/Community.Tests/ViewTests.cs`, `ViewFlushTests.cs`, `docs/adr/0041-views-through-redis-likes-as-rows.md`
- Modify: `CommunityDbContext.cs`, `Program.cs`, `appsettings.json`

**Interfaces:**
- **Consumes (A1, A4, A5):** the `IConnectionMultiplexer`; the public rule; `video_stats` and `video_daily_stats` with their `views` columns and `changed_at`.
- **Produces, the endpoint:** `POST /videos/{id}/views`, no body, **anonymous allowed**. It always answers **202** with no body. The viewer is the token's `sub` when the call carries a valid token, else the header **`X-Viewer-Key`** when it is exactly 32 lower-case hex characters (the gateway sets it in A11), else nobody: the view is dropped.
- **The rule, with the design's values:** the player reports a view after 10 seconds of playback; one view counts per viewer per video per **30 minutes**. `SET view:{video}:{viewer} 1 NX EX 1800`; when that set the key, `HINCRBY views:pending {video} 1`. `NX` sets "only … if it does not already exist", and the reply is null when it did not ([SET](https://redis.io/docs/latest/commands/set/)); `HINCRBY` creates the hash and the field when missing ([HINCRBY](https://redis.io/docs/latest/commands/hincrby/)). One Redis round trip per call and no PostgreSQL read.
- **The flush:** every **5 seconds** (`Community:Views:FlushInterval`, default `00:00:05`) a pass moves the pending counts into `video_stats.views` and into today's `video_daily_stats.views` (the UTC day of the flush) and sets `changed_at`. A count for a video that is not public in `videos` is dropped there. One pass at a time across copies. A flush is applied once: it has an id that commits in PostgreSQL with the counts (the table `view_flushes`), and a flush whose id is already there only clears its Redis key. How the buffer is taken from Redis without losing an increment that arrives meanwhile is the implementer's; check the command you choose against its documentation.
- **Redis down:** the call answers 202 and the view is dropped; the flush logs and tries again on its next tick. Losing at most the buffer, 5 seconds of views, is accepted (ADR 0041).
- **Metrics:** counter `community.views` with tag `outcome` (counted, repeated, dropped); histogram `community.views.flush.duration` in seconds with declared buckets. A live check for the loop, as `EditionSnapshotHealthCheck` is (`src/Services/Inventory/Editions/Snapshots/EditionSnapshotHeartbeat.cs:21-32`).

- [x] **Step 1: Failing tests for the call**

`ViewTests` (real Redis):
- `A_view_is_remembered_for_30_minutes`: after one call the key `view:{video}:{viewer}` exists with a time to live above 1,790 and at most 1,800 seconds, and `views:pending` holds 1 for the video.
- `The_same_viewer_twice_counts_once`; `Two_viewers_count_twice`; `After_the_memory_ends_the_viewer_counts_again` (the test deletes the key).
- `A_signed_in_viewer_is_their_sub_whatever_the_header_says`.
- `An_anonymous_viewer_is_the_gateways_key`; `A_key_that_is_not_32_hex_characters_is_dropped`; `No_viewer_is_dropped`. Each answers 202.
- `Redis_down_answers_202_and_drops_the_view`, and `/health/ready` stays 200.

- [x] **Step 2: Failing tests for the flush**

`ViewFlushTests` (the loop driven by the fake clock, as Inventory's publisher tests drive theirs):
- `The_flush_moves_pending_counts_into_the_total_and_the_day`, and `changed_at` is set.
- `A_view_of_a_video_that_is_not_public_is_dropped_at_the_flush`: a draft's and an unknown id's counts leave no row.
- `A_view_that_arrives_during_the_flush_is_counted_by_the_next_one`.
- `A_flush_that_crashes_after_the_commit_does_not_count_twice` (Review Focus 2): fail the step that clears Redis once; after the next pass `views` is the number of views, not twice it.
- `Two_hosts_flush_one_buffer_once`: 500 pending views, two hosts, three ticks; `views` is 500. 10 runs in a row.
- `An_empty_buffer_writes_nothing`.

- [x] **Step 3: Implement, run**

Expected: `dotnet test --project tests/Community.Tests` passes. Commit: `feat(community): views counted once per viewer per 30 minutes, through a 5-second buffer`.

- [x] **Step 4: ADR 0041, pull request**

**ADR 0041, "Views are counted through Redis with a 5-second buffer; likes are rows":** the three options of the design's "Counting views" (a row per view, the buffer, a Kafka stream) with what each costs per play; why losing 5 seconds of views is harmless and losing a like is not; what a Redis restart and a crash of the flush each lose; why this is not a stream under ADR 0022. Walkthrough: a sequence diagram of a play (player, gateway, Community, Redis) and of a flush (Redis, PostgreSQL, the flush id). Hands-on change for the owner: set the interval to 60 s and watch the count. Interview questions: "What is a write-behind buffer, and what do you lose when it dies?"; "How do you count a view once per viewer without a row per view?"; "Your flush wrote to the database and then crashed. What happens on restart?"

---

### Task A8: Stats reach Catalog

Issue #281. Lanes M, then C. **Two pull requests**, each within M: part 1 (`phase-8/stats-publisher`, body `Refs #281`) after A7; part 2 (`phase-8/catalog-stats`, body `Closes #281`) after part 1 and A9.

**Files, part 1 (Community):**
- Create: `src/Shared/Contracts/Community/CommunityEvents.cs`, `VideoStats.cs`, `ChannelStats.cs`; `src/Services/Community/Stats/StatsPublisher.cs` (the pass and its loop); `tests/Community.Tests/StatsPublisherTests.cs`; `docs/adr/0040-counts-reach-catalog-as-a-snapshot.md`
- Modify: `src/Services/Community/Program.cs`, `appsettings.json`

**Files, part 2 (Catalog):**
- Create: `src/Services/Catalog/Stats/` (`VideoStatsCopy`, `ChannelStatsCopy`, `VideoStatsHandler.cs`, `ChannelStatsHandler.cs`), a migration `Stats`, `tests/Catalog.Tests/PopularSortTests.cs`, `StatsTests.cs`
- Modify: `src/Services/Catalog/CatalogDbContext.cs`, `Program.cs`, `Videos/VideoModels.cs`, `Videos/VideoQueries.cs`, `Videos/VideoEndpoints.cs`, `Channels/ChannelPage.cs`, `Channels/ChannelEndpoints.cs`

**Interfaces:**
- **Consumes (A5, A6, A7):** `video_stats` and `channel_stats` with `changed_at` and `published_version`; `video_daily_stats.views`.
- **Produces, in `NewStore.Contracts.Community`:**

  ```csharp
  public static class CommunityEvents { public const string Topic = "community.stats"; public const int Partitions = 3; }
  // VideoStats, key VideoId: EventId, OccurredAt, VideoId, Views (long), Likes (long), Comments (long), RatingCount (int),
  //                          RatingSum (long), ViewsLast7Days (long), Version (long)
  // ChannelStats, key ChannelId: EventId, OccurredAt, ChannelId, Subscribers (long), Version (long)
  ```

  `Comments`, `RatingCount` and `RatingSum` are 0 until 8b. There is no `Dislikes`: only the creator sees it, from Community.
- **The pass (the design, section 2):** at most once a second (`Community:Stats:PublishInterval`, default `00:00:01`) it enqueues the stats of the rows whose `changed_at` is set, with `Version = published_version + 1`, and clears `changed_at`, in one transaction and one pass at a time across copies. A change that commits while the pass runs is published by the next pass. `ViewsLast7Days` is the sum of `video_daily_stats.views` for today and the six UTC days before it. When the UTC day changes, the pass also marks every video that has views on the day that just left the window, so its number falls without a new view.
- **Catalog, tables:** `video_stats` (key `video_id`; `views`, `likes`, `comments`, `rating_count`, `rating_sum`, `views_last_7_days`, `version`, `updated_at`) and `channel_stats` (key `channel_id`; `subscribers`, `version`, `updated_at`), each written by one upsert guarded by the version (`Editions/EditionSnapshotHandler.cs:24-40`), with no foreign key. After its write a handler drops the cache tag `video:{id}` or `channel:{slug}`, as `VideoPublishedHandler.cs:56` does, because a cached page otherwise lives 60 s (`Caching/CacheExtensions.cs:13`).
- **Catalog, JSON (camelCase, as its other answers):** a card (`VideoSummary`) and `VideoDetails` gain `views`, `likes`, `rating` (`ratingSum / ratingCount`, null while `ratingCount` is 0) and `ratingCount`; `GET /channels/{slug}` gains `subscribers`, and so does the `channel` object of `GET /videos/{id}` (not a card's channel), from `channel_stats`; for that, the channel's stats handler also drops the `video:{id}` tags of the channel's videos, as a rename does (`Channels/ChannelEndpoints.cs:135`). A video or a channel without a stats row shows zeros.
- **`sort` on `GET /videos`** (A9 made `new` and `scarce`) gains `popular`: `views_last_7_days` descending, then `video_id` descending, both read from `video_stats`, so that one index on that table can serve the order. It lists the published videos that have a stats row; a video nobody has viewed or liked yet has none and is not "popular". `rating` arrives in 8b.

- [x] **Step 1 (part 1): Failing tests for the publisher**

`StatsPublisherTests`:
- `A_changed_video_is_published_once_with_the_next_version`; `An_unchanged_video_is_not_published`.
- `A_hundred_likes_inside_one_interval_make_one_event`.
- `A_change_during_the_pass_is_published_by_the_next_pass`.
- `Views_of_the_last_seven_days_are_summed`: views on days 0, 6 and 7 before today; the event holds days 0 and 6.
- `At_midnight_a_video_whose_old_views_left_the_window_is_published_again`.
- `Two_hosts_publish_each_change_once`: 10 runs in a row.
- `A_channels_subscribers_are_published`.
- `The_event_has_no_dislikes`: the JSON has no such property.

Implement. Expected: `dotnet test --project tests/Community.Tests` passes. Commit: `feat(community): stats snapshots of videos and channels, at most once a second`. **ADR 0040, "Counts reach Catalog as a snapshot; the viewer's own state is asked for separately":** the design's three options with their request counts, and why `GET /videos/{id}/me` is a call of its own.

- [x] **Step 2 (part 2): The first test is the sort at 100,000 videos (design, "not proven" row 5)**

`PopularSortTests.Sorting_by_popular_does_not_sort_every_stats_row_at_100_000_videos`: insert 100,000 published videos and their stats rows with `generate_series`, then `EXPLAIN (ANALYZE, FORMAT JSON)` the query behind `GET /videos?sort=popular&page=1&pageSize=20`. The design asks for this sort "without a slow query" at the existing page size. First run it with no new index and copy the plan and its time into the pull request. The assertion: the plan does not sort every row of `video_stats` to answer one page. If it does, apply the design's first fallback, an index on `video_stats (views_last_7_days DESC, video_id DESC)`, and run again. If it still sorts every row, **stop** and reply NEEDS_CONTEXT with both plans: the second fallback (a materialised "popular" list refreshed by the pass) is the owner's call. The count behind `total` (`VideoQueries.cs:118`) is today's cost and is not part of this assertion; write its time next to the other.

- [x] **Step 3 (part 2): Failing tests for the handlers and the card**

`StatsTests`: `Stats_reach_the_card_and_the_video_page`; `An_older_stats_snapshot_changes_nothing`; `Stats_for_an_unknown_video_are_stored` (Review Focus 5); `A_video_without_stats_shows_zeros` (Review Focus 5); `Rating_is_null_until_someone_rates`; `The_video_page_shows_new_stats_without_waiting_for_the_cache`; `Subscribers_reach_the_channel_page_and_the_video_pages_channel`; `Popular_orders_by_the_last_seven_days_then_id`; `Popular_lists_only_videos_with_stats`; `No_sort_keeps_todays_order`; `An_unknown_sort_is_a_validation_problem`.

Implement, registering `AddTopic(CommunityEvents.Topic, CommunityEvents.Partitions)` and the two handlers. Expected: `dotnet test --project tests/Catalog.Tests` passes. Commit: `feat(catalog): counts on cards and channels, and the popular order`.

- [x] **Step 4: Pull requests**

Walkthrough (in each part, its half): a sequence diagram from a like to the number on a card: the transaction, `changed_at`, the pass, the outbox, the topic, Catalog's upsert, the cache tag. How stale a count can be, added up from the intervals. Interview questions: "Two services need each other's data and may not call each other. What are the options?"; "Why publish at most once a second instead of on every like?"; "How do you sort by a number another service owns?"

---

### Task A9: Categories, tags, filters and the richer card

Issue #282. Branch `phase-8/catalog-browse`. Lane C. Size M. After A3.

**Files:**
- Create: `src/Services/Catalog/Videos/VideoCategories.cs`, a migration `CategoriesAndTags`, `tests/Catalog.Tests/CategoryTests.cs`, `VideoFilterTests.cs`, `VideoIdsTests.cs`
- Modify: `Videos/Video.cs`, `VideoModels.cs`, `VideoQueries.cs`, `VideoEndpoints.cs`, `Channels/ChannelEndpoints.cs:25-52`, `CatalogDbContext.cs`, `Seed/CatalogSeeder.cs`, `Seed/sample-catalog.json`

**Interfaces:**
- **Categories, the fixed list:** `Music`, `Film and animation`, `Gaming`, `Education`, `Technology`, `Sports`, `Travel`, `Food`, `Comedy`, `Other`. A video has one; the column's default is `Other`. Up to 10 tags of up to 30 characters each. Tags are part of the search vector; how they reach it is the implementer's (the vector is a generated column today, `CatalogDbContext.cs:44-46`, so check what PostgreSQL allows in one before choosing).
- **Writes:** `POST /videos` and `PATCH /videos/{id}` accept optional `category` and `tags`; both still go through A3's snapshot path.
- **`GET /videos` gains** (next to `q`, `page`, `pageSize`):
  - `category`: one of the ten, else 400.
  - `onSale=true`: videos with an edition on sale, which is `ended_at IS NULL AND copies_left > 0` in Catalog's `editions` copy.
  - `format`: `Digital` or `Dvd` (Inventory's two, `src/Services/Inventory/Editions/Edition.cs:3`): an edition of that format is on sale.
  - `ids`: up to 50 ids, comma-separated. The answer is those of them that are published, in the order asked, as one page; an id that is unknown or not published is left out without an error. More than 50, or one that is not an id, is 400. `page` and `sort` are ignored with it.
  - `sort`: absent keeps today's order exactly (rank with `q`, newest without, `Videos/VideoQueries.cs:26-40`); `new` is newest first; `scarce` is on-sale videos, the fewest copies left first, then newest. Another value is 400. (A8 adds `popular`.)
- **`GET /channels/{slug}` gains `onSale=true`**, the same filter; the cache key includes it.
- **The card (`VideoSummary`) gains** `category` and `cheapestEdition`: `{"format","price","copiesLeft"}` for the on-sale edition with the lowest price, or null. `VideoDetails` gains `category` and `tags`. The card already carries its channel (`VideoModels.cs:3-6`); an avatar arrives with 8c.
- The seed gives each of the 48 sample videos a category; at least four categories are used.

- [x] **Step 1: Failing tests**

`CategoryTests`: `A_new_video_is_Other`; `A_category_outside_the_list_is_a_validation_problem`; `Eleven_tags_or_a_tag_of_31_characters_is_a_validation_problem`; `Search_finds_a_video_by_its_tag`; `Changing_a_category_enqueues_a_snapshot`; `The_migration_applies_to_a_database_with_videos` (as `VideoMigrationTests`).

`VideoFilterTests`: `Category_filters_the_list_and_the_search`; `On_sale_leaves_out_ended_and_sold_out_editions`; `Format_matches_an_edition_on_sale`; `Scarce_orders_by_copies_left`; `The_card_carries_its_cheapest_edition_on_sale`; `A_video_with_nothing_on_sale_has_no_edition_on_its_card`; `A_channels_on_sale_tab_filters`; `Filters_combine`.

`VideoIdsTests`: `Ids_come_back_in_the_order_asked`; `A_draft_and_an_unknown_id_are_left_out`; `Fifty_one_ids_is_a_validation_problem`; `A_value_that_is_not_an_id_is_a_validation_problem`; `No_ids_is_an_empty_page`.

- [x] **Step 2: Implement, run, pull request**

Expected: `dotnet test --project tests/Catalog.Tests` passes; the existing `VideoTests` and `ChannelTests` pass unchanged. Commit: `feat(catalog): categories, tags, filters and the cheapest edition on a card`. Walkthrough: a flowchart of how one `GET /videos` builds its query from the filters; the `EXPLAIN` of `onSale` with the seeded data; why `ids` drops what is not public instead of failing. Interview questions: "One list endpoint or one per page of the site: how do you decide?"; "Who enforces that a private video never shows in a list, if another service chose the ids?"

---

### Task A10: Related videos and search suggestions (can wait)

Issue #283. Branch `phase-8/related-and-suggest`. Lane C. Size S. Runs last in the stage. Dropping it breaks nothing: the web app hides "Up next" and the suggestions when these calls answer 404.

**Files:**
- Create: `tests/Catalog.Tests/RelatedTests.cs`, `SuggestTests.cs`; a migration if the prefix search needs an index
- Modify: `src/Services/Catalog/Videos/VideoEndpoints.cs`, `VideoQueries.cs`

**Interfaces:**
- **Consumes (A8, A9):** `video_stats.views_last_7_days`, `videos.category`, the card.
- **Produces:** `GET /videos/{id}/related`: an array of up to **12** cards of published videos, the same channel first (newest first), then the same category by views in the last 7 days; never the video itself; 404 `not-found` for an unknown or unpublished id. `GET /search/suggest?q=`: an array of up to **8** distinct titles of published videos that start with the typed text, ignoring case; an empty array when `q` is shorter than 2 characters. The gateway routes for both exist already (A11).

- [x] **Step 1: Failing tests**

`RelatedTests`: `The_same_channel_comes_first_then_the_category_by_views`; `At_most_twelve`; `The_video_itself_and_drafts_are_left_out`; `A_video_alone_in_its_channel_and_category_has_none`; `An_unknown_video_is_404`. `SuggestTests`: `Titles_that_start_with_the_text_ignoring_case`; `At_most_eight_and_each_title_once`; `One_character_suggests_nothing`; `A_percent_sign_is_text_not_a_pattern` (as `VideoQueries.cs:124-127` treats it); `A_draft_is_never_suggested`.

- [x] **Step 2: Implement, run, pull request**

Expected: `dotnet test --project tests/Catalog.Tests` passes. Commit: `feat(catalog): related videos by rule and title suggestions`. Walkthrough: a flowchart of the "Up next" rule; the `EXPLAIN` of a suggestion. Interview questions: "Recommendations without a model: what rule would you start with, and how would you know it is good enough?"; "How do you make a prefix search fast in PostgreSQL?"

---

### Task A11: The gateway's routes, limits and the viewer key

Issue #284. Branch `phase-8/gateway-social`. Lane G. Size S. After A2 and A5 to A9.

**Files:**
- Create: `src/Gateway/Proxy/ViewerKeyTransform.cs`, `tests/Gateway.Tests/ViewerKeyTests.cs`, `tests/smoke/views.sh`
- Modify: `src/Gateway/Proxy/ProxyExtensions.cs:26-72`, `src/Gateway/RateLimiting/RateLimitingExtensions.cs`, `src/Gateway/Auth/GatewayOptions.cs:45-56`, `compose.yaml` (the gateway's `Services__Community: http://community:8080`), `src/Gateway/appsettings.Development.json` (`"Community": "http://localhost:5108"` under `Services`, Community's `dotnet run` port, so that the gateway still starts with `dotnet run`), `tests/Gateway.Tests/GatewayApp.cs:26-31`, `ProxyTests.cs`, `RateLimitingTests.cs`, `.github/workflows/ci.yml` (`compose-smoke` and `kind-smoke` call `views.sh`), `README.md` (the system diagram's arrow from the gateway to Community), `docs/architecture.md` (the Gateway's row; the Rate limits paragraph; the Community diagram's planned gateway arrow)

**Interfaces:**
- **The cluster entry:** `Cluster("community", services["Community"])`. The gateway does **not** get `depends_on: community` in Compose: it must start, and the shop must work, with Community stopped.
- **Routes** (`Route(id, cluster, policy, method, path, limiter)`, `ProxyExtensions.cs:76-84`):

  | Id | Cluster | Policy | Method and path | Limiter |
  |---|---|---|---|---|
  | `videos-related` | catalog | anonymous | `GET /api/videos/{id}/related` | |
  | `search-suggest` | catalog | anonymous | `GET /api/search/suggest` | |
  | `video-me` | community | signed-in | `GET /api/videos/{id}/me` | |
  | `reaction-set`, `reaction-clear` | community | signed-in | `PUT`, `DELETE /api/videos/{id}/reaction` | `social` |
  | `subscription-set`, `subscription-clear` | community | signed-in | `PUT`, `DELETE /api/channels/{id}/subscription` | `social` |
  | `my-subscriptions` | community | signed-in | `GET /api/me/subscriptions` | |
  | `my-feed` | community | signed-in | `GET /api/me/feed` | |
  | `views-report` | community | anonymous | `POST /api/videos/{id}/views` | `view` |

  The first two reach endpoints that A10 adds later; until then Catalog answers 404.
- **Limiter policies:** `RateLimitPolicies.View = "view"`, a sliding window of **30 a minute**; `RateLimitPolicies.Social = "social"`, **60 a minute**; settings `Gateway:RateLimiting:View` and `:Social` (`SlidingWindowSettings`), validated like `Checkout`'s. The key is `ClientKey` (`RateLimitingExtensions.cs:71-74`). With the limiter disabled both names stay registered and refuse nothing, as `Checkout` does (`:36-41`).
- **The viewer key:** on `views-report` only, the gateway removes any `X-Viewer-Key` the client sent; for a request without a signed-in user it sets `X-Viewer-Key` to the first 32 lower-case hex characters of SHA-256 over `<address>|<User-Agent>`, where the address is `Connection.RemoteIpAddress` after the forwarded-headers middleware (the one the trusted proxy reported, `src/Gateway/Proxy/ForwardedHeadersExtensions.cs:29-50`). A signed-in request carries none: Community uses the token's `sub`. On every other route to Community the header is removed.

- [x] **Step 1: The first test is the key (design, "not proven" row 3)**

`ViewerKeyTests` (the harness of `ForwardedHeadersTests`, with a trusted proxy and `RemoteAddressFilter`):
- `Anonymous_view_carries_a_key_made_from_the_proxys_address_and_the_user_agent`: the stub sees 32 hex characters, equal for two calls with the same forwarded address and `User-Agent`.
- `Another_address_or_another_user_agent_is_another_key`.
- `A_key_the_client_sends_is_replaced`; `A_forwarded_address_from_an_untrusted_sender_does_not_change_the_key`.
- `A_signed_in_view_carries_the_token_and_no_key`.
- `Other_routes_never_carry_the_key`.

- [x] **Step 2: Failing tests for the routes and limits**

In `ProxyTests`: a row per new route in `New_routes_reach_their_service_with_the_users_token` and, for the signed-in ones, in `New_routes_need_a_signed_in_user`; `An_anonymous_view_is_forwarded_without_a_token`; `Community_down_fails_only_its_own_routes` (the stub for `community.test` throws; a Community route answers a 5xx, and `GET /api/videos` still answers 200; write the status the gateway gives into the pull request). In `RateLimitingTests`: `The_thirty_first_view_in_a_minute_is_a_429`; `The_sixty_first_reaction_in_a_minute_is_a_429`; `Views_of_two_anonymous_addresses_have_separate_limits`; `Disabled_limiter_lets_the_social_routes_through`; rows for the new settings in `Bad_limits_fail_startup`.

- [x] **Step 3: Implement, run**

Expected: `dotnet test --project tests/Gateway.Tests` passes. Commit: `feat(gateway): the social routes, their limits and the anonymous viewer key`.

- [ ] **Step 4: The same proof on both stacks**

`tests/smoke/views.sh <origin> [ca-file]`, through the public API only, for the seeded video `00000000-0000-7000-8001-000000000011`: read `views` from `GET /api/videos?ids=<id>`; send the view call twice with one `User-Agent` made for this run, once with another, once with the first and a forged `X-Viewer-Key`, once with the first and a forged `X-Forwarded-For`; then poll up to 60 s. Expected: `views` rose by exactly 2. It says which step failed. CI calls it in `compose-smoke` and in `kind-smoke`, where the front door is Envoy. If it fails on either, **stop**: the design's fallback is an anonymous id cookie set by the gateway, and that is the owner's call.

- [ ] **Step 5: Docs, pull request**

README: the system diagram gains the gateway's arrow to Community (the sentences under it lose "no route yet"); `docs/architecture.md`: the Gateway's row and the Rate limits paragraph name the new policies, and the Community diagram's planned gateway arrow becomes solid. Walkthrough: a sequence diagram of an anonymous view through the front door, the gateway and Community, marking who writes each header and who is believed; the limits and why each number. Interview questions: "How do you tell two anonymous users apart without a cookie, and how can that go wrong?"; "Which headers may a service trust, and what makes that safe?"

---

### Task WA1: The shell, the search box, the card and the mock API

Issue #285. Branch `phase-8/web-shell`. Lane W. Size M. After S1. If the diff passes about 500 lines, open the API layer and the mock as a first pull request (`Refs`) and the shell as the second (`Closes`).

**Files:**
- Create: `web/src/app/SearchBox.tsx`, `SideNav.tsx` and their tests; `web/src/pages/feed/SubscriptionsPage.tsx` (a stub with its empty state; WA4 fills it)
- Modify: `web/src/app/AppShell.tsx`, `AppShell.test.tsx`, `routes.tsx`, `routes.test.ts`; `web/src/pages/home/HomePage.tsx` and its test (the box leaves the page, `:84`); `web/src/ui/VideoCard.tsx` and its test; `web/src/api/models.ts`, `endpoints.ts`, `queries.ts`; `web/mock/api.ts`, `api.test.ts`, `world.ts`, `flags.ts`; `web/ARCHITECTURE.md` (the routing table, the inventory); `web/README.md` (the mock's flags)

**Interfaces:**
- **Consumes, the JSON of 8a** (camelCase; put the types in `models.ts`):
  - A card, `VideoSummary`, gains `category: string`, `cheapestEdition: { format: 'Digital' | 'Dvd'; price: number; copiesLeft: number } | null`, `views: number`, `likes: number`, `rating: number | null`, `ratingCount: number`. `VideoDetails` also gains `tags: string[]`, and its `channel` gains `subscribers: number`. `ChannelPage` gains `subscribers: number`.
  - `GET /api/videos` takes `q`, `page`, `pageSize`, `category`, `onSale`, `format`, `ids` (up to 50, comma-separated; the answer keeps the order asked and leaves out what is not public) and `sort` (`new`, `popular`, `scarce`). `GET /api/channels/{slug}` takes `onSale`.
  - `GET /api/videos/{id}/related`: up to 12 cards. `GET /api/search/suggest?q=`: up to 8 titles, a `string[]`. Either may answer 404 until the backend has them: treat any failure as "none".
  - `GET /api/videos/{id}/me`: `{ reaction: 'like' | 'dislike' | null; subscribed: boolean }`. `PUT /api/videos/{id}/reaction` with `{ value: 'like' | 'dislike' }` and `DELETE`: 204. `PUT`, `DELETE /api/channels/{id}/subscription`: 204. `GET /api/me/subscriptions`: `{ items: { channelId; slug; name; avatarPath: string | null }[] }`. `GET /api/me/feed?cursor=&limit=`: `{ items: string[]; nextCursor: string | null }`, video ids. `POST /api/videos/{id}/views`: 202, no body.
  - Problem types: `video-not-public` (404), `own-channel` (409), `subscription-limit` (409).
- **Produces, for WA2 to WA4:** one function per call in `endpoints.ts`, and in `queries.ts` every read the three pages make, because only WA1 edits that file:
  - `videos(params)`, key `['videos','list',params]`, where `params` holds all eight of `q`, `page`, `pageSize`, `category`, `onSale`, `format`, `ids`, `sort` (`web/src/api/queries.ts:12-13` holds two today);
  - `videosGrid(filters)`, key `['videos','grid',filters]` with `q` and `category`: an infinite query by `page` from 1, with a next page while fewer than `total` items are loaded (the home grid's `load-more`);
  - `channel({ slug, page, onSale })`, key `['channels', slug, { page, onSale }]`;
  - `feed()`, key `['me','feed']`: an infinite query by cursor, starting from none and following `nextCursor` until it is null;
  - `videoMe(id)`, key `['videos','detail',id,'me']`; `related(id)`, key `['videos','detail',id,'related']`; `mySubscriptions()`, key `['me','subscriptions']`.

  Also the new card, and the mock: every call above in `web/mock/api.ts`, with a flag `community-down` that answers 503 to the Community calls only.
- **The shell (the design, section 8):** a top bar with the logo, the search box, an upload button (`upload-link`, to `/studio`) and the account menu; a left menu with Home (`nav-home`), Subscriptions (`nav-subscriptions`, to `/feed/subscriptions`), My copies (`nav-my-copies`), Studio (`nav-studio`) and the channels the viewer follows (`nav-channel` each), which folds to icons (`menu-toggle`) and becomes a bottom bar on a phone. History, Watch later, Liked, Orders and the bell arrive with their stages.
- **Ids that must stay as they are** (`web/ARCHITECTURE.md:239-248`, the browser specs click them): `sign-in`, `user-name`, `studio-link` and `my-copies-link` as links in the top bar on a desktop (1280 px wide, Playwright's Desktop Chrome), `sign-out`, `session-notice`; `search` on the one search `<input>`; `video-card` with exactly one link named by the title (`:250-257`).
- **The search box:** on `/` typing filters the grid as today: the address becomes `/?q=` by replacement after `SEARCH_DELAY_MS` (`HomePage.tsx:14`, `:45-55`). On another page it goes to `/?q=`. From 2 characters it shows the suggestions (`search-suggestions`, each `search-suggestion`) under the box; choosing one searches for it. **The list closes when the grid shows the results for the typed text**, on Escape and on blur, so it is never on top of a card a viewer is about to click.
- **The card:** the cover, the title link, the channel's name (`channel-link`, as today), `card-views`, and when `cheapestEdition` is not null `card-price` (the format and the price, without "from": the owner, 2026-12-27) and `card-copies-left`.
- **The route:** `feed/subscriptions`, lazy, with `requireSignedIn`.

- [x] **Step 1: Failing tests**

- `AppShell.test.tsx`: `The_top_bar_keeps_studio_link_and_my_copies_link_on_a_desktop`; `The_left_menu_has_its_own_ids_for_the_same_pages`; `A_signed_out_viewer_sees_only_home_in_the_menu`; `Followed_channels_show_in_the_menu`; `Community_down_hides_the_followed_channels_and_nothing_else`; `The_menu_folds_to_icons`.
- `SearchBox.test.tsx`: `Typing_on_the_home_page_filters_the_grid`; `Typing_on_another_page_goes_home_with_the_text`; `Suggestions_show_from_two_characters`; `Suggestions_close_when_the_grid_shows_the_typed_text` (Review Focus 4); `A_failed_suggest_call_shows_no_list_and_no_error`; `Choosing_a_suggestion_searches_for_it`; `Escape_closes_the_list`. The home page's own search tests keep their names and pass.
- `VideoCard.test.tsx`: `A_card_has_exactly_one_link_named_by_the_title`; `A_card_shows_views_and_the_cheapest_edition`; `A_card_without_an_edition_shows_no_price`.
- `mock/api.test.ts`: `The_mock_answers_every_call_of_8a`; `Community_down_fails_only_the_social_calls`.

Run `npm test`. Expected: fail.

- [x] **Step 2: Implement, run**

Expected: `npm run lint && npm run format:check && npm test && npm run build` pass; the build's first load stays under 500 kB. `cd tests/e2e && npm ci --ignore-scripts && npx tsc --noEmit` passes with no spec edited. Commit: `feat(web): a video site's shell, the search box in the top bar and the new card`.

- [ ] **Step 3: The old specs, in CI**

Expected: the four specs pass in the pull request's browser job, unchanged. If a click on a card times out behind the suggestions, the closing rule is wrong: fix the rule, not the spec.

- [ ] **Step 4: Docs, pull request**

`web/ARCHITECTURE.md`: the new ids, the route, and `search` under Shell. Walkthrough: a flowchart of what the box does on each page. Interview questions: "Where does the search text live, and why in the address?"; "How do you change a layout that browser tests depend on without touching the tests?"

---

### Task WA2: Home

Issue #286. Branch `phase-8/web-home`. Lane W. Size M. After WA1.

**Files:**
- Create: `web/src/pages/home/CategoryChips.tsx`, `Shelf.tsx` and their tests
- Modify: `web/src/pages/home/HomePage.tsx`, `HomePage.test.tsx`; `web/ARCHITECTURE.md` (the inventory)

**Interfaces:**
- **Consumes (WA1):** the card, the search box, `api.videos.list` with `category`, `onSale` and `sort`.
- **Chips** (`category-chip`, with `data-category`): All, then `Music`, `Film and animation`, `Gaming`, `Education`, `Technology`, `Sports`, `Travel`, `Food`, `Comedy`, `Other`. The choice lives in the address as `?category=` and combines with `?q=`.
- **Shelves** (`shelf`, with `data-shelf`), 12 cards each, only while there is no search text and no category: `scarce` "Almost sold out" (`onSale=true&sort=scarce`), `new-editions` "New editions" (`onSale=true&sort=new`), `popular` "Popular this week" (`sort=popular`). A shelf that is empty or whose call fails is absent.
- **The grid:** today's order (no `sort`), 20 a page, growing by `load-more`, a button that is also pressed for the viewer when it scrolls into view. `?page=` leaves the address.

- [x] **Step 1: Failing tests**

`Chips_filter_the_grid_and_keep_the_search`; `Shelves_show_only_without_a_search_and_a_category`; `An_empty_or_a_failed_shelf_is_absent`; `Load_more_appends_the_next_page_and_stops_at_the_total`; `Typing_hides_the_shelves_and_filters_the_grid`; `The_logo_clears_the_search_and_the_category`; `A_failed_grid_shows_the_pages_error_state_as_before`. The existing tests that still describe the page keep their names.

- [ ] **Step 2: Implement, run, pull request**

Expected: the four commands of WA1's step 2 pass; the four specs pass in CI. Commit: `feat(web): the home page with category chips, shelves and an endless grid`. Walkthrough: a state diagram of the page (shelves and grid; category; search; loading more). Interview questions: "Infinite scroll or pages: what does each cost the user and the server?"; "Three shelves are three requests. When would you merge them into one?"

---

### Task WA3: The Watch page

Issue #287. Branch `phase-8/web-watch`. Lane W. Size M. After WA1.

**Files:**
- Create: `web/src/pages/video/ChannelRow.tsx`, `Reactions.tsx`, `UpNext.tsx`, `useViewReport.ts` and their tests
- Modify: `web/src/pages/video/VideoPage.tsx`, `VideoPlayer.tsx` and their tests; `web/ARCHITECTURE.md` (the inventory)

**Interfaces:**
- **Consumes (WA1):** `queries.videoMe`, `queries.related`, the reaction, subscription and view calls, the card.
- **Ids that stay:** `edition`, `buy`, `sign-in-to-buy`, `buy-error`, `player`, `player-error`, `quality`, `channel-link` (`web/ARCHITECTURE.md:259-270`).
- **New ids:** `subscribe` and `subscriber-count` in the channel row (the count is `channel.subscribers` of `GET /api/videos/{id}`); `like`, `dislike` (each with `aria-pressed`) and `like-count`; `social-off`, the note shown when `GET /api/videos/{id}/me` fails; `description-toggle`; `up-next`; in the player `speed` (0.5, 0.75, 1, 1.25, 1.5, 2), `wide-toggle`, `next-countdown` and `next-cancel`.
- **Rules (the design, sections 4 and 8):** the view call goes out after **10 seconds** of playback (played time, not time on the page), or at the end of a shorter video, once per visit; its failure is silent. A like, a dislike and Subscribe are optimistic: the control changes at once and goes back with the problem's title when the call fails. When `/me` fails the three controls are disabled, `social-off` shows, and the rest of the page works. A signed-out viewer's click on any of the three starts the sign-in and comes back. When the video ends and "Up next" has a card, `next-countdown` counts **5 seconds** and opens it unless `next-cancel` is pressed. A failed or 404 `related` call shows no "Up next".

- [x] **Step 1: The first test is the quality menu (design, "not proven" row 6)**

`VideoPlayer.test.tsx`, `The_quality_menu_lists_auto_360p_and_720p_for_Medias_two_renditions`: with the test's hls.js double reporting two levels of heights 360 and 720 (the two Media encodes, `src/Services/Media/Processing/HlsEncoder.cs:59`), `quality` has the options Auto, 360p and 720p; choosing 720p sets `currentLevel` to its index and Auto sets -1. hls.js documents `levels` as the "array of available quality levels" and `currentLevel` as "Set to `-1` for automatic level selection" ([API](https://github.com/video-dev/hls.js/blob/master/docs/API.md)). The player already reads them (`VideoPlayer.tsx:63`, `:93-96`); if a test already pins this, name it in the pull request. A real browser confirms it in EA. Fallback, if the levels are not there: leave quality on Auto and ship speed and the wide mode only.

- [x] **Step 2: Failing tests**

`A_view_is_reported_after_10_seconds_of_playback`; `A_paused_video_does_not_reach_the_10_seconds`; `A_shorter_video_reports_at_its_end`; `A_view_is_reported_once_per_visit`; `A_failed_view_call_shows_nothing`; `Like_changes_at_once_and_goes_back_on_a_failure`; `Like_then_dislike_sends_one_call_each`; `Subscribe_changes_at_once_and_goes_back_on_own_channel`; `Community_down_turns_the_social_controls_off_and_keeps_the_page`; `A_signed_out_click_on_like_starts_the_sign_in`; `Up_next_is_absent_when_related_fails`; `The_next_video_opens_after_5_seconds_unless_cancelled`; `Speed_sets_the_players_rate`; `Buying_still_works_with_Community_down`.

- [ ] **Step 3: Implement, run, pull request**

Expected: the four commands pass; `video.spec.ts` passes unchanged in CI. Commit: `feat(web): the watch page with its channel row, reactions, up next and the view call`. Walkthrough: a sequence diagram of an optimistic like that fails; a state diagram of the view report. Interview questions: "What is an optimistic update, and what must you be able to undo?"; "Half of a page depends on a service that is down. What does the user see?"

---

### Task WA4: The channel page's tabs and the subscriptions feed

Issue #288. Branch `phase-8/web-channel-feed`. Lane W. Size M. After WA1.

**Files:**
- Create: `web/src/pages/channel/ChannelTabs.tsx`, `ChannelAbout.tsx`, `web/src/pages/feed/Feed.tsx` and their tests
- Modify: `web/src/pages/channel/ChannelPage.tsx`, `ChannelHeader.tsx`, `ChannelPage.test.tsx`; `web/src/pages/feed/SubscriptionsPage.tsx`; `web/ARCHITECTURE.md` (the inventory)

**Interfaces:**
- **Consumes (WA1):** `api.channels.get` with `onSale`, `queries.mySubscriptions`, the subscription calls, `api.me.feed`, `api.videos.list` with `ids`, the card.
- **The channel page:** a banner drawn from the slug (an image arrives in 8c), the header with `subscriber-count` and `subscribe` (pressed when the channel is in `GET /api/me/subscriptions`; absent on the viewer's own channel), and the tabs `channel-tab` with `data-tab` `videos` (today's list), `on-sale` (`onSale=true`) and `about` (the description). The tab lives in the address as `?tab=`.
- **The feed, `/feed/subscriptions`:** `GET /api/me/feed` gives ids; `GET /api/videos?ids=` gives their cards; the page shows them in the feed's order and skips an id Catalog left out. `load-more` asks for the next cursor. `feed` is the list, `feed-empty` the state with no subscriptions, `feed-error` the notice with Retry when the feed call fails: never the route's error page.

- [x] **Step 1: Failing tests**

`ChannelPage.test.tsx`: `Tabs_switch_and_live_in_the_address`; `On_sale_asks_for_the_filtered_list`; `Subscribe_changes_at_once_and_the_count_with_it`; `My_own_channel_has_no_subscribe`; `Community_down_disables_subscribe_and_keeps_the_videos`. `Feed.test.tsx`: `The_feed_shows_cards_in_the_feeds_order`; `An_id_Catalog_left_out_is_skipped`; `Load_more_follows_the_cursor_and_ends_without_one`; `No_subscriptions_shows_the_empty_state`; `Community_down_shows_a_notice_with_retry`; `Catalog_down_shows_the_notice_too`.

- [ ] **Step 2: Implement, run, pull request**

Expected: the four commands pass; the four specs pass in CI. Commit: `feat(web): a channel's tabs and the subscriptions feed`. Walkthrough: a sequence diagram of the feed (Community for ids, Catalog for cards) with what each failure shows. Interview questions: "A list is built from two services. How do you page it, and what happens when they disagree?"; "Why does the browser, and not a service, join the ids with the cards here?"

---

### Task EA: The stage's proofs

Issue #289. Branch `phase-8/social-proofs`. Lane E. Size M. After A11 and WA2 to WA4. It uses neither the owner's Compose stack nor the Mac's cluster: every proof runs in CI on this branch.

**Files:**
- Create: `tests/e2e/social.spec.ts`, `tests/load/social.js`, `tests/smoke/community-down.sh`, `deploy/helm/services/community/values-load.yaml`
- Modify: `tests/e2e/playwright.config.ts:20-23` (`social.spec.ts` joins the `chrome` project: it plays a video), `tests/load/keycloak.js:49-72`, `compose.load.yaml`, `.github/workflows/ci.yml`, `.github/workflows/nightly.yml`, `deploy/compose/grafana/dashboards/checkout.json` (a row "Community"), `deploy/compose/grafana/metrics-may-be-absent.txt`, `tests/load/README.md`, `tests/e2e/README.md` and `docs/commands.md` (the commands), `README.md` (the status line)

**Interfaces:**
- **Consumes, ids:** `sign-in`, `user-name`, `search`, `video-card`, `quality`, `like`, `like-count`, `subscribe`, `nav-subscriptions`, `feed`. **Calls:** `PUT /api/videos/{id}/reaction` with `{"value":"like"}` (204), `POST /api/videos/{id}/views` (202), `GET /api/videos?ids=<id>` (a page whose card has `likes` and `views`). The seeded video `00000000-0000-7000-8001-000000000011`, "Sourdough in Zero Gravity", of the channel `orbital-kitchen`.
- **The k6 client:** `ensureK6Client` creates `k6` with the audiences `orders` and `inventory` and only when the realm has none (`tests/load/keycloak.js:49-72`). It must also give an existing client the audience `community`. Community accepts it with `Auth__UserClients__1: k6` in `compose.load.yaml` (as Orders does, `:24`) and in `values-load.yaml` (as `deploy/helm/services/orders/values-load.yaml` does). The load overlay already turns the gateway's limiter off (`compose.load.yaml:30`).
- **The design's "done when" for 8a,** word for word: a signed-in viewer likes a video, subscribes, and finds the video in Subscriptions; 1,000 users like one video and report a view at the same moment, the video shows exactly 1,000 likes and 1,000 views, and a second pass by the same users changes neither; with Community stopped, the four existing browser specs pass.

- [ ] **Step 1: `social.spec.ts`**

A new viewer (`registerBuyer`) searches "sourdough", opens the video, and: the `quality` menu offers Auto, 360p and 720p (row 6, in a real browser); `like` becomes pressed and stays pressed after a reload; `subscribe` becomes pressed; `nav-subscriptions` opens the feed and a `video-card` with that title is in `feed`; within 30 s `GET /api/videos?ids=` shows `likes` of at least 1. Expected: `npx tsc --noEmit` passes on the Mac; the spec passes in CI's browser job with the other four untouched.

- [ ] **Step 2: `social.js` (design, "not proven" row 1, on the whole stack)**

The number of users is `USERS`, 1,000 unless `-e USERS=` says otherwise (as `BUYERS` is in `last-copy.js`). `setup()`: the client; that many users made for this run (`k6-social-<run>-<n>`, so the 30-minute view memory of an earlier run cannot hide a view); the baseline `likes` and `views` of the video. Scenario `burst`: one VU per user, one iteration each (`per-vu-iterations`, as `last-copy.js:73`), each signs in, waits for a shared start time, then sends the like and the view call. Scenario `again`: the same users send both once more. `teardown()` polls `GET /api/videos?ids=` up to 60 s after each pass. Thresholds: every like 204 and every view 202 (`http_req_failed` 0 for those tags); `likes == baseline + USERS` and `views == baseline + USERS` after the first pass; both unchanged after the second. The burst's p99 is recorded, not a threshold.

- [ ] **Step 3: The gate**

The test is a step of two CI jobs; nothing runs on the Mac.
- **`compose-smoke`, the design's proof, with 1,000 users:** after the last-copy test, `docker compose -f compose.yaml -f compose.load.yaml run --rm k6 run /scripts/social.js -e BASE_URL=http://gateway:8080`. Exactly 1,000 likes and 1,000 views, and no change on the second pass.
- **`kind-smoke`, with 250 users through the front door:** `deploy/kind/k6-front-door.sh social.js -e USERS=250`, after the step that runs `last-copy.js` the same way. Exactly 250 likes and 250 views, and no change on the second pass. `last-copy.js` gates on kind the same way, with 250 buyers, because on GitHub's AWS-hosted runners the pod network between the gateway and the in-cluster Job stalls in a burst (ADR 0036, #261; read `kind-smoke` in `.github/workflows/ci.yml` and `deploy/kind/k6-front-door.sh` on `main`). EA adds no in-cluster Job for `social.js`; one added later sits behind last-copy's `job_blocks "$cloud"` rule and never gates on an AWS-hosted runner.
- **Whose failure it is.** A failure in `compose-smoke`, or one that A5's own `ReactionBurstTests` reproduces, is the hot row's: **stop** with NEEDS_CONTEXT, and A5's fallback is the owner's call. A failure that shows only on kind is the runner's: **stop** with NEEDS_CONTEXT about the runner, and never send A5 to its fallback for it.

Commit, then **stop** with NEEDS_CONTEXT: "EA needs the `compose-smoke` and `kind-smoke` runs of this branch". From the next dispatch, write into the pull request: the burst's p99 on each stack; `kind-smoke`'s minutes on `main` and on this branch; and the last-copy test's reserve p99 beside `main`'s last run, which Community must not have moved (the anti-goal "Community in the money path"). If `kind-smoke` no longer fits its 60 minutes, **stop**: the limit is the owner's.

- [ ] **Step 4: Community stopped**

`tests/smoke/community-down.sh <origin> [ca-file]`: with Community stopped, `GET /api/videos`, `GET /api/videos/<id>` (still with its last `likes`) and `GET /api/videos/<id>/editions` answer 200, `front-door.sh` and `routing.sh` pass, and a Community route answers a 5xx, not a hang (within 5 s). `compose-smoke` stops the container, runs the script and starts it again. The four specs with Community stopped run in `nightly.yml`'s Compose `e2e` job as a second pass, and once on this branch (the main session starts it, `gh workflow run nightly --ref phase-8/social-proofs`, when it pushes); the run's link goes into the pull request. Expected: all green.

- [ ] **Step 5: The dashboard row, docs, pull request**

A row "Community" on the checkout dashboard: views by outcome, reactions by outcome, the flush's duration. `check-dashboards.sh` also runs in the browser jobs, where a spec likes a video and no spec plays for 10 seconds. List in `metrics-may-be-absent.txt`, one line each with the reason "only after a view was reported", every metric name the row's panels use that a browser job's traffic may not produce: each name of the views counter and of the flush's histogram that a panel queries (a histogram can need more than one line), as Prometheus shows them after `social.js`. The list exists for a right name that a job's traffic does not produce (`check-dashboards.sh:9-10`), and a misspelt name is still not on it. `docs/phases.md`: the Phase 8 line under "Where each phase stands" says 8a is built and waits for the owner's checks, and the README's "Where it stands" says so in its line. Walkthrough: this plan's dependency diagram with the proof that covers each task; the burst's numbers; what the Community-stopped run shows. Hands-on change for the owner: `docker compose stop community`, then click through the home page, a video and a purchase. Interview questions: "How do you prove a counter is right under load?"; "What does graceful degradation mean for a page, and how do you test it?"; "Which of your tests would notice if the new service joined the checkout path?"

---

## 8a is done when

1. On `main`, CI is green with `social.spec.ts` beside the four old specs, `social.js` with 1,000 users in `compose-smoke` and with 250 through the front door in `kind-smoke`, and one nightly run of the four specs with Community stopped.
2. The numbers are in the pull requests: Compose's memory (A1), the cluster's quota and connections (A2), the burst (A5, EA), the popular sort's plan (A8).
3. The owner has decided: Compose's room (A1) and the cluster's numbers (A2).
4. The owner has stopped Community by hand and clicked through watching and buying, and has read the walkthroughs of A5 and A7.
