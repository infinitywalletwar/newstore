---
paths:
  - "/src/**/*.cs"
  - "/web/nginx/**"
  - "/deploy/compose/**"
  - "/deploy/helm/addons/**"
  - "/deploy/helm/platform/templates/gateway.yaml"
  - "/tests/smoke/telemetry.sh"
---

# Telemetry: traces, metrics, logs and dashboards

The rules for anything that emits a signal or shows one.

## Traces

- The trace id is the correlation id. Nginx (Envoy in the cluster) starts the trace and returns it as `X-Trace-Id`;
  no service makes, reads or logs an id of its own.
- A trace that must survive a wait is continued from a stored `traceparent`, as the outbox row and Payments' payment
  attempt do (ADR 0026). The span that continues it links to the request that woke it.

## Metrics

- A metric's tags are small fixed sets (a status, an outcome, a topic).
- An id (an order, a user, a trace) goes on a span, never on a metric.
- A duration is a histogram in seconds that declares its buckets.
- A library's `ActivitySource` and `Meter` are named `NewStore.<Something>`, so `AddServiceDefaults` collects them
  without a change.

## The collector

- Services send telemetry only to the collector (ADR 0003).
- The collector's configuration decides where each signal goes, and it reads consumer lag from Kafka itself, so a
  new service or consumer group needs no monitoring change (ADR 0027).

## Dashboards

- A dashboard is a JSON file in `deploy/compose/grafana/dashboards/`; edit it in Grafana, export it, and commit the
  file.
- `check-dashboards.sh` fails on a metric name Prometheus does not have.
- On the cluster a dashboard is the same JSON file. `up.sh --only observability` loads it.
- After you change a file that Compose mounts into a container, restart that service: `local-stack.md` has the rule.
