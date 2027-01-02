---
paths:
  - "/src/**"
  - "/tests/**/*.{cs,csproj}"
  - "/Directory.*.props"
  - "/global.json"
  - "/NewStore.slnx"
  - "/.config/**"
---

# C# code and tests

The rules for every C# project in `src/` and `tests/`. `AGENTS.md` has the rules that hold everywhere. Messages are
in `messaging.md` and telemetry in `telemetry.md`, both in this folder.

## Code

- Target .NET 10. `global.json` pins SDK 10.0.405: the .NET 11 SDK (11.0.100) is also installed, and without a
  `global.json` `dotnet` uses the newest SDK.
- `global.json` also selects the Microsoft.Testing.Platform test runner, which xUnit 4 needs on the .NET 10 SDK.
- Upgrade the SDK, the `aspnet` image tag and the Microsoft.AspNetCore.* package versions together, so tests,
  containers and CI run the same runtime: SDK 10.0.405 ships runtime 10.0.16.
- Move to .NET 11 in one pull request (#92). Until then Dependabot ignores major versions of the .NET packages,
  Npgsql and EFCore.NamingConventions.
- `Directory.Build.props` sets the target framework, nullable reference types, implicit usings and warnings as errors
  for every project, so project files leave these out.
- Package versions live only in `Directory.Packages.props`. A project's `PackageReference` has no `Version`.
- Each service is one project with feature folders. Split it into layers only when a real need appears, and record
  why.
- Errors are `application/problem+json` and every service serves `/openapi/v1.json` (ADR 0006).
- A service's Dockerfile copies the `.csproj` of every project it references, directly or not, before
  `dotnet restore`. A missing one fails `dotnet publish --no-restore` with NETSDK1004. Check it with
  `docker compose build <service>` whenever a project reference changes.

## Program.cs

A service's `Program.cs` takes this shape (ADR 0005):

```csharp
var builder = WebApplication.CreateBuilder(args);
builder.AddServiceDefaults();
builder.AddPostgresDatabase<CatalogDbContext>("Catalog");
var app = builder.Build();
if (await app.RunDatabaseCommandsAsync<CatalogDbContext>(args) is { } exitCode)
{
    return exitCode;
}
app.MapDefaultEndpoints();
app.Run();
return 0;
```

- `migrate` and `seed` are one-shot commands: `RunDatabaseCommandsAsync` returns the exit code, and the host never
  starts.
- `migrate` applies pending migrations.
- `seed` calls the service's `IDatabaseSeeder<TContext>`, which must be safe to run every time.
- Arguments that start with `-` or `/` are configuration, not commands.
- Call `MapDefaultEndpoints` before any other middleware.

## Migrations

- Migrations are generated code. The root `.editorconfig` marks `**/Migrations/*.cs` as generated, so migration files
  carry no pragmas and no per-folder `.editorconfig`.
- Add one with
  `ASPNETCORE_ENVIRONMENT=Development dotnet ef migrations add <Name> --project src/Services/<Service>`.
  The local tool is pinned in `.config/dotnet-tools.json`; the environment variable makes the design-time host read
  `appsettings.Development.json`.

## Two copies

- Every service must be safe as two copies. A new background loop comes with a test that runs two hosts on one
  database.
- The autoscaler's side of this rule (HPA or KEDA, a consumer's maximum, the pool size) is in `cluster.md`.

## Tests

- Run integration tests against the real PostgreSQL and Kafka a service uses, through Testcontainers.
- Pass the image tag to the builder, as in `new PostgreSqlBuilder("postgres:18.6")`. The parameterless constructor is
  obsolete, which fails the build.
- Test projects set `<OutputType>Exe</OutputType>` and `<Using Include="Xunit" />`.
- `NewStore.TestSupport` is a class library: it references `xunit.v3.extensibility.core`, because the umbrella
  `xunit.v3` package fails the build of a project that is not an executable.
- Use `NewStore.TestSupport` (`tests/Shared/`) and never copy a factory:
  - `NewStoreAppFactory<Program>` starts a service.
  - `PostgresServer` is one PostgreSQL container per test assembly that hands each test class its own database.
    Register it with `[assembly: AssemblyFixture(typeof(PostgresServer))]`.
  - `KafkaServer` is one Kafka container per test assembly, registered the same way.
  - `WaitForSpanAsync` waits for an exported span. Each factory sees only its own spans.
- Every project must be listed in `NewStore.slnx`. CI compares the `.csproj` files on disk with the solution and
  fails on a difference, because `dotnet test --solution` silently skips an unlisted project.
- Pass `TestContext.Current.CancellationToken` to every call that accepts a token. Otherwise analyzer xUnit1051 fails
  the build.
- `WebApplicationFactory<Program>` uses the `Program` class that .NET 10 generates. Keep it generated: a hand-written
  `public partial class Program` trips an analyzer.
