# Decisions

newstore records its decisions in two places. A choice with a real trade-off gets a decision record in [`adr/`](adr/), with the context, the alternatives and their sources. "Decisions so far", below, lists every decision in a line or two, who made it and when; many name the record that holds the reasoning.

## Decision records

Any choice with a real trade-off gets a short decision record in `docs/adr/`, stating the context, the decision and its consequences. Some decisions get comparisons instead of a single answer, because comparing is the lesson:

- **The last copy:** build at least two approaches, for example an optimistic concurrency token and a single conditional `UPDATE`. Run the k6 test against both and record the results.
- **The outbox:** write it by hand first, so its inner workings are clear, before considering a library.

## Decisions so far

**Decided by the owner:**

- The concept:
  - Creators upload videos and choose how many copies of each edition to sell.
  - Watching is free, and buying is optional.
  - Physical deliveries can be tracked on a map.
- The technology areas to practise:
  - ASP.NET Core with EF Core, microservices patterns and async programming.
  - Kafka, an API gateway, a reverse proxy and authorization.
  - Docker, Kubernetes and AWS.
  - A frontend, CI/CD and Grafana.
  - Agile ways of working.
- Running costs: everything runs free on the Mac, and AWS is used only in short sessions that are torn down afterwards.
- Claude writes the code and presents it to the owner.
- Phase 1b, decided 2026-11-08:
  - Payments is its own service.
  - A reservation is held while the buyer pays, up to a hard limit of 45 minutes owned by Inventory. The provider's payment session lasts 30 minutes, and a payment that succeeds after the hold ran out is refunded. Changed 2026-12-25: such a payment gets the copy when it is still on the shelf, and is refunded only when none is left (another buyer has it, or the sale ended) or the buyer already has one of this edition (ADR 0013, "Amendment, 2026-12").
  - Services call each other with client-credentials tokens, and each callee names the clients it accepts.
  - Creator is not a role: a creator is a user with a channel, and permissions compare the token's `sub` with the resource's `CreatorId`.
  - The browser sign-in path gets the deep walkthrough; the rest of the web app gets short ones.
  - The gateway is the BFF, following RFC 10017 (BCP 212).
  - One plan for the whole of 1b.
  - A message consumer retries a failure caused by a service being down without a limit, and dead-letters only a message that can never succeed.
- Phase 5, decided 2026-12-10:
  - Build it the way production does («делай как ближе к проду»): CloudNativePG for Postgres, Strimzi for Kafka, and the Gateway API for the way in. No ingress-nginx and no Bitnami charts.
  - Memory: requests plus Kubernetes itself stay under 12 GiB, limits may total about 14.95 GiB, and a fence caps the pods. The second copies, the node drain and "the last copy with two copies" stay.
    - 2026-12-30: in the node drain's proof a dropped arrival is a warning, and a failed request or a 5xx still fails it; the rolling restart on every pull request still fails on one dropped arrival. On GitHub's runners a drain starves the runner's CPU, and k6 drops arrivals while no request fails (#258, ADR 0034). The drain's job runs only by hand since the same day: of 12 runs 3 measured a drain, because the pods of the drained worker rarely fit on the kept one (#333).
  - If kind in CI misses the load test's latency bounds, kind gets its own bounds from three measured runs, with the numbers in the pull request. Compose's bounds do not change.
    - 2026-12-21: kind kept CI's bounds and runs a lighter load instead; its latency gate runs from k6 on the runner through the front door, and the in-cluster load-test Job gates correctness only, and does not block on those runners, because the pod network inside kind stalls on GitHub's AWS-hosted runners (ADR 0036, #261).
    - 2026-12-23: on kind the burst's p99 is printed, with a warning when it reaches 8 s, and no longer fails the run; kind keeps gating correctness and the steady bound, and Compose keeps gating the burst at 8 s (ADR 0036). The steady load gets enough virtual users to reach its latency bound, so "nothing dropped" is no longer a stricter rule than the bound (#102). On the slowest CPU model, the AMD EPYC 7763, `compose-smoke`'s latency bounds and drops only warn and correctness still gates; the list of such models is one place in `tests/load/lib.sh`, and an unknown model gates (ADR 0036).
    - 2026-12-24: the same rule on kind's front door: on a listed model its steady bound and drops only warn too; the in-cluster Job is unchanged (ADR 0036). Every steady VU signs in during a warm-up before the measured window, so the steady bound measures buys, not sign-ins.
  - Two sprints: the first ends when the whole system runs on kind, the second when it rolls out, drains and scales.
- Phase 6, decided 2026-12-27:
  - Phase 6's cloud is Azure. The AWS names elsewhere (EKS, CloudFront, and AWS where the Constraints and Phase 6's row name it) are the earlier plan; Phase 6's design picks the services.

**Proposed by Claude and open to change:**

- How code is presented: one pull request per piece with a walkthrough in its description, and a small hands-on change for each hard part.

- The services:
  - The split into services.
  - Inventory owns editions, and Catalog keeps a read copy.
- Purchases:
  - Keycloak handles sign-in.
  - A fake payment provider comes before Stripe.
  - Each buyer can own one copy per edition.
  - Copy numbers follow payment order.
  - Editions lock once their first copy is reserved.
  - Orders chooses the reservation id, so a retried reserve after a lost reply takes no second copy.
  - Orders' saga handlers call Inventory synchronously, and a refund is requested by an event, so it can't be lost between services.
  - FakePay is a separate small app, and its Decline button leaves the payment open.
  - The sample creators are Keycloak users with their catalog ids, and the sample videos have fixed ids.
  - L-1 shows no delivery status until Phase 3.
- Video and delivery:
  - Video limits: 2 GB, plus HLS at 360p and 720p.
  - Delivery uses a pin on a map instead of address lookup, one warehouse and sped-up couriers.
- Tools:
  - newstore gets its own GitHub repository.
  - Docker Compose for daily work. After you pull a change that adds a service, a database role or a realm client, the stack needs `docker compose down -v` once, on the owner's word (`AGENTS.md`, "The owner's standing rules"); [`local-stack.md`](local-stack.md) says why, with its sources.
  - The gateway serves the web app until Nginx arrives in Phase 4.
  - Playwright runs on the host, against the Compose stack, in its own CI job.
  - k6 gets user tokens through the password grant, which RFC 9700 forbids for real clients, so the load test creates that client itself and no other client allows the grant.
  - Helm for Kubernetes.
  - Kafka inside EKS instead of MSK.
  - A $20 budget alert.
- Ways of working: two-week sprints, a work-in-progress limit of three, and a hand-written outbox.
- Phase 1 is split into 1a, the last copy, and 1b, checkout, so each has a "done when" of its own.
- Phase 2, decided 2026-11-13. The owner asked Claude to choose ("давай сам решай как лучше"); any of these can change in the Phase 2 plan's pull request:
  - Local S3 is Floci (`floci/floci:2.4.0`) behind the ordinary AWS SDK, after a spike that checks every S3 feature the phase relies on. If Floci fails it, the fallback is LocalStack with the owner's token. MinIO is out.
  - Uploads are presigned multipart with 64 MiB parts. The browser calls "complete", and after a reload the creator picks the same file again while Media lists the parts S3 already has.
  - Processing runs in a worker container built from the Media project, from a jobs table with a lease in Media's database. Kafka carries only the outgoing event. A transient failure is tried three times; a permanent one fails at once.
  - Media owns the upload and its processing; Catalog owns visibility. The statuses are Uploading, Processing, Published, Failed and Expired, and Removed waits for V-5. Catalog creates the video as a draft, Media checks the owner through Catalog as a new client, `media`, and publishes "video published" through the outbox. There is no "video failed" event: the creator reads the reason from Media. The seed puts one small HLS sample in S3 for every sample video.
  - Playback reads a public `hls/` prefix through a base URL from configuration (CloudFront in Phase 6), and originals stay private. A download is a 15-minute presigned GET, and Media checks ownership against its own table built from "copy assigned".
  - The bytes go between the browser and S3; Kestrel's request limits are not raised.
  - FFmpeg is the distribution's package in the worker image; the license is recorded in an ADR.
  - Fast tests run on every pull request; a 1 GB upload runs in a separate nightly and manual job. FFmpeg makes the test samples.
  - Media takes ports 8106 and 5106; the worker publishes no port.
  - The worker gets 2 GB of memory and Floci about 0.5 GB; the spike measures both.
  - Media aborts abandoned uploads itself and marks them Expired; an S3 lifecycle rule waits for Terraform.
  - No files are deleted in Phase 2, V-5 included.
- Phase 3, decided 2026-11-24. The owner asked Claude to decide every Phase 3 choice («решай все сам»); any of these can change in the Phase 3 plan's pull request:
  - The address and the pin belong to the order: `POST /orders` requires them for a DVD edition and refuses them for a digital one. When the saga completes a DVD order, Orders publishes "shipment requested" through the outbox with everything Delivery needs, so Delivery calls no other service.
  - Delivery is a new service with its own database, and it takes ports 8107 and 5107. One warehouse comes from configuration (`Delivery:Warehouse`, Tempelhof in Berlin), and each shipment copies its coordinates when it is created. There is no distance check: every trip takes the same time.
  - The courier is a second container of Delivery, not a project in `src/Workers/`: it claims shipments with a lease in Delivery's database, as the Media worker claims jobs, so a dead courier's shipments are taken over. Its position is a pure function of when the trip started (a straight line from the warehouse to the pin, 30 s of preparing and 4 min 30 s of travel, a position every 2 s), so a courier that takes a trip over reports the same positions.
  - Courier positions are a stream, not events. The courier produces them straight to Kafka (`delivery.positions`, 6 partitions) and awaits each acknowledgement; Delivery's API consumes them in batches in a consumer group of their own, without the inbox, and a repeat is harmless because a position only moves a shipment forward. A lost position is replaced 2 s later, and the last one is acknowledged before the trip counts as finished. This is the one exception to "every event goes through the outbox" (ADR 0022).
  - Live tracking is one SignalR hub, WebSockets only, with a Redis backplane. Two Delivery instances sit behind the gateway with round robin and a health check, and no sticky sessions. A connection ends when the access token behind it expires; the page reconnects through the gateway, which refreshes the token, and tracks again, because SignalR doesn't keep groups across a reconnect (ADR 0023).
  - The gateway accepts a hub's WebSocket upgrade by its `Origin`, from a list of the app's own origins, since a browser can't add the CSRF header to a WebSocket; the `SameSite=Strict` cookie stays as a second layer (ADR 0023).
  - The map is Leaflet 1.9.4 with OpenStreetMap's tiles and their attribution, and the browser test never fetches a tile. L-1's delivery status comes from Delivery; Orders never learns it.
  - `delivery-b`, the second API instance, and `delivery-courier` publish no port. Delivery's three containers add 1.25 GB, so the stack's limits come to 10 GB.
- Phase 4, decided 2026-12-06. The owner asked Claude to decide every Phase 4 choice («решай все сам») and to write the design on Fable 5.2; any of these can change in the Phase 4 plan's pull request:
  - Nginx is the front door at `https://localhost:8443`, in an image that holds the web app's build. The gateway stops serving the app and keeps port 8100 for tools that carry a bearer token. Nginx does TLS, static files, three security headers, a 1 MiB body limit and its own errors as problem details; the gateway keeps the session, CSRF, the routes and the rate limits (ADR 0024).
  - HTTPS uses a self-signed certificate for `localhost` that the Nginx container makes on its first start, in a volume. No mkcert, no trust prompt and no key in git; a browser warns once, CI passes the certificate to `curl`, and Playwright ignores HTTPS errors. Keycloak, Floci and FakePay stay on HTTP on their own ports, because they stand in for outside services.
  - There is no HSTS on `localhost`: the policy covers every port of a host ([RFC 6797](https://www.rfc-editor.org/rfc/rfc6797.html), section 1), so it would force Keycloak, Floci and FakePay to HTTPS too. It waits for a domain of its own in Phase 6. A Content-Security-Policy waits for Phase 7, and HTTP/2 at the front door waits for a change to ADR 0023's WebSocket check.
  - The gateway trusts forwarded headers from one address only, Nginx's, which Compose fixes (`172.31.250.10` in `172.31.250.0/24`). Never from the whole network, and never with `ASPNETCORE_FORWARDEDHEADERS_ENABLED`.
  - The session cookie becomes `__Host-newstore-session` with `Secure`, and the sign-in's code comes back by `form_post`, which closes ADR 0015's deviation. A setting, `Gateway:SecureCookies`, keeps the plain-HTTP behaviour for `dotnet run` only. `npm start` serves over HTTPS and proxies to the front door.
  - Rate limits live in the gateway, in memory: 60 requests in a burst and 20 a second per client, and 10 buys or pays a minute per user. The client is the user's `sub`, or the address Nginx reported. Nginx has no limit by address: on the Mac every browser reaches it from one address, and a real edge limit belongs to the cloud in Phase 6. The load test runs with the limiter off (ADR 0025).
  - The trace starts at Nginx, which replaces whatever `traceparent` a browser sent, and its id is the correlation id (`X-Trace-Id`); there is no second id.
  - "One purchase" is the Pay click and what it causes. Payments stores that request's `traceparent` with the payment attempt and continues it when the provider's webhook arrives, as the outbox does for an event, with a link to the webhook's own trace. The Buy click stays a separate trace; both carry the order's id. "Every service" is Nginx, the gateway, Orders, Inventory, Payments, FakePay, Media and, for a DVD, Delivery. Catalog is not part of a purchase: its copy of "copies left" comes from a periodic snapshot that no request causes (ADR 0026).
  - Tempo, Loki, Prometheus and Grafana run as four containers, fed over OTLP by the collector, not as the all-in-one `grafana/otel-lgtm` image: the four configurations are part of what this project is for. Grafana runs without a sign-in on 127.0.0.1 and without its preinstalled plugins, which takes it from about 640 MiB to about 250 MiB. With Nginx the five add 1,600 MiB, so the stack's limits come to 11,840 MiB, 11.56 GiB (ADR 0027).
  - Consumer lag is read from the broker by the collector's Kafka receiver, because a consumer that has stopped reports nothing about itself. The messaging library adds how long an event waited in the outbox and how each handling ended; Orders and Payments add counters for the checkout.
  - The two dashboards, checkout and Kafka, are JSON files in the repository, and a script fails CI when a panel names a metric that Prometheus does not have.
  - HybridCache needs nothing new: Catalog's reads have used it since Phase 1a (ADR 0009).
- Phase 5, decided 2026-12-10. The owner settled the three choices above; every other choice follows one rule, the one closest to how production teams run this today unless the Mac's limits make it impossible. Any of these can change in the Phase 5 plan's pull request:
  - The cluster is kind with one control plane node and two workers on Kubernetes 1.34, not kind's default: the installed kubectl supports a server one minor version away. Images come from a local registry with tags that never change meaning (the git commit), not `latest`.
  - Namespaces are trust zones (`newstore`, `data`, `identity`, `edge`, `stubs`, `observability`), each with a quota, and `newstore` enforces the `restricted` pod security level. Network policies deny by default and allow each real path.
  - One library chart, and a thin chart and a release per service, not an umbrella chart: one rollback must not roll back every service. One script and one versions file install everything in order. GitOps (Argo CD or Flux) is out for now: Phase 6 in the [Phases table](phases.md#phases) names a push deploy, and the Mac has no memory for the controller.
  - Versions are pinned to the newest release that is at least two weeks old. That puts CloudNativePG at 1.30.2, which supports PostgreSQL up to 18, so the cluster runs PostgreSQL 18.7 while Compose runs 19.0 (the services need 18 or newer: Community's reactions use [`RETURNING old`](https://www.postgresql.org/docs/18/release-18.html#RELEASE-18-UTILITY), and the tests' container is `postgres:18.6`); Strimzi 1.3.1 likewise gives Kafka 4.3.2 against Compose's 4.4.0.
  - Kafka is one dual-role KRaft node with no Topic or User operator: the services keep creating their topics, so a topic's partition count has one owner. Kafka with TLS and users, and Redis with TLS, wait for Phase 6.
  - Redis is a plain Deployment. Keycloak runs in production mode on the cluster's Postgres, from our own template, without the Keycloak Operator (no Helm chart, and 450 MiB to import one realm). One realm file serves both stacks, with client secrets as placeholders. Floci stands in for S3 and for AWS Secrets Manager; FakePay runs as one copy, because its sessions are in memory.
  - Envoy Gateway is the Gateway API implementation and takes over the edge's jobs from Nginx on the cluster; a small Nginx only serves the app's files. Compose keeps Nginx whole. TLS is cert-manager with a self-signed CA, so only the issuer changes on EKS.
  - The gateway trusts a network of proxies there (`Gateway:TrustedNetworks`), because a pod's address changes; that is allowed only with a network policy that lets nobody but the proxy connect.
  - Secrets come from a store through External Secrets Operator, not from values files, Sealed Secrets or the CSI driver. A one-off Job fills the store with random values, as Terraform will in Phase 6.
  - Migrations run as a Helm hook Job per service, not as an init container. Pods share a process namespace so that `dotnet` is not PID 1, the cluster's answer to Compose's `init: true`.
  - Each pod's Postgres pool is sized so that the largest number of pods fits in `max_connections` (250); PgBouncer and RDS Proxy are named for Phase 6, not built.
  - HTTP services scale on CPU with an HPA, and Delivery on consumer lag with KEDA. With two gateway pods each keeps its own rate-limit counters, so a client can get up to twice the limit; that is accepted and recorded.
  - CI gets a fast chart check and two kind jobs. The browser tests gate a pull request on the cluster, and Compose's browser run moves to the nightly workflow; `compose-smoke` stays on every pull request so Compose does not rot. Since 2026-12-25 a third kind job, `kind-autoscale`, runs the autoscalers' proof on a cluster of its own: with the proof, `kind-smoke` took 46 to 55 of its 60 minutes (the owner's choice, rather than a higher limit).
  - Out of this phase: a service mesh, alerts, canary and blue-green rollouts, backups, high availability for Postgres, Kafka and Keycloak, and the 1 GB upload on kind.
- The web app, decided 2026-12-22 (ADR 0037):
  - The web app is rewritten from Angular to React, with a designed look: one dark theme, large covers, one bright colour for Buy and the copies counter.
  - Vite builds static files for the same two Nginx images; React Router, TanStack Query, Tailwind CSS and our own components on Radix primitives. Leaflet, hls.js and the SignalR client stay.
  - The browser tests (`tests/e2e`) are the contract: every `data-testid`, route and behaviour they use is kept, and they are not edited.
  - The first load keeps its 500 kB budget as a build failure, and the map, the player and the live-updates client stay in lazy chunks.
  - Every npm dependency is pinned to a version at least two weeks old, and no package's install script runs.
  - `npm run start:mock` serves the app from fixtures, for looking at a page with no service running; it proves nothing, and no build contains it.
- Creator tools in the web app, decided 2026-12-22 (`web/docs/creator-tools.md`):
  - Three pages on APIs that already existed: a video's own page in the studio with its editions (E-1, E-2), the studio's list with filters, and a channel's page (V-4). No service changed.
  - The pages mirror the services: the form's rules, an edition's states and every refusal are read from Inventory's and Catalog's code, and nothing is shown that no API sends (no revenue).
  - The studio filters in the browser, because `GET /me/videos` sends the whole list; the home list gets no filter or sort, because `GET /videos` has none and a page of 20 cannot be sorted honestly.
  - A new edition is shown from Inventory's answer, because Catalog's copy follows about two seconds later (ADR 0011).
  - What a full creator admin still needs from the backend (sales and revenue, editing a video, my channel, one call for my editions) is a slice of its own.
  - Since 2026-12-23 the management page reads the creator's own endpoints: the video from Catalog's `GET /me/videos/{id}`, a draft included, and its editions with their sales and totals from Inventory's `GET /me/editions?videoId=` in one call, read again after every write, so no copy lags behind it (ADR 0038).
  - Since the same day the app knows the user's channel from Catalog's `GET /me/channel`: the studio shows the channel step before the first video, the account menu has My channel, and a channel's page tells its owner that it is theirs and offers Edit channel. The owner's own reads come straight from Catalog's database, so an edit shows at once for them; the public pages can show the old text for up to a minute (ADR 0009).
