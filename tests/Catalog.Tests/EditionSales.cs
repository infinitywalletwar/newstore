using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Contracts.Inventory;
using NewStore.Messaging;

namespace NewStore.Catalog.Tests;

/// <summary>Stores an edition's snapshot through the handler that keeps Catalog's copy of Inventory's editions (ADR 0011).</summary>
internal static class EditionSales
{
    /// <summary>A new edition at version 1, or a later state of <paramref name="editionId"/> at <paramref name="version"/>.</summary>
    public static async Task<Guid> StoreAsync(
        WebApplicationFactory<Program> app, Guid videoId, string format, decimal price, int copiesLeft, bool ended = false,
        Guid? editionId = null, long version = 1)
    {
        var id = editionId ?? Guid.CreateVersion7();
        await using var scope = app.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<IIntegrationEventHandler<EditionSnapshot>>().HandleAsync(
            new EditionSnapshot
            {
                EventId = Guid.NewGuid(),
                OccurredAt = DateTimeOffset.UtcNow,
                EditionId = id,
                VideoId = videoId,
                Format = format,
                Price = price,
                CopiesTotal = Math.Max(copiesLeft, 10),
                CopiesLeft = copiesLeft,
                EndedAt = ended ? DateTimeOffset.UtcNow : null,
                Version = version,
            },
            TestContext.Current.CancellationToken);
        return id;
    }
}
