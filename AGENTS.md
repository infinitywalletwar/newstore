# AGENTS.md

Guidance for AI coding agents working on newstore.

## What this project is

newstore is the owner's practice project for senior ASP.NET Core backend skills. `README.md` is the design: the requirements as user stories, the architecture, the stack and the phases. Read it before starting work. Work through the phases in order, and finish each phase's "done when" test before starting the next. Each phase has an implementation plan in `docs/plans/`. The rules below apply to every plan.

## Who writes what

The agent writes the code and presents it to the owner in small pieces:

- Deliver each piece as a pull request that covers one user story or one part of a phase.
- The pull request description is the walkthrough: what the code does, how to run it, and the reasoning described in "Teach while building".
- The owner reviews and merges every pull request.

The hard parts get a deeper walkthrough:

- reservations and copy numbers
- the outbox
- the checkout saga
- idempotent consumers
- the courier's live updates
- a rollout and a node drain that drop no request (Phase 5)
- the last copy with two copies of each service (Phase 5)

For each of these, explain the code step by step and show the test that proves it works. Then suggest one small change the owner can make to check their understanding.

## Teach while building

The owner is learning, so every change comes with its reasoning:

- why this approach was chosen
- the main alternative, and the trade-off between them
- the question an interviewer would ask about it

Keep it to a few sentences per decision. Every statement about how a framework or tool behaves is checked against its documentation or a command you ran, with the source linked. Unchecked, it stays out of the walkthrough.

Every walkthrough also has at least one Mermaid diagram (a `mermaid` code block, which GitHub renders) of the flow the change adds or changes: a sequence diagram for calls between services, a state diagram for statuses, a flowchart for a decision. When the change alters existing behaviour, the diagram shows what changes, as a before and after or with the new steps marked. A few sentences under each diagram walk through it. The owner asked for this at Sprint 3's retro: diagrams are how they learn the logic of a pull request.

## Git, pull requests and the board

- Each task gets its own branch, `phase-<n>/<slug>`, for example `phase-0/catalog-health`, and becomes one pull request.
- Start each branch from the latest `main`, after the owner has merged the previous pull request.
- Commit messages follow Conventional Commits: `feat(catalog): …`, `ci: …`, `docs: …`.
- The pull request body contains `Closes #<issue>`, so merging closes the issue.
- Keep the task's card current on the GitHub Projects board: set it to In progress when work starts and to Review when the pull request opens. Merging closes the issue, and the board's workflow moves the card to Done.
- Each task's pull request also ticks that task's checkboxes in its plan, so the plan shows how far the phase has got. `docs/getting-started.md` explains how a fresh session finds where work stopped.
- A pull request merges only after CI passes, so `main` stays green.

## Architecture rules

- Each service reads and writes only its own database. It learns about other services' data through their APIs and Kafka events.
- Publish every event through the transactional outbox, and make every consumer idempotent.
- Events (`NewStore.Messaging`, ADR 0008):
  - To publish, call `IOutbox.Enqueue(event, topic, key)` in the same unit of work as the business change, then `SaveChangesAsync`. The key is the aggregate's id. Never produce an event to Kafka directly; the one exception is a stream (below).
  - To consume, write an `IIntegrationEventHandler<TEvent>` and register it with `AddMessaging<TContext>(m => m.AddHandler<TEvent, THandler>("topic"))`. The handler needs no idempotency code: it runs inside the inbox transaction, once per message id, and its writes commit with the inbox row.
  - The context's model calls `modelBuilder.AddOutbox()` and `modelBuilder.AddInbox()`, and the service's migration creates `outbox_messages` and `inbox_messages`. `AddTopic` creates topics at startup.
  - An event that another service consumes is a record in `NewStore.Contracts` (`src/Shared/Contracts/<Producer>/`), because the consumer picks the class by the CLR full name in the `type` header. The record holds its topic name and partition count as constants, and both ends declare the topic with them.
  - When several events share a topic, its name and partition count live in one static class named for the producer (`PaymentEvents`, `OrderEvents`), and the key is the aggregate's id. An event that has a topic to itself keeps the constants on the record, as `EditionSnapshot` does.
  - A consumer of a shared topic declares each event type on it that it doesn't handle with `m.AddIgnoredType<TEvent>(topic)`, as Payments does for `ShipmentRequested` and Delivery for `RefundRequested`. A declared type is skipped without a warning; a type nobody declared still logs a Warning, because it may be a contract the consumer should know.
  - `MessagingCleanupService` deletes published outbox rows one day after publishing and inbox rows after seven days (`Messaging:OutboxRetention`, `Messaging:InboxRetention`). A consumer that replays older messages raises the inbox retention first, or they are handled again.
  - A handler that calls another service lets `HttpRequestException` and timeouts propagate, or throws `TransientFailureException`. The consumer retries those without a limit, except an `HttpRequestException` with a 4xx status other than 408 and 429, which is permanent; any other exception is dead-lettered after `MaxHandlerAttempts`. A client behind a resilience pipeline converts Polly's `ExecutionRejectedException` (an open circuit, a timeout or a rate-limiter rejection) to `TransientFailureException`.
  - Kafka is in no readiness check, with one exception: `topics` is Unhealthy until `TopicCreator` has made the topics once (a latch, like the warm-up). `TopicCreator` runs in the background, so the host starts and `/health/live` answers without Kafka. The cost: a pod that starts during a Kafka outage stays unready and serves nothing until Kafka is back, while a pod that is already ready stays ready through an outage and keeps serving reads. Everything that produces (the relay, `IStreamProducer`) and every consumer waits for the topics. The relay's `outbox-relay` check fails only when the relay's loop stalls, never because Kafka is down (`OutboxRelayHealthCheck`). It is tagged `live`, and `/health/ready` runs only the checks without that tag (`MapDefaultEndpoints` gives it a predicate, because without one the middleware ["runs all registered health checks"](https://learn.microsoft.com/aspnet/core/host-and-deploy/health-checks#filter-health-checks)), so a stalled relay fails liveness only: the pod keeps serving until the kubelet restarts it (ADR 0034, the note of 2026-12-31).
  - A service that is slow on its first request (OpenID keys, its own token, connections) calls `AddReadinessWarmUp`: `/health/ready` is unhealthy until the warm-up has worked once, and after that readiness no longer depends on it. Orders does this. `WarmUp:Enabled=false` turns it off in a test.
- Streams (`NewStore.Messaging`, ADR 0022):
  - A stream is a high-frequency message that the next one replaces and that its producer can make again from its own state, such as the courier's positions on `delivery.positions`. Everything else is an event and goes through the outbox. A new stream needs its own decision record that says why losing one message is harmless.
  - To produce, call `IStreamProducer.ProduceAsync(topic, key, message, ct)`. It awaits Kafka's acknowledgement (the idempotent producer, `acks=all`) and throws when there is none. Work that must not be lost, such as the courier's last position, is marked done only after that acknowledgement.
  - To consume, write an `IStreamHandler<TMessage>` and register it with `m.AddStreamHandler<TMessage, THandler>(topic)`. It gets batches of up to `Messaging:StreamBatchSize` (200) messages or `Messaging:StreamBatchWindow` (200 ms), in a consumer group of its own, `<ClientId>.<topic>`, with no inbox and no dead-letter topic. Offsets are committed after the handler returns, a batch that throws is retried without a limit, and a message that can't be read is skipped.
  - So a stream handler is idempotent by a natural key (Delivery's: `ON CONFLICT DO NOTHING` on `(shipment_id, seq)`, and `WHERE last_seq < @seq`), and it never throws because of one bad message: it drops it and logs it.
  - A stream's record lives in the service that produces and consumes it, with its topic and partition constants, as `CourierPosition` does in Delivery. It moves to `NewStore.Contracts` when another service consumes it.
- Live updates (ADR 0023):
  - A SignalR hub is mapped under `/hubs/` in its service, accepts WebSockets only, and sets `CloseOnAuthenticationExpiration`. The gateway routes it as `/api/hubs/...`.
  - A browser client connects with WebSockets only and `skipNegotiation`, so instances behind the gateway need no sticky sessions. It calls its subscribe method again after every reconnect, because SignalR doesn't keep group membership across one, and it drops a message it has already shown by its sequence number.
  - A browser can't add `X-CSRF` to a WebSocket, so the gateway accepts a cookie-authenticated WebSocket upgrade under `/api/hubs/` by its `Origin` instead, which must be one of `Gateway:PublicOrigins`. Every other cookie request still needs `X-CSRF: 1`.
- The front door and telemetry (Phase 4; its plan builds these, and each rule holds from the task that adds it):
  - A browser reaches the app only through Nginx, at `https://localhost:8443` (ADR 0024). Nginx does what needs no knowledge of the user; anything that needs the session, the token or the route table belongs in the gateway. In the cluster a browser reaches the app only through the Gateway `newstore`. A new public path is an `HTTPRoute` in its service's chart.
  - The gateway believes `X-Forwarded-For` and `X-Forwarded-Proto` only from `Gateway:TrustedProxies` and `Gateway:TrustedNetworks`. A network is listed only where a NetworkPolicy limits who can open a connection to the gateway. Never set `ASPNETCORE_FORWARDEDHEADERS_ENABLED`, and never leave both of the middleware's known lists empty: that trusts every sender.
  - The trace id is the correlation id. Nginx (Envoy in the cluster) starts the trace and returns it as `X-Trace-Id`; no service makes, reads or logs an id of its own.
  - A trace that must survive a wait is continued from a stored `traceparent`, as the outbox row and Payments' payment attempt do (ADR 0026). The span that continues it links to the request that woke it.
  - A new gateway route for a scarce or costly action names a rate limiter policy. The client key is the user's `sub` or the address the trusted proxy reported, never a value from a header the client controls (ADR 0025).
  - A metric's tags are small fixed sets (a status, an outcome, a topic). An id (an order, a user, a trace) goes on a span, never on a metric. A duration is a histogram in seconds that declares its buckets.
  - Services send telemetry only to the collector (ADR 0003). Its configuration decides where each signal goes, and it reads consumer lag from Kafka itself, so a new service or consumer group needs no monitoring change (ADR 0027).
- A service validates tokens with `AddNewStoreAuth` and calls another service only through `AddServiceClient` (ADR 0012).
- Each service enforces its own permissions with authorization policies, in addition to the gateway's token check.
- Record any choice with a real trade-off as a decision record in `docs/adr/`. Check each claim about an alternative against its documentation before writing it, and link the page.
- When a change affects something the design describes, update `README.md` in the same change.

## Code

- Target .NET 10. The .NET 11 SDK (11.0.100) is also installed, and without a `global.json` `dotnet` uses the newest SDK, so `global.json` pins SDK 10.0.405. It also selects the Microsoft.Testing.Platform test runner, which xUnit 4 needs on the .NET 10 SDK. Upgrade the SDK, the `aspnet` image tag and the Microsoft.AspNetCore.* package versions together, so tests, containers and CI run the same runtime: SDK 10.0.405 ships runtime 10.0.16. Move to .NET 11 in one pull request (#92); until then Dependabot ignores major versions of the .NET packages, Npgsql and EFCore.NamingConventions.
- `Directory.Build.props` sets the target framework, nullable reference types, implicit usings and warnings as errors for every project, so project files leave these out.
- Package versions live only in `Directory.Packages.props`. A project's `PackageReference` has no `Version`.
- Migrations are generated code. The root `.editorconfig` marks `**/Migrations/*.cs` as generated, so migration files carry no pragmas and no per-folder `.editorconfig`.
- A service's `Program.cs` takes this shape (see ADR 0005). `migrate` and `seed` are one-shot commands: `RunDatabaseCommandsAsync` returns the exit code, and the host never starts. `migrate` applies pending migrations. `seed` calls the service's `IDatabaseSeeder<TContext>`, which must be safe to run every time. Arguments that start with `-` or `/` are configuration, not commands.

  ```csharp
  var builder = WebApplication.CreateBuilder(args);
  builder.AddServiceDefaults();
  builder.AddPostgresDatabase<CatalogDbContext>("Catalog");
  var app = builder.Build();
  if (await app.RunDatabaseCommandsAsync<CatalogDbContext>(args) is { } exitCode)
  {
      return exitCode;
  }
  app.MapDefaultEndpoints();
  app.Run();
  return 0;
  ```

- Errors are `application/problem+json` and every service serves `/openapi/v1.json` (ADR 0006). Call `MapDefaultEndpoints` before any other middleware.
- A library's `ActivitySource` and `Meter` are named `NewStore.<Something>`, so `AddServiceDefaults` collects them without a change.
- Each service is one project with feature folders. Split it into layers only when a real need appears, and record why.
- A service's Dockerfile copies the `.csproj` of every project it references, directly or not, before `dotnet restore`. A missing one fails `dotnet publish --no-restore` with NETSDK1004. Check it with `docker compose build <service>` whenever a project reference changes.

## Tests

- Run integration tests against the real PostgreSQL and Kafka a service uses, through Testcontainers. Pass the image tag to the builder, as in `new PostgreSqlBuilder("postgres:18.6")`. The parameterless constructor is obsolete, which fails the build.
- Test projects set `<OutputType>Exe</OutputType>` and `<Using Include="Xunit" />`. `NewStore.TestSupport` is a class library: it references `xunit.v3.extensibility.core`, because the umbrella `xunit.v3` package fails the build of a project that is not an executable.
- Use `NewStore.TestSupport` (`tests/Shared/`) and never copy a factory: `NewStoreAppFactory<Program>` starts a service, `PostgresServer` is one PostgreSQL container per test assembly (register it with `[assembly: AssemblyFixture(typeof(PostgresServer))]`) that hands each test class its own database, `KafkaServer` is one Kafka container per test assembly, registered the same way, and `WaitForSpanAsync` waits for an exported span. Each factory sees only its own spans.
- Every project must be listed in `NewStore.slnx`. CI compares the `.csproj` files on disk with the solution and fails on a difference, because `dotnet test --solution` silently skips an unlisted project.
- Pass `TestContext.Current.CancellationToken` to every call that accepts a token. Otherwise analyzer xUnit1051 fails the build.
- `WebApplicationFactory<Program>` uses the `Program` class that .NET 10 generates. Keep it generated: a hand-written `public partial class Program` trips an analyzer.

## Local stack

- Every container image runs on arm64, because the owner's Mac is Apple Silicon. Pin exact image tags in `compose.yaml`.
- Every Compose service has a memory limit, and the whole stack stays under 12 GB, read as 12 GiB (12,288 MiB). Phase 4 takes the limits from 10 GiB to 11.56 GiB and Community (Phase 8a, ADR 0039) to 12,096 MiB, so a later service needs room made for it first.
- The front door's certificate is made in the `nginx` container, in the volume `nginx-certs`: a self-signed one for `localhost` on the first start, and a new one when under 30 days are left (`web/nginx/05-certificate.sh`). A browser warns once per certificate. `docker compose down -v` removes the volume, so the next start makes a new certificate. To trust it with `curl`, copy it out: `docker compose cp nginx:/etc/nginx/certs/localhost.crt ./localhost.crt`, then `curl --cacert localhost.crt https://localhost:8443/...`.
- After you change a file that Compose mounts into a container (the collector's or a store's configuration, a dashboard), restart that service: `docker compose up -d` does not recreate a container for a changed file. Nginx's configuration is not mounted: it is in the image `web/Dockerfile` builds, so run `docker compose build nginx`, then `docker compose up -d`, which recreates a container whose image changed.
- A dashboard is a JSON file in `deploy/compose/grafana/dashboards/`; edit it in Grafana, export it, and commit the file. `check-dashboards.sh` fails on a metric name Prometheus does not have. On the cluster a dashboard is the same JSON file. `up.sh --only observability` loads it.
- Every .NET service in `compose.yaml` sets `init: true`, so Docker's init ([`docker-init`, backed by tini](https://docs.docker.com/reference/cli/docker/container/run/#init)) is PID 1 and `dotnet` is not. On the Mac's arm64, a .NET 10 process that is PID 1 doesn't exit after an unhandled exception: it spins at about 100% CPU, and `docker compose up --wait` hangs on a failed migrate job ([dotnet/runtime#118049](https://github.com/dotnet/runtime/issues/118049), fixed for .NET 12 in [dotnet/runtime#137998](https://github.com/dotnet/runtime/pull/137998); #136). With the init, the process exits with code 134 and `up --wait` names the job.
- Local-only credentials appear only in `compose.yaml`, `deploy/compose/`, the realm file and `appsettings.Development.json`: `postgres/postgres`, one `<service>/<service>` role per service, `admin/admin` for Keycloak, `test`/`test` for Floci, and the realm's client secrets (the realm file `deploy/helm/platform/files/newstore-realm.json` holds a placeholder for each, and `compose.yaml` and the tests' Keycloak containers set it to the client id) and sample users (username and password are the channel slug; the file is shared with the cluster). The FakePay key and secret are local-only too. Compose publishes every port on 127.0.0.1 only, so these credentials stay on the Mac.
- Media's local credentials: the database role `media/media` and the Keycloak client secret `media`.
- `media-worker` runs FFmpeg; it has no port.
- Delivery's local credentials: the database role `delivery/delivery`. Delivery calls no other service, so it has no Keycloak client.
- Delivery runs in three containers from one image: `delivery` and `delivery-b` (`Delivery:Role` Api) and `delivery-courier` (Courier). Only `delivery` publishes a port.
- Community's local credentials: the database role `community/community`. Community calls no other service, so it has no Keycloak client (ADR 0039).
- FakePay's local credentials: API key `fakepay`, webhook secret `fakepay-webhook`. Payments and FakePay both read them from Compose or `appsettings.Development.json`, never from `appsettings.json`.
- Host ports:

  | Port | What |
  |---|---|
  | 5432 | PostgreSQL |
  | 9094 | Kafka for the Mac. Containers use `kafka:9092`. |
  | 6379 | Redis |
  | 4566 | Floci, the local S3. Containers use `floci:4566`. |
  | 8180 | Keycloak |
  | 4317, 4318 | OpenTelemetry Collector (gRPC, HTTP) |
  | 3000 | Grafana |
  | 3100 | Loki |
  | 3200 | Tempo |
  | 9090 | Prometheus |
  | 8101 | Catalog in Compose |
  | 5101 | Catalog with `dotnet run` |
  | 8102 | Inventory in Compose |
  | 5102 | Inventory with `dotnet run` |
  | 8103 | Orders in Compose |
  | 5103 | Orders with `dotnet run` |
  | 8104 | Payments in Compose |
  | 5104 | Payments with `dotnet run` |
  | 8105 | FakePay in Compose. A browser reaches the checkout page here. |
  | 5105 | FakePay with `dotnet run` |
  | 8106 | Media in Compose |
  | 5106 | Media with `dotnet run` |
  | 8107 | Delivery in Compose (`delivery`; `delivery-b` and `delivery-courier` publish no port) |
  | 5107 | Delivery with `dotnet run` |
  | 8108 | Community in Compose |
  | 5108 | Community with `dotnet run` |
  | 8443 | Nginx in Compose: the browser's front door, HTTPS |
  | 8100 | Gateway in Compose, for tools with a bearer token |
  | 5100 | Gateway with `dotnet run` |

  Each new service takes the next number: 81NN in Compose and 51NN with `dotnet run`. The gateway's 8100 and 5100 are a deliberate exception, kept from when it was the front door: it takes the number before Catalog's. Nginx's 8443 is outside the scheme.

  Nginx is the front door: a browser talks only to `https://localhost:8443`. Nginx serves the app's files and passes `/api/`, `/auth/`, `/signin-oidc` and `/signout-callback-oidc` to the gateway, which keeps the sign-in, the session cookie and the routes (ADR 0024, ADR 0015). The gateway's 8100 is for tools that carry a bearer token (the load test, `curl`), and the service ports are for debugging with one.

## Cluster

Phase 5 runs the system on a kind cluster. Its plan (`docs/plans/2026-12-10-phase-5-kubernetes.md`) builds what this section names, and each rule holds from the task that adds it.

- **Compose is the daily stack; the cluster is for a session.** `deploy/kind/up.sh` creates the cluster and installs everything in order, and `deploy/kind/down.sh` deletes it. Compose and the cluster never run at the same time: they use the same ports and the same memory. `up.sh` refuses to start while the Compose project `newstore` has running containers. The commands (each exists from Phase 5 Task 1, `check-data.sh` from Task 4, `check-policies.sh` and `k6.sh` from Task 8, `check-stop.sh` from Task 9, `rollout-proof.sh`, `check-consumer-stop.sh` and `check-rollback.sh` from Task 10, `autoscaling-proof.sh` and `k6-front-door.sh` from Task 11):
  - `deploy/kind/up.sh [--values load|e2e] [--from <step>] [--only <step>]`: creates the registry and the cluster if missing, then installs each step with `helm upgrade --install` and waits; safe to run again. It prints the time each step took.
  - `deploy/kind/down.sh [--registry]`: deletes the cluster; with the flag, the registry container and its images too.
  - The cluster belongs to the checkout that created it: its control plane node bind-mounts that checkout's `deploy/kind/kubeadm-patches` (`up.sh` prints the path; ADR 0028). To work from another checkout or before deleting a worktree, recreate the cluster from the checkout you keep: `down.sh` there, then `up.sh` from the one you keep.
  - `deploy/kind/stop.sh` and `deploy/kind/start.sh`: stop the three node containers to free their memory, and start them again with everything on them (about a minute, ADR 0028). `start.sh` refuses to start beside Compose, as `up.sh` does.
  - `deploy/kind/images.sh`: builds every image with `docker compose build` and pushes it to the registry as `localhost:5001/newstore/<name>:<tag>`; its last line is the tag.
  - `deploy/kind/check-cluster.sh`: proves the nodes, the fence (with the API server's `GOMEMLIMIT`, ADR 0028), and `newstore`'s LimitRange, quota, pod security and default-deny policy by what each refuses (CI's `kind-smoke` runs it).
  - `deploy/kind/check-data.sh`: proves the secret store and the data layer from pods: every `ExternalSecret` synced, a role refused by another service's database, Redis's password and its memory bound, and that a pod without the client label cannot open Floci's, Postgres's, Kafka's or Redis's port (CI's `kind-smoke` runs it). A pod that `newstore`'s quota refuses is tried again for up to 6 minutes (`apply_within_quota` in `lib.sh`), because the autoscalers' extra copies share the quota.
  - `deploy/kind/check-policies.sh [--values load|e2e]`: for each line of `deploy/kind/paths.txt`, a throwaway pod with the caller's labels tries the callee's port; an `allow` line must connect and a `deny` line must not. It prints the table (CI's `kind-smoke` runs it). It first waits until every autoscaler is at its minimum: its probes share `newstore`'s quota with the autoscalers' extra copies (ADR 0035).
  - `deploy/kind/k6.sh <script> [-e NAME=value …]`: runs a script of `tests/load/` as the Job `k6` in `newstore`, follows its log and exits with its result; the cluster must be up with `--values load`. It first waits (up to 7 minutes) until every autoscaler is back at its minimum, because the Job's 512 MiB comes from the same quota headroom as the autoscalers' extra copies (ADR 0035).
  - `deploy/kind/k6-front-door.sh [--summary <file>] <script> [-e NAME=value …]`: runs the same script with the Job's environment (`deploy/kind/k6-job.yaml`) without the Job's own `STEADY_VUS` (`k6_front_door_env` in `lib.sh`), so its steady load gets the VUs CI's bound needs, from k6 in a container on the host's network, through `https://localhost:8443`, and exits with k6's code; `--summary` keeps k6's summary as JSON. kind's latency gate for `last-copy.js` runs here, with `LATENCY_BOUNDS=steady` and CI's steady bound: the burst's p99 is printed against 8 s and only warns when over (`report_latency` in `tests/load/lib.sh`; the owner, 2026-12-23). On a CPU model listed in `slow_cpu_models` (the AMD EPYC 7763) CI passes `LATENCY_BOUNDS=report` instead, so the steady bound and the drops only warn too, and correctness still gates; an unknown model gates (the owner, 2026-12-24; ADR 0036). The Job gates correctness only, because on GitHub's AWS-hosted runners the pod network between the gateway and the Job's pod stalls (ADR 0036, #261). On an AWS-hosted runner CI's Job step does not block: it prints the Job's result as a warning naming #261. Everywhere else, and when the runner's cloud cannot be read, it blocks.
  - `deploy/kind/autoscaling-proof.sh`: five HPAs read their metrics (KEDA makes Delivery's) and every autoscaler is at its minimum, checked from 45 s after the load test's Job ended, or at once when no Job ran; first a backlog on `delivery.positions` that Delivery cannot read yet (Kafka's producer tool, in transactions of 30 s, #292) takes Delivery from 2 to 3, and fails unless the lag, judged from the HPA's own status, asks for the third copy, whether or not CPU asked first; then 200 searches a second through the front door take an HTTP service from 2 to 3 copies (in this order, so the HTTP services' third copies do not hold the quota Delivery's needs); every autoscaled Deployment returns to 2 (ADR 0035; CI's `kind-autoscale` runs it on a cluster of its own, right after `up.sh`, so no Job ran there; in `kind-smoke`, after the load test, it took about 12 minutes, most of it two waits for the HPAs' 300 s window). `kind-smoke` still waits, after its load test and before its rolling restart, until every autoscaler is at its minimum, from 45 s after the Job ended, so the surge pods have room in the quota. A run that fails or is stopped clears the backlog it made, or says to run `deploy/kind/autoscaling-proof.sh --clear`.
  - `deploy/kind/check-stop.sh <namespace> <deployment> [<pod>]`: deletes one of the workload's pods and proves it is gone within 15 s, with the host's shutdown line in its log, and that its replacement becomes ready (CI's `kind-smoke` runs it for the courier and the worker).
  - The three proofs under a steady load (ADR 0034): each runs `tests/load/rollout.js` (50 searches a second for 120 s through `https://localhost:8443`) with k6 in a container on the host's network, and fails on one failed request or one 5xx, and on one dropped arrival everywhere but in the drain, where dropped arrivals are a warning (#258; the owner, 2026-12-30). The cluster must be up with `--values load`. CI's `kind-smoke` runs all three on every pull request, `rollout-proof.sh` without `--drain`.
    - `deploy/kind/rollout-proof.sh [--drain]`: a rolling restart of `gateway` and `catalog`, and with `--drain` a drain of `newstore-worker2`. It refuses to start unless every workload whose budget allows one copy down has two ready copies; it fails when a consumer group still lags after 2 minutes or a container restarted (and prints why). With `--drain` it refuses to drain unless `newstore-worker` has room for the largest budgeted pod on `newstore-worker2` (exit 3, "no room: placement"), prints each eviction a budget refused, and exits 4 when the drain times out. It prints k6's counts on every run (`judge_load` in `lib.sh`): requests, failed, 5xx, dropped arrivals of all arrivals, the slowest request. With `--drain` dropped arrivals do not fail it: they are a warning that names #258, the count, the slowest request and the runner's cloud and CPU model, because on GitHub's runners the drain starves the runner's CPU and k6 drops arrivals while no request fails (ADR 0034, the note of 2026-12-30). The drain is not a gate: `nightly.yml`'s job `kind-drain` runs it on a fresh cluster, because a drain leaves `newstore-worker` too full for another, and only when the workflow is started by hand (`workflow_dispatch`: `gh workflow run nightly`), not on its schedule: of 12 runs 3 measured a drain, because the pods of the drained worker rarely fit on the kept one (#333; the owner, 2026-12-30).
    - `deploy/kind/check-consumer-stop.sh`: deletes a pod of `orders` and of `delivery`; each leaves its consumer groups within 5 s of being gone, and Delivery's other copy keeps consuming positions.
    - `deploy/kind/check-rollback.sh`: upgrades `catalog` with a readiness path that answers 404, with `--wait --rollback-on-failure`; the old pods keep serving and Helm puts the previous revision back.
- **One task at a time owns the Mac's cluster;** the plan says which. A task that does not own it checks its work with `helm lint`, `helm template`, kubeconform and the kind jobs in CI, where every pull request gets a cluster of its own.
- **Other projects on the Mac are never touched.** Never stop, restart or remove a container of `sql-labs` or `azure-local`.
- **The fence.** Each node's allocatable memory is cut down (1,536 MiB of pods on the control plane node, 5,120 MiB on each worker), so the cluster cannot take more than about 11.9 GiB whatever the limits say. Never raise a node's share, and never remove the reservation from `deploy/kind/cluster.yaml`.
- **The memory rule.** The sum of memory requests plus Kubernetes itself stays under 12 GiB, and the sum of limits under 15,053 MiB (about 14.70 GiB; 14,541 until the Envoy Gateway controller got its second copy, ADR 0032, then 14,797 until catalog got 256 MiB and 14,925 until Tempo got 512 MiB, ADR 0035). `deploy/helm/tests/check-budget.sh` adds them up and fails CI above either, so a new pod needs room made for it first. A .NET pod's memory request equals its limit, and it has a CPU request and no CPU limit. When a pod is OOM-killed, raise its limit and change the budget table in the same pull request; for Redis, lower its `maxmemory` first, because Redis's memory follows its bound and a higher limit counts against the budget (the owner, 2026-12-31; ADR 0043). A change that would remove the second copies of the request path stops and goes to the owner.
- **No newstore pod runs on the control plane node.** Its taint stays.
- **Version pins live in `deploy/kind/versions.env` and nowhere else.** A pin is the newest release that is at least two weeks old, unless a newer one fixes something we need; say which in the pull request. Every image has `linux/arm64` (the Mac) and `linux/amd64` (CI): `deploy/kind/check-images.sh` checks every pin, and every image an add-on chart names at its pin, with `docker buildx imagetools inspect`.
- **Nothing is installed on the Mac for the cluster** beyond kind, Helm and kubectl. Any other tool (kubeconform, k6) runs in a container or as a chart in the cluster.
- **No secret value in git, a values file included.** A secret is a key in the secret store and an `ExternalSecret` in `deploy/helm/platform/`; the seed Job creates the key with a random value once and never changes it (ADR 0031). A chart names the Secret it reads and never holds a value. A new database is one row of `postgres.roles` in `deploy/helm/platform/values.yaml`: its role, its database, its password and its workloads' connection strings follow. `deploy/helm/tests/check-secrets.sh` fails CI on a value. The realm's sample users and Floci's fixed access key (`test`/`test`, which `up.sh` makes as `stubs/floci-credentials`) are test data and the only exceptions.
- **Images** are pushed to the local registry as `localhost:5001/newstore/<name>:<git short sha>`. A chart never uses `latest` or `local`.
- **A service's chart is `deploy/helm/services/<name>/`: values and one include.** Probes, the shutdown sequence, the security context and the network policy come from the library chart `deploy/helm/newstore-service/`; change them there, for every service at once. A service chart takes the library as a `file://` dependency, which `helm dependency update` copies into its ignored `charts/` directory; the scripts run it, so after editing the library run `deploy/helm/tests/check-charts.sh` (lint, kubeconform and the chart's `<name>.assert.jq`), not a bare `helm template`. A copied value of an upstream chart has a comment that says why it is there.
- **A service with two roles is one chart with two workloads and one migration** (`media` and `media-worker`, `delivery` and `delivery-courier`). A workload that must write files besides `/tmp` lists an `emptyDirs` entry with a `sizeLimit` (the root filesystem stays read-only); a migration that needs another image or more memory sets `migration.image` or `migration.resources`.
- **Network policies deny by default.** A new call between services is a line in the callee's `callers` and a line in `deploy/kind/paths.txt`. The gateway may trust a network of proxies only where a policy limits who can connect to it.
- **Every service must be safe as two copies.** A new background loop comes with a test that runs two hosts on one database. A workload has an HPA or a KEDA `ScaledObject`, never both, and a consumer's maximum is the partition count of the smallest topic it reads. A new workload with a database gets a row in `postgres.roles` with its pool size; `check-budget.sh` fails when the sum passes `max_connections`.
- **The same tests, unchanged.** A check moves to the cluster by changing where it looks, not what it asserts. A threshold changes only with measurements and the owner's word.
- **Ports on the Mac,** all on 127.0.0.1: 8443 (the Gateway, HTTPS), 8180 (Keycloak, through the Gateway), 4566 (Floci), 8105 (FakePay), 3000 (Grafana), 9090 (Prometheus) and 5001 (the registry). No service has a port of its own on the cluster: use `kubectl port-forward`, as an operator would. It connects to a pod whatever its NetworkPolicy says (measured, ADR 0028), so a check that must go through a policy runs from a pod instead.

## Commands

- Build: `dotnet build NewStore.slnx`
- Test everything: `dotnet test --solution NewStore.slnx` (needs Docker running, for Testcontainers)
- Media's tests run FFmpeg: `brew install ffmpeg` on the Mac; CI installs Ubuntu's package.
- The 1 GB upload test (minutes, needs FFmpeg and a few GiB of free disk; `Explicit`, so the full run skips it): `dotnet test --project tests/Media.Tests --explicit only --filter-method "*A_1_GB_upload_becomes_playable" --output Detailed`. xUnit v3's `--explicit` option "change[s] the way explicit tests are handled" ([xUnit.net, MTP](https://xunit.net/docs/getting-started/v3/microsoft-testing-platform)); `dotnet test --project tests/Media.Tests --help` lists its values (`only` runs only explicit tests). `--output` sets the output verbosity ([dotnet test, MTP](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-test-mtp)); measured, the stage times show only with `Detailed`. `.github/workflows/nightly.yml` runs it every night at 02:30 UTC (`schedule` runs only on the default branch) and on `gh workflow run nightly`, which works once the file is on the default branch; after that it can also target another branch ([GitHub, `workflow_dispatch` and `schedule`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)).
- One test: `dotnet test --project tests/Catalog.Tests --filter-method "*<TestName>"`
- Grafana: http://localhost:3000, no sign-in. Its data sources (`prometheus`, `loki`, `tempo`) come from `deploy/compose/grafana/provisioning/`, and a store's own API is reachable through `http://localhost:3000/api/datasources/proxy/uid/<id>/…`.
- Start the local stack: `docker compose up -d --wait`. Stop it: `docker compose down`. Wipe its data: `docker compose down -v`.
- After you pull a change that adds a service, a database role or a realm client, run `docker compose down -v` once. The `-v` is for PostgreSQL: it runs its init scripts (`init.sql` creates each service's database and role) only when the data directory is empty ([postgres image](https://hub.docker.com/_/postgres), "Initialization scripts"), and that directory is the named volume `postgres-data`, which `down` removes only with `-v` ("Remove named volumes declared in the "volumes" section of the Compose file", [docker compose down](https://docs.docker.com/reference/cli/docker/compose/down/)). Keycloak needs only the `down`: `compose.yaml` gives it no volume (only the realm file, mounted read-only), so `start-dev` keeps the realm in its default database inside the container ("By default, the server uses the `dev-file` database.", [Keycloak databases](https://www.keycloak.org/server/db)), and `down` removes the container. A Keycloak container that is still there keeps the old realm, because `--import-realm` skips a realm that already exists ("If a realm already exists in the server, the import operation is skipped.", [Keycloak import and export](https://www.keycloak.org/server/importExport)), and `docker compose up` alone recreates a container only when "the service's configuration or image was changed after the container's creation" ([docker compose up](https://docs.docker.com/reference/cli/docker/compose/up/)), which a new realm file is not. Without it a stack from before the change misses the new database or client ([#136](https://github.com/infinitywalletwar/newstore/issues/136)).
- Build the Catalog image: `docker compose build catalog`
- Add a migration: `ASPNETCORE_ENVIRONMENT=Development dotnet ef migrations add <Name> --project src/Services/<Service>` (the local tool is pinned in `.config/dotnet-tools.json`; the environment variable makes the design-time host read `appsettings.Development.json`).
- Apply migrations in the stack: `docker compose up -d --wait` runs the one-shot `catalog-migrate` job before `catalog` starts, and `--wait` succeeds although that job exits.
- Run the last-copy load test (1000 buyers, 10 copies; see `tests/load/README.md`): `docker compose -f compose.yaml -f compose.load.yaml up -d --wait`, then `docker compose -f compose.yaml -f compose.load.yaml run --rm k6`. The k6 script goes through the gateway and pays through FakePay. The overlay shortens Inventory's reservation TTL, switches on FakePay's test endpoints and lets the k6 client in at the gateway, Orders and Inventory, so use it for this test only. CI's `compose-smoke` gates its latency (`P99_MS=3500`, `BURST_P99_MS=8000`, no dropped arrival) on every runner but a CPU model listed in `slow_cpu_models` (`tests/load/lib.sh`; the AMD EPYC 7763), where it runs `LATENCY_BOUNDS=report`: correctness still gates, and the latency only warns (the owner, 2026-12-23; ADR 0036). An unknown model gates.
- Browser tests (`tests/e2e`, Playwright, CI only: the owner's rule is no browser on the Mac): `checkout.spec.ts`, `delivery.spec.ts` and `trace.spec.ts` run in Chromium and `video.spec.ts` in Chrome (Chromium lacks some codecs). `trace.spec.ts` buys a DVD and reads its trace and logs through Grafana (http://localhost:3000). A pull request runs them on the cluster: CI's `kind-e2e` job installs it with `deploy/kind/up.sh --values e2e`, makes `tests/e2e/fixtures/` with the worker image's FFmpeg, then runs `cd tests/e2e && npm ci && npx playwright install --with-deps chromium chrome && npx playwright test` against `https://localhost:8443`, then `check-dashboards.sh` and `flood.sh`. Compose's run is `nightly.yml`'s `e2e` job, every night and on `gh workflow run nightly`, against `docker compose up -d --wait`. `delivery.spec.ts` needs the courier's trip short: the e2e values (`deploy/helm/services/delivery/values-e2e.yaml`) and `compose.e2e.yaml` shorten it to 30 s, so use them for that test only (`docker compose -f compose.yaml -f compose.e2e.yaml up -d --wait`). Type-check it without a browser: `cd tests/e2e && npm ci --ignore-scripts && npx tsc --noEmit`.
- Seed a database: `docker compose up -d --wait` also runs `seed` in the `catalog-migrate` job (the command is `migrate seed`). Against a local database: `dotnet run --project src/Services/Catalog -- seed`.
- The web app, in `web/` (Node 26.12.1; React, ADR 0037; its rules are in `web/ARCHITECTURE.md`): `npm ci --ignore-scripts` (the lock file is the list, and no package's install script runs: ADR 0037), `npm run lint`, `npm run format:check`, `npm test` (Vitest in jsdom, no browser needed) and `npm run build` (type-checks, bundles, and fails when the first load passes 500 kB or contains Leaflet, hls.js or the SignalR client). `npm run start:mock` serves the app on http://localhost:4201 from fixtures, with no service running (`web/README.md` lists its addresses and the `?mock=` flags); it is for looking at a page, never proof. `npm start` is the Vite dev server on https://localhost:4200, proxying `/api`, `/auth` and the sign-in callbacks to the front door on https://localhost:8443; the stack must be up. `tests/e2e` is the contract of the web app: keep every `data-testid` it uses (`web/ARCHITECTURE.md` has the list) and do not edit the specs to fit a page.
- Run a service from the IDE against the stack: `dotnet run --project src/Services/Catalog` (http://localhost:5101)
- The cluster (Phase 5; the "Cluster" section has every script). Stop Compose first (`docker compose down`): `up.sh` refuses to start beside it.
  - Start it, or bring it up to date after a change: `deploy/kind/up.sh` (it prints each step's time; 13 to 18 minutes in CI, runs 51379330021 and 51391140167). `--values load` (the load test and the proofs) or `--values e2e` (the browser tests) adds each chart's test values; CI picks one per job and never switches. `deploy/kind/up.sh --only services` rebuilds the images and upgrades every service's release.
  - Delete it: `deploy/kind/down.sh` (`--registry` removes the local registry and its images too). Free its memory for a while and keep everything: `deploy/kind/stop.sh`, then `deploy/kind/start.sh`.
  - Reach it: the app at `https://localhost:8443`, Keycloak at `http://localhost:8180`, Grafana at `http://localhost:3000`. To trust the front door with `curl`, copy the cluster's CA: `kubectl get secret newstore-ca -n cert-manager -o jsonpath='{.data.tls\.crt}' | base64 -d > ca.crt`, then `curl --cacert ca.crt https://localhost:8443/healthz`. One service: `kubectl -n newstore port-forward svc/catalog 8101:8080`.
  - The smoke checks against it, as `kind-smoke` runs them: `tests/smoke/front-door.sh https://localhost:8443 ca.crt`, `tests/smoke/routing.sh https://localhost:8443 ca.crt`, `tests/smoke/seed.sh https://localhost:8443/api http://localhost:4566 ca.crt`.
  - Look and undo: `kubectl -n newstore get pods -o wide`, `kubectl -n newstore logs deploy/<name>`, `helm -n newstore history <release>`, `helm -n newstore rollback <release>` (to the previous revision; name a revision to pick another. Each service is its own release, `deploy/kind/services.txt`; FakePay's is in `stubs`).
  - The chart checks, without a cluster (CI's `charts` job): `deploy/helm/tests/check-charts.sh`, `check-budget.sh`, `check-secrets.sh`.
