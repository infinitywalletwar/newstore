using System.Diagnostics;
using System.Security.Claims;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

using NewStore.Messaging;
using NewStore.Orders.Clients;
using NewStore.ServiceDefaults.Security;

using Npgsql;

namespace NewStore.Orders.Orders;

public static class OrderEndpoints
{
    public static IEndpointRouteBuilder MapOrderEndpoints(this IEndpointRouteBuilder routes)
    {
        // A buyer's token, from a client that signs users in (the gateway). A service token is refused with 403.
        var group = routes.MapGroup("").RequireAuthorization(Policies.SignedIn);
        group.MapPost("/orders", BuyAsync);
        group.MapPost("/orders/{id:guid}/pay", PayAsync);
        group.MapGet("/orders/{id:guid}", GetAsync);
        group.MapGet("/me/copies", CopiesAsync);
        return routes;
    }

    private static async Task<IResult> BuyAsync(
        BuyRequest request, ClaimsPrincipal user, OrdersDbContext db, InventoryClient inventory, TimeProvider time,
        HttpContext http, ILoggerFactory loggers, CancellationToken ct)
    {
        if (request.EditionId == Guid.Empty)
        {
            return Problems.Validation(new() { ["editionId"] = ["editionId is required."] });
        }

        // The delivery's shape is checked before any call to Inventory, and for every request: a malformed one is a 400 even when
        // the buyer already has an open order. Its format is known only after the reservation (below).
        if (request.Delivery is not null && ValidateDelivery(request.Delivery) is { Count: > 0 } invalid)
        {
            return Problems.Validation(invalid);
        }

        var buyer = user.UserId();
        var now = time.GetUtcNowToMicrosecond();

        // A buyer who clicks Buy twice, or comes back to the page, gets the open order again instead of a second reservation.
        var open = await FindOpenOrderAsync(db, buyer, request.EditionId, now, ct);
        if (open is not null)
        {
            return Results.Ok(OrderResponse.From(open));
        }

        // Chosen before the call and sent on every retry: a reserve whose answer was lost is recovered by asking again (ADR 0013).
        // The id lives as long as this request; a later Buy has a new one and finds a lost reservation by (edition, buyer) below.
        var reservationId = Guid.CreateVersion7();
        ReserveResult result;
        try
        {
            result = await inventory.ReserveAsync(request.EditionId, reservationId, buyer, ct);
        }
        catch (TransientFailureException)
        {
            return Problems.DependencyUnavailable(http.Response);
        }

        ReservationInfo reservation;
        if (result is ReserveResult.Rejected rejected)
        {
            if (rejected.Type != Problems.Type("already-holding"))
            {
                // Sold out, sale ended, no such edition: the buyer sees Inventory's answer, and no order is kept.
                return Problems.Passed(rejected.StatusCode, rejected.Type, rejected.Title);
            }

            // Two clicks at the same instant both passed the check above. Inventory kept the first reservation and answered the
            // second "already holding"; by now the first request has probably saved its order, so look again before saying no.
            if (await FindOpenOrderAsync(db, buyer, request.EditionId, now, ct) is { } winner)
            {
                return Results.Ok(OrderResponse.From(winner));
            }

            // No order has it: an earlier Buy lost Inventory's answer (its pipeline gave up, its request was cancelled, Orders
            // crashed), and its id went with it. Inventory finds the reservation by (edition, buyer). A Pending one is adopted as if
            // this call had made it (ADR 0017, amendment of 2026-12). A Held one belongs to an order that Pay moved on, and a
            // Confirmed one is a copy the buyer has: neither is adopted.
            ReservationInfo? live;
            try
            {
                live = await inventory.FindLiveAsync(request.EditionId, buyer, ct);
            }
            catch (TransientFailureException)
            {
                return Problems.DependencyUnavailable(http.Response);
            }

            if (live is not { Status: "Pending" })
            {
                return Problems.Passed(rejected.StatusCode, rejected.Type, rejected.Title);
            }

            reservation = live;
        }
        else
        {
            reservation = ((ReserveResult.Reserved)result).Reservation;
        }

        // Orders learns the format only from Inventory's answer, so the check comes after the reservation, and a mismatch gives the
        // copy back at once. No order is kept.
        var isDvd = reservation.Format == EditionFormats.Dvd;
        if (isDvd != (request.Delivery is not null))
        {
            await ReleaseQuietlyAsync(inventory, reservation.Id, loggers.CreateLogger("NewStore.Orders.Orders.OrderEndpoints"));
            return isDvd
                ? Problems.BadRequest("delivery-required", "A DVD needs a delivery address and a pin.")
                : Problems.BadRequest("delivery-not-allowed", "Only a physical copy is delivered.");
        }

        var order = new Order
        {
            Id = Guid.CreateVersion7(),
            BuyerId = buyer,
            EditionId = request.EditionId,
            VideoId = reservation.VideoId,
            Format = reservation.Format,
            Price = reservation.Price,
            ReservationId = reservation.Id,
            ReservedUntil = reservation.ExpiresAt,
            DeliveryAddress = request.Delivery?.Address!.Trim(),
            DeliveryLatitude = request.Delivery?.Latitude,
            DeliveryLongitude = request.Delivery?.Longitude,
            Status = OrderStatus.Reserved,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Orders.Add(order);
        try
        {
            // Not the request's token: Inventory already holds the copy, and a buyer who closed the tab must not leave a
            // reservation without an order. A crash between the reserve and this save still leaves one; the buyer's next Buy adopts it.
            await db.SaveChangesAsync(CancellationToken.None);
        }
        catch (DbUpdateException ex) when (IsReservationAlreadyOrdered(ex))
        {
            // The failed insert leaves this order tracked as Added. Detached, it cannot be sent again by a later save in this
            // request, which would fail on the same index.
            db.Entry(order).State = EntityState.Detached;

            // Another Buy of this buyer recorded this reservation first: both adopted it, or one adopted it while this one waited
            // for its 201. Answer with that order, found as the open-order check finds it.
            return await FindOpenOrderAsync(db, buyer, request.EditionId, now, ct) is { } first
                ? Results.Ok(OrderResponse.From(first))
                : Problems.Conflict("already-holding", "This buyer already holds a copy of this edition.");
        }

        // The request span carries the order, so this Buy click's trace and the Pay click's are found from one order (ADR 0026).
        // Set once the order is stored, so a save that lost leaves no id of an order that does not exist.
        Activity.Current?.SetTag("order.id", order.Id.ToString());
        return Results.Created($"/orders/{order.Id}", OrderResponse.From(order));
    }

    /// <summary>The name migration <c>UniqueReservation</c> gives the unique index on <c>orders.reservation_id</c>.</summary>
    private const string ReservationIndex = "ix_orders_reservation_id";

    /// <summary>
    /// True when the insert broke <see cref="ReservationIndex"/>: the reservation already belongs to an order. Recognised as
    /// Inventory recognises a conflict on <c>reservations</c> (<c>ReserveSupport.IsReservationConflict</c>), and by the
    /// constraint's name as well, so a unique index that a later migration adds to <c>orders</c> is not taken for this one.
    /// </summary>
    private static bool IsReservationAlreadyOrdered(DbUpdateException ex) =>
        ex.InnerException is PostgresException
        {
            SqlState: PostgresErrorCodes.UniqueViolation, TableName: "orders", ConstraintName: ReservationIndex,
        };

    private const int MaxAddressLength = 200;

    private static Dictionary<string, string[]> ValidateDelivery(DeliveryDetails delivery)
    {
        var errors = new Dictionary<string, string[]>();
        var length = delivery.Address?.Trim().Length ?? 0;
        if (length is 0 or > MaxAddressLength)
        {
            errors["delivery.address"] = [$"The address must have 1 to {MaxAddressLength} characters."];
        }
        // Checked before the reservation: PostgreSQL refuses a NUL in text, so it would fail the insert after the copy was reserved.
        // The address is one line on the checkout form, so no control character belongs in it.
        else if (delivery.Address!.Any(char.IsControl))
        {
            errors["delivery.address"] = ["The address must not contain control characters."];
        }

        if (delivery.Latitude is not (>= -90 and <= 90))
        {
            errors["delivery.latitude"] = ["The latitude is required and must be between -90 and 90."];
        }

        if (delivery.Longitude is not (>= -180 and <= 180))
        {
            errors["delivery.longitude"] = ["The longitude is required and must be between -180 and 180."];
        }

        return errors;
    }

    /// <summary>
    /// Gives the copy back, never failing the buyer's answer: with no token to cancel it (the buyer may have closed the tab), and a
    /// <see cref="TransientFailureException"/> only logged, because Inventory frees an unpaid reservation after 10 minutes anyway.
    /// </summary>
    private static async Task ReleaseQuietlyAsync(InventoryClient inventory, Guid reservationId, ILogger logger)
    {
        try
        {
            await inventory.ReleaseAsync(reservationId, CancellationToken.None);
        }
        catch (Exception ex) when (ex is TransientFailureException or HttpRequestException or InvalidOperationException)
        {
            // Best effort: a refused release (401/403 as HttpRequestException, 409 as InvalidOperationException) must not turn the
            // buyer's 400 into a 500. The reservation expires on its own.
            OrdersLog.ReleaseFailed(logger, reservationId, ex);
        }
    }

    private static Task<Order?> FindOpenOrderAsync(OrdersDbContext db, Guid buyer, Guid editionId, DateTimeOffset now, CancellationToken ct) =>
        db.Orders.AsNoTracking()
            .Where(o => o.BuyerId == buyer && o.EditionId == editionId
                && (o.Status == OrderStatus.Reserved || o.Status == OrderStatus.Paying) && o.ReservedUntil > now)
            .OrderByDescending(o => o.CreatedAt)
            .FirstOrDefaultAsync(ct);

    private static async Task<IResult> PayAsync(
        Guid id, ClaimsPrincipal user, OrdersDbContext db, InventoryClient inventory, PaymentsClient payments,
        IOptions<OrdersOptions> options, TimeProvider time, HttpContext http, ILoggerFactory loggers, CancellationToken ct)
    {
        var buyer = user.UserId();
        var order = await db.Orders.FirstOrDefaultAsync(o => o.Id == id && o.BuyerId == buyer, ct);
        if (order is null)
        {
            return Problems.NotFound("Order");
        }

        Activity.Current?.SetTag("order.id", order.Id.ToString());

        if (order.Status != OrderStatus.Reserved)
        {
            return Answer(order);
        }

        try
        {
            // Step 1: extend the reservation to the hold's longer deadline. Repeating it changes nothing.
            // Neither the hold nor the deadline save below takes the request's token. Once Inventory holds the copy it keeps it for
            // up to 45 minutes, so a buyer who leaves while Inventory answers must still get that deadline saved: with the
            // reservation's 10 minutes the order would stop being open at minute 10, and every Buy of the edition would be refused
            // already-holding until the hold ends (ADR 0017, amendment of 2026-12-27). The client's own timeouts bound the call.
            if (await inventory.HoldAsync(order.ReservationId, CancellationToken.None) is not HoldResult.Held held)
            {
                // Inventory holds nothing for this order, so this save may stop with the request: the next Pay asks again.
                await SaveAsync(db, order, o => o.Status = OrderStatus.Expired, time, ct);
                return Answer(order);
            }

            // The hold's deadline is saved before Payments is called: if Payments is down, a buyer who comes back after the
            // reservation's own 10 minutes still finds the order open.
            if (!await SaveAsync(
                db, order, o => o.ReservedUntil = held.ExpiresAt, time, CancellationToken.None, o => o.ReservedUntil == held.ExpiresAt))
            {
                return Answer(order);
            }

            // Step 2: one payment per order, however many times this runs: Payments' unique order id decides. payBy is the hold's
            // end as Inventory answered it, and Payments refuses a session that would end after it (ADR 0014, amendment of 2026-12).
            // A second hold does not move that end, so every create of this order carries the same payBy.
            // Not the request's token, for the reason Buy gives for its save: the copy is held now, and a buyer who leaves while the
            // create is in flight must not leave a refusal nobody acts on, with the copy held until the hold ends. The client's own
            // timeouts still bound the call.
            var returnUrl = $"{options.Value.WebBaseUrl.TrimEnd('/')}/orders/{order.Id}";
            var result = await payments.CreateAsync(order.Id, order.Price, returnUrl, held.ExpiresAt, CancellationToken.None);
            if (result is PaymentResult.Refused refused)
            {
                // Inside the try: a release that gets no answer is a 503, like every other call of Pay.
                return await CloseRefusedAsync(
                    db, inventory, order, refused, held.ExpiresAt, time, loggers.CreateLogger(typeof(OrderEndpoints)));
            }

            var payment = ((PaymentResult.Ready)result).Payment;

            // Step 3: record it. xmin makes this fail if a payment event or a parallel pay changed the order in the meantime.
            // This save keeps the request's token on purpose: a buyer who left never got the URL, and the Paying panel has no way
            // to the checkout, while a Reserved order lets the next Pay hand back this same session (ADR 0017).
            await SaveAsync(
                db, order,
                o =>
                {
                    o.Status = OrderStatus.Paying;
                    o.PaymentId = payment.PaymentId;
                    o.CheckoutUrl = payment.CheckoutUrl;
                    o.ReservedUntil = held.ExpiresAt;
                },
                time, ct);
            return Answer(order);
        }
        catch (TransientFailureException)
        {
            // The order stays Reserved, and the next click starts again from the hold; every call is safe to repeat. If a release
            // took effect and only its answer was lost, that hold answers "released" and the order expires.
            return Problems.DependencyUnavailable(http.Response);
        }
    }

    /// <summary>
    /// Ends an order whose payment Payments refused, which asking again will not change (ADR 0017, amendment of 2026-12). The copy
    /// goes back first, then the order closes: as <c>Expired</c> after <c>hold-too-short</c> (the buyer came back too late), as
    /// <c>Failed</c> after any other refusal (a bug or bad data). A release that gets no answer throws
    /// <see cref="TransientFailureException"/> before anything is saved, so the order stays <c>Reserved</c> and the next click starts
    /// again from the hold. Closing first would risk a closed order whose copy stays held until the hold runs out. Neither call takes
    /// the request's token: the buyer may be gone, and the copy must come back and the order close all the same. The refusal is
    /// logged once it is acted on, by the request that closed the order.
    /// </summary>
    private static async Task<IResult> CloseRefusedAsync(
        OrdersDbContext db, InventoryClient inventory, Order order, PaymentResult.Refused refused, DateTimeOffset holdEnds,
        TimeProvider time, ILogger logger)
    {
        try
        {
            await inventory.ReleaseAsync(order.ReservationId, CancellationToken.None);
        }
        catch (TransientFailureException ex)
        {
            OrdersLog.RefusedReleaseUnanswered(logger, order.Id, refused.Type, ex);
            throw;
        }

        var tooLate = refused.Type == Problems.Type("hold-too-short");
        if (!await SaveAsync(db, order, o => o.Status = tooLate ? OrderStatus.Expired : OrderStatus.Failed, time, CancellationToken.None))
        {
            // Another writer moved the order first (a twin click, or the saga): answer from what it stored, as the rest of Pay does.
            return Answer(order);
        }

        if (tooLate)
        {
            // Its own type and title, not order-expired's "ran out of time": the buyer found the order open, but too little of the
            // hold was left for a session. RFC 9457 keeps a type's title the same for every occurrence, hence a type of its own. The
            // order stores no reason for its end, so a second click gets order-expired from Answer.
            OrdersLog.HoldTooShort(logger, order.Id, holdEnds);
            return Problems.Conflict(
                "too-late-to-pay",
                "Too little time was left on the hold to start a payment. The copy went back on sale; you can order again if copies remain.");
        }

        OrdersLog.PaymentRefused(logger, order.Id, refused.Type, refused.Title);
        return Problems.Conflict("payment-refused", "The payment could not be started. The copy went back on sale.");
    }

    /// <summary>
    /// Applies <paramref name="change"/> and saves. If another writer changed the order first (<c>xmin</c> moved), the order is
    /// reloaded and one of three things follows:
    /// <list type="bullet">
    /// <item>The order is still <c>Reserved</c> (the other writer was a parallel pay that only saved the hold's deadline) and
    /// <paramref name="alreadyDone"/> says the change is already stored: return true without writing.</item>
    /// <item>The order is still <c>Reserved</c> and the change is not stored: apply it again and save, at most three tries in all.</item>
    /// <item>The order moved on, or the third try lost as well with the change not stored: return false with the order as the winner left it, and the caller
    /// answers from that.</item>
    /// </list>
    /// </summary>
    private static async Task<bool> SaveAsync(
        OrdersDbContext db, Order order, Action<Order> change, TimeProvider time, CancellationToken ct, Func<Order, bool>? alreadyDone = null)
    {
        const int MaxTries = 3;
        for (var attempt = 1; ; attempt++)
        {
            change(order);
            order.UpdatedAt = time.GetUtcNowToMicrosecond();
            try
            {
                await db.SaveChangesAsync(ct);
                return true;
            }
            catch (DbUpdateConcurrencyException)
            {
                await db.Entry(order).ReloadAsync(ct);
                // Checked before the last try is given up: a request that lost every try, with the change stored by the winner,
                // has what it wanted and answers like the one that saved.
                if (order.Status == OrderStatus.Reserved && alreadyDone?.Invoke(order) == true)
                {
                    return true;
                }

                if (order.Status != OrderStatus.Reserved || attempt == MaxTries)
                {
                    return false;
                }
            }
        }
    }

    private static IResult Answer(Order order) => order.Status switch
    {
        OrderStatus.Paying => Results.Ok(new PayResponse(order.CheckoutUrl!)),
        OrderStatus.Expired => Problems.Conflict("order-expired", "The reservation ran out of time. The copy went back on sale."),
        // After three lost saves in a row SaveAsync gives up with the order still Reserved: nothing was recorded, so ask the buyer to retry.
        OrderStatus.Reserved => Problems.Conflict("order-busy", "The order is being changed by another request. Try again."),
        _ => Problems.Conflict("order-closed", $"The order is {order.Status}."),
    };

    private static async Task<IResult> GetAsync(Guid id, ClaimsPrincipal user, OrdersDbContext db, CancellationToken ct)
    {
        var buyer = user.UserId();
        var order = await db.Orders.AsNoTracking().FirstOrDefaultAsync(o => o.Id == id && o.BuyerId == buyer, ct);
        return order is null ? Problems.NotFound("Order") : Results.Ok(OrderResponse.From(order));
    }

    private static async Task<IResult> CopiesAsync(ClaimsPrincipal user, OrdersDbContext db, CancellationToken ct)
    {
        var buyer = user.UserId();
        var copies = await db.Orders.AsNoTracking()
            .Where(o => o.BuyerId == buyer && o.Status == OrderStatus.Completed)
            .OrderByDescending(o => o.CompletedAt)
            .Select(o => new CopyResponse(
                o.Id, o.EditionId, o.VideoId, o.Format, o.CopyNumber!.Value, o.Price, o.CompletedAt!.Value))
            .ToListAsync(ct);
        return Results.Ok(copies);
    }
}
