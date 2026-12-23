# 0038. A creator's sales figures come from Inventory alone, for now

## Status

Accepted

## Date

2026-12-23

## Context

Story E-4: a creator sees each edition's copies sold, copies left and test revenue, where test revenue is "the sum of the prices of the edition's completed orders". The figures live in two services. Inventory holds every edition with `copies_left` and `copies_assigned` (the copies sold), and Orders holds every order with its price and status. Orders knows no creator: `Order` has no creator field (`src/Services/Orders/Orders/Order.cs`). Nothing answered "all my editions" in one call; a page read one `GET /editions/{id}` per edition.

On 2026-12-22 the owner chose the smallest slice that gives a creator a sales page: Inventory alone, with revenue worked out as copies sold × price.

## Decision

- Inventory answers `GET /me/editions`: every edition whose `creator_id` is the token's `sub`, with copies total, left, held and sold, revenue = copies sold × price, the sale's state, and totals for the answer. The gateway routes it as `GET /api/me/editions`.
- "Sold" keeps the meaning it has had since Phase 1a: a reservation confirmed after the buyer's payment succeeded, which got a copy number (`copies_assigned`). A Pending or Held reservation is not a sale.
- The sum is exact today for two reasons, both in the code: an order copies the price from Inventory's reservation (`OrderEndpoints.cs`, `Price = reservation.Price`), and that price cannot change after the first reservation (ADR 0010); and a completed order is never refunded, because Orders asks for a refund only when the confirm was refused or the order had already ended (`PaymentEventHandlers.cs`), and Inventory refuses to release a confirmed reservation (409 `reservation-confirmed`).

## Alternatives considered

- **The page calls Inventory and a new Orders endpoint, and joins them.** Revenue would be Orders' own sum, but Orders would first need each order's creator, and the join and the totals would live in the browser: two loads and two ways to fail for one page.
- **The gateway calls both and merges.** A YARP route sends a request to one destination cluster: "the reverse proxy determines which backend server, or cluster of servers, should handle the request" ([Overview of YARP, How a reverse proxy handles HTTP](https://learn.microsoft.com/aspnet/core/fundamentals/servers/yarp/yarp-overview)), and each `RouteConfig` in `ProxyExtensions.cs` names one `ClusterId`. A merge would be the gateway's own endpoint with its own calls, against the rule at the top of that file: "The services hold every business rule; the gateway only asks for a signed-in caller."
- **A read model in Catalog, fed by Inventory's snapshots and a new `OrderCompleted` event (recommended by the design, not chosen yet).** It is the story as written, it shows a copy that Inventory sold and Orders never completed, and the page keeps working while Inventory restarts. It costs a new event in `NewStore.Contracts`, a new field on `EditionSnapshot` (it has no copies sold today), a table and a handler in Catalog, and figures a second or more behind (`InventoryOptions.SnapshotInterval` is 1 s). It can replace this endpoint's figures later without changing what "sold" means.

## Consequences

- One call, exact figures, no new event and no new table. The page fails while Inventory is down.
- A reporting query now runs on the database that decides the last copy. It reads one creator's editions through the new index `ix_editions_creator_id`, and the held count through the reservations' two existing indexes; `MyEditionsPlanTests` shows the plan on a store of 20,000 editions.
- Revenue equals the sum of completed orders only while the price lock and "a completed order is never refunded" both hold. If either changes (a price change after a sale, refunds of a completed order), this shortcut must go, and the read model is the way.
- A sale that Inventory has confirmed but Orders has not yet recorded counts here at once. Orders' handler runs in the inbox transaction, and a repeated confirm answers with the same copy number, so a retried message completes the order and the two agree again. A message dead-lettered after `MaxHandlerAttempts` would leave them apart for good: the read model would show that, and this endpoint cannot.
- The answer has no video titles; the page takes them from Catalog's `GET /me/videos`.
