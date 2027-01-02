# Requirements

What newstore must do, and what it must not. The goals are in the [README](../README.md#goals); why each part is built the way it is, in [`architecture.md`](architecture.md) and the [decision records](adr/).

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
- **Code that isn't understood:** every non-obvious choice has a recorded reason (see [Decision records](decisions.md#decision-records)).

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

## Constraints

- **Cost:** everything runs free on the Mac, using Docker Compose for daily work and kind for Kubernetes practice. Real AWS is used only in short sessions. Each session runs `terraform apply`, deploys, tries things out, then runs `terraform destroy`. An AWS Budgets alert warns at $20 a month. To keep sessions cheap, Kafka runs inside the EKS cluster instead of on Amazon MSK. (The cloud: see [Decisions so far](decisions.md#decisions-so-far), 2026-12-27.)
- **Machine:** an Apple Silicon Mac with 32 GB of RAM. Every container image must run on arm64, and the full stack should fit in about 12 GB of Docker memory. Locally, one PostgreSQL server holds a separate database for each service.
- **Memory on the cluster (from Phase 5):** Kubernetes costs more than Compose for the same system, so the Compose rule cannot hold there. The rule has three parts. The sum of memory requests, plus Kubernetes itself, stays under 12 GiB. The sum of limits may go to about 14.95 GiB (15,308 MiB). And a hard fence caps what pods can really use: at most 1.5 GiB on the control plane node and 5 GiB on each worker, about 11.9 GiB with the kubelets. When pods go over, something inside the cluster is killed, never another project on the Mac. Compose and the cluster never run at the same time. Every image used on the cluster needs an amd64 build too, for CI.
- **SDK:** the .NET 11 SDK (11.0.100) is also installed and `dotnet` uses it by default, so the repository pins .NET 10 with `global.json`.
- **Tools still to install:** Terraform. kind (v0.33.0), Helm (v4.3.2) and kubectl (v1.33.9) are installed, and Phase 5 installs nothing else: any other tool, k6 included, runs in a container or as a chart in the cluster. Node 26 is installed, for the web app, and FFmpeg (Homebrew), for Media's tests. Playwright's browser is installed only in CI (the owner chose not to download Chromium on the Mac).
- **Repository:** newstore is its own git repository on GitHub, with its own CI, issues and board.

## User stories

Requirements are written as user stories with acceptance criteria. They are the starting backlog (see [How we work](phases.md#how-we-work)).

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
