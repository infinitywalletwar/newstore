# 0002. One PostgreSQL server with a database and a role per service

## Status

Accepted

## Date

2026-11-05

## Context

Each service reads and writes only its own database (`AGENTS.md`). The local stack must make that rule hold without every developer remembering it, and it must fit in the memory budget: the whole stack stays under 12 GB, and an idle PostgreSQL container costs tens of megabytes before it holds any data.

## Decision

The stack runs one PostgreSQL server. `deploy/compose/postgres/init.sql` creates, for each service, a login role, a database owned by that role, and `REVOKE ALL ON DATABASE … FROM PUBLIC`. The revoke matters because PostgreSQL grants `CONNECT` on every new database to `PUBLIC`, so without it any role could connect to any database.

## Alternatives considered

- **One PostgreSQL container per service.** The isolation is total, and each service can pin its own version and settings. But it adds a container, a port and a volume per service, and the map of ports grows with every service. Compose gets heavier for a rule the database can already enforce.
- **One database, one schema per service.** A role per service, `REVOKE … ON SCHEMA … FROM PUBLIC` and grants on its own schema only can enforce the boundary too ([privileges](https://www.postgresql.org/docs/current/ddl-priv.html)). It loses on three costs. The services share one migration history, one extension set and one backup and restore unit. The boundary is one permission mistake away, for example a broad `GRANT … ON ALL TABLES`. And extracting a service later means moving its data, not changing a connection string.

## Consequences

- A service's role can't connect to another service's database. A wrong connection string fails with a permission error, not with silently wrong data.
- All services share one server's CPU, memory and `max_connections`. A noisy service can slow the others. That is fine locally, and the tests use their own containers.
- Each new service adds the same three lines to `init.sql`. PostgreSQL runs init scripts only on an empty data volume, so after editing the file run `docker compose down -v`.
- In AWS, one RDS instance can use the same roles and databases, and a service that needs its own instance can move later: its connection string is the only thing that changes. One gotcha: to run `CREATE DATABASE … OWNER catalog`, the creating role must be able to `SET ROLE` to `catalog` ([CREATE DATABASE](https://www.postgresql.org/docs/current/sql-createdatabase.html)). The RDS master user isn't a superuser, so run `GRANT catalog TO <master user>` first. If we are wrong and one service needs different server settings, that split is the cost.
- **Connection budget.** Every service with a database opens at most 20 connections in its request pool and 2 in its readiness pool (ADR 0001), 22 in all. The six services with a database need 132, and `compose.yaml` raises `max_connections` to 200 (the default is typically 100, per the [PostgreSQL docs](https://www.postgresql.org/docs/current/runtime-config-connection.html)), which leaves room for migration jobs and `psql`. A new service with a database adds 22 to the sum. Task 3's k6 run confirms the pending-request and timeout metrics stay at 0 timeouts.

## 2026-12-12, Phase 5: the connection budget on the cluster

**Why 132 of 200 no longer holds.** In Compose each service runs once, and a pool of 20 plus 2 for readiness gives the six services 132. On the cluster a service runs two copies, a rollout adds a surge pod (`maxSurge: 1`), and an autoscaler may add a third copy. At the old pool of 20, twelve pods of the request path alone need 12 × 22 = 264, more than any `max_connections` we would set. So each workload now names its pool in its connection string: `deploy/helm/platform/values.yaml` gives each workload of `postgres.roles` a `poolSize`, and the platform chart writes it as `Maximum Pool Size` into the workload's `<workload>-db` Secret. A connection string without it still gets 20 (`DefaultMaxPoolSize` in `src/Shared/ServiceDefaults/Data/PostgresExtensions.cs`), which is what Compose keeps.

**The budget.** `max_connections` is 250 (the `Cluster`'s `postgresql.parameters`). A workload counts (pool + 2) × its most pods: its autoscaler's maximum, or its replicas, plus one surge pod. Keycloak counts its own pool (`KC_DB_POOL_MAX_SIZE`) per pod, and 15 are kept for the migration Jobs, the operator and the superuser. `deploy/helm/tests/check-budget.sh` adds this up from the rendered charts and fails CI above 250, naming the largest role and its arithmetic.

| Workload | Pool | Pods at most (planned) | Planned | Rendered now | Measured under load (step 4 of Task 8) |
|---|---|---|---|---|---|
| orders | 10 | 4 | 48 | 36 (2 + 1 surge) | not yet measured |
| inventory | 10 | 4 | 48 | 36 (2 + 1 surge) | not yet measured |
| catalog | 5 | 4 | 28 | 21 (2 + 1 surge) | not yet measured |
| delivery | 5 | 4 | 28 | 28 (no chart yet) | not yet measured |
| payments | 8 | 2 | 20 | 20 (1 + 1 surge) | not yet measured |
| media | 8 | 2 | 20 | 20 (no chart yet) | not yet measured |
| media-worker, delivery-courier | 4 | 2 | 12 each | 12 each (no chart yet) | not yet measured |
| Keycloak | 15 | 1 | 15 | 15 | not yet measured |
| Migration Jobs, the operator and superuser slots | | | 15 | 15 | |
| **Total** | | | **246** | **215** | |

"Planned" is the Phase 5 plan's table, with each autoscaler at its maximum (Task 11 adds them); "rendered now" is what `check-budget.sh` prints today. A pool is a ceiling, not a count: its minimum is 0 by default ("Minimum Pool Size … 0", [Npgsql connection string parameters](https://www.npgsql.org/doc/connection-string-parameters.html)), so the measured column, read with `SELECT datname, count(*) FROM pg_stat_activity GROUP BY 1` during the load test, shows how far below the ceiling the system runs.

**When pods outgrow it.** Raising `max_connections` is not free: "PostgreSQL sizes certain resources based directly on the value of `max_connections`. Increasing its value leads to higher allocation of those resources, including shared memory." ([Connections and authentication](https://www.postgresql.org/docs/current/runtime-config-connection.html)), and the server's memory here is 384 / 512 MiB. The answer is a pooler between the pods and Postgres: on the cluster, CloudNativePG's `Pooler`, which runs PgBouncer ("CloudNativePG provides native support for connection pooling with PgBouncer", [Connection pooling](https://cloudnative-pg.io/docs/1.30/connection_pooling)); on AWS, RDS Proxy ("you can allow your applications to pool and share database connections to improve their ability to scale", [Amazon RDS Proxy](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy.html)). Either lets many client connections share fewer server connections, at the cost of one more component to run between the services and the database.
