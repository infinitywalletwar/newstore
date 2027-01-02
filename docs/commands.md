# Commands

Every command, by task. Before you run one on the Mac, read "The owner's standing rules" and "On the Mac" in
[`AGENTS.md`](../AGENTS.md).

## .NET

| Task | Command |
|---|---|
| Build | `dotnet build NewStore.slnx` |
| Test everything | `dotnet test --solution NewStore.slnx` (needs Docker running, for Testcontainers) |
| One test | `dotnet test --project tests/Catalog.Tests --filter-method "*<TestName>"` |
| Seed a local database | `dotnet run --project src/Services/Catalog -- seed` |
| Run a service from the IDE against the stack | `dotnet run --project src/Services/Catalog` (http://localhost:5101) |
| Add a migration | [`.claude/rules/dotnet.md`](../.claude/rules/dotnet.md), "Migrations", has the command and its reason. |

Media's tests run FFmpeg: `brew install ffmpeg` on the Mac; CI installs Ubuntu's package, through
`.github/scripts/install-ffmpeg.sh` (its attempts are bounded by `FFMPEG_ATTEMPT_SECONDS`, #220). On the Mac the owner
installs it: an agent installs nothing with Homebrew (`AGENTS.md`, "The owner's standing rules").

## The 1 GB upload test

It takes minutes and needs FFmpeg and a few GiB of free disk. It is `Explicit`, so the full run skips it.

```sh
dotnet test --project tests/Media.Tests --explicit only --filter-method "*A_1_GB_upload_becomes_playable" --output Detailed
```

- xUnit v3's `--explicit` option "change[s] the way explicit tests are handled"
  ([xUnit.net, MTP](https://xunit.net/docs/getting-started/v3/microsoft-testing-platform)).
  `dotnet test --project tests/Media.Tests --help` lists its values (`only` runs only explicit tests).
- `--output` sets the output verbosity
  ([dotnet test, MTP](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-test-mtp)); measured, the stage times
  show only with `Detailed`.
- `.github/workflows/nightly.yml` runs it every night at 02:30 UTC (`schedule` runs only on the default branch) and
  on `gh workflow run nightly`, which works once the file is on the default branch; after that it can also target
  another branch
  ([GitHub, `workflow_dispatch` and `schedule`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)).
- `gh workflow run` needs the owner's go-ahead (`AGENTS.md`, "The owner's standing rules").

## Community's proofs (Phase 8a)

On the Compose stack; CI runs each of them (`compose-smoke`, `kind-smoke`, `kind-e2e` and the nightly `e2e` job).

| Proof | Command |
|---|---|
| 1,000 likes and views at once, twice (with the load overlay) | `docker compose -f compose.yaml -f compose.load.yaml run --rm k6 run /scripts/social.js -e BASE_URL=http://gateway:8080` ([`tests/load/README.md`](../tests/load/README.md)) |
| With Community stopped, watching and buying answer | `docker compose stop community`, then `tests/smoke/community-down.sh https://localhost:8443 localhost.crt`, then `docker compose start community` |
| A viewer likes, subscribes and finds the video in Subscriptions | `social.spec.ts`, a browser test: CI only ([`tests/e2e/README.md`](../tests/e2e/README.md)) |

`localhost.crt` is Nginx's certificate: `docker compose cp nginx:/etc/nginx/certs/localhost.crt ./localhost.crt`
([`local-stack.md`, "The front door's certificate"](local-stack.md#the-front-doors-certificate)).

## Everything else

| For | Read |
|---|---|
| The Compose stack: start, stop, fresh volumes, the certificate, Grafana, the ports | [`local-stack.md`](local-stack.md) |
| The cluster: every script, how to reach it, how to undo | [`deploy/kind/README.md`](../deploy/kind/README.md) |
| The load tests and their bounds | [`tests/load/README.md`](../tests/load/README.md) |
| The browser tests | [`tests/e2e/README.md`](../tests/e2e/README.md) |
| The web app | [`web/README.md`](../web/README.md) |
| Starting or resuming a phase, and checking the Mac | [`getting-started.md`](getting-started.md) |
