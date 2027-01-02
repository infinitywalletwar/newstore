# The local stack

The Compose stack on the Mac: how to run it, how to reach it and what it holds.

- Who may start it, and when: [`AGENTS.md`](../AGENTS.md), "On the Mac" and "The owner's standing rules". It never
  runs beside the cluster, and `docker compose down -v` needs the owner's word.
- The rules for changing it (image tags, memory limits, credentials, the next port number, a changed mounted file):
  [`.claude/rules/local-stack.md`](../.claude/rules/local-stack.md).
- Every other command: [`commands.md`](commands.md).

## Start and stop

| Task | Command |
|---|---|
| Start the local stack | `docker compose up -d --wait` |
| Stop it | `docker compose down` |
| Wipe its data | `docker compose down -v`, only with the owner's word |
| Build the Catalog image | `docker compose build catalog` |

- Apply migrations in the stack: `docker compose up -d --wait` runs the one-shot `catalog-migrate` job before
  `catalog` starts, and `--wait` succeeds although that job exits.
- Seed a database: `docker compose up -d --wait` also runs `seed` in the `catalog-migrate` job (the command is
  `migrate seed`). To seed a local database outside the stack, see [`commands.md`](commands.md).

## When the stack needs fresh volumes

After you pull a change that adds a service, a database role or a realm client, the stack needs
`docker compose down -v` once. The owner runs it, or an agent that has the owner's word for it. Without it a stack
from before the change misses the new database or client
([#136](https://github.com/infinitywalletwar/newstore/issues/136)).

- The `-v` is for PostgreSQL. It runs its init scripts (`init.sql` creates each service's database and role) only
  when the data directory is empty ([postgres image](https://hub.docker.com/_/postgres), "Initialization scripts").
- That directory is the named volume `postgres-data`, which `down` removes only with `-v` ("Remove named volumes
  declared in the "volumes" section of the Compose file",
  [docker compose down](https://docs.docker.com/reference/cli/docker/compose/down/)).
- Keycloak needs only the `down`. `compose.yaml` gives it no volume (only the realm file, mounted read-only), so
  `start-dev` keeps the realm in its default database inside the container ("By default, the server uses the
  `dev-file` database.", [Keycloak databases](https://www.keycloak.org/server/db)), and `down` removes the container.
- A Keycloak container that is still there keeps the old realm, because `--import-realm` skips a realm that already
  exists ("If a realm already exists in the server, the import operation is skipped.",
  [Keycloak import and export](https://www.keycloak.org/server/importExport)).
- `docker compose up` alone recreates a container only when "the service's configuration or image was changed after
  the container's creation" ([docker compose up](https://docs.docker.com/reference/cli/docker/compose/up/)), which a
  new realm file is not.

What `-v` removes is every named volume of `compose.yaml`: `postgres-data`, `floci-data`, `tempo-data`, `loki-data`,
`prometheus-data`, `grafana-data` and `nginx-certs`. So every database goes, every object in Floci's S3 (the
uploaded videos and what the worker made of them), every trace, log line and metric with Grafana's own database and
sessions (ADR 0027), and the front door's certificate (ADR 0024).

## The front door's certificate

- The certificate is made in the `nginx` container, in the volume `nginx-certs`: a self-signed one for `localhost`
  on the first start, and a new one when under 30 days are left (`web/nginx/05-certificate.sh`).
- A browser warns once per certificate.
- `docker compose down -v` removes the volume, so the next start makes a new certificate.
- To trust it with `curl`, copy it out:

```sh
docker compose cp nginx:/etc/nginx/certs/localhost.crt ./localhost.crt
curl --cacert localhost.crt https://localhost:8443/...
```

## Grafana

- Grafana is at http://localhost:3000, with no sign-in.
- Its data sources (`prometheus`, `loki`, `tempo`) come from `deploy/compose/grafana/provisioning/`.
- A store's own API is reachable through `http://localhost:3000/api/datasources/proxy/uid/<id>/…`.

## Host ports

| Port | What |
|---|---|
| 5432 | PostgreSQL |
| 9094 | Kafka for the Mac. Containers use `kafka:9092`. |
| 6379 | Redis |
| 4566 | Floci, the local S3. Containers use `floci:4566`. |
| 8180 | Keycloak |
| 4317, 4318 | OpenTelemetry Collector (gRPC, HTTP) |
| 3000 | Grafana |
| 3100 | Loki |
| 3200 | Tempo |
| 9090 | Prometheus |
| 8101 | Catalog in Compose |
| 5101 | Catalog with `dotnet run` |
| 8102 | Inventory in Compose |
| 5102 | Inventory with `dotnet run` |
| 8103 | Orders in Compose |
| 5103 | Orders with `dotnet run` |
| 8104 | Payments in Compose |
| 5104 | Payments with `dotnet run` |
| 8105 | FakePay in Compose. A browser reaches the checkout page here. |
| 5105 | FakePay with `dotnet run` |
| 8106 | Media in Compose |
| 5106 | Media with `dotnet run` |
| 8107 | Delivery in Compose (`delivery`; `delivery-b` and `delivery-courier` publish no port) |
| 5107 | Delivery with `dotnet run` |
| 8108 | Community in Compose |
| 5108 | Community with `dotnet run` |
| 8443 | Nginx in Compose: the browser's front door, HTTPS |
| 8100 | Gateway in Compose, for tools with a bearer token |
| 5100 | Gateway with `dotnet run` |

The rule for a new service's numbers is in [`.claude/rules/local-stack.md`](../.claude/rules/local-stack.md), "Ports".

Nginx is the front door: a browser talks only to `https://localhost:8443`. Nginx serves the app's files and passes
`/api/`, `/auth/`, `/signin-oidc` and `/signout-callback-oidc` to the gateway, which keeps the sign-in, the session
cookie and the routes (ADR 0024, ADR 0015). The gateway's 8100 is for tools that carry a bearer token (the load test,
`curl`), and the service ports are for debugging with one.

Containers without a port:

- `media-worker` runs FFmpeg; it has no port.
- Delivery runs in three containers from one image: `delivery` and `delivery-b` (`Delivery:Role` Api) and
  `delivery-courier` (Courier). Only `delivery` publishes a port.

## The overlays

Each overlay changes the stack for one test, so use it for that test only.

| Overlay | For | Where it is described |
|---|---|---|
| `compose.load.yaml` | the last-copy load test | [`tests/load/README.md`](../tests/load/README.md) |
| `compose.e2e.yaml` | `delivery.spec.ts` | [`tests/e2e/README.md`](../tests/e2e/README.md) |
