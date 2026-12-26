# Purchase path fixes: four findings of the 2026-12-24 review, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. The `code-writer` agent builds each task and sees only that task's text, so every task carries the names its neighbours rely on. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A buyer who pays gets the copy or a clear answer: a payment session never outlives the hold, a Pay that Payments refuses frees the copy at once and says why, a confirm that arrives late still gets the copy when it is on the shelf, and a buyer told "try again" after a lost reserve gets an order, not ten minutes of `already-holding`.

**Architecture:** No new service, table, event or background loop. Payments learns the hold's deadline from Orders (`payBy`) and refuses a session that would end after it. Orders closes an order whose Pay is refused. Inventory's confirm takes a copy back from the shelf for a reservation that was held and has expired, and it answers one new read: "which reservation does this buyer hold on this edition?". Orders uses that read to adopt a reservation it never recorded, and a unique index makes one reservation belong to one order.

**Tech Stack:** as it is. No new NuGet or npm package, no web file, no gateway route, no chart, no Compose change. A task that wants one stops and says "needs the owner's approval".

**Spec:** the review, `.superpowers/sdd/system-review-2026-12-24/purchase-path.md` (P1, P2, P3, P5), and the brief, `.superpowers/sdd/purchase-path-fixes/planner-brief.md`. Every finding was read again in the code on `main` at `7b0fdf7` on 2026-12-25. Nothing was built or run, and no database, Kafka or container was touched. All paths are relative to the repository root, `example/newstore/`. The review and the brief are working files that git ignores (`.superpowers/sdd/.gitignore`); this plan was one too until the owner's answer to question 6.

## Questions for the owner

Each can be answered in a line. F1, F2, F4 and F5 can start without an answer; **F3 waits for question 1.**

1. **(Review Q2, finding P3.)** A buyer paid in time, and the confirm reaches Inventory after the hold ended. Choose: **(a)** refund, as today, and say so in the README and ADR 0017 (F3 becomes a documents-only change); **(b)** give the copy when one is still on the shelf, and refund only when it has gone to another buyer (F3 as planned; no number changes; ADR 0013's "a payment that succeeds at minute 46 is refused" changes, one test in `HoldTests` is replaced and one loses its last three lines); **(c)** as (b), and also keep every held copy longer (question 2). I recommend (b).
2. **(Review Q2 and Q3; this one is a number.)** How long does Inventory keep a held copy after the last moment the buyer can pay? Today it is 14 min 30 s after a first Pay (45 min − 30 min − 30 s) and less than nothing after a retried Pay: the session can outlive the hold by up to 30 min 30 s. The plan enforces "never less than 0" and changes no number. Options: **(a)** 0, as planned: a failed Pay can be retried for 14 min 30 s, and a payment made in the session's last seconds relies on 1 (b); **(b)** a slack S taken from the retry window (Orders sends `payBy` = the hold's end − S): a failed Pay can be retried for 14 min 30 s − S, and no copy stays off sale longer; **(c)** a longer `HoldTtl`: every paying buyer gets more margin, C-1's "45 minutes" changes, and a held copy whose provider went quiet (P6) stays off sale that much longer. I recommend (a) until it is measured. What to measure before choosing S or a new `HoldTtl`: how late confirms arrive. F3 adds `inventory.confirm.lateness` and `inventory.confirms` by outcome; `orders.completion.delay` exists, but its last bucket is 60 s (`src/Services/Orders/OrdersMetrics.cs:25`).
3. **(Finding P1.)** An edition row priced 0 that was created before #304 can still be bought. With F2 its Pay answers 409 and frees the copy at once, but the edition stays listed. Shall the main session check your database for such rows (`SELECT id FROM editions WHERE price <= 0` in `inventory`) so you can end their sale, or leave it? I recommend the check. I did not run it: the stack is yours.
4. **(Finding P1, next to P4.)** A 401 or 403 from Payments or Inventory during Buy or Pay stays a 500, as `src/Services/Orders/Clients/InventoryClient.cs:90-92` says on purpose ("a bug in Orders or in the setup"). Keep it for the decision on P4 (the review's Q4), or answer 503 in F2? I recommend keeping it: P4 should decide the handlers and the endpoints together.
5. **(Finding P5.)** When Buy finds that the buyer already holds a reservation Orders never recorded, F5 gives the buyer an order for that reservation, with whatever is left of its 10 minutes. The alternative releases it and reserves again: a fresh 10 minutes, but in a sold-out sale the copy goes back to the crowd first, and the buyer may lose it. Adopt (planned), or release and reserve again? I recommend adopting.
6. **(Process.)** Shall the main session copy this plan to `docs/plans/2026-12-25-purchase-path-fixes.md` and open one issue per task (five), so each pull request can tick its steps and close its issue as `AGENTS.md` asks? I recommend yes. Until then each task below says "Issue: to be opened".

**Answered (the owner, 2026-12-25).** 1: **(b)**, the copy when one is still on the shelf, and the refund only when it has gone to another buyer; F3 as planned. 5: **adopt** the reservation; F5 as planned. 6: **yes**; this file is the plan, and the tasks are issues #314 (F1), #315 (F2), #316 (F3), #317 (F4) and #318 (F5). 2 and 4 were not put to the owner and stand at the plan's recommendation: no number changes until confirms' lateness is measured (F3 adds the metric), and a 401 or 403 stays a 500 until P4 is decided. 3: the owner's local stack was recreated from empty volumes on 2026-12-25, which removed its rows priced 0; another database is checked with the query above.

The review's Q1 (free editions) is answered: "no free editions, the owner's decision of 2026-12-24" (`src/Services/Inventory/Editions/EditionEndpoints.cs:261`). Its Q4 to Q6 belong to findings this plan does not touch.

## The four findings, checked against `main` at `7b0fdf7`

| Finding | Verdict | What the code does today | Fixed by | Size |
|---|---|---|---|---|
| **P3.** The hold is judged when the confirm arrives | **Real, and it is a trade-off, not a bug.** No design removes it without a number (question 2). | Confirm refuses a reservation the sweep expired (`src/Services/Inventory/Reservations/ReservationService.cs:103-104`) and expires one past its deadline itself (`:107-116`); the sweep expires `Held` rows at `expires_at` (`:226-227`); Orders then refunds (`src/Services/Orders/Saga/PaymentEventHandlers.cs:61-63`). | F3 removes the refund whenever the copy is still on the shelf. The rest is question 2. | M |
| **P2.** The session can outlive the hold | **Real.** | The session's end is `now + SessionLifetime + ExpiryMargin` at the moment of the call (`src/Services/Payments/Provider/FakePayProvider.cs:40`); Pay sends Payments no deadline (`src/Services/Orders/Orders/OrderEndpoints.cs:207-208`); a second hold does not move the deadline (`ReservationService.cs:56-57`) and answers `Held` even after it has passed. | F1 (Payments refuses), then F2 (Orders sends the deadline and closes the order) | S + M |
| **P5.** Buy discards its reservation id | **Real.** | The id is a local variable (`OrderEndpoints.cs:53`); a `TransientFailureException` answers 503 and forgets it (`:59-62`); a caller's cancellation is not caught at all (`src/Services/Orders/Clients/ServiceCall.cs:31-34`); the next Buy's `already-holding` with no open order is passed on as 409 (`OrderEndpoints.cs:64-76`). | F4 (Inventory's read), then F5 (Orders adopts) | S + M |
| **What is left of P1.** A refused Pay is a 500 and a 45-minute hold | **The trigger is closed; the defect behind it is real.** #304 refuses a price of 0 on create and on change (`EditionEndpoints.cs:225`, `:249`, `:265-270`). Orders still turns any 4xx from Payments into an unhandled `HttpRequestException` (`src/Services/Orders/Clients/PaymentsClient.cs:19-23`), and Pay catches only `TransientFailureException` (`OrderEndpoints.cs:223`), after the hold was made and saved (`:193`, `:201`). | Reachable today: an edition row priced 0 from before #304 (no migration or check constraint fixes old rows; `src/Services/Inventory/InventoryDbContext.cs:25` checks only the copies), and a 401 or 403 (question 4). Reachable from F1 on: Payments' new 409. | F2 | (in F2) |

What is **not** reachable, so not planned:

- **An amount above the column.** Inventory's `MaxPrice` (`EditionEndpoints.cs:19`) equals Payments' `MaxAmount` (`src/Services/Payments/Payments/PaymentEndpoints.cs:13`).
- **A bad `returnUrl`.** Orders validates `Orders:WebBaseUrl` at startup (`src/Services/Orders/Program.cs:33-37`).
- **A refusal by the provider.** FakePay refuses a session only for a missing key, an amount that is not positive, a bad URL or an `expiresAt` outside 30 minutes to 24 hours (`src/Fakes/FakePay/Sessions/SessionEndpoints.cs:45-63`). Payments prevents the first three, and the fourth needs Payments' clock to be more than 30 s behind FakePay's (`ExpiryMargin`), which containers on one host cannot be. If it happened, Payments would answer 500 (`PaymentEndpoints.cs:60` catches only transient failures) and Orders 503 "try again" for ever, with the copy held 45 minutes. Phase 7 (Stripe) makes a provider's refusal ordinary; F2's "a refused Pay closes the order" is the half of that fix that Orders needs, and Payments' half (a provider 4xx becomes a 4xx of its own) belongs to Phase 7's plan.

## Where the review and the code differ

- **The review's commit.** Its header says `fa3cff6`; the brief says `fccae9c`. Between `fa3cff6` and `7b0fdf7` the purchase path changed in two files only: `EditionEndpoints.cs` (the price rule) and `ReservationExpiryService.cs` (the timer is made in `StartAsync`). Three of its line numbers moved: README 136 is 137, README 262 is 263, and the consumer's seek is `src/Shared/Messaging/Kafka/KafkaConsumerService.cs:243-266` (`WaitToRetry`).
- **P1 was closed only at its trigger.** The review's smallest fix had two parts; #304 did the first (refuse 0) and not the second ("map Payments' 400 to a 409 in Orders"). Also, each click does not start a new 45 minutes: the first hold sets the deadline and a repeat changes nothing (`ReservationService.cs:56-57`).
- **P2 needs a first Pay that never made a session.** When the first Pay reached FakePay and only the reply was lost, the retry gets the first session back, because the idempotency key returns it and ignores the new arguments (`src/Fakes/FakePay/Sessions/SessionStore.cs:19-33`), and that session ends inside the hold. The finding is real when Payments or FakePay was down for the first click, which is what `Payments_down_on_pay_keeps_the_holds_deadline` (`tests/Orders.Tests/PayTests.cs:170`) sets up.
- **P3's proposed fix compares two times the code does not have, and after F1 it does not need them.** `PaymentSucceeded.OccurredAt` is the moment Payments handled the webhook (`src/Services/Payments/Payments/WebhookEndpoint.cs:40`, `:92`), not the moment the buyer paid, and FakePay's webhook carries no time at all (`src/Fakes/FakePay/Webhooks/WebhookSender.cs:19`). Carrying a payment time would grow four contracts (FakePay's webhook, `ProviderEvent`, `PaymentSucceeded`, confirm's request) and make Inventory compare its clock with the provider's. Once F1 and F2 hold "the session ends no later than the hold", every success was paid in time, up to the difference between the provider's clock and Inventory's. So the open question is not "when did the buyer pay" but "how long does Inventory keep a copy for news that is on its way", and that is a number: question 2. The review's "grace period" and its Q3's "35 minutes" are that same number seen from two sides.
- **P3's 14.5 minutes is the margin of a first Pay only.** After a retried Pay it is smaller, and today it can be negative (P2).
- **An abandoned held copy normally comes back after about 30.5 minutes, not 45.** The provider's session expires, Payments publishes `PaymentFailed`, and Orders releases (`PaymentEventHandlers.cs:138-143`). The 45-minute sweep is the backstop for a provider that goes quiet (P6). So a longer `HoldTtl` costs shelf time only in P6's cases. This matters for question 2 (c). P1's 45 minutes are real because there no session exists to expire.
- **P5: the answer after the commit.** The review says Inventory's response "needs a second pooled connection". What the code shows is one more read after the reserve statement committed (`src/Services/Inventory/Reservations/ReservationEndpoints.cs:44-45`, `:115`); either way there is a window between the commit and the answer, which is all the finding needs.
- **P5's preferred fix (write the order first) is not the smallest.** See the decisions below.

## What this plan decided where the review left a choice

The owner can change any of these; each task's walkthrough gives the reason and the alternative.

| # | Decision | Rejected, and why | Task |
|---|---|---|---|
| 1 | Payments owns the rule "the session ends no later than `payBy`", with today's `SessionLifetime` and `ExpiryMargin`. Orders sends the hold's deadline and nothing else. | A copy of the session's length in Orders ("refuse when less than 35 minutes remain"): a second place for one number, which is what ADR 0013 rejected for the hold ("two services each hold part of one rule"). | F1, F2 |
| 2 | A session that would not fit is refused; Payments does not shorten it. | A shorter session: the provider's minimum is 30 minutes (`SessionEndpoints.cs:19`, `:60`), and `SessionLifetime` already is that minimum. | F1 |
| 3 | A second hold still does not move the deadline. | Letting a retried Pay extend the hold: a buyer could keep a copy for ever by clicking Pay while Payments is down, and ADR 0013 says "retrying a hold cannot stretch the deadline". | F2 |
| 4 | A refused Pay releases the copy first and closes the order second; if the release gets no answer, Pay answers 503 and the order stays open. | Closing first: a failed release would leave a closed order with a copy held for 45 minutes. | F2 |
| 5 | A Pay refused as `hold-too-short` ends the order as `Expired` with the existing 409 `order-expired`; any other refusal ends it as `Failed` with a new 409 `payment-refused`. No new status. | A new order status: an enum member the web app would have to learn first. | F2 |
| 6 | P3: confirm takes a copy back from the shelf for a reservation that was held and has expired; it carries no payment time and adds no grace. | The review's payment time plus grace (see above); a hold with no timer, ended only by the payment's outcome (it would turn P6's quiet provider into a copy that never comes back). | F3 |
| 7 | The retake yields to anything the buyer already has on that edition: a live reservation or a copy. | A second copy for one buyer, against C-1 ("I can own at most one copy of each edition"). | F3 |
| 8 | P5: Buy recovers by asking Inventory which reservation the buyer holds, and adopts it. | **Write the order first** (`Reserving`): an insert and then an update or a delete for every Buy, the 990 losers of a burst of 1,000 included, on the path whose latency CI gates; nullable columns for what Orders learns only from the answer (video, format, price), so a migration; and a new status the browser can see. **Release on a 503 or a cancel**: the release can arrive before Inventory commits the reserve it is meant to undo, and it does nothing when Orders crashed. **An id derived from buyer and edition**: after an expiry the same id answers 200 `Expired` for ever (ADR 0013, Consequences). | F4, F5 |
| 9 | One reservation belongs to one order: a unique index on `orders.reservation_id`. | Trusting the open-order lookup: two clicks that both adopt would make two orders, two payments and one copy. | F5 |
| 10 | The lookup is a new GET, not a field on the 409. | An extension member on `already-holding`: it changes an answer every caller already reads, and Orders would still need a second call for the price and the deadline. | F4 |

## Numbers these findings rest on

**No task changes any of them.** A task that finds it needs one changed stops and replies NEEDS_CONTEXT.

| Number | Value | Where |
|---|---|---|
| Time to start paying (`ReservationTtl`) | 10 min | `src/Services/Inventory/InventoryOptions.cs:8` |
| The hold (`HoldTtl`) | 45 min | `InventoryOptions.cs:13` |
| Inventory's sweep (`ExpirySweepInterval`) | 5 s | `InventoryOptions.cs:15` |
| The payment session (`SessionLifetime`) | 30 min, validated 30 min to 24 h | `src/Services/Payments/PaymentsOptions.cs:9`, `src/Services/Payments/Program.cs:33` |
| Added to the session's end (`ExpiryMargin`) | 30 s | `PaymentsOptions.cs:29` |
| **The "15 minutes": hold − session − margin** | **14 min 30 s** (derived, a first Pay only) | the three rows above |
| The provider's range for a session | 30 min to 24 h | `src/Fakes/FakePay/Sessions/SessionEndpoints.cs:19-20` |
| FakePay's sweep and webhook retry | 5 s, 2 s | `src/Fakes/FakePay/FakePayOptions.cs:30`, `:27` |
| Webhook timestamp tolerance | 5 min | `PaymentsOptions.cs:44` |
| Session creation: per attempt, in all, retry pause, ceiling | 2 s, 5 s, 200 ms, 8 s | `PaymentsOptions.cs:37-41`, `Program.cs:31` |
| Orders' calls: per attempt, in all, retries; limiter queue | 10 s, 30 s, 3 (the standard handler's [defaults](https://learn.microsoft.com/dotnet/core/resilience/http-resilience#standard-resilience-handler-defaults)); 1,000 | `src/Shared/ServiceDefaults/Security/ServiceClientExtensions.cs:54` |
| `Retry-After` on Orders' 503 | 5 s | `src/Services/Orders/Problems.cs:27` |
| Pay's save: tries | 3 | `OrderEndpoints.cs:244` |
| Consumer: attempts before dead-letter; transient pause, first and longest | 3; 1 s, 30 s | `src/Shared/Messaging/MessagingOptions.cs:27`, `:33`, `:36` |
| Partitions of `payments.payments` and `orders.orders` | 3, 3 | `src/Shared/Contracts/Payments/PaymentEvents.cs:13`, `src/Shared/Contracts/Orders/RefundRequested.cs:13` |
| Load overlay: time to start paying, sweep | 30 s, 1 s | `compose.load.yaml:15-16` |
| Load test, correctness (fixed) | `checks` rate 1, `copies_confirmed` 10, `sold_out` 990, `http_req_failed` 0, `server_errors` 0 | `tests/load/last-copy.js:200-205` |
| Load test, latency in CI | `P99_MS=3500`, `BURST_P99_MS=8000` | `.github/workflows/ci.yml:159-160` |

F3 adds a histogram with declared buckets (`AGENTS.md`: "a duration is a histogram in seconds that declares its buckets"). Buckets are what the instrument can tell apart, not a bound on anything; the task names them and the owner can change them in its pull request.

## Global Constraints

`AGENTS.md` binds every step. What binds every task here:

- **Branch and pull request.** Branch `fix/<slug>` from the latest `main` (as #304's `fix/price-above-zero`). Conventional Commits. The body has `Closes #<issue>` once question 6 gave the task an issue. It merges only when CI is green. The owner merges.
- **Walkthrough.** The pull request body: what the code does, how to run its tests, each decision with its why and its alternative, one Mermaid diagram with two or three sentences under it, the interview questions the task names with a model answer each, and one small change the owner can make to check their understanding (these are `AGENTS.md`'s hard parts: reservations, the checkout saga). A statement about a framework or a tool links its documentation or names the code or the command that proved it; unchecked, it stays out.
- **Size.** No task passes M, about 500 changed lines with tests (migrations not counted). One that grows stops and splits, and says so.
- **Contracts only grow.** No event record changes in any task. A new field on a request is optional. Each task says how the other side reads it before and after.
- **Numbers.** See the table above. A threshold, bound, quota or ceiling changes only with a measurement and the owner's word. No load-test gate, timeout, TTL or interval is edited to make a test pass.
- **The last copy sells exactly once.** No task touches the reserve statement (`src/Services/Inventory/Reservations/ConditionalUpdateStrategy.cs:67-78`), the sweep's statement (`ReservationService.cs:223-234`) or `tests/load/`.
- **Service code.** Errors are `application/problem+json` with `type` `urn:newstore:problem:<slug>`. A `Meter` is named `NewStore.<Something>`; an id never goes on a metric. A log message is a `LoggerMessage` method (CA1848), as `src/Services/Orders/OrdersLog.cs` has them.
- **Tests.** Real PostgreSQL and Kafka through Testcontainers, with `NewStore.TestSupport` and the existing fixtures (`OrdersFixture`, `PaymentsFixture`, `NoSweepFixture`, `ConditionalUpdateFixture`), never a copied factory. `TestContext.Current.CancellationToken` on every call that takes a token. Tests come first: write them, run them, see them fail for the reason the step names, then write the code.
- **The Mac.** No browser, no `sudo`, no install. The owner's Compose stack (22 services) is theirs: an implementer never starts, stops or restarts it and runs no `docker compose` command. Other projects' containers are never touched. A task's proof comes from its tests and from CI.
- **Stopping for the owner.** An implementer cannot reach the owner. Wherever a step says **stop**: write what was found into the report, reply NEEDS_CONTEXT, and touch nothing further until a later dispatch says the owner agreed.
- **CI runs.** An implementer does not push. The main session pushes the branch and hands the run's result back.
- **README and ADRs.** A task that changes what they describe updates them in the same pull request. This plan amends ADRs 0013, 0014 and 0017 and adds none (numbers 0039 to 0044 are spoken for by Phase 8).

## Review Focus

The five inputs most likely to bite a buyer that the tasks' own happy-path tests would miss. Each has its test in the task that owns the code.

1. **A confirm and an expiry racing.** The sweep and a late confirm reach one reservation in the same instant, in either order. Expected: the copy ends confirmed once, no deadlock, numbers without a gap. Tests: `Late_confirms_and_the_sweep_at_once_end_confirmed_without_a_deadlock` and `Ten_late_confirms_and_thirty_new_buyers_never_take_more_than_ten_copies` (F3).
2. **A redelivered event.** `PaymentSucceeded` is handled again after a late confirm took a copy back. Expected: the same number, no second copy leaves the shelf, one `CopyAssigned`. Test: `A_second_confirm_after_a_late_one_returns_the_same_number_and_takes_no_copy` (F3). Orders' side is pinned already by `Duplicate_PaymentSucceeded_confirms_once` (`tests/Orders.Tests/SagaTests.cs:231`).
3. **A clock that differs between services.** `payBy` is Inventory's instant, the session's end is computed from Payments' clock, and the provider enforces it with its own. Expected: the two are compared as instants, never as text or local time; Orders never compares its own clock with Inventory's deadline when it adopts a reservation; and a payment the provider's slow clock let through after the hold ended meets F3's rule, not a guaranteed refund. Tests: `The_session_end_is_compared_with_payBy_as_an_instant` (F1), `An_overdue_reservation_the_sweep_has_not_reached_is_404` (F4), `A_buyer_who_paid_in_time_gets_the_copy_when_the_confirm_arrives_after_the_sweep` (F3).
4. **A provider that answers after the deadline.** The session call is slow, or the webhook arrives after `reservedUntil`. Expected: the session's end was fixed before the call and still fits; Orders asks Inventory to confirm whatever its own `reservedUntil` says. Tests: `A_slow_provider_does_not_move_the_session_past_payBy` (F1), `A_PaymentSucceeded_that_arrives_after_reservedUntil_still_asks_Inventory` (F2).
5. **A second click.** Two Pays that are both refused; two Buys that both find the same orphaned reservation; a second Buy while the first is between Inventory's answer and its own save. Expected: one closed order; one order for one reservation, and both clicks get it. Tests: `Two_pay_clicks_that_are_both_refused_close_the_order_once` (F2), `Two_clicks_that_adopt_one_reservation_end_with_one_order` and `A_second_click_while_the_first_buy_is_saving_ends_with_one_order` (F5), `Ten_parallel_creates_with_payBy_make_one_session` (F1).

## Running tasks at once

| Lane | Tasks, in order | May start when |
|---|---|---|
| P (Payments) | F1 | now |
| I (Inventory) | F4, then F3 | F4: now. F3: F4 has merged **and** question 1 is answered. |
| O (Orders) | F2, then F5 | F2: F1 has merged. F5: F2 and F4 have merged. |

- **At once:** F1 with F4; then F2 with F3. F5 runs last. Two tasks at a time, as Phase 8a's plan has it; these lanes share no source file with Phase 8a's (Catalog, Community, the gateway, the web app).
- **One after another, and why:**
  - F2 and F5 both edit `src/Services/Orders/Orders/OrderEndpoints.cs` and `tests/Orders.Tests/Stubs.cs`.
  - F4 and F3 are both Inventory's reservation code (`ReservationEndpoints.cs`, `ReservationService.cs`) and may both add a helper to `tests/Inventory.Tests/Api.cs`. F3 also waits for question 1, so F4 goes first. If the owner answers early and wants F3 at once with F4, they can run together, and the second to open its pull request rebases.
  - F2 needs F1's `payBy` to exist in Payments for its end-to-end meaning (Orders' tests use a stub, so it compiles without it; the order is for what a deploy does).
  - F5 calls F4's endpoint.
- **Migrations and model snapshots.** Only **F5** adds a migration; it changes **Orders'** snapshot (`src/Services/Orders/Migrations/OrdersDbContextModelSnapshot.cs`). F1 touches no table of Payments, F2 none of Orders (it reuses `Expired` and `Failed`), F3 and F4 none of Inventory (they use `reservations.held_at` and the existing partial unique index). So no two tasks share a snapshot, and none collides with a Phase 8a migration (Catalog's and Community's contexts).
- **Documents.** F2 and F3 both edit `README.md`'s checkout section and ADR 0013 in different places. Whichever opens its pull request second rebases on the first.

## What a test on the Mac cannot prove

| Claim | Why not on the Mac | What shows it |
|---|---|---|
| A normal Pay still gets a session with the real Payments, FakePay and Inventory (`payBy` 45 min ahead, the session 30 min 30 s) | Orders' tests stub Payments; Payments' tests stub FakePay | `compose-smoke` and `kind-smoke`: `last-copy.js`'s winners pay (`pay is 200`, `copies_confirmed` count 10, `tests/load/last-copy.js:201`); `kind-e2e`'s `checkout.spec.ts`; nightly's Compose `e2e` |
| The last copy still sells exactly once under a burst after F3 and F5 | 1,000 buyers through the gateway need the stack | `compose-smoke`'s load test and `kind-smoke`'s last-copy proofs, unchanged: `sold_out` 990, `checks` rate 1, the teardown's numbers 1 to 10 |
| F5's unique index and F3's extra branch cost the burst nothing visible | latency on the Mac is not CI's | `compose-smoke`'s `P99_MS=3500` and `BURST_P99_MS=8000`, unchanged; a run that passes them on a CPU model outside `slow_cpu_models` |
| A late confirm after a real outage (Inventory down past the hold's end) | it needs a stopped service and 45 minutes | **Nothing in CI shows it.** The load test never waits out a hold. The proof is `LateConfirmTests` with a moved clock, and after a deploy the counter `inventory.confirms{outcome="retaken"}` |
| A reserve whose answer was lost in a real burst is adopted | the loss needs a proxy or a pipeline that gives up | **Nothing in CI shows it directly.** The proof is `BuyTests` against the stub and `LiveReservationTests` against the real Inventory. `last-copy.js` sends one Buy per buyer and never retries one (`:313-331`) |
| Two clocks that disagree | containers on one host share its clock | unit and integration tests only (Review Focus 3) |
| Two copies of Orders adopting one reservation | the tests run one host | the unique index is the guard and is tested through two parallel requests; `kind-smoke` runs two copies of Orders but does not make this race |

## File structure

No new project or folder. New files: `src/Services/Payments/Payments/SessionWindow.cs` and `tests/Payments.Tests/PayByTests.cs` (F1); `tests/Inventory.Tests/LateConfirmTests.cs` (F3); `tests/Inventory.Tests/LiveReservationTests.cs` (F4); one migration in `src/Services/Orders/Migrations/` (F5). Names of private methods, log messages and helper types inside the files a task lists are the implementer's.

---

### Task F1: Payments refuses a session that would outlive the hold

Finding P2, Payments' side. Issue #314. Branch `fix/pay-by`. Lane P. Size S.

**As built (#312), where it differs from the text below.** The review found that a refusal decided before the row lock leaves a window in which two creates of one order end as a 409 for one and a session for the other, and Orders (F2) releases the copy on a 409. So there is no early refusal: a create that finds no stored session inserts the attempt if it is absent, takes the row lock, looks again, and only there checks `payBy`. A refused first create therefore leaves an attempt row without a session, and the test this task names `A_create_whose_session_would_outlive_payBy_is_409_and_makes_nothing` is `..._is_409_and_asks_for_no_session`. A `payBy` must carry an offset (documented, not refused). ADR 0014's amendment has the reasons, and what a 409 guarantees to F2.

**Files:**
- Create: `src/Services/Payments/Payments/SessionWindow.cs`, `tests/Payments.Tests/PayByTests.cs`
- Modify: `src/Services/Payments/Payments/PaymentContracts.cs`, `PaymentEndpoints.cs`, `PaymentService.cs`; `src/Services/Payments/Provider/IPaymentProvider.cs`, `FakePayProvider.cs`; `src/Services/Payments/Problems.cs`; `tests/Payments.Tests/ProviderTests.cs` (the new argument); `docs/adr/0014-payments-and-the-fake-provider.md` (an amendment at the end)

**Interfaces:**
- **Request:** `CreatePaymentRequest(Guid OrderId, decimal Amount, string? ReturnUrl, DateTimeOffset? PayBy = null)`. `PayBy` is the instant the caller's hold ends.
- **The rule, in one place:** `public static class SessionWindow` with `End(DateTimeOffset now, PaymentsOptions options)` = `now + options.SessionLifetime + options.Provider.ExpiryMargin` (today's value, moved from `FakePayProvider.cs:40`) and `Fits(DateTimeOffset sessionEnd, DateTimeOffset? payBy)` = `payBy is null || sessionEnd <= payBy`. Equal fits. Public and static, so a test calls it without a host.
- **`IPaymentProvider.CreateSessionAsync(PaymentAttempt attempt, string successUrl, string cancelUrl, DateTimeOffset expiresAt, CancellationToken ct)`.** The provider sends the `expiresAt` it is given and computes none, so the value checked is the value sent.
- **`PaymentService.CreateAsync(orderId, amount, returnUrl, payBy, ct)`** returns `Ready(PaymentAttempt Attempt, bool Created)` or `HoldTooShort`. In this order:
  1. The order already has an attempt with a session: `Ready` with it, **whatever `payBy` says**. A repeat of a create must return the URL the buyer needs (ADR 0014, decision 6).
  2. `SessionWindow.Fits` fails for `now`: `HoldTooShort`, and nothing is inserted.
  3. Insert as today (`PaymentService.cs:24-30`), then under the row lock (`:47-48`) look again, compute the end from the clock **now** (a caller may have waited for the lock), check it again, and only then call the provider with that end. A failed check under the lock rolls back and answers `HoldTooShort`; the attempt row stays without a session, as it does today after a provider outage.
- **Answer:** `HoldTooShort` is 409 `urn:newstore:problem:hold-too-short`, title "The hold ends before a payment session would." (`Problems.Conflict(slug, title)`, a new helper as Orders' `Problems.cs:11-12` has it). Everything else as today.
- **Produces, for F2:** the field `payBy` and the 409 type `urn:newstore:problem:hold-too-short`.
- **Contracts.** An Orders that sends no `payBy` gets today's behaviour: the parameter is filled with its default when the JSON has no such property ("constructor-based deserialization treats all constructor parameters as optional by default, filling missing parameters with default values", [`RespectRequiredConstructorParameters`](https://learn.microsoft.com/dotnet/api/system.text.json.jsonserializeroptions.respectrequiredconstructorparameters)). An Orders that sends `payBy` to a Payments without this change is served as today: "By default, System.Text.Json ignores extra properties in the JSON" ([Handle missing members](https://learn.microsoft.com/dotnet/standard/serialization/system-text-json/migrate-from-newtonsoft#handle-missing-members)). No event, no table and no stored row changes.
- **What the check cannot know.** If FakePay made a session and Payments timed out before storing it, a later create with a `payBy` that no longer fits is refused, although the provider would have returned that first session. The buyer never got its URL; it expires unpaid, and its webhook is answered as an unknown session (`WebhookEndpoint.cs:60-66`). The refusal is the safe side. This is P6's "late session commit", unchanged.

- [ ] **Step 1: Failing tests**

`PayByTests` (collection `payments`, the shared `PaymentsFixture`; real time, so the distances are minutes wide):
- `A_create_whose_session_would_outlive_payBy_is_409_and_makes_nothing`: `payBy` = now + 29 min. Assert 409 with type `urn:newstore:problem:hold-too-short`; no row in `payment_attempts` for the order; `Provider.SessionRequestsFor(orderId)` is empty. **Fails today:** 201 and a session that ends 30 min 30 s from now, the review's "nothing enforces it".
- `A_create_whose_session_fits_ends_at_or_before_payBy`: `payBy` = now + 32 min. Assert 201; the `expiresAt` the stub received is at least now + 30 min (FakePay's minimum, `SessionEndpoints.cs:60`) and at most `payBy`; `sessionExpiresAt` in the answer equals it to the microsecond (PostgreSQL keeps microseconds).
- `The_session_end_is_compared_with_payBy_as_an_instant` (Review Focus 3): the same two cases with `payBy` written in another offset, `+05:00` for the one that fits and `-08:00` for the one that does not. Same answers.
- `A_repeat_for_an_order_that_has_a_session_returns_it_whatever_payBy_says`: create, then create again with `payBy` = now + 1 min. Assert 200, the same payment id and URL, one provider request.
- `A_slow_provider_does_not_move_the_session_past_payBy` (Review Focus 4): the stub's default answer sleeps 150 ms (`tests/Payments.Tests/FakePayStub.cs:48`); with `payBy` = now + 32 min the `expiresAt` in the request is at or before `payBy`, and the attempt stores that value, to the microsecond.
- `Ten_parallel_creates_with_payBy_make_one_session` (Review Focus 5): ten at once with `payBy` = now + 32 min. Assert one 201 and nine 200, one row, one provider request, as `Parallel_creates_for_one_order_make_one_payment` asserts without it.
- `A_refusal_after_a_provider_outage_leaves_the_attempt_without_a_session`: the provider answers 503, the create answers 503 and leaves an attempt; a create with `payBy` = now + 29 min answers 409; the row is still `Created` with no session, and the provider saw no second request.
- `SessionWindow`, without a host: `End` for a fixed `now` with the default options is `now` + 30 min 30 s; `Fits` is true for `payBy` equal to the end and for null, and false for the end minus one tick.

Run `dotnet test --project tests/Payments.Tests --filter-class "*PayByTests"`. Expected: it does not compile, then the first test fails with 201.

- [ ] **Step 2: Implement**

Expected: `dotnet build NewStore.slnx` and `dotnet test --project tests/Payments.Tests` pass. `Create_payment_returns_the_checkout_url` passes unchanged: it sends no `payBy` and is the proof for an Orders that does not send one. `tests/FakePay.Tests` is not touched. Commit: `fix(payments): refuse a session that would end after the hold`.

- [ ] **Step 3: ADR 0014, pull request**

**ADR 0014, "Amendment, 2026-12: the session ends no later than the caller's deadline":** the rule and where it lives; why Payments and not Orders (decision 1); why refuse and not shorten (decision 2); that a repeat returns the stored session whatever the deadline; what the check cannot know.

**Walkthrough.**
- Diagram: a sequence diagram of the failure and the fix. Before: Pay at T (Payments down, 503), Pay at T+20, the session ends at T+50.5, the sweep at T+45, the buyer pays at T+48, refund. After: the same second Pay is answered 409. Under it: which service knows which of the two times, and why the comparison sits where both are known.
- Decisions: 1 and 2 above, with their alternatives.
- Hands-on change for the owner: make `Fits` use `<` and see which test fails; then set `Payments:SessionLifetime` to 46 minutes in a test's settings and see every create with a 45-minute `payBy` refused, which is how a wrong setting now shows.
- Interview questions:
  - "Two services each have a timeout on the same thing. How do you keep them consistent?" Model answer: one of them owns each number and the other passes its deadline as data with the request. Here Inventory owns the hold and Payments owns the session; Orders carries the hold's end to Payments as an instant, and Payments refuses what does not fit. Copying the session's length into Orders would work until someone changes one copy.
  - "Why is the check repeated under the lock?" Model answer: a caller can wait up to the session budget for the row lock, so "now" has moved; the end that is sent must be the end that was checked. The first check exists only to refuse early without inserting a row.
  - "A deadline crosses a service boundary. What can go wrong with it?" Model answer: it is compared with a different clock. Send an instant with its offset, compare instants, and decide what the skew may break: here a slow Payments clock refuses a little late and a fast one a little early, and neither lets a session end after the instant Inventory named.

---

### Task F2: Orders sends the hold's deadline and closes an order whose Pay is refused

Findings P2 (Orders' side) and what is left of P1. Issue #315. Branch `fix/refused-pay`. Lane O. Size M. Starts after F1 has merged.

**Files:**
- Modify: `src/Services/Orders/Clients/PaymentsClient.cs`, `src/Services/Orders/Orders/OrderEndpoints.cs` (`PayAsync` and `Answer` only), `src/Services/Orders/OrdersLog.cs`; `tests/Orders.Tests/Stubs.cs` (a settable price on `InventoryStub`), `PayTests.cs`, `SagaTests.cs` (one test), `ClientTests.cs` (the new signature); `docs/adr/0013-reservations-for-checkout.md` (line 36 only), `docs/adr/0017-the-checkout-saga.md` (an amendment at the end; leave line 28 to F3); `README.md` (C-2, line 143, and the checkout flow's step 2, line 257)

**Interfaces:**
- **Consumes (F1):** `POST /payments` takes `payBy`; a session that would end after it is 409 `urn:newstore:problem:hold-too-short`.
- **`PaymentsClient.CreateAsync(Guid orderId, decimal amount, string returnUrl, DateTimeOffset payBy, CancellationToken ct)`** returns `PaymentResult.Ready(PaymentInfo)` for 201 and 200, and `PaymentResult.Refused(string Type, string Title)` for **400 and 409**, read with `ServiceCall.ReadProblemAsync`. Every other status is what it is today: a 5xx, 408 or 429 is a `TransientFailureException` (`ServiceCall.cs:36-41`), and a 401, 403 or 404 is an `HttpRequestException` (question 4).
- **`PayAsync`:** send `payBy: held.ExpiresAt`, the instant Inventory's hold answered. On `Refused`, inside the existing `try`:
  1. `await inventory.ReleaseAsync(order.ReservationId, CancellationToken.None)`. No request token: the buyer may be gone and the copy must come back (as `OrderEndpoints.cs:111-113` argues for the save). A release that gets no answer throws `TransientFailureException`, so the existing `catch` answers 503 and the order stays `Reserved`; the next click repeats hold, create and release, all safe to repeat.
  2. `SaveAsync` moves the order to `Expired` when the type is `hold-too-short`, and to `Failed` otherwise. If it returns false, another writer moved the order: answer from the stored state (`Answer(order)`), as Pay does today.
  3. Answer 409: `order-expired` with today's title for `hold-too-short`; otherwise the new type `urn:newstore:problem:payment-refused`, title "The payment could not be started. The copy went back on sale." Log the second at Error with Payments' type and title (it is a bug or bad data), the first at Information.
- **No new status, column or migration.** A second Pay on the closed order answers from `Answer` as today: `order-expired`, or `order-closed` for `Failed`.
- **For the browser:** Pay can answer one new problem type, and `order-expired` in one new situation. The order page shows a problem's title (`web/src/pages/order/PayAction.tsx:25`) and already renders `Expired` and `Failed` (`web/src/pages/order/OrderDetails.tsx:116-127`), so no web file changes. **As built (#325, 2026-12-26):** the order page now reads the order again after a 409 from Pay (issue #323).
- **Old rows.** An order already `Reserved` with a hold is treated by the new rule at its next Pay. An order already `Paying` is not touched: Pay answers its stored URL before any call (`OrderEndpoints.cs:185-188`).
- **`InventoryStub.Price`** (settable, `Reset` restores `9.99m`), so a test can make an order priced 0.

- [ ] **Step 1: Failing tests for a refusal**

`PayTests`:
- `Paying_an_order_priced_0_closes_it_and_gives_the_copy_back`: `Inventory.Price = 0m`; Buy; Pay. The stub answers Payments' own 400 (`Stubs.cs:181-183`). Assert 409 with type `urn:newstore:problem:payment-refused`; the order is `Failed`; exactly one `/release` request for its reservation, after the `/hold`; a second Pay is 409 `order-closed` and calls neither Inventory nor Payments. **Fails today:** 500, no release, the order `Reserved` with the 45-minute deadline, which is P1 as the review wrote it.
- `A_pay_that_Payments_refuses_with_a_409_closes_the_order_the_same_way`: `Payments.Create` answers `StubReplies.Problem(HttpStatusCode.Conflict, "some-refusal")`. Same assertions.
- `A_release_that_gets_no_answer_keeps_the_order_open_and_answers_503`: Payments refuses and `Inventory.Release` answers 503. Assert 503 with `Retry-After` 5 and the order still `Reserved`; then the release works, Pay again: 409, the order closed, the copy released.
- `Two_pay_clicks_that_are_both_refused_close_the_order_once` (Review Focus 5): two Pays at once, both refused. Assert both answer 409 with type `payment-refused` or `order-closed`; one order row, `Failed`; `orders.transitions` with `status` `Failed` grew by exactly 1 (`MetricRecorder`, as `tests/Orders.Tests/MetricsTests.cs` reads it).

Run `dotnet test --project tests/Orders.Tests --filter-class "*PayTests"`. Expected: the new tests fail, the first with 500.

- [ ] **Step 2: Failing tests for the deadline**

`PayTests`:
- `Pay_sends_the_holds_deadline_as_payBy`: the create request's `payBy` equals the `expiresAt` of the stub's hold answer, to the microsecond, and the stored `ReservedUntil` equals both. **Fails today:** the body has no `payBy`.
- `A_pay_that_no_session_fits_expires_the_order_and_frees_the_copy`: `Payments.Create` answers `StubReplies.Problem(HttpStatusCode.Conflict, "hold-too-short")`. Assert 409 `order-expired`; the order `Expired`; one `/release`; then Buy for the same edition answers 201 with a new order and a new reservation id (as `Buy_again_after_the_reservation_ran_out_reserves_again` shows for an expiry). This is the buyer of P2's step 2: a new order to pay, not a charge and a refund.
- `Payments_down_on_pay_keeps_the_holds_deadline` and `Payments_down_on_pay_is_503_and_the_order_stays_reserved` pass **unchanged**: a 503 is not a refusal.

`SagaTests`, a pin that passes today and must keep passing (Review Focus 4):
- `A_PaymentSucceeded_that_arrives_after_reservedUntil_still_asks_Inventory`: a `Paying` order whose `ReservedUntil` is set one minute into the past; publish `PaymentSucceeded`. Assert one `/confirm` request and the order `Completed` with the stub's copy number. Orders never decides lateness itself; Inventory does.

- [ ] **Step 3: Implement**

Expected: `dotnet test --project tests/Orders.Tests` passes. Commit: `fix(orders): a refused Pay frees the copy and closes the order; Pay sends the hold's deadline`.

- [ ] **Step 4: Documents, pull request**

- **ADR 0013, line 36:** replace "Orders sets the Checkout Session's expiry no later than the hold (Task 7)" with what is now true: Orders sends the hold's end as `payBy`, Payments refuses a session that would end after it (ADR 0014's amendment), and Orders then releases the copy and ends the order.
- **ADR 0017, "Amendment, 2026-12":** a refused create is an outcome like the others: release first, then `Expired` or `Failed`; why release comes first (decision 4); why no new status (decision 5); that a failed first Pay can be retried while a 30 min 30 s session still fits, which is 14 min 30 s with today's numbers, and what the buyer gets after that. Say that 401 and 403 are still a 500 and why (question 4).
- **README:** C-2 gains one line: if I come back to pay too late for a payment session to fit inside the hold, the order ends, the copy goes back on sale, and I buy again. The flow's step 2 says Orders passes the hold's end to Payments.

**Walkthrough.**
- Diagram: a state diagram of the order with the two new arrows out of `Reserved` (`Expired` after `hold-too-short`, `Failed` after another refusal), each marked with "release first"; the 503 loop back to `Reserved`. Under it: which arrows a buyer's click can repeat safely and why.
- Decisions: 3, 4 and 5 above, with their alternatives.
- Hands-on change for the owner: swap the release and the save, make the release fail in `A_release_that_gets_no_answer_keeps_the_order_open_and_answers_503`, and see what state the order and the copy are left in.
- Interview questions:
  - "A downstream service answers 400 to a call your service made for a user. What do you tell the user, and what do you clean up?" Model answer: a 400 is my bug or bad data, so it is logged as an error with the downstream's reason; the user gets a status that says the action cannot succeed (409 here), not a 500 that invites a retry; and anything I reserved for the action is given back before I record the failure, so a failed clean-up is retried by the next request instead of being forgotten.
  - "Which failures should a user be told to retry?" Model answer: only the ones a retry can change: no answer, a 5xx, a 408 or 429. A refusal is final. Mixing them is how P1 happened: a final refusal surfaced as a 500 and kept a scarce copy locked for 45 minutes.
  - "Why release before closing the order, and not in one transaction?" Model answer: there is no transaction across two services. The order of two idempotent steps decides what a crash between them leaves: a released copy with an open order heals at the next Pay (the hold answers `released`), while a closed order with a held copy heals only when the hold times out.

---

### Task F3: A late confirm takes the copy when it is still on the shelf

Finding P3. Issue #316. Branch `fix/late-confirm`. Lane I. Size M. Deeper walkthrough: reservations and copy numbers. **Starts only when a dispatch says the owner answered question 1 with (b) or (c).** With answer (a), do only step 5's documents with today's rule stated plainly ("refund"), drop steps 1 to 4, and say so.

**Files:**
- Create: `tests/Inventory.Tests/LateConfirmTests.cs`
- Modify: `src/Services/Inventory/Reservations/ReservationService.cs` (`ConfirmAsync` and the lock-order comment at `:196-213`), `InventoryMetrics.cs`, `Reservation.cs` (the summaries); `tests/Inventory.Tests/HoldTests.cs`; `docs/adr/0013-reservations-for-checkout.md` (an amendment at the end), `docs/adr/0017-the-checkout-saga.md` (line 28's last sentence); `README.md` (lines 137-138, 259-260, 263 and 513)

**Interfaces:**
- **No request, response, event or table changes.** `POST /reservations/{id}/confirm` answers 200 with the copy number in two cases where it answered 409 `reservation-expired`. Orders already treats that 200 as confirmed (`InventoryClient.cs:112-115`) and that 409 as "refund" (`:116-118`), so Orders does not change, and a `PaymentSucceeded` that was in Kafka or in Payments' outbox before the deploy simply meets the new rule.
- **The rule in `ConfirmAsync`, by the reservation's state under its row lock:**

  | State | Today | After |
  |---|---|---|
  | `Confirmed`, `Released`, unknown | number again; 409; 404 | unchanged |
  | `Pending`, in time or not | confirm; or expire, return the copy, 409 | unchanged (`Confirm_after_expiry_fails_and_returns_the_copy` stays) |
  | `Expired`, never held (`HeldAt` is null) | 409 | unchanged |
  | `Held`, in time | confirm | unchanged |
  | `Held`, past `ExpiresAt`, the sweep has not reached it | expire, return the copy, 409 | **confirm**: the reservation still has its copy |
  | `Expired`, was held (`HeldAt` is set) | 409 | **take a copy back, then confirm; 409 when none can be taken** |

- **Taking a copy back** is the conditional update reserve uses, in confirm's transaction: `UPDATE editions SET copies_left = copies_left - 1 WHERE id = @edition AND copies_left > 0 AND ended_at IS NULL`; zero rows means the copy went to another buyer or the sale ended, so the answer is the 409 as today and nothing is written. One row: go on as a normal confirm does (the counter `UPDATE … RETURNING`, the `Copy`, `CopyAssigned` in the outbox, the status `Confirmed`). Why no copy is sold twice: a second updater of the edition row "will wait for the first updating transaction to commit or roll back", and then "the search condition of the command (the WHERE clause) is re-evaluated to see if the updated version of the row still matches" ([Read Committed](https://www.postgresql.org/docs/current/transaction-iso.html#XACT-READ-COMMITTED), ADR 0013's S2).
- **It yields to what the buyer already has.** Setting the status back to `Confirmed` puts the row back under the partial unique index on (edition, buyer) (`InventoryDbContext.cs:39-41`); a partial unique index "enforces uniqueness among the rows that satisfy the index predicate, without constraining those that do not" ([Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html)). If the buyer reserved the edition again, the save fails with a unique violation on `reservations` (recognise it as `ReserveSupport.IsReservationConflict` does, `ReserveSupport.cs:20-25`): roll back, so the copy taken back returns to the shelf with it, and answer the 409.
- **Lock order: unchanged** for confirm (the reservation row, then the edition row, then the reservation's update). One new cycle is possible and must be written into the comment and the ADR: the sweep is expiring **another** live reservation of the same buyer and edition (it holds that row and waits for the edition row) while the retake holds the edition row and its unique check waits for the sweep's uncommitted row ("the would-be inserter must wait", [Index Uniqueness Checks](https://www.postgresql.org/docs/current/index-unique-checks.html), ADR 0013's S3). PostgreSQL "automatically detects deadlock situations and resolves them by aborting one of the transactions involved" ([Deadlocks](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-DEADLOCKS)). An aborted sweep runs again on its next tick; an aborted confirm is a 500, which Orders' client turns into a transient failure (`ServiceCall.cs:36-41`), so the handler runs again and finds the settled state. Do not add a retry in Inventory.
- **Metrics** (`NewStore.Inventory`): counter `inventory.confirms` with one tag, `outcome`: `confirmed`, `retaken`, `expired`, `released`, `not-found`. Histogram `inventory.confirm.lateness`, unit `s`, recorded for a confirm of a held reservation that arrives after `ExpiresAt`, whatever its outcome; buckets `[1, 5, 15, 60, 300, 900, 1800, 3600]`. They are the measurement question 2 asks for.

- [ ] **Step 1: Failing tests for the rule**

`LateConfirmTests` on `NoSweepFixture` (the background sweeper never ticks; a test calls `SweepAsync` itself, as `HoldTests` does at `:155-159`). Each test uses its own edition and only moves the clock forward.
- `A_buyer_who_paid_in_time_gets_the_copy_when_the_confirm_arrives_after_the_sweep`: 3 copies; reserve; hold; advance 45 min + 1 s; sweep. First assert what the outage left: the reservation `Expired`, `CopiesLeft` 3. Then confirm. Assert 200, `CopyNumber` 1, the reservation `Confirmed`, `CopiesLeft` 2, `CopiesSold` 1, and one `CopyAssigned` row in the outbox. **Fails today:** 409 `reservation-expired` (`ReservationService.cs:103-104`), which is the review's Inventory-down scenario at the moment the confirm gets through.
- `A_held_reservation_past_its_deadline_that_the_sweep_has_not_reached_is_confirmed`: the same without the sweep. Assert 200, number 1, `CopiesLeft` 2. **Fails today:** 409 (`:107-116`).
- `A_late_confirm_is_refused_when_another_buyer_took_the_last_copy`: 1 copy; A reserves and holds; advance 45 min + 1 s; sweep; B reserves (201). Confirm A: 409 `reservation-expired`, A still `Expired`, `CopiesLeft` 0. Then B holds and confirms: number 1. It passes today; it pins where the new rule stops.
- `A_late_confirm_for_a_buyer_who_reserved_the_edition_again_is_refused`: 3 copies; A's reservation is held, expired and swept; the same buyer reserves again (201, `CopiesLeft` 2). Confirm the first: 409; `CopiesLeft` still 2 (the copy taken back was rolled back with the failed save); the second reservation still `Pending`.
- `A_late_confirm_after_the_sale_ended_is_refused`: held, expired and swept, then the creator ends the sale. Confirm: 409, `CopiesLeft` unchanged.
- `A_second_confirm_after_a_late_one_returns_the_same_number_and_takes_no_copy` (Review Focus 2): after the first test's confirm, confirm again. Assert 200, the same number, `CopiesLeft` still 2, still one `CopyAssigned`.
- `Confirms_are_counted_by_outcome_and_a_late_one_records_how_late`: with `MetricRecorder("NewStore.Inventory")`, the first test's confirm adds 1 to `inventory.confirms` with `outcome` `retaken` and records 1 (second) in `inventory.confirm.lateness`; the refused one adds `outcome` `expired`.

Run `dotnet test --project tests/Inventory.Tests --filter-class "*LateConfirmTests"`. Expected: the first two fail with 409.

- [ ] **Step 2: Failing tests for the races**

`LateConfirmTests`, on `ConditionalUpdateFixture` or with the sweep called by hand, as `LockOrderTests` does (`tests/Inventory.Tests/LockOrderTests.cs:19-58`):
- `Late_confirms_and_the_sweep_at_once_end_confirmed_without_a_deadlock` (Review Focus 1): 50 copies, 50 buyers reserve and hold; advance 45 min + 1 s; 50 confirms against 5 sweeps, started together; 20 rounds. Assert every confirm answers `Confirmed`; 50 reservations `Confirmed`; `CopiesLeft` 0; `CopiesAssigned` 50; the copy numbers are 1 to 50, each once; no exception with SQLSTATE `40P01`. Whichever of the two reaches a row first, the copy ends with its buyer, because nobody else is reserving.
- `Ten_late_confirms_and_thirty_new_buyers_never_take_more_than_ten_copies`: 10 copies, 10 buyers reserve and hold; advance 45 min + 1 s; sweep; then 10 confirms and 30 reserves by 30 new buyers, started together; 20 rounds. Assert every answer is 200, 201 or a 409 (`reservation-expired`, `sold-out`), never a 500; `CopiesLeft` is 0; confirmed late reservations plus the new buyers' live reservations equal exactly 10; the copy numbers assigned are 1 to k with no gap. This is "the last copy sells exactly once" for the new branch.

Expected: the first fails today (every confirm is `Expired`). The second passes today, with no late confirm winning, and must keep passing once some do: it is the guard on the new branch, not a failing test.

- [ ] **Step 3: The two tests that pinned the old rule**

Change them in the same commit as the rule, and name them in the pull request under "what the owner agreed to in question 1":
- `HoldTests.Held_reservation_expires_at_the_hard_limit` (`:37-54`): keep everything up to `CopiesLeft` 3 (the sweep still expires a hold at 45 minutes and returns the copy); remove its last three lines, the confirm that expected 409.
- `HoldTests.Confirm_of_a_held_reservation_past_the_hard_limit_expires_it_without_the_sweep` (`:57-71`): delete it. Its rule is the one that changed, and `A_held_reservation_past_its_deadline_that_the_sweep_has_not_reached_is_confirmed` replaces it.

`LockOrderTests` and every test in `ReservationTests` stay as they are: their reservations were never held.

- [ ] **Step 4: Implement**

Expected: `dotnet test --project tests/Inventory.Tests` passes, 10 runs in a row for the two race tests. Commit: `fix(inventory): a late confirm of a held reservation takes the copy when it is still on the shelf`.

- [ ] **Step 5: ADR 0013, ADR 0017, README, pull request**

- **ADR 0013, "Amendment, 2026-12: a late confirm takes the copy that is still there":** the table above; that this replaces "a payment that succeeds at minute 46 is refused" with "is refused when the copy has gone"; why no payment time and no grace (decision 6, and the paragraph "P3's proposed fix" above); the yield rule (decision 7); the lock order with the one new cycle and how it ends; what the hold's 45 minutes still mean (the copy is guaranteed until then, and best effort after); the two instruments and question 2.
- **ADR 0017, line 28:** the last sentence becomes: a payment whose confirm arrives after the hold ended gets the copy when it is still on the shelf; when it is gone, confirm answers 409 and the compensation is a refund.
- **README:** lines 137-138 (C-1: the copy is mine for 45 minutes; after that I still get it if nobody else took it, and a refund if somebody did); line 259 (step 4, the same in one clause); line 263 ("a payment is never dropped while Inventory restarts" becomes what holds: the payment event waits without a limit; the copy is kept for 45 minutes from Pay; after that the buyer gets the copy when it is still there and a refund when it is not); line 513 (the decision of 2026-11-08, with the date of this change).

**Walkthrough, step by step** (a hard part).
- Diagram: a sequence diagram of the outage, before and after. Buyer pays at minute 30; Inventory is down from minute 31 to 47; `PaymentSucceeded` waits in Kafka (the consumer seeks back and pauses, at most 30 s between tries); Inventory starts, the sweep runs first and returns the copy; the confirm arrives. Before: 409 and a refund. After: one branch where the copy is on the shelf (confirmed, number assigned) and one where another buyer reserved it in between (409, refund). Under it: why the sweep wins the race after a restart (5 s against up to 30 s), and what that means for a sold-out edition.
- The transaction of a retake, statement by statement, with the lock each one takes.
- Decisions: 6 and 7 above, with their alternatives, and the honest limit: this does not keep the promise for the last copy of a sold-out edition when the confirm is late; only more margin does, and that is a number (question 2).
- Hands-on change for the owner: remove `AND copies_left > 0` from the retake and run `Ten_late_confirms_and_thirty_new_buyers_never_take_more_than_ten_copies`.
- Interview questions:
  - "A buyer paid, and your system was down past the reservation's deadline. What happens to the money and the item?" Model answer: the payment event is not lost; it waits in the log until the consumer can confirm. The reservation's timer did run out, so the item went back on sale. On the late confirm we take it back if it is still there, with the same conditional update that sells it, so it cannot be sold twice; if someone else has it, we refund. The trade-off is explicit: a longer hold would protect more late payments and keep abandoned items off sale longer.
  - "Why not compare the payment's time with the deadline?" Model answer: it needs the provider's timestamp to travel through four contracts and makes one service compare its clock with another's. We removed the need instead: the payment session is not allowed to end after the hold, so a success is in time by construction, and the only question left is how long to wait for the news.
  - "How do you know the retake cannot oversell?" Model answer: it is one `UPDATE … WHERE copies_left > 0` on the edition row. PostgreSQL makes concurrent updaters of a row wait and re-check the condition on the committed version, so the count cannot pass zero, and the copy number comes from a counter on the same row inside the same transaction. The test runs ten late confirms against thirty new buyers for ten copies.
  - "You changed a rule two tests pinned. How do you decide that is allowed?" Model answer: the tests pinned a decision record, not an accident. The decision was reopened with its owner, the record was amended with the reason, and the tests changed in the same commit as the rule. A test that only pins an implementation detail can change with less ceremony; a test that pins a promise to a buyer cannot.

---

### Task F4: Inventory answers "which reservation does this buyer hold?"

Finding P5, Inventory's side. Issue #317. Branch `fix/live-reservation`. Lane I. Size S.

**Built (#311, merged 2026-12-25).** As planned, with three things the review added: the copy number is read only for a `Confirmed` reservation; the lookup is pinned exactly on each deadline and one second past it, and for a buyer with an earlier `Expired` or `Released` row; an unparsable `buyerId` gets the framework's 400, as `EditionEndpoints.cs` already answers in this service (pinned by a test).

**Files:**
- Create: `tests/Inventory.Tests/LiveReservationTests.cs`
- Modify: `src/Services/Inventory/Reservations/ReservationEndpoints.cs`, `tests/Inventory.Tests/Api.cs` (one helper). If `README.md` lists the reservation endpoints (search it for `/reservations`), add this one in the same place.

**Interfaces:**
- **`GET /editions/{editionId:guid}/reservations?buyerId={guid}`**, in the group only the client `orders` may call (`ReservationEndpoints.cs:12`).
  - 200 with the `ReservationResponse` (the shape of `GET /reservations/{id}`) of the buyer's reservation of that edition whose status is `Pending`, `Held` or `Confirmed`; `copyNumber` is set for `Confirmed`. There is at most one: the partial unique index on (edition, buyer) covers exactly those statuses (`InventoryDbContext.cs:39-41`).
  - 404 `not-found` when there is none, **and** when the one found is `Pending` or `Held` with `expires_at <= now` by Inventory's clock: the sweep will expire it within its interval, and a caller must not build on it. Inventory decides with the clock that owns the deadline, so the caller compares no clocks.
  - 400 validation when `buyerId` is missing or empty.
- It reads and changes nothing. One read on a path only a buyer who already got `already-holding` takes, so no plan test.
- **Produces, for F5:** the route, and the rule "200 means live now, by Inventory's clock".
- **Contracts:** a new route. An Orders without F5 never calls it.

- [x] **Step 1: Failing tests**

`LiveReservationTests` on `NoSweepFixture`:
- `The_reservation_a_buyer_holds_is_found_by_edition_and_buyer`: reserve; GET. Assert 200, the same id, `Pending`, `expiresAt` = `reservedAt` + 10 min, and the edition's video, format and price.
- `A_held_and_a_confirmed_reservation_are_found_with_their_status`: after a hold, `Held` with `expiresAt` = the hold's moment + 45 min; after a confirm, `Confirmed` with `copyNumber` 1.
- `An_overdue_reservation_the_sweep_has_not_reached_is_404` (Review Focus 3): reserve; advance 10 min + 1 s; no sweep. Assert 404, and that the row is still `Pending` (the read changed nothing).
- `An_expired_and_a_released_reservation_are_404`.
- `Another_buyer_and_another_edition_are_404`.
- `Only_the_orders_client_may_ask`: no token is 401; a signed-in user's token is 403; the `inventory` client's own token is 403.
- `A_missing_buyer_is_400`.

Run `dotnet test --project tests/Inventory.Tests --filter-class "*LiveReservationTests"`. Expected: 404 or 405 for every request, so the first test fails.

- [x] **Step 2: Implement, pull request**

Expected: `dotnet test --project tests/Inventory.Tests` passes. Commit: `feat(inventory): the reservation a buyer holds on an edition, for Orders`.

**Walkthrough.**
- Diagram: a sequence diagram of the read between Orders and Inventory, with the two answers and what Orders will do with each in F5 (marked "F5", not built here).
- Decisions: 10 above (a GET, not a field on the 409), and why an overdue reservation is a 404 and not a 200 with a past time.
- Hands-on change for the owner: drop the `expires_at` condition and see which test fails; then say what F5 would do with that answer.
- Interview questions:
  - "A caller lost the id of something it created in your service. How can it find it again?" Model answer: by a natural key the service already enforces as unique. Here (edition, buyer) is unique among live reservations, so the read needs no new state. The other way is for the caller to store its id before the call; that costs a write on every call to save the rare lost one.
  - "Why does the service that owns a deadline answer 'not found' for something that is only about to expire?" Model answer: so that no caller has to compare its clock with another service's. An answer that says "live" must be usable; one that needs the caller to check the time moves the rule to the caller.

---

### Task F5: Buy adopts the reservation the buyer already holds

Finding P5, Orders' side. Issue #318. Branch `fix/buy-adopts`. Lane O. Size M. Deeper walkthrough: the checkout saga. Starts after F2 and F4 have merged. If the owner answered question 5 with "release and reserve again", **stop** and reply NEEDS_CONTEXT: the task's shape changes.

**Files:**
- Create: a migration `UniqueReservation` (`ASPNETCORE_ENVIRONMENT=Development dotnet ef migrations add UniqueReservation --project src/Services/Orders`)
- Modify: `src/Services/Orders/Clients/InventoryClient.cs`, `Clients/ServiceCall.cs` (a GET with the same failure mapping as `PostAsync`), `Orders/OrderEndpoints.cs` (`BuyAsync` only), `OrdersDbContext.cs`; `tests/Orders.Tests/Stubs.cs` (the lookup route on `InventoryStub`), `BuyTests.cs`, `ClientTests.cs`; `docs/adr/0017-the-checkout-saga.md` (the consequences at lines 42 and 45, and the amendment F2 began)

**Interfaces:**
- **Consumes (F4):** `GET /editions/{editionId}/reservations?buyerId={buyer}`: 200 with the reservation (`id`, `videoId`, `format`, `price`, `status`, `expiresAt`) when the buyer holds one that is live by Inventory's clock; 404 otherwise.
- **`InventoryClient.FindLiveAsync(Guid editionId, Guid buyerId, CancellationToken ct)`** returns `ReservationInfo?`: the body for 200; null for 404 **and for 405**, which is what an Inventory without F4 may answer for a GET on a path it maps only for POST. A 5xx, 408, 429 or no answer is a `TransientFailureException`, as every call.
- **`BuyAsync`, the one new branch.** Today: reserve with a new id; on `already-holding`, look for the open order again and otherwise pass the 409 on (`OrderEndpoints.cs:64-76`). After: when that second look finds nothing, call `FindLiveAsync`. If it returns a reservation whose status is `Pending`, go on exactly as after a 201, with that reservation in place of the new one: the delivery check and its release (`:82-89`), the order, the save without the request's token (`:113`), and 201. Anything else (null, `Held`, `Confirmed`) passes the 409 on as today.
- **`orders.reservation_id` is unique** (`HasIndex(o => o.ReservationId).IsUnique()`; the migration creates `ix_orders_reservation_id`). EF Core: "Attempting to insert more than one entity with the same values for the index's column set will cause an exception to be thrown" ([Index uniqueness](https://learn.microsoft.com/ef/core/modeling/indexes#index-uniqueness)). When the save fails with a unique violation on `orders` (recognise it as Inventory does, `src/Services/Inventory/Reservations/ReserveSupport.cs:20-25`, with the table `orders`; the order's own id is new, so the violation is this index), another request of the same buyer recorded that reservation first: look for the open order once more and answer 200 with it, or the 409 `already-holding` when there is none.
- **Old rows.** Every existing order got its own reservation id (`OrderEndpoints.cs:53`), so the index builds on the data as it is. If the migration ever fails on a duplicate, that is two orders for one copy: **stop** and report the two ids, do not delete a row.
- **For the browser:** Buy can answer 201 where it answered 409. No new type, field or status.

- [ ] **Step 1: Failing tests for the adoption**

`InventoryStub` gains a route for the GET with a delegate `Live` (`Reset` restores "404"). `BuyTests`:
- `A_buy_after_a_lost_reserve_gets_an_order_for_that_reservation`: the stub's `Reserve` remembers the first reservation id it sees for the buyer as held and answers 503 to it (both tries of the pipeline); to any other id of that buyer it answers 409 `already-holding`; `Live` answers that first reservation, `Pending`, `expiresAt` 10 minutes ahead. Buy: 503 with `Retry-After` 5 and no order. Buy again: **201**; the order's `ReservationId` is the first id; `ReservedUntil` equals the reservation's `expiresAt`; the buyer has one order. **Fails today:** the second Buy is 409 `already-holding`, the review's "try again" that is refused for 10 minutes.
- `A_buy_finds_a_reservation_orders_never_recorded`: no first request at all; the stub holds a `Pending` reservation for the buyer (what a crash or a cancelled request leaves behind: ADR 0017, line 42). Buy: 201 with that reservation.
- `A_held_or_confirmed_reservation_is_not_adopted`: `Live` answers `Held`, then `Confirmed`. Buy: 409 `already-holding` both times, no order. (`Buying_an_edition_you_own_returns_409` stays green.)
- `No_live_reservation_passes_the_409_on` (404) and `An_inventory_without_the_lookup_passes_the_409_on` (405).
- `An_adopted_dvd_reservation_without_an_address_is_released_and_400`: the stub's format is `Dvd`, the request has no delivery. Assert 400 `delivery-required`, one `/release` for the adopted id, no order.
- `Inventory_down_on_the_lookup_is_503_with_retry_after`.

Run `dotnet test --project tests/Orders.Tests --filter-class "*BuyTests"`. Expected: the first two fail with 409.

- [ ] **Step 2: Failing tests for the second click (Review Focus 5)**

- `Two_clicks_that_adopt_one_reservation_end_with_one_order`: two Buys at once; both get `already-holding` and the same live reservation. Assert the statuses are 201 and 200, both bodies carry one order id, and the buyer has one order.
- `A_second_click_while_the_first_buy_is_saving_ends_with_one_order`: the stub holds the first click's 201 back until the second click's lookup has been answered with that same reservation. Assert one order, and both answers carry its id. Without the index this makes two orders for one reservation, each with its own payment.
- `A_reservation_belongs_to_one_order`: inserting a second order with an existing `ReservationId` through the context throws `DbUpdateException`.
- `A_double_click_on_buy_gets_the_same_order_twice` passes unchanged.

Expected: the first two fail (two orders, or a 409); the third fails until the migration exists.

- [ ] **Step 3: Implement**

Expected: `dotnet test --project tests/Orders.Tests` passes; the two parallel tests 20 runs in a row. Commit: `fix(orders): Buy adopts the reservation the buyer already holds; one order per reservation`.

- [ ] **Step 4: ADR 0017, pull request**

**ADR 0017:** line 42 ("Crash between reserve and saving the order … the buyer waits") becomes what is now true: the next Buy asks Inventory for the buyer's reservation and continues with it, whatever lost the first answer (a pipeline that gave up, a cancelled request, a crash); what still leaks is a copy held for 10 minutes when the buyer never comes back, which is C-1's rule for any abandoned Buy. Line 45's last sentence ("the second click still gets the 409") becomes: the second click adopts the same reservation and the unique index makes one of the two saves lose and return the winner's order. In the amendment: the three rejected fixes of decision 8 with their costs, and decision 9.

**Walkthrough, step by step** (a hard part).
- Diagram: a sequence diagram of the lost answer, before and after. Buy 1: Orders reserves, Inventory commits, the answer is lost, 503. Buy 2: a new id, `already-holding`. Before: 409 for 10 minutes. After: the lookup, the order, 201. A second, small diagram of two clicks adopting at once, with the unique violation and the 200. Under each: what state each service holds at the moment of the loss, and which fact recovers it.
- Decisions: 8 and 9 above with all three rejected alternatives, and question 5's choice.
- Hands-on change for the owner: remove the unique index from the model (not the migration) and catch nothing; run `A_second_click_while_the_first_buy_is_saving_ends_with_one_order` and count the orders.
- Interview questions:
  - "A call timed out. Did it happen? How does your service find out?" Model answer: it cannot know from the timeout. Either it keeps the request's id and asks again with it, or it asks the other service by a key that service enforces as unique. We do both: within one request the retry reuses the id; across requests, where the id is gone, we look the reservation up by buyer and edition. Writing the id down before the call would also work and costs a write on every purchase attempt, most of which lose.
  - "Two requests of one user recover the same lost resource at the same time. What stops a duplicate?" Model answer: not the read both of them did. A unique index on the reservation's id in the orders table makes the database choose one insert; the other catches the violation and returns the winner's order. A check in code would pass twice.
  - "Why not write the order before calling Inventory?" Model answer: it is the textbook answer, and it is right when most calls succeed. In a last-copy sale 990 of 1,000 buys fail, so it adds two writes to the hot path of the losers, needs columns that are unknown until the answer arrives, and shows the browser a state it has never seen. The lookup costs one read, only on the rare path.

---

## Stage exit

1. All five pull requests are merged with CI green, and `compose-smoke`'s and `kind-smoke`'s load-test steps passed on each with their thresholds as they are in `tests/load/last-copy.js:199-205` and `.github/workflows/ci.yml:159-160`.
2. The owner has answered questions 1 to 6, and each answer is written into the ADR amendment of the task it decided.
3. The owner has read the walkthroughs of F3 and F5 (the two hard parts) and made one of the suggested changes.
4. P4 and P6 are untouched. Three things this plan leaves for them, so they are not lost: a 401 or 403 on Buy or Pay is still a 500 (question 4); a payment attempt can stay `Created` with no session after a refused create (F1), which a reconciliation pass for P6 must skip or close; and a late confirm that a deadlock aborted relies on the consumer's retry of a transient failure, which P4's reclassification must keep.
