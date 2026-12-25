using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Contracts.Inventory;
using NewStore.Messaging.Outbox;

using Npgsql;

namespace NewStore.Inventory.Tests;

/// <summary>
/// A confirm that reaches Inventory after the hold ended (finding P3; ADR 0013, "Amendment, 2026-12"). A held reservation the
/// sweep has not reached still has its copy, so it is confirmed. One the sweep expired takes a copy back from the shelf with
/// reserve's conditional update, and is refused (409) when another buyer has the copy, the sale ended, or the buyer holds the
/// edition again. The sweeper never ticks: a test sweeps by hand. The clock is shared by the class, so each test works on its
/// own edition and moves time forward only.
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

        await AssertExpiredAsync(await client.ConfirmAsync(first.Id));

        // The copy the confirm took back went back to the shelf with the failed save: one copy is off it, the new reservation's.
        var after = await client.GetEditionAsync(edition.Id);
        Assert.Equal((2, 0), (after.CopiesLeft, after.CopiesSold));
        Assert.Equal("Expired", (await client.GetReservationAsync(first.Id)).Status);
        Assert.Equal("Pending", (await client.GetReservationAsync(again.Id)).Status);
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
    public async Task Confirms_are_counted_by_outcome_and_a_late_one_records_how_late()
    {
        using var recorder = new MetricRecorder("NewStore.Inventory");
        using var client = fixture.CreateClient();
        var onShelf = await client.CreateEditionAsync(copies: 3);
        var lastCopy = await client.CreateEditionAsync(copies: 1);
        var retaken = await ReserveAndHoldAsync(client, onShelf.Id);
        var refused = await ReserveAndHoldAsync(client, lastCopy.Id);
        fixture.Clock.Advance(PastTheHold);
        await SweepAsync();
        await client.ReserveOkAsync(lastCopy.Id);

        await ConfirmOkAsync(client, retaken.Id);
        await AssertExpiredAsync(await client.ConfirmAsync(refused.Id));

        var confirms = recorder.Measurements("inventory.confirms");
        Assert.Equal(["retaken", "expired"], confirms.Select(m => (string)m.Tags["outcome"]!));
        Assert.All(confirms, m => Assert.Equal(1, m.Value));
        // Both arrived one second after ExpiresAt; the refused one is late too.
        Assert.Equal([1.0, 1.0], recorder.Measurements("inventory.confirm.lateness").Select(m => m.Value));
    }

    [Fact]
    public async Task Late_confirms_and_the_sweep_at_once_end_confirmed_without_a_deadlock()
    {
        const int copies = 50;
        const int sweeps = 5;
        const int rounds = 20;
        using var client = fixture.CreateClient();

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

            await using var scope = fixture.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<InventoryDbContext>();
            var states = await db.Reservations.Where(r => r.EditionId == edition.Id).Select(r => r.Status).ToListAsync(Ct);
            Assert.Equal(copies, states.Count);
            Assert.All(states, s => Assert.Equal(ReservationStatus.Confirmed, s));
            var row = await db.Editions.AsNoTracking().SingleAsync(e => e.Id == edition.Id, Ct);
            Assert.Equal((0, copies), (row.CopiesLeft, row.CopiesAssigned));
            Assert.Equal(Enumerable.Range(1, copies), await NumbersAsync(db, edition.Id));
        }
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
