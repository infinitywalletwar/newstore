namespace NewStore.Inventory.Tests;

/// <summary>
/// A holder of a sold-out edition whose reservation is past its deadline and not yet swept (issue #326, ADR 0013, amendment of
/// 2026-12-26). The fixture's sweeper never runs, so the reservation stays Pending, and in the one-per-buyer index, after its
/// deadline. The clock is shared by the class, so each test works on its own edition and moves time forward only.
/// </summary>
public sealed class HolderOfSoldOutTests(NoSweepFixture fixture) : IClassFixture<NoSweepFixture>
{
    [Fact]
    public async Task A_holder_whose_reservation_is_overdue_and_not_swept_is_already_holding()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 1);
        var reservation = await client.ReserveOkAsync(edition.Id);

        fixture.Clock.Advance(TimeSpan.FromMinutes(10) + TimeSpan.FromSeconds(1));
        Assert.Equal("Pending", (await client.GetReservationAsync(reservation.Id)).Status);
        Assert.Equal(0, (await client.GetEditionAsync(edition.Id)).CopiesLeft);

        // No deadline is read: the reservation still refuses a second one, as it does while a copy is left.
        var response = await client.ReserveAsync(edition.Id, reservation.BuyerId);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:already-holding", (await response.ReadProblemAsync()).Type);
    }
}
