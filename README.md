# newstore

newstore is a video platform with a store built in. Creators upload videos, and anyone can watch them for free, as on YouTube. Creators can also sell a limited number of copies of a video, on DVD, on USB or as a digital download. Each copy is numbered. When the last one sells, the video is sold out. A buyer of a DVD or USB copy can follow the courier live on a map until the copy arrives.

It's a home practice project, not a business. Its purpose is hands-on practice with the skills a senior ASP.NET Core backend developer is expected to have, and a chance to learn new ones.

## Where it stands

- Phases 0 to 4 are built: the last copy, the checkout, the video pipeline, live delivery tracking, and the front door with monitoring. Some of the owner's checks and mock interviews are still to come.
- Phase 5, Kubernetes, is built but not done: the drain proof (started by hand since 2026-12-30, #333; it failed six nights, #258) and Compose's nightly browser run must each pass once on `main`, and then the owner's checks follow.
- Phase 8a, the first of Community's three stages, is built and waits for the owner's checks: Community stopped by hand while watching and buying, and the walkthroughs of the like burst and the views. Phase 8 runs before Phase 6.

Each phase's state, and what is left of it, is in [`docs/phases.md`](docs/phases.md#where-each-phase-stands). To start work or pick it up again, follow [`docs/getting-started.md`](docs/getting-started.md).

## Goals

newstore succeeds when its owner understands each hard part and can explain it in an interview:

- **The last copy:** 1,000 people try to buy the last 10 copies at the same moment. Exactly 10 sell, and every copy number is used once.
- **Video uploads:** large files go to S3 and are converted to a streaming format in the background.
- **Live tracking:** courier positions flow through Kafka and appear on the buyer's map in real time.
- **Microservices done properly:** each service owns its data, events are never lost (the outbox pattern), the checkout is a saga, and message handling is idempotent.
- **Running it the way production runs:** Docker, Kubernetes, AWS set up with Terraform, CI/CD, and Grafana dashboards.
- **Working in an Agile way:** a backlog of user stories, a Kanban board and short sprints.

What is out of scope, what would make the project fail even if every feature worked, the users, the terms and every user story with its id are in [`docs/requirements.md`](docs/requirements.md).

## The system

```mermaid
flowchart LR
    Browser(["Browser: the React app"])
    Nginx["Nginx at https://localhost:8443<br/>TLS and the app's files"]
    Gateway["Gateway: YARP, the BFF"]
    Keycloak["Keycloak: users, the sign-in page"]
    FakePay["FakePay: the payment page"]
    Catalog["Catalog"]
    Community["Community"]
    Delivery["Delivery API, two instances"]
    Courier["Delivery courier: no port"]
    Inventory["Inventory"]
    Orders["Orders"]
    Payments["Payments: no route"]
    Media["Media API"]
    Worker["Media worker: no port"]
    Redis[("Redis")]
    S3[("S3: Floci on the Mac")]

    Browser --> Nginx
    Nginx -- "/api/, /auth/,<br/>sign-in callbacks" --> Gateway
    Browser -. "sign-in page" .-> Keycloak
    Browser -. "payment page" .-> FakePay
    Gateway -- "sessions" --> Redis
    Gateway --> Catalog & Delivery & Inventory & Orders & Media & Community
    Gateway ~~~ Courier & Payments & Worker
    Catalog -- "cache" --> Redis
    Community -- "views" --> Redis
    Delivery -- "backplane" --> Redis
    Media & Worker -- "files" --> S3
    Browser -. "upload parts, playback, downloads" .-> S3
```

The browser talks to Nginx at `https://localhost:8443`, which serves the app's files and passes `/api/`, `/auth/` and the two sign-in callbacks to the gateway. The gateway signs the user in with Keycloak, keeps the session in Redis, and forwards each API call with the user's access token to the service that owns the path. Three things bypass it: Keycloak's sign-in page, FakePay's payment page, and the video bytes, which go between the browser and S3 directly.

Each service behind the gateway keeps its rows in a PostgreSQL database of its own (the worker and the courier use Media's and Delivery's) and publishes or consumes Kafka events; the diagram leaves both out. Redis holds the gateway's sessions, Catalog's cache, Delivery's SignalR backplane and Community's views, and S3 holds Media's files. Payments, the Media worker and the courier have no route of their own. Every service, the gateway, Nginx and FakePay send their telemetry to an OpenTelemetry Collector (Monitoring, in [`docs/architecture.md`](docs/architecture.md#cross-cutting)).

### Services

| Service | Owns |
|---|---|
| Gateway (YARP) | user sessions, in Redis |
| Nginx | the certificate it makes for itself |
| Catalog | channels, videos and whether each is published, copies of editions and counts |
| Media | uploads, processing jobs, files in S3, owners of digital copies |
| Inventory | editions, stock, reservations, copies: the last copy is decided here |
| Orders | orders, and the checkout saga |
| Payments | payment attempts |
| Delivery | shipments, position history, the couriers' leases |
| Delivery courier | nothing: it leases shipments in Delivery's database |
| Keycloak | users, service clients |
| FakePay | payment sessions, in memory |
| Community | reactions, subscriptions, view counts, copies of videos and channels; more planned |

What each one does, and what Community plans to own, is in [the full table](docs/architecture.md#services).

## Calls between services

```mermaid
flowchart LR
    Orders -- "reserve, hold, confirm, release" --> Inventory
    Orders -- "create a payment" --> Payments
    Inventory -- "a video's owner" --> Catalog
    Media["Media API"] -- "a video's owner" --> Catalog
    Payments -- "checkout session, refund" --> FakePay
    FakePay -- "webhook, signed" --> Payments
```

These are the only calls from one service to another, besides the gateway's forwarding of the browser's requests. Orders reserves, holds, confirms and releases copies in Inventory and creates the payment in Payments; Inventory and Media ask Catalog who owns a video. Each caller sends a token of its own from Keycloak, and each callee names the callers it accepts (ADR 0012). Payments calls FakePay with an API key, and FakePay calls Payments back with a signed webhook. Everything else between services is an event.

## Events between services

```mermaid
flowchart TB
    Inventory -- "EditionSnapshot" --> T1[["inventory.editions"]] --> Catalog
    Inventory -- "CopyAssigned" --> T2[["inventory.copies"]] --> MediaApi["Media API"]
    Worker["Media worker"] -- "VideoPublished" --> T3[["media.videos"]] --> Catalog
    Payments -- "PaymentSucceeded, PaymentFailed, PaymentRefunded" --> T4[["payments.payments"]] --> Orders
    Orders -- "RefundRequested, ShipmentRequested" --> T5[["orders.orders"]]
    T5 -- "RefundRequested" --> Payments
    T5 -- "ShipmentRequested" --> Delivery["Delivery API"]
    Catalog -- "VideoSnapshot, ChannelSnapshot" --> T6[["catalog.snapshots"]] --> Community
    Community -- "VideoStats, ChannelStats" --> T7[["community.stats"]] --> Catalog
    Courier["Delivery courier"] == "CourierPosition: a stream" ==> T8[["delivery.positions"]] ==> Delivery
```

An arrow into a topic is an event the producer writes to its outbox in the same transaction as the change; a relay publishes it to Kafka, keyed by the aggregate's id. An arrow out of a topic is a handler that runs in the consumer's inbox transaction, once per message id, so a repeat changes nothing (ADR 0008). On a shared topic a consumer skips the types it names as not its own: Payments skips `ShipmentRequested`, Delivery skips `RefundRequested`.

The courier's positions are the one stream: produced without the outbox, read in batches without the inbox, and stored once per shipment and sequence number, because the next position replaces a lost one (ADR 0022). Catalog keeps the newest counts from `community.stats` for its cards, pages and popular order (ADR 0040). How to publish and consume: [`.claude/rules/messaging.md`](.claude/rules/messaging.md).

## The checkout

```mermaid
sequenceDiagram
    actor Buyer as Buyer's browser
    participant GW as Gateway
    participant O as Orders
    participant I as Inventory
    participant P as Payments
    participant F as FakePay
    participant K as Kafka
    Buyer->>GW: Buy: POST /api/orders
    GW->>O: POST /orders
    O->>I: POST /editions/{id}/reservations
    I-->>O: reserved, or 409 sold out
    GW-->>Buyer: Orders' answer: the order, Reserved
    Buyer->>GW: Pay: POST /api/orders/{id}/pay
    GW->>O: POST /orders/{id}/pay
    O->>I: POST /reservations/{id}/hold
    O->>P: POST /payments, with the hold's end
    P->>F: POST /v1/checkout/sessions
    GW-->>Buyer: Orders' answer: the provider's page
    Buyer->>F: pays on the page
    F->>P: POST /webhooks/fakepay, signed
    P->>K: PaymentSucceeded or PaymentFailed, through the outbox
    Note over K,O: on PaymentFailed, Orders releases the reservation instead
    K->>O: PaymentSucceeded
    O->>I: POST /reservations/{id}/confirm
    alt confirmed: the copy is the buyer's
        I->>K: CopyAssigned, with the copy number
        O->>K: ShipmentRequested, for a DVD
    else no copy left, or the buyer already has one
        O->>K: RefundRequested
        K->>P: RefundRequested
        P->>F: POST /v1/refunds
        P->>K: PaymentRefunded
        K->>O: PaymentRefunded: the order is Refunded
    end
```

1. The buyer clicks Buy. Orders asks Inventory to reserve a copy and waits for the answer, so the buyer knows at once whether they got one.
2. The buyer clicks Pay. Orders asks Inventory to hold the reservation, then asks Payments for a payment, passing the hold's end, and sends the buyer to the provider's page.
3. The provider calls Payments back. Payments publishes "payment succeeded" or "payment failed", once per payment however often the callback comes.
4. On success, Orders asks Inventory to confirm the reservation. Inventory assigns the copy number and publishes "copy assigned". If the hold ran out first, Inventory takes the copy back when it is still on the shelf; when none is left (another buyer has it, or the sale ended) or the buyer already has one of this edition, Orders publishes "refund requested" instead, and Payments refunds.
5. On failure, Orders asks Inventory to release the reservation. A reservation nobody starts paying for expires after 10 minutes, and a held one after 45.
6. When Orders completes the order of a physical copy, it also publishes "shipment requested", with the address and the pin, in the same transaction. Delivery creates a shipment from it. "Copy assigned" makes a digital copy downloadable.

Every event is published through a transactional outbox, and every consumer ignores messages it has already handled. Orders' calls to Inventory and Payments are commands that are safe to repeat: each carries an id Orders chose, so a retry after a lost reply still takes effect only once. A consumer retries a call that failed because the other service was down, without a limit, so a payment event waits as long as Inventory is down. The copy is kept for 45 minutes from Pay; a confirm that arrives after that gets the copy when it is still on the shelf, and a refund when it is not or the buyer already has one of this edition (ADR 0013, "Amendment, 2026-12").

## The video pipeline

```mermaid
sequenceDiagram
    actor Creator as Creator's browser
    participant GW as Gateway
    participant C as Catalog
    participant M as Media API
    participant S3
    participant W as Media worker
    participant K as Kafka
    actor V as Any viewer
    Creator->>GW: POST /api/videos
    GW->>C: POST /videos: a draft only the creator sees
    Creator->>GW: POST /api/uploads
    GW->>M: POST /uploads
    M->>C: GET /videos/{id}/owner
    M->>S3: start a multipart upload
    GW-->>Creator: Media's answer: a presigned URL for each 64 MiB part
    Creator->>S3: PUT each part, straight to S3
    Creator->>GW: POST /api/uploads/{id}/complete
    GW->>M: POST /uploads/{id}/complete
    M->>S3: complete the upload
    M->>M: Processing, and a job row, in one transaction
    W->>W: claims the job with a lease
    W->>S3: reads the original, writes HLS and a thumbnail to the public prefix
    W->>K: VideoPublished, through the outbox
    K->>C: VideoPublished: the video is public
    V->>S3: plays the HLS files with hls.js
```

1. The creator gives the video a title. Catalog keeps it as a draft that only the creator sees.
2. The creator picks a file. Media checks with Catalog that the video is the creator's draft, starts a multipart upload in S3 and returns a presigned URL for each 64 MiB part. The browser sends the parts straight to S3; the file never passes through the gateway or Media. After a dropped connection or a reload it sends only the parts S3 doesn't have yet.
3. The browser tells Media the upload is complete. Media completes it in S3, checks the size, and in one transaction marks it Processing and adds a job to its own database.
4. The Media worker, a second container of the same service, claims the job with a lease, so a job whose worker dies is taken over. It runs FFmpeg to make HLS at 360p and 720p and a thumbnail, writes them to a public prefix of the bucket, marks the upload Published and publishes "video published" through the outbox. A file FFmpeg can't read fails at once; a failure that may pass is tried three times.
5. Catalog makes the video public. Anyone plays it from S3 with hls.js, and CloudFront serves the same files in Phase 6.
6. "Copy assigned" for a digital copy records its owner in Media, and Media signs a 15-minute download link to the private original for that owner only.

## Live delivery tracking

```mermaid
sequenceDiagram
    participant K as Kafka
    participant C as Delivery courier
    participant A as Delivery API, instance A
    participant DB as Delivery's database
    participant R as Redis
    participant B as Delivery API, instance B
    actor U as Buyer's browser
    K->>A: ShipmentRequested on orders.orders, through the inbox
    A->>DB: the shipment
    C->>DB: leases the shipment
    loop every 2 s until Delivered
        C->>K: a position on delivery.positions, acknowledged
    end
    U->>B: WebSocket /api/hubs/tracking, through Nginx and the gateway
    U->>B: Track(shipment): join its group, get the shipment as it is now
    K->>A: a batch of positions
    A->>DB: store the new ones, once each
    A->>R: send each to the shipment's group
    R->>B: the message, for the connections B holds
    B-->>U: the position
```

When Orders completes a DVD order, it publishes `ShipmentRequested` with the address and the pin, and Delivery's API creates the shipment from it. The courier, a third container of Delivery's image, leases the shipment in Delivery's database, so another courier takes over a trip whose courier died. It produces a position every 2 seconds to `delivery.positions` and waits for Kafka's acknowledgement (ADR 0022). Each API instance reads the stream in batches, stores the new positions, and only then sends each one to the shipment's SignalR group.

The browser holds one WebSocket to Delivery's SignalR hub, through the gateway, with no fallback transport. Because it skips negotiation, the Delivery instances need no sticky sessions; a Redis backplane carries a message to a browser connected to the other instance. A browser can't add the CSRF header to a WebSocket, so the gateway checks the upgrade's `Origin` instead (ADR 0023).

## Run it

You need Docker, the .NET 10 SDK and Node 26 on the Mac; the table under "1. Check the Mac" in [`docs/getting-started.md`](docs/getting-started.md#1-check-the-mac) lists the checks, with FFmpeg for Media's tests and kind, Helm and kubectl for the cluster.

```sh
docker compose up -d --wait            # the whole stack, with sample data; then open https://localhost:8443
dotnet test --solution NewStore.slnx   # every test; Docker must be running, for Testcontainers
docker compose down                    # stop the stack
deploy/kind/up.sh                      # the same system on a kind cluster, with Compose stopped first
```

The browser warns once about the stack's self-signed certificate. Every other command is in [`docs/commands.md`](docs/commands.md), and the local stack's ports and credentials are in [`docs/local-stack.md`](docs/local-stack.md).

## Stack

| Area | Choice |
|------|--------|
| Backend | ASP.NET Core on .NET 10, EF Core with PostgreSQL |
| Messaging | Kafka in KRaft mode, with the Confluent.Kafka client |
| Frontend | React with TypeScript, built by Vite; React Router, TanStack Query, Tailwind CSS and our own components on Radix primitives (ADR 0037; Angular until then); Leaflet with OpenStreetMap, hls.js |
| Sign-in | Keycloak. AWS Cognito was an option in the earlier AWS plan. |
| Gateway | Nginx reverse proxy, then the YARP API gateway. On Kubernetes the reverse proxy is Envoy Gateway (Gateway API), with certificates from cert-manager. |
| Storage | S3: Floci on the Mac; in the cloud from Phase 6 (real S3 and CloudFront in the earlier AWS plan). Not LocalStack, which now needs an account token and whose repository is archived, and not MinIO, whose repository is archived with no published images. |
| Cache | Redis |
| Monitoring | OpenTelemetry, Prometheus, Loki, Tempo, Grafana |
| Testing | xUnit, Testcontainers, k6 load tests, Playwright browser tests; PactNet contract tests in Phase 7 |
| Containers | Docker, Docker Compose on the Mac, Kubernetes with Helm (kind on the Mac; in the cloud from Phase 6, EKS in the earlier AWS plan) |
| On Kubernetes (from Phase 5) | CloudNativePG for Postgres, Strimzi for Kafka, External Secrets with a secret store, KEDA and the HPA with metrics-server, kube-prometheus-stack. No Bitnami charts and no ingress-nginx. |
| Infrastructure | Terraform, from Phase 6 |
| CI/CD | GitHub Actions |

Phase 6's cloud is Azure (the owner, 2026-12-27; [Decisions so far](docs/decisions.md#decisions-so-far)). The AWS names in this README and in older documents (AWS in the goals, S3 and CloudFront in the cloud, EKS, Cognito) were the earlier plan; Phase 6's design picks the Azure services.

## Where things live

| Document | What it holds | The old README sections in it |
|---|---|---|
| [`docs/requirements.md`](docs/requirements.md) | What the system must do, every user story with its id, and the constraints (cost, the Mac, the cluster's memory) | Non-goals, Anti-goals, Users, Terms, Requirements (now "User stories"), Constraints |
| [`docs/architecture.md`](docs/architecture.md) | The details: each service's job, what they share (sign-in, caching, monitoring, rate limits, the front door), Kubernetes, Community, the folders | Services (the full table), Cross-cutting, On Kubernetes, Community, Repository layout |
| [`docs/phases.md`](docs/phases.md) | Each phase with its "done when" test, where each stands, how we work | Status, Phases, How we work |
| [`docs/decisions.md`](docs/decisions.md) | How decisions are recorded, and every decision so far | Decision records, Decisions so far |
| This README | What newstore is, the system and its flows, how to run it, the stack | Goals, Architecture (its diagram redrawn as the three above), Services (a short form), The checkout flow, The video flow, Stack |
| [`docs/adr/`](docs/adr/) | The decision records | |
| [`docs/plans/`](docs/plans/), [`docs/sprints/`](docs/sprints/) | A plan per phase, ticked as tasks merge; a note per sprint | |
| [`docs/getting-started.md`](docs/getting-started.md) | How a fresh session starts a phase or picks it up | |
| [`docs/commands.md`](docs/commands.md), [`docs/local-stack.md`](docs/local-stack.md) | Every command; the Compose stack, its ports and credentials | |
| [`deploy/kind/README.md`](deploy/kind/README.md) | The cluster's scripts and what each proves | |
| [`AGENTS.md`](AGENTS.md), [`.claude/rules/`](.claude/rules/) | The rules for coding agents, and those for one area each | |
| [`web/ARCHITECTURE.md`](web/ARCHITECTURE.md), [`web/README.md`](web/README.md) | The web app's map and its commands | |
| [`tests/load/README.md`](tests/load/README.md), [`tests/e2e/README.md`](tests/e2e/README.md) | The last-copy load test; the browser tests | |

| Folder | What it holds |
|---|---|
| `src/` | The gateway, the services, FakePay, and the shared libraries (messaging, contracts, service defaults) |
| `web/` | The React app and the Nginx images that serve it |
| `tests/` | A test project per service, the shared test support, and the load, browser and smoke tests |
| `deploy/` | Compose's mounted files, the Helm charts, the kind cluster |
| `.github/` | CI on every pull request, and the nightly workflow |

[Repository layout](docs/architecture.md#repository-layout) has the whole tree.
