---
paths:
  - "/compose*.yaml"
  - "/deploy/compose/**"
  - "/src/**/Dockerfile"
  - "/web/Dockerfile"
  - "/web/nginx/**"
  - "/src/**/appsettings*.json"
  - "/deploy/helm/platform/files/**"
---

# The local stack: rules for Compose

The rules for `compose.yaml`, its overlays and what they run. How to start, stop and reach the stack, with the ports
table, is in `docs/local-stack.md`. `AGENTS.md` says who may start it, that it never runs beside the cluster, and that
`docker compose down -v` needs the owner's word.

## Images and memory

- Every container image runs on arm64, because the owner's Mac is Apple Silicon. Pin exact image tags in
  `compose.yaml`.
- Every Compose service has a memory limit, and the whole stack stays under 12 GB, read as 12 GiB (12,288 MiB).
- Phase 4 takes the limits from 10 GiB to 11.56 GiB and Community (Phase 8a, ADR 0039) to 12,096 MiB, so a later
  service needs room made for it first.

## `init: true`

- Every .NET service in `compose.yaml` sets `init: true`, so Docker's init
  ([`docker-init`, backed by tini](https://docs.docker.com/reference/cli/docker/container/run/#init)) is PID 1 and
  `dotnet` is not.
- Why: on the Mac's arm64, a .NET 10 process that is PID 1 doesn't exit after an unhandled exception. It spins at
  about 100% CPU, and `docker compose up --wait` hangs on a failed migrate job
  ([dotnet/runtime#118049](https://github.com/dotnet/runtime/issues/118049), fixed for .NET 12 in
  [dotnet/runtime#137998](https://github.com/dotnet/runtime/pull/137998); #136).
- With the init, the process exits with code 134 and `up --wait` names the job.

## Ports

- Each new service takes the next number: 81NN in Compose and 51NN with `dotnet run`.
- The gateway's 8100 and 5100 are a deliberate exception, kept from when it was the front door: it takes the number
  before Catalog's. Nginx's 8443 is outside the scheme.
- The table of host ports is in `docs/local-stack.md`. A new service adds its two rows there.

## A changed file

- After you change a file that Compose mounts into a container (the collector's or a store's configuration, a
  dashboard), restart that service: `docker compose up -d` does not recreate a container for a changed file.
- Nginx's configuration is not mounted: it is in the image `web/Dockerfile` builds. Run `docker compose build nginx`,
  then `docker compose up -d`, which recreates a container whose image changed.

## The overlays

- `compose.load.yaml` and `compose.e2e.yaml` change the stack for one test each. Use each for its test only:
  `tests/load/README.md` and `tests/e2e/README.md` say what each changes.

## Local-only credentials

- Local-only credentials appear only in `compose.yaml`, `deploy/compose/`, the realm file and
  `appsettings.Development.json`.
- Compose publishes every port on 127.0.0.1 only, so these credentials stay on the Mac.
- Payments and FakePay both read FakePay's key and secret from Compose or `appsettings.Development.json`, never from
  `appsettings.json`.

| Whose | Credential |
|---|---|
| PostgreSQL | `postgres/postgres`, and one `<service>/<service>` role per service |
| Keycloak | `admin/admin` |
| Floci | `test`/`test` |
| The realm's client secrets | The realm file `deploy/helm/platform/files/newstore-realm.json` holds a placeholder for each. `compose.yaml` and the tests' Keycloak containers set it to the client id. |
| The realm's sample users | Username and password are the channel slug. The file is shared with the cluster. |
| Media | The database role `media/media` and the Keycloak client secret `media`. |
| Delivery | The database role `delivery/delivery`. Delivery calls no other service, so it has no Keycloak client. |
| Community | The database role `community/community`. Community calls no other service, so it has no Keycloak client (ADR 0039). |
| FakePay | API key `fakepay`, webhook secret `fakepay-webhook`. Both are local-only too. |
