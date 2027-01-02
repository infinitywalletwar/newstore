# newstore

newstore is a video platform with a store built in. Creators upload videos, and anyone can watch them for free, as on YouTube. Creators can also sell a limited number of copies of a video, on DVD, on USB or as a digital download. Each copy is numbered. When the last one sells, the video is sold out. A buyer of a DVD or USB copy can follow the courier live on a map until the copy arrives.

It's a home practice project, not a business. Its purpose is hands-on practice with the skills a senior ASP.NET Core backend developer is expected to have, and a chance to learn new ones.

> **Status:** Phase 0 (Foundation), Phase 1a (Buy the last copy) and Phase 1b (Checkout) done; Phase 1b's mock interview and sprint review are still to come. Phase 2 (Video pipeline) is done, following [its plan](docs/plans/2026-11-14-phase-2-video-pipeline.md); it waits for the owner's checks (the by-hand upload, resume and purchase, and the mock interview). Phase 3 (Delivery tracking) is done, following [its plan](docs/plans/2026-11-24-phase-3-delivery.md); the owner's by-hand check, with `docker compose stop delivery` mid-trip, passed on 2026-12-06, and its mock interview ran the same days. Phase 4 (Front door and monitoring) is done, following [its plan](docs/plans/2026-12-06-phase-4-front-door.md); it waits for the owner's checks (a purchase in their own browser followed through Grafana, and the mock interview). Phase 5 (Kubernetes) is built, following [its plan](docs/plans/2026-12-10-phase-5-kubernetes.md): the whole system runs on a kind cluster, and every pull request runs the same tests against one (`kind-smoke`, `kind-autoscale` for the autoscalers' proof and `kind-e2e` for the browser tests, each on a cluster of its own; Compose's browser run is nightly). It is not done yet. It is done when the drain proof (`nightly.yml`'s `kind-drain`, which since 2026-12-30 runs only when the workflow is started by hand, #333) and Compose's nightly browser run have each passed once on `main`, and then the owner's checks (`deploy/kind/up.sh` from nothing on the Mac, a purchase in their own browser followed through Grafana, a deleted Delivery pod, a drained worker and a `helm rollback` by hand, and the mock interviews of sprints 7 and 8). The drain proof has failed six nights in a row, in three ways: the kept worker had no room for the drained pods, the drain did not finish, or requests stalled during the drain (#258; since 2026-12-30 a drain's dropped arrivals only warn). Phase 8 (Community: views, likes, subscriptions, comments, reviews, a personal area and a fuller studio) is planned in three stages, and it runs before Phase 6; the first stage, 8a, has [its plan](docs/plans/2026-12-23-phase-8a-watch.md); its parts built so far are Catalog's snapshots of videos and channels (ADR 0042), Catalog's categories, tags, list filters and richer cards, and Community's skeleton (ADR 0039) with its copy of Catalog's videos and channels, its likes and dislikes, its subscriptions with their feed, and its view counts, once per viewer per 30 minutes through a 5-second buffer in Redis (ADR 0041), behind the gateway's routes, and the snapshots of its counts on `community.stats`, at most once a second (ADR 0040), which Catalog stores and shows: views, likes and the rating on cards and video pages, subscribers on channel pages, and `sort=popular` by the views of the last seven days; and Catalog's "Up next" and the search box's title suggestions. To start work or pick it up again, follow [`docs/getting-started.md`](docs/getting-started.md).

## Goals

newstore succeeds when its owner understands each hard part and can explain it in an interview:

- **The last copy:** 1,000 people try to buy the last 10 copies at the same moment. Exactly 10 sell, and every copy number is used once.
- **Video uploads:** large files go to S3 and are converted to a streaming format in the background.
- **Live tracking:** courier positions flow through Kafka and appear on the buyer's map in real time.
- **Microservices done properly:** each service owns its data, events are never lost (the outbox pattern), the checkout is a saga, and message handling is idempotent.
- **Running it the way production runs:** Docker, Kubernetes, AWS set up with Terraform, CI/CD, and Grafana dashboards.
- **Working in an Agile way:** a backlog of user stories, a Kanban board and short sprints.

## Non-goals

These are out of scope. Some may come later as stretch work.

- Real money: payments run in test mode, and creators are never paid out.
- Real delivery companies or real DVD manufacturing. Both are simulated.
- Recommendations from a model, and ads. "Up next" is a rule: the same channel first, then the same category by views.
- Shorts, live streams, community posts, memberships, direct messages, @mentions, and rich text or links in comments. Replies go one level deep.
- Playlists other than Watch later, subtitles, chapters, scheduled publishing and a site in two languages.
- Mobile apps, DRM and multiple regions.

## Anti-goals

The project fails, even if every feature works, if any of these happen:

- **Overselling:** copy 101 of 100 sells, or two buyers get the same copy number.
- **A lost event:** an order is paid but no copy is assigned, or a copy is assigned without a payment.
- **A surprise AWS bill.**
- **Weeks of setup with nothing working:** every phase ends with something that runs end to end.
- **Code that isn't understood:** every non-obvious choice has a recorded reason (see [Decision records](#decision-records)).

From Phase 8, four more:

- **A wrong count:** two likes from one user count as two, or a like is lost when 1,000 users like one video in the same second.
- **Community in the money path:** the reserve, pay or confirm call gains a call to Community or waits on it, and the last-copy test's numbers get worse.
- **Community down breaks watching:** the home page or the video page shows an error because Community does not answer.
- **A private video leaks:** a private or removed video's title shows in a feed, in history, in a notification, in "Up next" or in search.

## Users

| Role | Can do |
|------|--------|
| Viewer | Browse and watch without an account. Sign in to buy copies, see owned copies and track deliveries. From Phase 8, a signed-in viewer can also like or dislike a video, subscribe to a channel and read its feed, comment, leave a review with 1 to 5 stars, keep a watch history with Watch later and Liked lists, and get notifications. |
| Creator | Everything a viewer can do, plus upload videos, create editions and see sales. From Phase 8, a creator also sees each video's views, likes and dislikes by day, answers, pins and removes comments on their videos, and sets a video's visibility. |
| Admin | Remove videos and block users. |

## Terms

- **Edition:** one format of one video that a creator sells, with a format (DVD, USB or Digital), a price and a fixed number of copies. One video can have several editions.
- **Copy:** one sold item of an edition. It has a number, for example "copy 37 of 100", and an owner.
- **Reservation:** a hold on one copy for one buyer. The buyer has 10 minutes to start paying. Once payment starts, the copy stays held until the payment finishes, for at most 45 minutes.
- **Order:** one buyer's purchase of one copy, from the reservation to a copy number, a failed payment or a refund.
- **Shipment:** the delivery of one physical copy from the warehouse to the buyer.
- **Courier:** the simulated driver who carries a shipment and reports its position.
- **Reaction (from Phase 8):** one user's like or dislike of one video. A user has at most one per video.
- **Review (from Phase 8):** one user's opinion of one video: 1 to 5 stars and an optional text. The video's rating is the average of its reviews.
- **Subscription (from Phase 8):** one user follows one channel. Its videos then show in the user's subscriptions feed.
- **Notification (from Phase 8):** a stored message to one user about something that happened, such as a copy assigned, a reply or a new video. It is kept for 90 days.
- **Watch later (from Phase 8):** a user's own list of videos to come back to. It is the only playlist.
- **Visibility (from Phase 8):** who can see a published video. Public: everyone, everywhere. Unlisted: anyone with its address, and it appears in no list, search, feed or notification. Private: only its creator.

## Requirements

Requirements are written as user stories with acceptance criteria. They are the starting backlog (see [How we work](#how-we-work)).

### Accounts

- **A-1** As a visitor, I can sign up and sign in.
  - Sign-in is handled by Keycloak.
  - A new account is a Viewer. Any viewer can become a Creator by opening a channel.
- **A-2** As an admin, I can block a user.
  - A blocked user can't sign in, and their videos are hidden.

### Videos

- **V-1** As a creator, I can upload a video.
  - I first give the video a title and a description. Until it is published, it is a draft that only I see.
  - MP4, MOV and WebM files up to 2 GB are accepted.
  - The upload goes straight from the browser to S3 and can resume after a dropped connection. After a page reload, I choose the same file again and only the missing parts are sent.
  - The video shows a status: Uploading, then Processing, then Published or Failed, with the reason for a failure. An upload nobody finishes within 24 hours shows as Expired.
  - In the studio I can filter my videos by that status, search them by title and sort them, and each one leads to its own page there.
- **V-2** As the system, I convert each upload into a streaming format.
  - Output is HLS at 360p and 720p, plus a thumbnail.
  - Processing runs in the background and survives a service restart.
- **V-3** As a viewer, I can watch any published video for free without signing in.
- **V-4** As a viewer, I can browse videos, search by title or creator, and open a creator's channel page.
  - The list shows published videos, newest first, 20 per page.
  - Search matches words in the title or description, and the creator's channel name.
  - A channel page shows the channel and its videos, newest first. In the web app it is `/channels/{slug}`, and a channel's name on a video's card, on the video's page and in "my copies" leads to it.
  - Reads keep working when the cache is down.
- **V-5** As an admin, I can remove a video.
  - A removed video is hidden, and sales of its editions stop.
- **V-6** As a viewer, I can browse by category and find what to watch next. (Phase 8a)
  - A video has one category from a fixed list (Music, Film and animation, Gaming, Education, Technology, Sports, Travel, Food, Comedy, Other) and up to 10 tags of up to 30 characters. Search matches tags too.
  - The home page shows category chips, the shelves "Almost sold out", "New editions" and "Popular this week", and a grid that keeps loading as I scroll. "Almost sold out" holds the videos with an edition on sale that has fewer than 10 copies left, the fewest first, and its cards show that edition (the owner's decision of 2026-12-24).
  - A card shows the video's channel and views and, when an edition is on sale, the lowest price and the copies left.
  - The search box suggests up to 8 titles that start with what I typed. (This part can wait: the stage is done without it.)
  - "Up next" on a video's page lists up to 12 videos: the same channel first, then the same category by views in the last 7 days. (This part can wait too.)
- **V-7** As a creator, I can set a video's visibility and remove my video. (Phase 8c)
  - A published video is Public, Unlisted or Private (see [Terms](#terms)).
  - A private or removed video shows in no list, feed, history, notification, "Up next" or search.
  - When I remove a video, sales of its editions stop.
- **V-8** As a creator, I can see how my videos do. (Phase 8c)
  - The studio's list shows each video's views, likes and visibility.
  - Analytics show views, likes, dislikes, comments and copies sold by day for a video, and subscribers gained and lost by day for the channel.
  - One page lists the comments on all my videos.

### Editions

- **E-1** As a creator, I can create an edition for my video, with a format, a price above zero and a number of copies (1 to 10,000).
  - An edition is never free: every copy is paid for, and Payments refuses an amount of 0.
  - In the web app this is the video's own page in the studio, `/studio/videos/{id}`: its editions with their price, state and copies, and New edition. A draft's page says what the draft still waits for.
- **E-2** As a creator, I can't change an edition's price or number of copies once its first copy is reserved. I can end the sale early, and the unsold copies are withdrawn.
  - The page offers Edit only until then and says since when the two are fixed. End sale asks first and says how many copies are withdrawn.
- **E-3** As a viewer, I can see each edition's price and how many copies are left.
  - The number left may lag behind real sales by a few seconds.
- **E-4** As a creator, I can see each edition's sales: copies sold, copies left and test revenue.
  - Copies sold and copies left come from Inventory.
  - Test revenue is the sum of the prices of the edition's completed orders.
  - The video's page in the studio shows each edition's copies sold, left and held and its test revenue, and the video's totals, all from Inventory's `GET /me/editions` (below), and each sold copy's number and time from Inventory's `GET /editions/{id}/copies`.
  - The figures may lag behind real sales by a few seconds.
  - Until a sales read model exists, Inventory's `GET /me/editions` answers all of a creator's editions in one call. A copy is sold when its reservation is confirmed after the payment, and its test revenue is copies sold × price: the same number as the sum of completed orders, because the price is fixed from the first reservation and a completed order is never refunded (ADR 0038).

### Checkout

- **C-1** As a buyer, I can reserve a copy, and I have 10 minutes to start paying for it.
  - If I don't start paying in time, the reservation expires and the copy goes back on sale.
  - Once I start paying, the copy stays mine until the payment finishes, for at most 45 minutes.
  - After that the copy goes back on sale. If the news of my successful payment reaches the store later (an outage, a delay), I still get the copy if it is still on the shelf; I get a refund if it is gone (another buyer took it, or the sale ended) or if I reserved this edition again in the meantime.
  - I can own at most one copy of each edition.
- **C-2** As a buyer, I can pay for my reservation.
  - Payment uses a fake provider first and Stripe test mode later.
  - Paying twice, or a payment provider retrying its callback, never charges twice or assigns two copies.
  - A declined card leaves the payment open, so I can try again until the payment session ends after 30 minutes.
  - If I come back to pay too late for a payment session to fit inside the hold, the order ends, the copy goes back on sale, and I buy again.
- **C-3** As a buyer, I receive a copy number when my payment succeeds.
  - Numbers are assigned in payment order, from 1 with no gaps, so an expired reservation never uses up a number.
- **C-4** As the system, I never sell more copies than an edition has, even with 1,000 buyers at once.
  - A k6 load test proves it in CI.

### Library

- **L-1** As a buyer, I can see all my copies, with each copy's number and delivery status.
- **L-2** As the owner of a digital copy, I can download the original video file.
  - Only the owner can get a download link. The link expires after 15 minutes; until then it works for whoever holds it, like any presigned URL.
- **L-3** As a signed-in viewer, I can continue a video from where I stopped. (Phase 8c)
  - The player saves my position every 15 seconds and on pause.
  - A video starts from the saved position when I watched more than 10 seconds and less than 95 % of it.
  - I can remove one entry from my history, clear it all, and pause it.
- **L-4** As a signed-in viewer, I can keep a Watch later list and see the videos I liked. (Phase 8c)
- **L-5** As a buyer, I can see all my orders, newest first, and save up to 5 delivery addresses that the checkout offers. (Phase 8c)

### Delivery

- **D-1** As the system, I create a shipment when a physical copy is paid for.
  - At checkout, the buyer types an address and drops a pin on a map. The pin avoids the need for address lookup.
  - Every shipment starts from one warehouse, set in configuration.
- **D-2** As the system, I simulate a courier for each shipment.
  - The courier moves from the warehouse to the pin and reports its position every 2 seconds.
  - Time is sped up, so a delivery takes about 5 minutes.
  - Status moves through Preparing, Picked up, In transit and Delivered.
- **D-3** As a buyer, I can watch the courier move live on a map, along with the delivery status.
  - Updates keep arriving when Delivery runs as two or more instances.

### Community (Phase 8)

- **S-1** As the system, I count a view once. (Phase 8a)
  - The player reports a view after 10 seconds of playback, or at the end of a shorter video.
  - One view counts per viewer per video per 30 minutes. A signed-in viewer is their account; an anonymous one is a key the gateway computes, never a value the browser chooses.
  - A count on a card may lag behind by a few seconds.
  - When Redis is down the view is lost and nothing else fails.
- **S-2** As a signed-in viewer, I can like or dislike a video and take it back. (Phase 8a)
  - Repeating the same reaction changes nothing. Changing a like to a dislike moves one count down and the other up.
  - The like count is public. The dislike count is shown only to the video's creator.
  - 1,000 users who like one video at the same moment add exactly 1,000 likes, and a second pass by the same users adds none. A k6 load test proves it in CI.
- **S-3** As a signed-in viewer, I can subscribe to a channel and unsubscribe. (Phase 8a)
  - I can't subscribe to my own channel. The subscriber count is public.
  - My subscriptions feed shows the public videos of my channels, newest first.
- **S-4** As a signed-in user, I can comment on a video and reply to a comment. (Phase 8b)
  - A comment is 1 to 2,000 characters of plain text. Replies go one level deep.
  - Comments come 20 at a time, sorted "top" (pinned first, then likes, then newest) or "newest". A comment can be liked.
  - I can edit my comment, which then shows "edited", and delete it. A deleted comment is never shown again.
  - The video's creator can delete any comment on their video, pin one, and turn comments off for the video. A comment by the creator carries a "creator" mark.
  - A user with a channel appears under the channel's name; a user without one under a display name they can change.
  - One user can post at most 10 comments a minute.
- **S-5** As a signed-in user, I can review a video. (Phase 8b)
  - One review per user per video: 1 to 5 stars and an optional text of up to 1,000 characters. I can change or delete it. A video's creator can't review it.
  - The video shows the average, the number of reviews and a bar for each star.
  - A review by someone who owns a copy of the video says so, for example "owner of copy 37, DVD".
- **S-6** As a signed-in user, I can report a comment, a review or a video, with a reason from a fixed list. (Phase 8b)
  - The report is stored. The admin's queue of reports comes in Phase 7.
- **S-7** As the system, I keep watching and buying independent of Community. (Phase 8a)
  - With Community stopped, the home page, the video page and the whole checkout still work, and the four existing browser tests pass.
  - A social control whose call fails is switched off with a short note. It never replaces the page with an error.
  - Cards keep showing the last counts Catalog received.

### Notifications (Phase 8)

- **N-1** As a signed-in user, I am told what happened. (Phase 8b)
  - A buyer is told when a copy is assigned and when a shipment is delivered.
  - A creator is told when a copy sells, when someone comments on their video and when someone subscribes. Unread ones of the same kind collapse into one, such as "5 new comments".
  - The author of a comment is told about a reply, and every subscriber of a channel about its new public video.
  - Each subscriber gets exactly one notification of a new video, even when the service stops halfway through writing them.
  - Notifications are kept for 90 days. The bell asks for the unread count every 30 seconds at first and gets live updates later.
- **N-2** As a signed-in user, I can turn each kind of notification off. (Phase 8c)

## Architecture

```mermaid
flowchart LR
    Browser[React app] --> Nginx[Nginx reverse proxy]
    Nginx --> Gateway[YARP gateway, the BFF]
    Gateway --> Catalog & Media & Inventory & Orders & Delivery & Community
    Orders --> Inventory & Payments
    Inventory --> Catalog
    Media --> Catalog
    Payments --> Provider[Payment provider: FakePay, Stripe in Phase 7]
    Browser -. sign-in page .-> Keycloak
    Gateway -. tokens .-> Keycloak
    Catalog & Media & Inventory & Orders & Payments & Delivery <--> Kafka[(Kafka)]
    Courier[Delivery courier] --> Kafka
    Delivery <--> Redis[(Redis: SignalR backplane)]
    Media & Worker[Media worker: FFmpeg] --> S3[(S3)]
    Browser -. upload parts, playback, downloads .-> S3
```

### Services

Each service is an ASP.NET Core app with its own PostgreSQL database, accessed through EF Core. A service reads and changes only its own data. Other services learn about that data through its API or its Kafka events.

| Service | Owns | Job |
|---------|------|-----|
| Gateway (YARP) | user sessions, in Redis | The backend-for-frontend: signs the browser in, keeps its tokens on the server and forwards API calls with the user's access token. From Phase 4 it also limits request rates, by user, and trusts Nginx alone for the request's scheme and the client's address. From Phase 8a it also limits reporting views and liking or subscribing, and names an anonymous viewer to Community by a key made from that address and the `User-Agent`. |
| Nginx (from Phase 4) | the certificate it makes for itself | The front door: ends HTTPS, serves the web app, passes `/api` and `/auth` to the gateway, and starts each request's trace. The trace id, returned as `X-Trace-Id`, is the correlation id. It's off-the-shelf software with our configuration. |
| Catalog | channels, video details and whether each video is a draft or published, a read copy of editions, a read copy of Community's counts | Browsing, search and channel pages, with each video's counts and the popular order, and the creator's own channel and videos: reading them, drafts included, and editing their name, title and description. A channel's slug never changes. |
| Media | uploads, processing jobs, files in S3, the owners of digital copies (from Inventory's events) | Upload links, FFmpeg conversion to HLS in a worker container of its own, download links. |
| Inventory | editions, stock, reservations, copies | Reservations and copy numbers. This is where the last copy is decided. |
| Orders | orders | Runs the checkout saga. |
| Payments | payment attempts | Talks to the payment provider and handles its callbacks idempotently. |
| Delivery | shipments, position history, the couriers' leases | Shipments, tracking and the SignalR hub for live maps. It runs as two API instances behind the gateway. |
| Delivery courier | nothing of its own: it leases shipments in Delivery's database | A second container of Delivery (`Delivery:Role` Courier) that drives the simulated couriers and produces their positions straight to Kafka (ADR 0022). |
| Keycloak | users, service clients | Sign-in, and tokens for calls between services. It's off-the-shelf software, not our code. |
| FakePay | payment sessions, in memory | A stand-in for a hosted payment page until Stripe test mode in Phase 7. A test double, not part of the store. |
| Community (from Phase 8; partly built) | reactions, subscriptions, view counts, comments, reviews, watch history and lists, notifications, a read copy of videos and channels (from Catalog's events) and of who owns which copy (from Inventory's) | The social side of the site. It calls no service and no service calls it. Watching and buying work without it. |

### The checkout flow

1. The buyer clicks Buy. Orders asks Inventory to reserve a copy and waits for the answer, so the buyer knows at once whether they got one.
2. The buyer clicks Pay. Orders asks Inventory to hold the reservation, then asks Payments for a payment, passing the hold's end, and sends the buyer to the provider's page.
3. The provider calls Payments back. Payments publishes "payment succeeded" or "payment failed", once per payment however often the callback comes.
4. On success, Orders asks Inventory to confirm the reservation. Inventory assigns the copy number and publishes "copy assigned". If the hold ran out first, Inventory takes the copy back when it is still on the shelf; when none is left (another buyer has it, or the sale ended) or the buyer already has one of this edition, Orders publishes "refund requested" instead, and Payments refunds.
5. On failure, Orders asks Inventory to release the reservation. A reservation nobody starts paying for expires after 10 minutes, and a held one after 45.
6. When Orders completes the order of a physical copy, it also publishes "shipment requested", with the address and the pin, in the same transaction. Delivery creates a shipment from it. "Copy assigned" makes a digital copy downloadable.

Every event is published through a transactional outbox, and every consumer ignores messages it has already handled. Orders' calls to Inventory and Payments are commands that are safe to repeat: each carries an id Orders chose, so a retry after a lost reply still takes effect only once. A consumer retries a call that failed because the other service was down, without a limit, so a payment event waits as long as Inventory is down. The copy is kept for 45 minutes from Pay; a confirm that arrives after that gets the copy when it is still on the shelf, and a refund when it is not or the buyer already has one of this edition (ADR 0013, "Amendment, 2026-12").

### The video flow

1. The creator gives the video a title. Catalog keeps it as a draft that only the creator sees.
2. The creator picks a file. Media checks with Catalog that the video is the creator's draft, starts a multipart upload in S3 and returns a presigned URL for each 64 MiB part. The browser sends the parts straight to S3; the file never passes through the gateway or Media. After a dropped connection or a reload it sends only the parts S3 doesn't have yet.
3. The browser tells Media the upload is complete. Media completes it in S3, checks the size, and in one transaction marks it Processing and adds a job to its own database.
4. The Media worker, a second container of the same service, claims the job with a lease, so a job whose worker dies is taken over. It runs FFmpeg to make HLS at 360p and 720p and a thumbnail, writes them to a public prefix of the bucket, marks the upload Published and publishes "video published" through the outbox. A file FFmpeg can't read fails at once; a failure that may pass is tried three times.
5. Catalog makes the video public. Anyone plays it from S3 with hls.js, and CloudFront serves the same files in Phase 6.
6. "Copy assigned" for a digital copy records its owner in Media, and Media signs a 15-minute download link to the private original for that owner only.

### Cross-cutting

- **Sign-in and permissions:** the gateway is a backend-for-frontend (BFF). It signs the browser in to Keycloak with the authorization code flow and PKCE, keeps the tokens on the server, and gives the browser only an HttpOnly session cookie. It adds the user's access token to each API call it forwards. Each service checks the token itself and enforces its own permissions with ASP.NET Core authorization policies, for example "a creator can change only their own editions". A service that calls another sends its own token, from the client credentials grant, and the callee names the callers it accepts.
- **Caching:** Redis, through HybridCache, for catalog reads. Redis is also the SignalR backplane when Delivery runs as several instances. The same Redis keeps the gateway's sessions and Community's views, within a bound of 128 MiB in Compose and 80 MiB on the cluster. At the bound, keys with a TTL go first, so Community's view buffer and the gateway's key ring are never evicted. Redis refuses new data only once no key with a TTL is left, and Community's buffer can bring it there only while its flush fails (ADR 0043). By then every session has been evicted, so every user is signed out and no one can sign in. Views are dropped, and a batch a failed flush left cannot be taken again, so the state needs an operator until #343.
- **Monitoring:** every service sends metrics, logs and traces with OpenTelemetry to an OpenTelemetry Collector. The collector forwards them over OTLP to Prometheus, Loki and Tempo, and Grafana shows all three from files in the repository. The collector also reads each consumer group's lag from Kafka. A single purchase, from the Pay click to the copy number and the shipment, appears as one trace across every service that takes part in it: Payments keeps the Pay click's trace with the payment and continues it when the provider calls back (ADR 0026).
- **Rate limits:** the gateway limits every client with a token bucket, and with a stricter sliding window each for buying (`checkout`, 10 a minute), reporting a view (`view`, 30) and liking or subscribing (`social`, 60). The key is the signed-in user, or the address Nginx reported for an anonymous visitor. A refusal is a 429 problem; the token bucket's also says when to retry, in `Retry-After`, while the sliding window's does not (ADR 0025).
- **Live updates:** the browser holds one WebSocket to Delivery's SignalR hub, through the gateway, with no fallback transport. Because it skips negotiation, the Delivery instances need no sticky sessions; a Redis backplane carries a message to a browser connected to the other instance. A browser can't add the CSRF header to a WebSocket, so the gateway checks the upgrade's `Origin` instead (ADR 0023).
- **Front door:** Nginx handles HTTPS and serves the web app, then passes `/api`, `/auth` and WebSocket traffic to the YARP gateway. It does what needs no knowledge of the user: TLS, static files with cache headers, security headers, a body-size limit, and the start of the trace. The gateway keeps what does: the session, the tokens, CSRF, the routes and the rate limits (ADR 0024). Locally the certificate is self-signed and made inside the Nginx container, so nothing is installed on the Mac.

### On Kubernetes (from Phase 5)

Phase 5 runs the same services on a kind cluster, built the way production teams run one and sized for a laptop. Its plan builds what this section describes. Compose stays the stack for daily work; the cluster is started for a session and deleted after it, like AWS in Phase 6.

```mermaid
flowchart TB
    Browser["Browser on the Mac"]
    subgraph cluster["kind cluster: 1 control plane node, 2 workers"]
        Envoy["Envoy Gateway: the Gateway, TLS, the trace's start"]
        subgraph nsApp["newstore"]
            Web["web: Nginx, files only x2"]
            BFF["gateway: YARP BFF x2"]
            Svc["catalog x2, inventory x2, orders x2, payments, media, delivery x2"]
            Bg["media-worker, delivery-courier"]
        end
        subgraph nsData["data"]
            PG[("Postgres: CloudNativePG")]
            Kafka[("Kafka: Strimzi")]
            Redis[("Redis")]
        end
        KC["identity: Keycloak"]
        Stubs["stubs: Floci (S3 and the secret store), FakePay"]
        Obs["observability: two collectors, Prometheus, Loki, Tempo, Grafana"]
    end
    Browser -- "https://localhost:8443" --> Envoy
    Envoy -- "/" --> Web
    Envoy -- "/api, /auth, sign-in callbacks" --> BFF
    Envoy -. "8180: sign-in page" .-> KC
    BFF --> Svc
    Svc --> PG
    Svc <--> Kafka
    BFF --> Redis
    Bg --> Kafka
    nsApp -. "OTLP" .-> Obs
```

The browser reaches one thing in the cluster, the Envoy proxy. Each namespace is a trust zone, and a network policy says who may call whom.

- **Cluster:** kind with one control plane node and two workers, on Kubernetes 1.34. Two workers make a node drain, a disruption budget and a spread constraint real. Each node's allocatable memory is cut down, so the cluster can never take more than about 12 GiB, whatever the pods' limits say (ADR 0028).
- **State:** operators run it. CloudNativePG runs one Postgres instance with a database and a role per service, as ADR 0002 has it; a `pg_hba` rule lets a role connect only to the database of its own name (ADR 0030). Strimzi runs one Kafka node, and the services still create their own topics. Redis is one plain Deployment. Each is one instance on the Mac; the count is a value for EKS.
- **Front door:** Envoy Gateway, through the Gateway API, takes over what ADR 0024 gave Nginx: TLS (with a certificate cert-manager issues and renews), the security headers, the body limit, the edge's own error bodies and the start of the trace. A small Nginx pod only serves the app's files. The YARP gateway is unchanged. It trusts forwarded headers from the pod network, and a network policy lets only the Envoy pods connect to it. In telemetry both stacks' front doors are named `front-door` (ADR 0032).
- **Configuration and secrets:** non-secret settings are a ConfigMap per service, loaded as the same `Section__Key` variables as Compose. A secret is made once, with a random value, in a secret store (Floci's Secrets Manager on kind, AWS Secrets Manager in Phase 6). External Secrets copies it into ordinary Secrets, so Postgres and a service get the same password and git holds no value. Rotation is by hand: a new value in the store, a refresh, then a rollout (ADR 0031).
- **Deploys:** every service is its own Helm release on one shared library chart, so a service deploys and rolls back alone. A migration runs as a hook Job before the pods are replaced; if it fails, the release fails and the old pods keep serving. One script installs everything in order. There is no GitOps controller yet.
- **Health and shutdown:** startup and liveness probes call `/health/live`, which runs the checks tagged `live` (the process and its background loops), and readiness calls `/health/ready`, which runs every other check (what a request needs). A pod sleeps 5 s before it stops, then has 30 s to finish requests, commit its Kafka offsets and close, and at most 3 s more to send its last telemetry, inside a 45 s grace period. A rolling update removes no pod before its replacement is ready, a test on every pull request proves that a rolling restart drops no request, and a job started by hand drains a node under the same load, where a dropped arrival only warns and a failed request still fails (ADR 0034).
- **Scaling:** the services on the request path run as two copies. The HTTP services scale on CPU with an HPA, and Delivery scales on the lag of the positions stream with KEDA, up to the partition count of its smallest topic. The last-copy test passes with two copies of Orders and of Inventory, which shows that correctness lives in Postgres and not in one process.
- **Monitoring:** the same stores and dashboards as Compose. Prometheus also scrapes what cannot push (the cluster's own state, the operators), and a second collector on each node reads the logs of pods that do not speak OTLP. A third dashboard shows the cluster: restarts, OOM kills, throttling and pending pods.

### Community (from Phase 8)

Phase 8 adds one service, Community, for everything a viewer does besides watching and buying. Community is partly built so far: its container (256 MiB in Compose, which takes the stack's limits to 12,096 MiB; ADR 0039), its database with the outbox, the inbox and a copy of Catalog's videos and channels kept from Catalog's snapshots (ADR 0042), likes and dislikes, subscriptions with their feed, and views through a buffer in Redis (ADR 0041), each with its counters, reachable through the gateway's routes; and the stats pass, which publishes the counters that changed at most once a second (ADR 0040). The rest of this section describes the plan; Catalog's snapshots, Community's copy of them, its likes, subscriptions and views, and the publishing of its counts are built, and so is Catalog's copy of the counts, on its cards and pages and in `sort=popular`.

```mermaid
flowchart LR
    Web[React app] --> Gateway[YARP gateway]
    Gateway --> Catalog & Community
    Community --> CommunityDb[(community database)]
    Community --> Redis[(Redis: view memory and buffer)]
    Catalog -- "video and channel snapshots" --> Kafka[(Kafka)]
    Inventory -- "copy assigned" --> Kafka
    Kafka --> Community
    Community -- "video and channel stats" --> Kafka
    Kafka --> Catalog
```

The gateway sends a browser's social calls to Community and everything else where it goes today. Catalog and Community talk only through Kafka: Catalog tells Community what exists, and Community tells Catalog the counts.

- **One service, not three and not Catalog:** putting likes and comments into Catalog would tie watching to them, and three services do not fit the cluster's memory. Inside Community the code is split by folder, so that cutting one part out later is a move, not a rewrite.
- **Counts on a card:** Community publishes a snapshot of a video's counts at most once a second, and Catalog stores the newest, as it stores Inventory's edition snapshots (ADR 0011, ADR 0040). A home page of 20 cards is one request to Catalog, and with Community down the cards show the last known counts. What is the viewer's own (did I like it, am I subscribed) is one separate call from the video page.
- **What a video is:** Catalog publishes a snapshot of a video and of a channel with every change, and Community keeps a copy. Community asks Catalog nothing, so a like does not wait for Catalog. Each write commits its row's snapshot with the change, and a pass every 10 seconds sends the rows no write has touched, such as the seed's, or every row again for a consumer that starts late (ADR 0042).
- **Lists of videos:** Community decides which videos and in which order (a feed, the history, Watch later) and returns ids. Catalog turns up to 50 ids into cards and leaves out any video that is not public, so a private or removed video can't show in a list whatever Community still holds.
- **Views and likes are counted differently:** a like is a row in PostgreSQL, written in one transaction with its counter, and is never lost. A view is remembered in Redis for 30 minutes and added to PostgreSQL by a background pass every 5 seconds, so a Redis restart can lose 5 seconds of views.
- **Notifications:** a new video writes one row per subscriber (fan-out on write).
- **Never in the money path:** the reserve, pay and confirm calls don't know Community exists.

## Stack

| Area | Choice |
|------|--------|
| Backend | ASP.NET Core on .NET 10, EF Core with PostgreSQL |
| Messaging | Kafka in KRaft mode, with the Confluent.Kafka client |
| Frontend | React with TypeScript, built by Vite; React Router, TanStack Query, Tailwind CSS and our own components on Radix primitives (ADR 0037; Angular until then); Leaflet with OpenStreetMap, hls.js |
| Sign-in | Keycloak. AWS Cognito is an option once the system runs in AWS. |
| Gateway | Nginx reverse proxy, then the YARP API gateway. On Kubernetes the reverse proxy is Envoy Gateway (Gateway API), with certificates from cert-manager. |
| Storage | S3: Floci on the Mac, real S3 and CloudFront in AWS. Not LocalStack, which now needs an account token and whose repository is archived, and not MinIO, whose repository is archived with no published images. |
| Cache | Redis |
| Monitoring | OpenTelemetry, Prometheus, Loki, Tempo, Grafana |
| Testing | xUnit, Testcontainers, PactNet contract tests, k6 load tests, Playwright browser tests |
| Containers | Docker, Docker Compose on the Mac, Kubernetes with Helm (kind on the Mac, EKS in AWS) |
| On Kubernetes (from Phase 5) | CloudNativePG for Postgres, Strimzi for Kafka, External Secrets with a secret store, KEDA and the HPA with metrics-server, kube-prometheus-stack. No Bitnami charts and no ingress-nginx. |
| Infrastructure | Terraform |
| CI/CD | GitHub Actions |

## Constraints

- **Cost:** everything runs free on the Mac, using Docker Compose for daily work and kind for Kubernetes practice. Real AWS is used only in short sessions. Each session runs `terraform apply`, deploys, tries things out, then runs `terraform destroy`. An AWS Budgets alert warns at $20 a month. To keep sessions cheap, Kafka runs inside the EKS cluster instead of on Amazon MSK.
- **Machine:** an Apple Silicon Mac with 32 GB of RAM. Every container image must run on arm64, and the full stack should fit in about 12 GB of Docker memory. Locally, one PostgreSQL server holds a separate database for each service.
- **Memory on the cluster (from Phase 5):** Kubernetes costs more than Compose for the same system, so the Compose rule cannot hold there. The rule has three parts. The sum of memory requests, plus Kubernetes itself, stays under 12 GiB. The sum of limits may go to about 14.70 GiB (15,053 MiB). And a hard fence caps what pods can really use: at most 1.5 GiB on the control plane node and 5 GiB on each worker, about 11.9 GiB with the kubelets. When pods go over, something inside the cluster is killed, never another project on the Mac. Compose and the cluster never run at the same time. Every image used on the cluster needs an amd64 build too, for CI.
- **SDK:** a .NET 11 preview SDK is also installed and `dotnet` uses it by default, so the repository pins .NET 10 with `global.json`.
- **Tools still to install:** Terraform. kind (v0.33.0), Helm (v4.3.2) and kubectl (v1.33.9) are installed, and Phase 5 installs nothing else: any other tool, k6 included, runs in a container or as a chart in the cluster. Node 26 is installed, for the web app, and FFmpeg (Homebrew), for Media's tests. Playwright's browser is installed only in CI (the owner chose not to download Chromium on the Mac).
- **Repository:** newstore is its own git repository on GitHub, with its own CI, issues and board.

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
| 6 | **AWS:** Terraform for the VPC, EKS, RDS, S3, CloudFront and ECR, plus a GitHub Actions deploy | `terraform apply` and a deploy give a working public URL, and `terraform destroy` leaves nothing billable. | AWS, IAM, Terraform, CD |
| 7 | **Hardening:** Stripe test mode, Pact contract tests, and the platform admin's pages (A-2, V-5) with the queue of reports. Of the creator sales page, the figures from Inventory are built (E-4, ADR 0038) and the studio's Sales page comes in Phase 8c; what is left here is a sales read model fed by completed orders. | Contract tests run in CI, and a Stripe test payment completes a purchase. | Contract testing, third-party webhooks |
| 8a | **Community, watch like on a video site:** the Community service, views, likes and dislikes, subscriptions and their feed, categories, shelves and "Up next", and the web app's new shell, home, watch and channel pages | A signed-in viewer likes a video, subscribes, and finds the video in Subscriptions (a browser test). 1,000 users like one video and report a view at the same moment: the video shows exactly 1,000 likes and 1,000 views, and a second pass by the same users changes neither (a k6 test). With Community stopped, the four existing browser tests pass. | Counters under a burst, a write-behind buffer, keyset pagination, a read model fed by events, a page that degrades |
| 8b | **Community, the conversation:** comments with replies, reviews with stars, notifications and reports | With two users in a browser test, one comments, the creator replies and pins, and the first one's bell shows the reply. A review changes the average on the card. With 10,000 subscribers and the handler killed halfway, every subscriber has exactly one notification of a new video. | Fan-out on write, moderation rules, a second event-fed read model |
| 8c | **Community, the personal area and the studio:** watch history, Watch later, Liked, Orders and Settings; visibility and removal; the studio's analytics, comments, sales and channel pages | In a browser test, a video watched in part continues where it stopped, the order shows in Orders, and the studio shows today's view and today's sale. A private video appears in no list, feed, history or notification. | Analytics by day, visibility enforced across services |

Phase 8 runs before Phase 6: the owner decided on 2026-12-23 to build it straight after Phase 5, so that AWS is then set up once, for the whole product. The platform admin's pages stay in Phase 7.

Watermarking each digital copy with its number and owner is stretch work after phase 7.

## How we work

The project runs as Scrumban, a mix of Scrum and Kanban:

- **Backlog:** the user stories above, as GitHub issues, with their IDs, for example "C-1", in the title.
- **Board:** a GitHub Projects board with the columns Backlog, Ready, In progress, Review and Done. At most three items can be in progress at once: raised from two on 2026-11-06 so that independent tasks can run in parallel. The limit still caps how many pull requests wait for review.
- **Code:** Claude writes the code and opens a pull request for each piece, with a walkthrough in its description. The owner reviews and merges it. `AGENTS.md` has the details.
- **Sprints:** two weeks each, with one sprint goal taken from the current phase. Each sprint ends with a short review and retro note in `docs/sprints/`.
- **Definition of Done:**
  - The acceptance criteria are met.
  - Tests pass in CI.
  - The feature's logs and traces show in Grafana (from phase 4 on).
  - This README, or a decision record, is updated.

## Decision records

Any choice with a real trade-off gets a short decision record in `docs/adr/`, stating the context, the decision and its consequences. Some decisions get comparisons instead of a single answer, because comparing is the lesson:

- **The last copy:** build at least two approaches, for example an optimistic concurrency token and a single conditional `UPDATE`. Run the k6 test against both and record the results.
- **The outbox:** write it by hand first, so its inner workings are clear, before considering a library.

## Repository layout

The starting layout. Change it, and record why, if a better one appears.

```
newstore/
├── README.md         this design
├── AGENTS.md         guidance for AI coding agents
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
│   ├── e2e/          Playwright (CI only: on the cluster in kind-e2e, on Compose every night): a new buyer buys a copy in Chromium, a buyer of a DVD watches the courier deliver it, and one purchase is one trace in Grafana; a creator uploads a video that plays in Chrome, and a broken file fails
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
│   └── kind/         from Phase 5: the cluster file and kubeadm-patches/, versions.env (every pin), services.txt and paths.txt;
│                     up.sh, down.sh, stop.sh, start.sh and images.sh; the checks (check-*.sh), the proofs (rollout-proof.sh,
│                     autoscaling-proof.sh) and the load runs (k6.sh, k6-front-door.sh)
└── docs/
    ├── getting-started.md   how to start or resume a phase in a fresh session
    ├── adr/
    ├── plans/        one implementation plan per phase
    └── sprints/
```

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
  - Memory: requests plus Kubernetes itself stay under 12 GiB, limits may total about 14.70 GiB, and a fence caps the pods. The second copies, the node drain and "the last copy with two copies" stay.
    - 2026-12-30: in the node drain's proof a dropped arrival is a warning, and a failed request or a 5xx still fails it; the rolling restart on every pull request still fails on one dropped arrival. On GitHub's runners a drain starves the runner's CPU, and k6 drops arrivals while no request fails (#258, ADR 0034). The drain's job runs only by hand since the same day: of 12 runs 3 measured a drain, because the pods of the drained worker rarely fit on the kept one (#333).
  - If kind in CI misses the load test's latency bounds, kind gets its own bounds from three measured runs, with the numbers in the pull request. Compose's bounds do not change.
    - 2026-12-21: kind kept CI's bounds and runs a lighter load instead; its latency gate runs from k6 on the runner through the front door, and the in-cluster load-test Job gates correctness only, and does not block on those runners, because the pod network inside kind stalls on GitHub's AWS-hosted runners (ADR 0036, #261).
    - 2026-12-23: on kind the burst's p99 is printed, with a warning when it reaches 8 s, and no longer fails the run; kind keeps gating correctness and the steady bound, and Compose keeps gating the burst at 8 s (ADR 0036). The steady load gets enough virtual users to reach its latency bound, so "nothing dropped" is no longer a stricter rule than the bound (#102). On the slowest CPU model, the AMD EPYC 7763, `compose-smoke`'s latency bounds and drops only warn and correctness still gates; the list of such models is one place in `tests/load/lib.sh`, and an unknown model gates (ADR 0036).
    - 2026-12-24: the same rule on kind's front door: on a listed model its steady bound and drops only warn too; the in-cluster Job is unchanged (ADR 0036). Every steady VU signs in during a warm-up before the measured window, so the steady bound measures buys, not sign-ins.
  - Two sprints: the first ends when the whole system runs on kind, the second when it rolls out, drains and scales.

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
  - Docker Compose for daily work. After you pull a change that adds a service, a database role or a realm client, run `docker compose down -v` once. The `-v` is for PostgreSQL: it runs its init scripts (`init.sql` creates each service's database and role) only when the data directory is empty ([postgres image](https://hub.docker.com/_/postgres), "Initialization scripts"), and that directory is the named volume `postgres-data`, which `down` removes only with `-v` ("Remove named volumes declared in the "volumes" section of the Compose file", [docker compose down](https://docs.docker.com/reference/cli/docker/compose/down/)). Keycloak needs only the `down`: `compose.yaml` gives it no volume (only the realm file, mounted read-only), so `start-dev` keeps the realm in its default database inside the container ("By default, the server uses the `dev-file` database.", [Keycloak databases](https://www.keycloak.org/server/db)), and `down` removes the container. A Keycloak container that is still there keeps the old realm, because `--import-realm` skips a realm that already exists ("If a realm already exists in the server, the import operation is skipped.", [Keycloak import and export](https://www.keycloak.org/server/importExport)), and `docker compose up` alone recreates a container only when "the service's configuration or image was changed after the container's creation" ([docker compose up](https://docs.docker.com/reference/cli/docker/compose/up/)), which a new realm file is not. Without it a stack from before the change misses the new database or client ([#136](https://github.com/infinitywalletwar/newstore/issues/136)).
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
  - One library chart, and a thin chart and a release per service, not an umbrella chart: one rollback must not roll back every service. One script and one versions file install everything in order. GitOps (Argo CD or Flux) is out for now: the README's Phase 6 names a push deploy, and the Mac has no memory for the controller.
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
