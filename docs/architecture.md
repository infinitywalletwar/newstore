# Architecture

The [README](../README.md) shows the system, the calls and events between services, and its three main flows as diagrams, with a short table of services. This document holds the details: each service's job, what the services share, the system on Kubernetes, Community, and the repository layout. Why each choice was made is in the [decision records](adr/) and in [Decisions so far](decisions.md#decisions-so-far).

## Services

Each service is an ASP.NET Core app with its own PostgreSQL database, accessed through EF Core. A service reads and changes only its own data. Other services learn about that data through its API or its Kafka events.

| Service | Owns | Job |
|---------|------|-----|
| Gateway (YARP) | user sessions, in Redis | The backend-for-frontend: signs the browser in, keeps its tokens on the server and forwards API calls with the user's access token. From Phase 4 it also limits request rates, by user, and trusts Nginx alone for the request's scheme and the client's address. From Phase 8a it also limits reporting views and liking or subscribing, and names an anonymous viewer to Community by a key made from that address and the `User-Agent`. |
| Nginx (from Phase 4) | the certificate it makes for itself | The front door: ends HTTPS, serves the web app, passes `/api`, `/auth` and the two sign-in callbacks to the gateway, and starts each request's trace. The trace id, returned as `X-Trace-Id`, is the correlation id. It's off-the-shelf software with our configuration. |
| Catalog | channels, video details and whether each video is a draft or published, a read copy of editions, a read copy of Community's counts | Browsing, search and channel pages, with each video's counts and the popular order, and the creator's own channel and videos: reading them, drafts included, and editing their name, title and description. A channel's slug never changes. |
| Media | uploads, processing jobs, files in S3, the owners of digital copies (from Inventory's events) | Upload links, FFmpeg conversion to HLS in a worker container of its own, download links. |
| Inventory | editions, stock, reservations, copies | Reservations and copy numbers. This is where the last copy is decided. |
| Orders | orders | Runs the checkout saga. |
| Payments | payment attempts | Talks to the payment provider and handles its callbacks idempotently. |
| Delivery | shipments, position history, the couriers' leases | Shipments, tracking and the SignalR hub for live maps. It runs as two API instances behind the gateway. |
| Delivery courier | nothing of its own: it leases shipments in Delivery's database | A third container of Delivery's image, beside the two API instances (`Delivery:Role` Courier), that drives the simulated couriers and produces their positions straight to Kafka (ADR 0022). |
| Keycloak | users, service clients | Sign-in, and tokens for calls between services. It's off-the-shelf software, not our code. |
| FakePay | payment sessions, in memory | A stand-in for a hosted payment page until Stripe test mode in Phase 7. A test double, not part of the store. |
| Community (from Phase 8; partly built) | reactions, subscriptions, view counts and a read copy of videos and channels (from Catalog's events); planned: comments, reviews, watch history and lists, notifications, and a read copy of who owns which copy (from Inventory's) | The social side of the site. It calls no service, and no service calls it: the gateway forwards the browser's requests to it. Watching and buying work without it. |

## Cross-cutting

- **Sign-in and permissions:** the gateway is a backend-for-frontend (BFF). It signs the browser in to Keycloak with the authorization code flow and PKCE, keeps the tokens on the server, and gives the browser only an HttpOnly session cookie. It adds the user's access token to each API call it forwards. Each service checks the token itself and enforces its own permissions with ASP.NET Core authorization policies, for example "a creator can change only their own editions". A service that calls another sends its own token, from the client credentials grant, and the callee names the callers it accepts.
- **Caching:** Redis, through HybridCache, for catalog reads. Redis is also the SignalR backplane when Delivery runs as several instances. The same Redis keeps the gateway's sessions and Community's views, within a bound of 128 MiB in Compose and 80 MiB on the cluster. At the bound, keys with a TTL go first, so Community's view buffer and the gateway's key ring are never evicted. Redis refuses new data only once no key with a TTL is left, and Community's buffer can bring it there only while its flush fails (ADR 0043). By then every session has been evicted, so every user is signed out and no one can sign in. Views are dropped, and a batch a failed flush left cannot be taken again, so the state needs an operator until #343.
- **Monitoring:** every service sends metrics, logs and traces with OpenTelemetry to an OpenTelemetry Collector. The collector forwards them over OTLP to Prometheus, Loki and Tempo, and Grafana shows all three from files in the repository. The collector also reads each consumer group's lag from Kafka. A single purchase, from the Pay click to the copy number and the shipment, appears as one trace across every service that takes part in it: Payments keeps the Pay click's trace with the payment and continues it when the provider calls back (ADR 0026).
- **Rate limits:** the gateway limits every client with a token bucket, and with a stricter sliding window each for buying (`checkout`, 10 a minute), reporting a view (`view`, 30) and liking or subscribing (`social`, 60). The key is the signed-in user, or the address Nginx reported for an anonymous visitor. A refusal is a 429 problem; the token bucket's also says when to retry, in `Retry-After`, while the sliding window's does not (ADR 0025).
- **Live updates:** see [Live delivery tracking](../README.md#live-delivery-tracking) in the README.
- **Front door:** Nginx handles HTTPS and serves the web app, then passes `/api`, `/auth`, the two sign-in callbacks and WebSocket traffic to the YARP gateway. It does what needs no knowledge of the user: TLS, static files with cache headers, security headers, a body-size limit, and the start of the trace. The gateway keeps what does: the session, the tokens, CSRF, the routes and the rate limits (ADR 0024). Locally the certificate is self-signed and made inside the Nginx container, so nothing is installed on the Mac.

## On Kubernetes (from Phase 5)

Phase 5 runs the same services on a kind cluster, built the way production teams run one and sized for a laptop. Its plan builds what this section describes. Compose stays the stack for daily work; the cluster is started for a session and deleted after it, like AWS in Phase 6.

```mermaid
flowchart TB
    Browser["Browser on the Mac"]
    Envoy["Envoy Gateway: the Gateway, TLS, the trace's start"]
    subgraph nsApp["newstore"]
        Web["web: Nginx, files only x2"]
        BFF["gateway: YARP BFF x2"]
        Svc["catalog x2, inventory x2, orders x2, payments, media, delivery x2, community;<br/>media-worker and delivery-courier, which have no port"]
    end
    subgraph nsData["data"]
        PG[("Postgres: CloudNativePG")]
        Kafka[("Kafka: Strimzi")]
        Redis[("Redis")]
    end
    KC["identity: Keycloak"]
    Stubs["stubs: Floci (S3 and the secret store), FakePay"]
    Obs["observability: two collectors, Prometheus, Loki, Tempo, Grafana"]
    Browser -- "https://localhost:8443" --> Envoy
    Browser -. "4566: S3; 8105: the payment page" .-> Stubs
    Envoy -- "/" --> Web
    Envoy -- "/api, /auth, sign-in callbacks" --> BFF
    Envoy -. "8180: sign-in page" .-> KC
    BFF --> Svc
    Svc --> PG
    Svc <--> Kafka
    BFF & Svc --> Redis
    nsApp -.-> Obs
```

Not drawn: the gateway and the services get keys and tokens from Keycloak, Payments calls FakePay, and Media and its worker use Floci's S3 (`deploy/kind/paths.txt`). Community runs as one copy on kind, where two did not fit the memory and connection budgets; two are planned for the cloud in Phase 6 (ADR 0039).

The browser reaches the app through one thing in the cluster, the Envoy proxy. Floci's S3 and FakePay's page, which stand in for outside services, have ports of their own on the Mac, as do Grafana and Prometheus. Each namespace is a trust zone, and a network policy says who may call whom.

- **Cluster:** kind with one control plane node and two workers, on Kubernetes 1.34. Two workers make a node drain, a disruption budget and a spread constraint real. Each node's allocatable memory is cut down, so the cluster can never take more than about 12 GiB, whatever the pods' limits say (ADR 0028).
- **State:** operators run it. CloudNativePG runs one Postgres instance with a database and a role per service, as ADR 0002 has it; a `pg_hba` rule lets a role connect only to the database of its own name (ADR 0030). Strimzi runs one Kafka node, and the services still create their own topics. Redis is one plain Deployment. Each is one instance on the Mac; the count is a value for EKS.
- **Front door:** Envoy Gateway, through the Gateway API, takes over what ADR 0024 gave Nginx: TLS (with a certificate cert-manager issues and renews), the security headers, the body limit, the edge's own error bodies and the start of the trace. A small Nginx pod only serves the app's files. The YARP gateway is unchanged. It trusts forwarded headers from the pod network, and a network policy lets only the Envoy pods connect to it. In telemetry both stacks' front doors are named `front-door` (ADR 0032).
- **Configuration and secrets:** non-secret settings are a ConfigMap per service, loaded as the same `Section__Key` variables as Compose. A secret is made once, with a random value, in a secret store (Floci's Secrets Manager on kind, AWS Secrets Manager in Phase 6). External Secrets copies it into ordinary Secrets, so Postgres and a service get the same password and git holds no value. Rotation is by hand: a new value in the store, a refresh, then a rollout (ADR 0031).
- **Deploys:** every service is its own Helm release on one shared library chart, so a service deploys and rolls back alone. A migration runs as a hook Job before the pods are replaced; if it fails, the release fails and the old pods keep serving. One script installs everything in order. There is no GitOps controller yet.
- **Health and shutdown:** startup and liveness probes call `/health/live`, which runs the checks tagged `live` (the process and its background loops), and readiness calls `/health/ready`, which runs every other check (what a request needs). A pod sleeps 5 s before it stops, then has 30 s to finish requests, commit its Kafka offsets and close, and at most 3 s more to send its last telemetry, inside a 45 s grace period. A rolling update removes no pod before its replacement is ready, a test on every pull request proves that a rolling restart drops no request, and a job started by hand drains a node under the same load, where a dropped arrival only warns and a failed request still fails (ADR 0034).
- **Scaling:** the services on the request path run as two copies. The HTTP services scale on CPU with an HPA (Inventory's maximum is 2 on kind since Community came, ADR 0035), and Delivery scales on the lag of the positions stream with KEDA, up to the partition count of its smallest topic. The last-copy test passes with two copies of Orders and of Inventory, which shows that correctness lives in Postgres and not in one process.
- **Monitoring:** the same stores and dashboards as Compose. Prometheus also scrapes what cannot push (the cluster's own state, the operators), and a second collector on each node reads the logs of pods that do not speak OTLP. A third dashboard shows the cluster: restarts, OOM kills, throttling and pending pods.

## Community (from Phase 8)

Phase 8 adds one service, Community, for everything a viewer does besides watching and buying. Community is partly built so far: its container (256 MiB in Compose, which takes the stack's limits to 12,096 MiB, and one copy of 256 MiB on the kind cluster; ADR 0039), its database with the outbox, the inbox and a copy of Catalog's videos and channels kept from Catalog's snapshots (ADR 0042), likes and dislikes, subscriptions with their feed, and views through a buffer in Redis (ADR 0041), each with its counters, reachable through the gateway's routes; and the stats pass, which publishes the counters that changed at most once a second (ADR 0040). The rest of this section describes the plan; Catalog's snapshots, Community's copy of them, its likes, subscriptions and views, and the publishing of its counts are built, and so is Catalog's copy of the counts, on its cards and pages and in `sort=popular`.

```mermaid
flowchart TB
    Web[React app] --> Gateway[YARP gateway]
    Gateway --> Community
    Gateway --> Catalog
    Inventory -- "copy assigned" --> T3[["inventory.copies"]]
    T3 -. "planned" .-> Community
    Catalog -- "video and channel snapshots" --> T1[["catalog.snapshots"]] --> Community
    Community --> DB[(community database)]
    Community --> Redis[(Redis: view memory and buffer)]
    Community -- "video and channel stats" --> T2[["community.stats"]]
    T2 -- "the counts on cards and pages" --> Catalog
```

Solid arrows are built; the dashed one is planned: Community's copy of who owns which copy, from `inventory.copies`.

The gateway sends a browser's social calls to Community and everything else where it goes today. Catalog and Community talk only through Kafka: Catalog tells Community what exists, and Community tells Catalog the counts.

- **One service, not three and not Catalog:** putting likes and comments into Catalog would tie watching to them, and three services do not fit the cluster's memory. Inside Community the code is split by folder, so that cutting one part out later is a move, not a rewrite.
- **Counts on a card:** Community publishes a snapshot of a video's counts at most once a second, and Catalog stores the newest, as it stores Inventory's edition snapshots (ADR 0011, ADR 0040). A home page of 20 cards is one request to Catalog, and with Community down the cards show the last known counts. What is the viewer's own (did I like it, am I subscribed) is one separate call from the video page.
- **What a video is:** Catalog publishes a snapshot of a video and of a channel with every change, and Community keeps a copy. Community asks Catalog nothing, so a like does not wait for Catalog. Each write commits its row's snapshot with the change, and a pass every 10 seconds sends the rows no write has touched, such as the seed's, or every row again for a consumer that starts late (ADR 0042).
- **Lists of videos:** Community decides which videos and in which order (a feed, the history, Watch later) and returns ids. Catalog turns up to 50 ids into cards and leaves out any video that is not public, so a private or removed video can't show in a list whatever Community still holds.
- **Views and likes are counted differently:** a like is a row in PostgreSQL, written in one transaction with its counter, and is never lost. A view is remembered in Redis for 30 minutes and added to PostgreSQL by a background pass every 5 seconds, so a Redis restart can lose 5 seconds of views.
- **Notifications:** a new video writes one row per subscriber (fan-out on write).
- **Never in the money path:** the reserve, pay and confirm calls don't know Community exists.

## Repository layout

The starting layout. Change it, and record why, if a better one appears.

```
newstore/
├── README.md         the overview: what newstore is, the system and its flows, how to run it, the stack
├── AGENTS.md         guidance for AI coding agents
├── .claude/rules/    the rules for agents that hold in one area each (dotnet, messaging, front-door, telemetry, local-stack, cluster, web)
├── compose.yaml      the local stack, so `docker compose up` works from the root
├── src/
│   ├── Gateway/
│   │   NewStore.Gateway: Auth/ (OIDC sign-in, session cookie in Redis, CSRF header), Proxy/ (YARP routes, access-token transform), Redis/
│   ├── Services/     one folder per service; Catalog: Channels/, Videos/, Editions/, Caching/, Seed/ (sample-catalog.json), Snapshots/, Stats/ (Community's counts)
│   │                 Orders: Orders/ (buy, pay, my copies), Clients/ (Inventory and Payments), Saga/ (the handlers of Payments' events)
│   │                 Media: Storage/ (the two S3 clients, bucket setup, object keys), Uploads/ (resumable multipart uploads, expiry), Clients/ (Catalog)
│   │                 Media: Processing/ (the jobs table with a lease, FFmpeg and ffprobe, the worker), Seed/ (the HLS sample, sample-videos.json)
│   │                 Delivery: Shipments/ (the shipment from Orders' event, the REST API, the warehouse), Courier/ (the lease, the timeline,
│   │                 producing positions), Tracking/ (the positions stream, the SignalR hub); one image, three containers: two API instances and the courier
│   ├── Fakes/        stand-ins for outside services; FakePay: a hosted-checkout page and signed webhooks (not part of the store)
│   └── Shared/       outbox, Kafka and OpenTelemetry setup
│       ├── Messaging/    NewStore.Messaging: the outbox, the relay, the idempotent consumer, topics, and streams
│       └── Contracts/    NewStore.Contracts: the events other services consume, one folder per producer
├── web/              the React app (ADR 0037); web/ARCHITECTURE.md is its map and web/README.md says how to run it
│   src/: app/ (the shell, the routes), api/ (the HTTP client with the CSRF header, JSON types, endpoints, query keys), auth/ (session
│   state, the signed-in guard), ui/ (the design system's components), pages/ (one folder per page), maps/ (the Leaflet map with
│   OpenStreetMap tiles), delivery/ (the checkout form with the pin), shipments/ (shipment statuses), editions/ (an edition's
│   state as its creator sees it)
│   docs/ (design notes: creator-tools.md, the creator's pages and a channel's page)
│   mock/ (a dev-only mock API for `npm run start:mock`), build/ (the first-load budget and the contrast of the design's colours)
│   Dockerfile (two targets: front-door, Compose's Nginx, and files, the cluster's files-only Nginx) and nginx/ (the front door's
│   configuration, its security headers, the script that makes its certificate, and files.conf for the cluster)
├── .github/          workflows/ci.yml (every pull request: build-test, web, charts, compose-smoke, kind-smoke, kind-autoscale,
│                     kind-e2e), workflows/nightly.yml (nightly and on demand: the 1 GB upload and Compose's browser tests;
│                     on demand only: the node drain on kind), actions/kind-up/ (the kind jobs' shared start: the pinned
│                     kind and Helm, then up.sh)
├── compose.load.yaml overlay for the k6 load test: a short reservation TTL, FakePay's test endpoints and the k6 service
├── compose.e2e.yaml  overlay for the nightly e2e job, Compose's browser tests: the courier's trip takes 30 s instead of 5 minutes
├── tests/            unit, integration, contract and load tests
│   ├── load/         k6 scripts and how to run them
│   ├── smoke/        the smoke checks as scripts that take the stack's address, Compose's or the cluster's: the front door,
│   │                 routing, the seed, a service token, telemetry and the flood
│   ├── e2e/          Playwright, with a README.md on how it runs (CI only: on the cluster in kind-e2e, on Compose every night): a new buyer buys a copy in Chromium, a buyer of a DVD watches the courier deliver it, and one purchase is one trace in Grafana; a creator uploads a video that plays in Chrome, and a broken file fails
│   ├── Messaging.Tests/  the outbox, relay and consumer against real Kafka and PostgreSQL
│   ├── Orders.Tests/     buy, pay and the checkout saga against real PostgreSQL and Kafka, with stubs for Inventory and Payments
│   ├── Media.Tests/      uploads, the worker and downloads against real PostgreSQL, Kafka and Floci (the local S3), with the test playing the browser; `LargeUploadTests` is the 1 GB test, run by the nightly workflow
│   ├── Delivery.Tests/   shipments from Orders' event and the shipments API against real PostgreSQL and Kafka
│   │                     the courier: its timeline, its lease, a takeover and the positions on the topic (`PositionsTopic`)
│   │                     live tracking: the positions handler (`CourierPositionHandlerTests`), the hub (`TrackingHubTests`), and two hosts behind one Redis backplane, with and without Redis and while it is down (`TwoHostTests`)
│   ├── Gateway.Tests/    sign-in, sessions and routing against real Keycloak and Redis
│   └── Shared/       NewStore.TestSupport: the app factory, span sink, and the PostgreSQL and Kafka servers every test project uses
├── .config/          dotnet-tools.json: the pinned `dotnet-ef` tool
├── deploy/           what each environment runs from: Compose, the kind cluster, and Terraform from Phase 6
│   ├── compose/      the files Compose mounts (the collector's, Tempo's, Loki's, Prometheus's and Grafana's configuration, init.sql);
│   │                 grafana/dashboards/ and check-dashboards.sh, which the cluster loads and runs too
│   ├── helm/         from Phase 5: newstore-service/ (the library chart every service uses), services/<name>/ (a thin chart per service),
│   │                 platform/ (our custom resources: namespaces, quotas, policies, secrets, Postgres, Kafka, Redis, Keycloak, the Gateway),
│   │                 addons/ (one values file per upstream chart; dashboards/cluster.json), env/kind.yaml (what the environment
│   │                 decides), tests/ (the chart checks, the memory budget and the no-secret rule)
│   └── kind/         from Phase 5, with a README.md on every script: the cluster file and kubeadm-patches/, versions.env (every pin), services.txt and paths.txt;
│                     up.sh, down.sh, stop.sh, start.sh and images.sh; the checks (check-*.sh), the proofs (rollout-proof.sh,
│                     autoscaling-proof.sh) and the load runs (k6.sh, k6-front-door.sh)
└── docs/
    ├── getting-started.md   how to start or resume a phase in a fresh session
    ├── requirements.md      non-goals, anti-goals, users, terms, constraints and the user stories
    ├── architecture.md      this file
    ├── phases.md            the phases, where each stands, and how we work
    ├── decisions.md         how decisions are recorded, and the decisions so far
    ├── commands.md          every command
    ├── local-stack.md       the Compose stack: ports, credentials, when to wipe it
    ├── adr/
    ├── plans/        one implementation plan per phase
    └── sprints/
```
