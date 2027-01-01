using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

using NewStore.Contracts.Inventory;
using NewStore.Messaging.Outbox;

using Npgsql;

namespace NewStore.Inventory.Tests;

/// <summary>
/// A confirm that reaches Inventory after the hold ended (finding P3; ADR 0013, "Amendment, 2026-12"). A held reservation the
/// sweep has not reached still has its copy, so it is confirmed. One the sweep expired takes a copy back from the shelf with
/// reserve's conditional update, and is refused (409) when another buyer has the copy, the sale ended, or the buyer holds the
/// edition again. The background sweeper never ticks (its 30 days on the fake clock are far beyond the 37 hours or so this class
/// moves it): a test sweeps by hand. The clock is shared by the class, so each test works on its own edition and moves time
/// forward only.
/// </summary>
/// <remarks>
/// The class runs alone (<see cref="LateConfirmRunsAlone"/>): <see cref="MetricRecorder"/> listens to every meter named
/// <c>NewStore.Inventory</c> in the process, and the other classes' apps confirm on meters of that name.
/// </remarks>
[Collection(LateConfirmRunsAlone.Name)]
public sealed class LateConfirmTests(NoSweepFixture fixture) : IClassFixture<NoSweepFixture>
{
    private static readonly TimeSpan PastTheHold = TimeSpan.FromMinutes(45) + TimeSpan.FromSeconds(1);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_buyer_who_paid_in_time_gets_the_copy_when_the_confirm_arrives_after_the_sweep()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reservation = await ReserveAndHoldAsync(client, edition.Id);
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();

        // What an outage of Inventory leaves: the hold ran out, and the sweep gave the copy back to the shelf.
        Assert.Equal("Expired", (await client.GetReservationAsync(reservation.Id)).Status);
        Assert.Equal(3, (await client.GetEditionAsync(edition.Id)).CopiesLeft);

        var number = await ConfirmOkAsync(client, reservation.Id);

        Assert.Equal(1, number);
        Assert.Equal("Confirmed", (await client.GetReservationAsync(reservation.Id)).Status);
        var after = await client.GetEditionAsync(edition.Id);
        Assert.Equal((2, 1), (after.CopiesLeft, after.CopiesSold));
        var assigned = Assert.Single(await CopyAssignedAsync(edition.Id));
        Assert.Equal((reservation.Id, 1), (assigned.ReservationId, assigned.CopyNumber));
    }

    [Fact]
    public async Task A_held_reservation_past_its_deadline_that_the_sweep_has_not_reached_is_confirmed()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reservation = await ReserveAndHoldAsync(client, edition.Id);
        fixture.Clock.Advance(PastTheHold);

        var number = await ConfirmOkAsync(client, reservation.Id);

        Assert.Equal(1, number);
        Assert.Equal(2, (await client.GetEditionAsync(edition.Id)).CopiesLeft);
    }

    [Fact]
    public async Task A_late_confirm_is_refused_when_another_buyer_took_the_last_copy()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 1);
        var first = await ReserveAndHoldAsync(client, edition.Id);
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();
        var second = await client.ReserveOkAsync(edition.Id);

        await AssertExpiredAsync(await client.ConfirmAsync(first.Id));

        Assert.Equal("Expired", (await client.GetReservationAsync(first.Id)).Status);
        Assert.Equal(0, (await client.GetEditionAsync(edition.Id)).CopiesLeft);
        await client.HoldOkAsync(second.Id);
        Assert.Equal(1, await ConfirmOkAsync(client, second.Id));
    }

    [Fact]
    public async Task A_late_confirm_for_a_buyer_who_reserved_the_edition_again_is_refused()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var first = await ReserveAndHoldAsync(client, edition.Id);
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();
        var again = await client.ReserveOkAsync(edition.Id, first.BuyerId);
        Assert.Equal(2, (await client.GetEditionAsync(edition.Id)).CopiesLeft);
        var logged = fixture.Logs.Snapshot().Count;

        await AssertExpiredAsync(await client.ConfirmAsync(first.Id));

        // A handled answer: nothing is logged as an error, EF's record of the failed command included.
        Assert.Empty(ErrorsSince(logged));
        // The copy the confirm took back went back to the shelf with the failed save: one copy is off it, the new reservation's.
        var after = await client.GetEditionAsync(edition.Id);
        Assert.Equal((2, 0), (after.CopiesLeft, after.CopiesSold));
        Assert.Equal("Expired", (await client.GetReservationAsync(first.Id)).Status);
        Assert.Equal("Pending", (await client.GetReservationAsync(again.Id)).Status);
        // The counter went back with it (CopiesSold above is that counter), so the next copy assigned is number 1.
        await client.HoldOkAsync(again.Id);
        Assert.Equal(1, await ConfirmOkAsync(client, again.Id));
    }

    [Fact]
    public async Task A_late_confirm_of_a_reservation_that_ran_out_before_a_hold_is_refused()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reservation = await client.ReserveOkAsync(edition.Id);
        fixture.Clock.Advance(TimeSpan.FromMinutes(10) + TimeSpan.FromSeconds(1));
        await SweepAsync();
        Assert.Equal("Expired", (await client.GetReservationAsync(reservation.Id)).Status);

        await AssertExpiredAsync(await client.ConfirmAsync(reservation.Id));

        // Never held, so no payment can be on its way: no copy is taken back, although the shelf has one.
        var after = await client.GetEditionAsync(edition.Id);
        Assert.Equal((3, 0), (after.CopiesLeft, after.CopiesSold));
        Assert.Equal("Expired", (await client.GetReservationAsync(reservation.Id)).Status);
    }

    [Fact]
    public async Task A_late_confirm_does_not_turn_another_database_error_into_a_refusal()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reservation = await ReserveAndHoldAsync(client, edition.Id);
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();
        var other = await client.ReserveOkAsync(edition.Id);
        // A broken state on purpose: copy number 1 exists while the counter still says 0, so the late confirm's insert of copy 1
        // breaks the unique index on (edition, number) of copies. That is a bug, not the buyer's other reservation: it must
        // surface (a 500, which Orders retries), not become a 409 and a refund.
        await using (var scope = fixture.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<InventoryDbContext>();
            db.Copies.Add(new Copy
            {
                Id = Guid.CreateVersion7(),
                EditionId = edition.Id,
                Number = 1,
                OwnerId = other.BuyerId,
                ReservationId = other.Id,
                AssignedAt = fixture.Clock.GetUtcNowToMicrosecond(),
            });
            await db.SaveChangesAsync(Ct);
        }

        var logged = fixture.Logs.Snapshot().Count;
        using var recorder = new MetricRecorder("NewStore.Inventory");
        await using var confirmScope = fixture.Services.CreateAsyncScope();
        var error = await Assert.ThrowsAsync<DbUpdateException>(
            () => confirmScope.ServiceProvider.GetRequiredService<ReservationService>().ConfirmAsync(reservation.Id, Ct));

        Assert.Equal("copies", Assert.IsType<PostgresException>(error.InnerException).TableName);
        // An attempt that ends in an exception has no outcome, so it is not measured: its retry is, once.
        Assert.Empty(recorder.Measurements("inventory.confirms"));
        Assert.Empty(recorder.Measurements("inventory.confirm.lateness"));
        // Not hidden in the logs either: EF's failed save carries the exception and is still logged as an error (the logger
        // factory hides the failed command's own record for this statement, and the save's record only for the yield).
        Assert.Contains(ErrorsSince(logged), e => e.EventId.Id == CoreEventId.SaveChangesFailed.Id && e.Exception is DbUpdateException);
        // Nothing was written: disposing the transaction rolled the retake back.
        Assert.Equal("Expired", (await client.GetReservationAsync(reservation.Id)).Status);
        Assert.Equal(2, (await client.GetEditionAsync(edition.Id)).CopiesLeft);
    }

    [Fact]
    public async Task A_late_confirm_after_the_sale_ended_is_refused()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reservation = await ReserveAndHoldAsync(client, edition.Id);
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();
        Assert.Equal(HttpStatusCode.OK, (await client.EndSaleAsync(edition.Id)).StatusCode);
        var ended = await client.GetEditionAsync(edition.Id);

        await AssertExpiredAsync(await client.ConfirmAsync(reservation.Id));

        var after = await client.GetEditionAsync(edition.Id);
        Assert.Equal((ended.CopiesLeft, 0), (after.CopiesLeft, after.CopiesSold));
    }

    [Fact]
    public async Task A_second_confirm_after_a_late_one_returns_the_same_number_and_takes_no_copy()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reservation = await ReserveAndHoldAsync(client, edition.Id);
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();
        var first = await ConfirmOkAsync(client, reservation.Id);

        // PaymentSucceeded handled again: Orders asks once more.
        var second = await ConfirmOkAsync(client, reservation.Id);

        Assert.Equal(first, second);
        Assert.Equal(2, (await client.GetEditionAsync(edition.Id)).CopiesLeft);
        Assert.Single(await CopyAssignedAsync(edition.Id));
    }

    [Fact]
    public async Task Reading_a_reservation_reads_its_copy_number_only_when_it_is_confirmed()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var expiring = await ReserveAndHoldAsync(client, edition.Id);
        var confirmed = await ReserveAndHoldAsync(client, edition.Id);
        await ConfirmOkAsync(client, confirmed.Id);

        // A client per read, so the statements of each read can be told apart (StatementCapture.Of). Without the copy read, a
        // confirm or a retake that commits between the two reads of GET /reservations/{id} cannot give a Held or an Expired
        // answer a copy number.
        using var readHeld = fixture.CreateClient();
        Assert.Equal(("Held", (int?)null), Summary(await readHeld.GetReservationAsync(expiring.Id)));
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();
        using var readExpired = fixture.CreateClient();
        Assert.Equal(("Expired", (int?)null), Summary(await readExpired.GetReservationAsync(expiring.Id)));
        using var readConfirmed = fixture.CreateClient();
        Assert.Equal(("Confirmed", (int?)1), Summary(await readConfirmed.GetReservationAsync(confirmed.Id)));

        Assert.DoesNotContain(fixture.Statements.Of(readHeld), ReadsCopies);
        Assert.DoesNotContain(fixture.Statements.Of(readExpired), ReadsCopies);
        Assert.Contains(fixture.Statements.Of(readConfirmed), ReadsCopies);

        static (string, int?) Summary(ReservationDto reservation) => (reservation.Status, reservation.CopyNumber);
        static bool ReadsCopies(string sql) => sql.Contains("FROM copies", StringComparison.Ordinal);
    }

    [Fact]
    public async Task Confirms_are_counted_by_outcome_and_a_late_one_records_how_late()
    {
        using var recorder = new MetricRecorder("NewStore.Inventory");
        using var client = fixture.CreateClient();
        var onShelf = await client.CreateEditionAsync(copies: 3);
        var lastCopy = await client.CreateEditionAsync(copies: 1);
        var other = await client.CreateEditionAsync(copies: 5);

        // In time, released, unknown: counted, never late.
        var inTime = await ReserveAndHoldAsync(client, other.Id);
        await ConfirmOkAsync(client, inTime.Id);
        var released = await client.ReserveOkAsync(other.Id);
        Assert.Equal(HttpStatusCode.NoContent, (await client.ReleaseAsync(released.Id)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await client.ConfirmAsync(released.Id)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.ConfirmAsync(Guid.NewGuid())).StatusCode);

        var retaken = await ReserveAndHoldAsync(client, onShelf.Id);
        var refused = await ReserveAndHoldAsync(client, lastCopy.Id);
        var heldLate = await ReserveAndHoldAsync(client, other.Id);
        var pendingLate = await client.ReserveOkAsync(other.Id);
        fixture.Clock.Advance(PastTheHold);
        // Before the sweep: a held one is late and keeps its copy; a pending one is late too, but was never held.
        await ConfirmOkAsync(client, heldLate.Id);
        await AssertExpiredAsync(await client.ConfirmAsync(pendingLate.Id));
        await SweepAsync();
        await client.ReserveOkAsync(lastCopy.Id);
        await ConfirmOkAsync(client, retaken.Id);
        await AssertExpiredAsync(await client.ConfirmAsync(refused.Id));

        var confirms = recorder.Measurements("inventory.confirms");
        Assert.Equal(
            ["confirmed", "released", "not-found", "confirmed", "expired", "retaken", "expired"],
            confirms.Select(m => (string)m.Tags["outcome"]!));
        Assert.All(confirms, m => Assert.Equal(1, m.Value));
        // Only the three held ones that arrived after ExpiresAt, one second late each, tagged with what became of them.
        var lateness = recorder.Measurements("inventory.confirm.lateness");
        Assert.Equal(
            [(1.0, "confirmed"), (1.0, "retaken"), (1.0, "expired")],
            lateness.Select(m => (m.Value, (string)m.Tags["outcome"]!)));
        Assert.All(lateness, m => Assert.Equal(["outcome"], m.Tags.Keys));
    }

    [Fact]
    public async Task Late_confirms_and_the_sweep_at_once_end_confirmed_without_a_deadlock()
    {
        const int copies = 50;
        const int sweeps = 5;
        const int rounds = 20;
        using var client = fixture.CreateClient();
        var output = TestContext.Current.TestOutputHelper;
        var (sweepFirst, confirmFirst) = (0, 0);

        for (var round = 0; round < rounds; round++)
        {
            var edition = await client.CreateEditionAsync(copies);
            var held = await Task.WhenAll(Enumerable.Range(0, copies).Select(_ => ReserveAndHoldAsync(client, edition.Id)));
            // Past the deadline, and nobody has swept yet: each confirm meets either a Held row or one a sweep just expired.
            fixture.Clock.Advance(PastTheHold);
            var now = fixture.Clock.GetUtcNowToMicrosecond();

            var confirmTasks = held.Select(r => Task.Run(async () =>
            {
                await using var scope = fixture.Services.CreateAsyncScope();
                return await scope.ServiceProvider.GetRequiredService<ReservationService>().ConfirmAsync(r.Id, Ct);
            }, Ct)).ToArray();
            var sweepTasks = Enumerable.Range(0, sweeps).Select(_ => Task.Run(async () =>
            {
                await using var scope = fixture.Services.CreateAsyncScope();
                return await scope.ServiceProvider.GetRequiredService<ReservationService>().SweepAsync(now, Ct);
            }, Ct)).ToArray();
            var all = Task.WhenAll(confirmTasks.Concat<Task>(sweepTasks));
            try
            {
                await all;
            }
            catch (Exception)
            {
                // Every task's exception is read below, not only the first one's.
            }

            var errors = all.Exception?.Flatten().InnerExceptions ?? [];
            Assert.DoesNotContain(errors, IsDeadlock);
            Assert.Empty(errors);
            Assert.All(confirmTasks, t => Assert.IsType<ConfirmOutcome.Confirmed>(t.Result));
            // Which order each confirm met: Retaken means a sweep expired the row first. Printed, not asserted: how many go each
            // way depends on how the runner schedules 55 tasks, and a fast or a slow machine can put all of them on one side.
            var retaken = confirmTasks.Count(t => ((ConfirmOutcome.Confirmed)t.Result).Retaken);
            (sweepFirst, confirmFirst) = (sweepFirst + retaken, confirmFirst + copies - retaken);
            output?.WriteLine($"Round {round + 1}: {retaken} after a sweep (retaken), {copies - retaken} before it (Held).");

            await using var scope = fixture.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<InventoryDbContext>();
            var states = await db.Reservations.Where(r => r.EditionId == edition.Id).Select(r => r.Status).ToListAsync(Ct);
            Assert.Equal(copies, states.Count);
            Assert.All(states, s => Assert.Equal(ReservationStatus.Confirmed, s));
            var row = await db.Editions.AsNoTracking().SingleAsync(e => e.Id == edition.Id, Ct);
            Assert.Equal((0, copies), (row.CopiesLeft, row.CopiesAssigned));
            Assert.Equal(Enumerable.Range(1, copies), await NumbersAsync(db, edition.Id));
        }

        output?.WriteLine($"In all: {sweepFirst} confirms after a sweep, {confirmFirst} before one.");
    }

    [Fact]
    public async Task Ten_late_confirms_and_thirty_new_buyers_never_take_more_than_ten_copies()
    {
        const int copies = 10;
        const int newBuyers = 30;
        const int rounds = 20;
        using var client = fixture.CreateClient();
        var lateWins = 0;

        for (var round = 0; round < rounds; round++)
        {
            var edition = await client.CreateEditionAsync(copies);
            var held = await Task.WhenAll(Enumerable.Range(0, copies).Select(_ => ReserveAndHoldAsync(client, edition.Id)));
            fixture.Clock.Advance(PastTheHold);
            await SweepAsync();

            var confirmTasks = held.Select(r => client.ConfirmAsync(r.Id)).ToArray();
            var reserveTasks = Enumerable.Range(0, newBuyers).Select(_ => client.ReserveAsync(edition.Id, Guid.NewGuid())).ToArray();
            await Task.WhenAll(confirmTasks.Concat(reserveTasks));

            var confirmed = await CountAsync(confirmTasks, HttpStatusCode.OK, "urn:newstore:problem:reservation-expired");
            var reserved = await CountAsync(reserveTasks, HttpStatusCode.Created, "urn:newstore:problem:sold-out");
            lateWins += confirmed;

            await using var scope = fixture.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<InventoryDbContext>();
            var row = await db.Editions.AsNoTracking().SingleAsync(e => e.Id == edition.Id, Ct);
            Assert.Equal(0, row.CopiesLeft);
            Assert.Equal(copies, confirmed + reserved);
            var live = await db.Reservations.CountAsync(
                r => r.EditionId == edition.Id && (r.Status == ReservationStatus.Confirmed || r.Status == ReservationStatus.Pending), Ct);
            Assert.Equal(copies, live);
            Assert.Equal(Enumerable.Range(1, confirmed), await NumbersAsync(db, edition.Id));
        }

        TestContext.Current.TestOutputHelper?.WriteLine($"Late confirms that got a copy: {lateWins} of {copies * rounds}.");
    }

    // The one deadlock cycle the retake adds (ADR 0013, "Amendment, 2026-12"): the buyer's second reservation of the edition is
    // due, and the sweep expires it while the first one's late confirm holds the edition row. Replayed statement by statement:
    // the confirm's statements on a connection of the test (the real confirm runs too fast to stop between them), the real sweep
    // on the app's. PostgreSQL aborts "one of the transactions involved", and "Exactly which transaction will be aborted is
    // difficult to predict" (https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-DEADLOCKS), so each test
    // steers it with the confirm connection's deadlock_timeout; the app's connections keep PostgreSQL's default of 1 s. That is a
    // timing budget, not a guarantee, so the suite skips both: dotnet test --project tests/Inventory.Tests --explicit only
    // --filter-class "*LateConfirmTests".

    /// <summary>
    /// The sweep checks first (after 1 s; the confirm only after 10 s) while the cycle exists, so the sweep is aborted. The
    /// second reservation is live again, the confirm's status update breaks the (edition, buyer) index, and the real confirm
    /// would yield: 409, a refund. Budget: the confirm's update must start waiting within 1 s of the sweep's.
    /// </summary>
    [Fact(Explicit = true)]
    public async Task When_the_sweep_is_the_deadlock_victim_the_late_confirm_yields()
    {
        using var client = fixture.CreateClient();
        var logged = fixture.Logs.Snapshot().Count;
        var (edition, first, second, confirmError, sweep) = await ReplayTheCycleAsync(client, "10s");

        Assert.Equal(PostgresErrorCodes.UniqueViolation, confirmError?.SqlState);
        Assert.Equal("ix_reservations_edition_id_buyer_id", confirmError?.ConstraintName);
        var sweepError = await Assert.ThrowsAnyAsync<Exception>(() => sweep);
        Assert.True(IsDeadlock(sweepError), $"The sweep should have been the deadlock victim: {sweepError}");
        // The logger factory hides the confirm's handled save, not every statement that changes reservations: the sweep's is logged.
        Assert.Contains(ErrorsSince(logged), e => e.EventId.Id == RelationalEventId.CommandError.Id && e.Message.Contains("WITH expired AS"));
        Assert.Equal(("Expired", "Pending"), await StatusesAsync(client, first, second));
        Assert.Equal(2, (await client.GetEditionAsync(edition)).CopiesLeft);
    }

    /// <summary>
    /// The confirm checks first (after 100 ms; the sweep after 1 s) while the cycle exists, so the confirm is aborted: the real
    /// one answers 500, and Orders tries again. The sweep commits, the second reservation is Expired, and its copy is back on
    /// the shelf for that retry. Budget: the confirm's update must start waiting within 0.9 s of the sweep's.
    /// </summary>
    [Fact(Explicit = true)]
    public async Task When_the_late_confirm_is_the_deadlock_victim_the_sweep_commits()
    {
        using var client = fixture.CreateClient();
        var (edition, first, second, confirmError, sweep) = await ReplayTheCycleAsync(client, "100ms");

        Assert.Equal(PostgresErrorCodes.DeadlockDetected, confirmError?.SqlState);
        Assert.Equal(1, await sweep);
        Assert.Equal(("Expired", "Expired"), await StatusesAsync(client, first, second));
        Assert.Equal(3, (await client.GetEditionAsync(edition)).CopiesLeft);
    }

    /// <summary>
    /// Sets the cycle up and plays it: the confirm's error from its status update (null if it went through), and the sweep's task.
    /// The confirm's transaction is rolled back at the end, as the real confirm's would be after either error.
    /// </summary>
    private async Task<(Guid Edition, Guid First, Guid Second, PostgresException? ConfirmError, Task<int> Sweep)> ReplayTheCycleAsync(
        HttpClient client, string confirmDeadlockTimeout)
    {
        var edition = await client.CreateEditionAsync(copies: 3);
        var first = await ReserveAndHoldAsync(client, edition.Id);
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();
        var second = await client.ReserveOkAsync(edition.Id, first.BuyerId);
        // The second reservation is due, and nobody has swept it yet.
        fixture.Clock.Advance(TimeSpan.FromMinutes(10) + TimeSpan.FromSeconds(1));
        var now = fixture.Clock.GetUtcNowToMicrosecond();

        var connectionString = fixture.Settings["ConnectionStrings:Inventory"]!;
        await using var confirm = new NpgsqlConnection(connectionString);
        await using var observer = new NpgsqlConnection(connectionString);
        await confirm.OpenAsync(Ct);
        await observer.OpenAsync(Ct);
        await ExecuteAsync(confirm, $"SET deadlock_timeout = '{confirmDeadlockTimeout}'");
        await using var transaction = await confirm.BeginTransactionAsync(Ct);

        // Steps 1 and 2 of a retake: the reservation row, then the edition row.
        await ExecuteAsync(confirm, "SELECT * FROM reservations WHERE id = @id FOR UPDATE", ("id", first.Id));
        Assert.Equal(1, await ExecuteAsync(
            confirm,
            "UPDATE editions SET copies_left = copies_left - 1 WHERE id = @id AND copies_left > 0 AND ended_at IS NULL",
            ("id", edition.Id)));

        // The sweep updates the second reservation, then waits for the edition row.
        var sweep = Task.Run(async () =>
        {
            await using var scope = fixture.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<ReservationService>().SweepAsync(now, Ct);
        }, Ct);
        await WaitUntilBlockedAsync(observer, "%WITH expired AS%");

        // Step 5: the status update waits in the (edition, buyer) index for the sweep's uncommitted row. Each waits for the other.
        PostgresException? confirmError = null;
        try
        {
            await ExecuteAsync(confirm, "UPDATE reservations SET status = 'Confirmed' WHERE id = @id", ("id", first.Id));
        }
        catch (PostgresException ex)
        {
            confirmError = ex;
        }

        await transaction.RollbackAsync(Ct);
        return (edition.Id, first.Id, second.Id, confirmError, sweep);
    }

    private static async Task<(string, string)> StatusesAsync(HttpClient client, Guid first, Guid second) =>
        ((await client.GetReservationAsync(first)).Status, (await client.GetReservationAsync(second)).Status);

    private static async Task<int> ExecuteAsync(NpgsqlConnection connection, string sql, params (string Name, object Value)[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var (name, value) in parameters)
        {
            command.Parameters.AddWithValue(name, value);
        }

        return await command.ExecuteNonQueryAsync(Ct);
    }

    /// <summary>Waits until a backend whose statement matches <paramref name="pattern"/> waits on a lock.</summary>
    private static async Task WaitUntilBlockedAsync(NpgsqlConnection observer, string pattern)
    {
        for (var i = 0; i < 100; i++)
        {
            await using var command = new NpgsqlCommand(
                "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE @pattern", observer);
            command.Parameters.AddWithValue("pattern", pattern);
            if ((long)(await command.ExecuteScalarAsync(Ct))! > 0)
            {
                return;
            }

            await Task.Delay(50, Ct);
        }

        Assert.Fail($"No statement like {pattern} blocked on a lock.");
    }

    /// <summary>
    /// How many of <paramref name="responses"/> answered <paramref name="success"/>; every other one must be the 409 with
    /// <paramref name="refusal"/>. A 500 (a deadlock, an unhandled violation) fails here.
    /// </summary>
    private static async Task<int> CountAsync(Task<HttpResponseMessage>[] responses, HttpStatusCode success, string refusal)
    {
        var count = 0;
        foreach (var response in responses.Select(t => t.Result))
        {
            if (response.StatusCode == success)
            {
                count++;
                continue;
            }

            Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
            Assert.Equal(refusal, (await response.ReadProblemAsync()).Type);
        }

        return count;
    }

    /// <summary>SQLSTATE 40P01 anywhere in the chain: EF can wrap it ("likely due to a transient failure").</summary>
    private static bool IsDeadlock(Exception? e) =>
        e is PostgresException { SqlState: PostgresErrorCodes.DeadlockDetected } || (e is not null && IsDeadlock(e.InnerException));

    private static async Task<ReservationDto> ReserveAndHoldAsync(HttpClient client, Guid editionId)
    {
        var reservation = await client.ReserveOkAsync(editionId);
        await client.HoldOkAsync(reservation.Id);
        return reservation;
    }

    private static async Task<int> ConfirmOkAsync(HttpClient client, Guid reservationId)
    {
        var response = await client.ConfirmAsync(reservationId);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<ReservationDto>(Ct))!.CopyNumber!.Value;
    }

    private static async Task AssertExpiredAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:reservation-expired", (await response.ReadProblemAsync()).Type);
    }

    private static Task<List<int>> NumbersAsync(InventoryDbContext db, Guid editionId) =>
        db.Copies.Where(c => c.EditionId == editionId).OrderBy(c => c.Number).Select(c => c.Number).ToListAsync(Ct);

    private async Task<List<CopyAssigned>> CopyAssignedAsync(Guid editionId)
    {
        await using var scope = fixture.Services.CreateAsyncScope();
        var rows = await scope.ServiceProvider.GetRequiredService<InventoryDbContext>().Set<OutboxMessage>()
            .Where(m => m.Type == typeof(CopyAssigned).FullName && m.Key == editionId.ToString())
            .Select(m => m.Payload)
            .ToListAsync(Ct);
        return [.. rows.Select(payload => JsonSerializer.Deserialize<CopyAssigned>(payload)!)];
    }

    /// <summary>The records the app logged at Error or above after the first <paramref name="skip"/>.</summary>
    private List<CapturedLog> ErrorsSince(int skip) =>
        [.. fixture.Logs.Snapshot().Skip(skip).Where(r => r.Level >= LogLevel.Error)];

    private async Task SweepAsync()
    {
        await using var scope = fixture.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<ReservationService>().SweepAsync(fixture.Clock.GetUtcNowToMicrosecond(), Ct);
    }
}

/// <summary>
/// <see cref="LateConfirmTests"/> runs alone. xUnit: "Any test which is opted out of parallelism will be guaranteed not to run
/// in parallel against any other test" (https://xunit.net/docs/running-tests-in-parallel, "Selectively opting out of parallelism").
/// </summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class LateConfirmRunsAlone
{
    public const string Name = "late-confirm";
}
