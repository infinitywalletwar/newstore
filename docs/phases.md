# Phases and how we work

newstore is built in phases, in the order below. Each phase has an implementation plan in [`plans/`](plans/), whose tasks are ticked as their pull requests merge, and its sprints have notes in [`sprints/`](sprints/). [`getting-started.md`](getting-started.md) says how a session starts a phase or picks one up.

## Phases

Each phase ends with a working system and has a clear test for when it's done.

| # | Phase | Done when | Practises |
|---|-------|-----------|-----------|
| 0 | **Foundation:** the solution, Docker Compose with PostgreSQL, Kafka, Keycloak and Redis, one service with health checks and OpenTelemetry, and a CI pipeline that builds and tests | `docker compose up` starts everything and CI is green. | Project structure, Docker, GitHub Actions |
| 1a | **Buy the last copy:** Inventory with editions, reservations and copy numbers, the outbox and Kafka library, and Catalog with sample videos, browsing and search. No sign-in and no pages yet. | The k6 test with 1,000 buyers and 10 copies sells exactly 10, numbers 1 to 10 are each used once, expired reservations go back on sale, and the reserve call's p99 stays under 1 s on the Mac. | Concurrency, EF Core, transactions, Kafka, outbox, idempotency, caching |
| 1b | **Checkout:** Orders, Payments with the fake provider, the gateway, sign-in, plus the web app's pages for browsing, a video, buying and "my copies" (Angular then; React since ADR 0037) | A signed-in buyer buys a copy in the browser (CI's Playwright test), and the last-copy test passes through the gateway: the burst sells exactly 10 with a soft latency bound, and reserve p99 stays under 1 s on the Mac under a steady load. | Saga, JWT, authorization policies, API gateway |
| 2 | **Video pipeline:** uploads to S3, FFmpeg conversion to HLS, the player and digital downloads | An uploaded 1 GB file becomes playable, and a broken file shows as Failed. | S3 and presigned URLs, background services, resumable work |
| 3 | **Delivery tracking:** Delivery, the courier simulator, SignalR and the map | Buying a DVD shows the courier moving live until Delivered, including with two Delivery instances. | Real-time updates, SignalR scale-out, high-frequency events |
| 4 | **Front door and monitoring:** Nginx, rate limiting and Grafana dashboards for checkout and Kafka consumer lag | One purchase shows as a single trace through every service in Grafana. | Reverse proxy versus API gateway, rate limiting, OpenTelemetry |
| 5 | **Kubernetes:** Helm charts, health probes, configuration and secrets, autoscaling | The whole system runs on kind and the same tests pass. | Kubernetes, Helm |
| 6 | **AWS:** Terraform for the VPC, EKS, RDS, S3, CloudFront and ECR, plus a GitHub Actions deploy (the cloud: see [Decisions so far](decisions.md#decisions-so-far), 2026-12-27) | `terraform apply` and a deploy give a working public URL, and `terraform destroy` leaves nothing billable. | AWS, IAM, Terraform, CD |
| 7 | **Hardening:** Stripe test mode, Pact contract tests, and the platform admin's pages (A-2, V-5) with the queue of reports. Of the creator sales page, the figures from Inventory are built (E-4, ADR 0038) and the studio's Sales page comes in Phase 8c; what is left here is a sales read model fed by completed orders. | Contract tests run in CI, and a Stripe test payment completes a purchase. | Contract testing, third-party webhooks |
| 8a | **Community, watch like on a video site:** the Community service, views, likes and dislikes, subscriptions and their feed, categories, shelves and "Up next", and the web app's new shell, home, watch and channel pages | A signed-in viewer likes a video, subscribes, and finds the video in Subscriptions (a browser test). 1,000 users like one video and report a view at the same moment: the video shows exactly 1,000 likes and 1,000 views, and a second pass by the same users changes neither (a k6 test). With Community stopped, the four existing browser tests pass. | Counters under a burst, a write-behind buffer, keyset pagination, a read model fed by events, a page that degrades |
| 8b | **Community, the conversation:** comments with replies, reviews with stars, notifications and reports | With two users in a browser test, one comments, the creator replies and pins, and the first one's bell shows the reply. A review changes the average on the card. With 10,000 subscribers and the handler killed halfway, every subscriber has exactly one notification of a new video. | Fan-out on write, moderation rules, a second event-fed read model |
| 8c | **Community, the personal area and the studio:** watch history, Watch later, Liked, Orders and Settings; visibility and removal; the studio's analytics, comments, sales and channel pages | In a browser test, a video watched in part continues where it stopped, the order shows in Orders, and the studio shows today's view and today's sale. A private video appears in no list, feed, history or notification. | Analytics by day, visibility enforced across services |

Phase 8 runs before Phase 6: the owner decided on 2026-12-23 to build it straight after Phase 5, so that AWS is then set up once, for the whole product. The platform admin's pages stay in Phase 7.

Watermarking each digital copy with its number and owner is stretch work after phase 7.

## Where each phase stands

- Phase 0 (Foundation), Phase 1a (Buy the last copy) and Phase 1b (Checkout) done; Phase 1b's mock interview and sprint review are still to come.
- Phase 2 (Video pipeline) is done, following [its plan](plans/2026-11-14-phase-2-video-pipeline.md); it waits for the owner's checks (the by-hand upload, resume and purchase, and the mock interview).
- Phase 3 (Delivery tracking) is done, following [its plan](plans/2026-11-24-phase-3-delivery.md); the owner's by-hand check, with `docker compose stop delivery` mid-trip, passed on 2026-12-06, and its mock interview ran the same days.
- Phase 4 (Front door and monitoring) is done, following [its plan](plans/2026-12-06-phase-4-front-door.md); it waits for the owner's checks (a purchase in their own browser followed through Grafana, and the mock interview).
- Phase 5 (Kubernetes) is built, following [its plan](plans/2026-12-10-phase-5-kubernetes.md): the whole system runs on a kind cluster, and every pull request runs the same tests against one (`kind-smoke`, `kind-autoscale` for the autoscalers' proof and `kind-e2e` for the browser tests, each on a cluster of its own; Compose's browser run is nightly). It is not done yet. It is done when the drain proof (`nightly.yml`'s `kind-drain`, which since 2026-12-30 runs only when the workflow is started by hand, #333) and Compose's nightly browser run have each passed once on `main`, and then the owner's checks (`deploy/kind/up.sh` from nothing on the Mac, a purchase in their own browser followed through Grafana, a deleted Delivery pod, a drained worker and a `helm rollback` by hand, and the mock interviews of sprints 7 and 8). The drain proof has failed six nights in a row, in three ways: the kept worker had no room for the drained pods, the drain did not finish, or requests stalled during the drain (#258; since 2026-12-30 a drain's dropped arrivals only warn).
- Phase 8 (Community: views, likes, subscriptions, comments, reviews, a personal area and a fuller studio) is planned in three stages, and it runs before Phase 6; the first stage, 8a, has [its plan](plans/2026-12-23-phase-8a-watch.md); its parts built so far are Catalog's snapshots of videos and channels (ADR 0042), Catalog's categories, tags, list filters and richer cards, and Community's skeleton (ADR 0039) with its copy of Catalog's videos and channels, its likes and dislikes, its subscriptions with their feed, and its view counts, once per viewer per 30 minutes through a 5-second buffer in Redis (ADR 0041), behind the gateway's routes, and the snapshots of its counts on `community.stats`, at most once a second (ADR 0040), which Catalog stores and shows: views, likes and the rating on cards and video pages, subscribers on channel pages, and `sort=popular` by the views of the last seven days; and Catalog's "Up next" and the search box's title suggestions; and Community's chart on the kind cluster, one copy (ADR 0039).

## How we work

The project runs as Scrumban, a mix of Scrum and Kanban:

- **Backlog:** the user stories in [`requirements.md`](requirements.md#user-stories), as GitHub issues, with their IDs, for example "C-1", in the title.
- **Board:** a GitHub Projects board with the columns Backlog, Ready, In progress, Review and Done. At most three items can be in progress at once: raised from two on 2026-11-06 so that independent tasks can run in parallel. The limit still caps how many pull requests wait for review.
- **Code:** Claude writes the code and opens a pull request for each piece, with a walkthrough in its description. The owner reviews and merges it. `AGENTS.md` has the details.
- **Sprints:** two weeks each, with one sprint goal taken from the current phase. Each sprint ends with a short review and retro note in `docs/sprints/`.
- **Definition of Done:**
  - The acceptance criteria are met.
  - Tests pass in CI.
  - The feature's logs and traces show in Grafana (from phase 4 on).
  - The README or the document under `docs/` that describes it, or a decision record, is updated.
