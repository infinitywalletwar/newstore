namespace NewStore.Catalog.Tests;

/// <summary>
/// Catalog on its own migrated database with no rows in it: for a test class whose answers draw on the whole catalogue (a
/// category, every title), so that no sample video can appear in them. A class fixture, like <see cref="SeededCatalogAppFactory"/>.
/// </summary>
public sealed class EmptyCatalogAppFactory(PostgresServer postgres, KafkaServer kafka) : NewStoreAppFactory<Program>, IAsyncLifetime
{
    public async ValueTask InitializeAsync()
    {
        Settings["ConnectionStrings:Catalog"] = await postgres.CreateDatabaseAsync("catalog", TestContext.Current.CancellationToken);
        this.UseKafka(kafka);
        MigrateBeforeStart<CatalogDbContext>();
    }
}
