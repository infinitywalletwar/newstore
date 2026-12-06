# 0027. The telemetry stores: Tempo, Loki, Prometheus and Grafana, one container each

## Status

Accepted

## Date

2026-12-06

## Context

ADR 0003 sent every service's telemetry to one collector and left the backends open: the collector wrote to its own log with the `debug` exporter. Phase 4's goal is that one purchase shows as a single trace in Grafana, with logs and metrics beside it. That needs a store for each signal and something to read them.

## Decision

Four containers, each with its own configuration file in `deploy/compose/`, and OTLP all the way:

| Service | Image | Limit | Stores | Receives from the collector |
|---|---|---|---|---|
| `tempo` | `grafana/tempo:3.1.1` | 384m | traces, local disk | OTLP/gRPC on 4317 |
| `loki` | `grafana/loki:3.7.11` | 384m | logs, filesystem, TSDB index schema v13 | OTLP/HTTP at `/otlp` ([Loki and OTel](https://grafana.com/docs/loki/latest/send-data/otel/)) |
| `prometheus` | `prom/prometheus:v3.16.0` | 256m | metrics, 7 days | OTLP/HTTP at `/api/v1/otlp/v1/metrics`, switched on by `--web.enable-otlp-receiver` ([Prometheus and OpenTelemetry](https://prometheus.io/docs/guides/opentelemetry/)) |
| `grafana` | `grafana/grafana:13.2.7` | 512m | nothing (reads the three) | nothing |

Services still know one address, the collector's. The collector's exporters are `otlp_grpc/tempo`, `otlp_http/loki` and `otlp_http/prometheus`, behind `memory_limiter` and `batch`. Grafana is configured from files only: three data sources with the fixed ids `prometheus`, `loki` and `tempo`, linked so that a span opens its logs (`tracesToLogsV2`, filtered by trace id) and a log line's `trace_id` opens its trace (a derived field), and one dashboards provider that reads `deploy/compose/grafana/dashboards/` (empty until Task 7). Retention is seven days everywhere: Prometheus `--storage.tsdb.retention.time=7d`, Loki `retention_period: 168h` with the compactor's `retention_enabled: true`, and Tempo `block_retention: 168h` (below).

## Alternatives considered

- **`grafana/otel-lgtm`, one container.** Its README says it "bundles the OpenTelemetry Collector, Prometheus (metrics), Tempo (traces), Loki (logs), Pyroscope (profiles), and Grafana into a single container" and is "intended for development, demo, and testing environments" ([README, v0.42.0](https://github.com/grafana/docker-otel-lgtm/blob/v0.42.0/README.md)). It needs no configuration, which is the reason it lost: the configurations are what this project exists to practise, it brings a second collector next to ours and a profiler nobody asked for, and one tag pins all five versions.
- **The collector's `prometheus` exporter, with Prometheus scraping it.** The classic pull model. It would be a second protocol on one path where everything else is OTLP, and a second place to configure (the scrape job) for no gain here. Prometheus's OTLP receiver is the documented alternative ([Prometheus and OpenTelemetry](https://prometheus.io/docs/guides/opentelemetry/)).
- **Grafana 12.4.** Less memory (164 MiB idle, measured in the design's prototype) but one major version behind on the day it is added. 13.2.7 fits once its plugin preinstall is off.
- **Mimir instead of Prometheus.** Horizontally scalable long-term storage. Nothing here needs more than one node, and the README names Prometheus.

## Consequences

- **Memory:** the four limits add 1,536 MiB (384 + 384 + 256 + 512) to the stack's 10,240 MiB; with Nginx's 64 MiB (Task 4) the long-lived limits total 11,840 MiB (11.56 GiB), under 12 GB. Loki was first planned at 256m and raised to 384m after the load test below. Measured with `docker stats --no-stream` after the stack had run a few hundred gateway requests: collector 97.9 MiB of 256 (38%), Grafana 243.4 of 512 (48%), Prometheus 39.1 of 256 (15%), Tempo 78.6 of 384 (20%), Loki 95.2 of 256 at the time (37%; its limit is now 384m). All are under the 70% the plan allows. The last-copy load test in CI is heavier than this; the numbers are the local idle-plus-light-traffic figures, not a peak.
- **Loki under the load test (found in CI, #187).** CI's `compose-smoke` failed at "Loki has a line of orders": the job's own logs show Loki's last log line at 18:55:44, then from 18:55:55 the collector and Grafana both failing with `lookup loki on 127.0.0.11:53: server misbehaving`, i.e. the container was gone (the logs don't say why; the evidence points to the 256m limit, but an OOM kill was not shown). The flood is the load test's 1000 buyers: every service logs at Information, EF Core's command logs carry the SQL as structured metadata, and Loki's default ingestion rate is 4 MB/s ([troubleshooting](https://grafana.com/docs/loki/latest/operations/troubleshooting/troubleshoot-ingest/): rate-limit errors are "Retryable: Yes", HTTP 429). I reproduced it locally by running the overlay's k6 test with Loki held to 0.5 CPU: Loki reached 254.9 MiB of 256 (no OOM kill at that run, but no headroom). Three changes: `GOMEMLIMIT=200MiB` for Loki: "The GOMEMLIMIT variable sets a soft memory limit for the runtime" ([Go runtime, Environment Variables](https://pkg.go.dev/runtime); peak 197 to 230 MiB of 256 in two further runs), and `max_structured_metadata_size: 256KB` (the default is 64KB, "Maximum size accepted for structured metadata per log line", [Loki configuration, `limits_config`](https://grafana.com/docs/loki/latest/configure/); Inventory's batches were rejected with HTTP 400, which the collector does not retry, and none were after the change). Because 230 MiB of 256 left no headroom, the main session ruled (P10) that Loki's limit becomes 384m and `GOMEMLIMIT` 300MiB (the soft limit stays under the hard one); the budget has 448 MiB to spare after it.
- **`GF_PLUGINS_PREINSTALL_DISABLED=true`.** "This option disables all preinstalled plugins" and by default Grafana "installs some suggested plugins on startup" ([Configure Grafana, `[plugins]`](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/)). Measured in the design's prototype: 615-658 MiB idle and an OOM kill at 256m with them, 237-255 MiB without. The Prometheus, Loki and Tempo data sources are built in and still work (all three answered `OK` on their health endpoints). What goes: the suggested plugins Grafana would install at start (the list is in its source, `pkg/setting/setting_plugins.go`; not read here), and with them whatever UI pages they add (not verified which). `GET /api/plugins` of the running Grafana lists no app plugin.
- **Anonymous Admin** (`GF_AUTH_ANONYMOUS_ORG_ROLE: Admin`, no login form) is a local-only credential in the sense of AGENTS.md: Compose publishes Grafana on 127.0.0.1 only. In a shared environment it would be replaced by real authentication.
- **No health checks.** The plan asks for a health check only where the image has a tool for one; none was checked for here, so a store counts as ready once it runs, as the collector does (ADR 0003). The collector starts after the three stores (`service_started`), and CI asks each data source's health through Grafana. Loki answers 503 on `/ready` for about 15 s after it starts, so a first call right after `up` can fail.
- **A stopped store loses data, not requests.** Stopping Tempo, Loki and Prometheus left Catalog's `/health/ready` and the gateway's `/api/videos?q=sourdough` at 200 (the collector retries and then drops, as ADR 0003 says); what is exported while a store is down is lost.
- **Tempo 3 retention.** Tempo 3 has no `compactor` block. The configuration page shows `backend_scheduler.provider.compaction.compaction.block_retention` and `backend_worker.compaction.block_retention` (default 336h, "Duration to keep blocks"); both are set to 168h, and `GET /status/config` of the running Tempo shows `block_retention: 168h0m0s` in both places ([Tempo configuration](https://grafana.com/docs/tempo/latest/configuration/)). Open item: in single-binary mode Tempo logs, every 15 s at `warn` and `error` level, `error calling scheduler ... no jobs found` from the backend worker's long poll of the scheduler. It is harmless (nothing is wrong, there is simply no compaction job yet) but noisy, and I found no documented setting that turns it off; the 7-day deletion itself was not observed, only configured.
- **`down -v` now also deletes** four named volumes: `tempo-data`, `loki-data`, `prometheus-data` and `grafana-data`, so every trace, log line and metric is lost, as are Grafana's own database and sessions. `down` alone keeps them.
- **After you change a mounted file** (a store's configuration, a data source), restart that service: `docker compose up -d` does not recreate a container for a changed file (AGENTS.md).
