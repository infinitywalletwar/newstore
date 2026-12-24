# Phase 4: Front Door and Monitoring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. The `code-writer` agent (`~/.claude/agents/code-writer.md`) builds each task, and the main session reviews it before the owner sees the pull request. The tasks run in four waves, up to three at a time, each in its own git worktree and branch; see "Running tasks at once". Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A browser reaches newstore only through Nginx over HTTPS, the gateway limits request rates by user, and one purchase shows in Grafana as a single trace from Nginx to Delivery, next to dashboards for the checkout and for Kafka consumer lag.

**Architecture:** Nginx ends TLS with a certificate it makes for itself, serves the Angular app, starts the trace, and passes `/api` and `/auth` to the YARP gateway, which stays the BFF and now trusts exactly that one proxy for the scheme and the client's address. The gateway limits requests with ASP.NET Core's rate limiter, keyed by the user. The OpenTelemetry Collector sends traces to Tempo, logs to Loki and metrics to Prometheus over OTLP, reads consumer lag from Kafka itself, and Grafana shows all three from provisioned files. Payments stores the trace of the Pay click with the payment attempt and continues it when the provider calls back, so the saga's events stay in the buyer's trace.

**Tech Stack:** as Phase 3, plus `nginx:1.30.8-alpine-otel`, `grafana/tempo:3.1.1`, `grafana/loki:3.7.11`, `prom/prometheus:v3.16.0`, `grafana/grafana:13.2.7`, and `Microsoft.AspNetCore.RateLimiting` and `Microsoft.AspNetCore.HttpOverrides`, which are part of ASP.NET Core. No new NuGet or npm package.

**Spec:** `.superpowers/sdd/2026-12-06-phase-4-front-door/phase-4-design.md` (a working file, ignored by git and deleted when the phase ends) and [`README.md`](../../README.md): the Phases table row 4, Architecture (Services, Cross-cutting), and the Definition of Done. Also [`AGENTS.md`](../../AGENTS.md). The owner delegated every Phase 4 decision on 2026-12-06 («решай все сам») and asked for the design and this plan to be written on Fable 5.2. This plan's pull request moves the design's decisions into the README and the project-wide rules into AGENTS.md, so after it merges those two are what to argue from. The owner can change any decision in this pull request.

All paths below are relative to the newstore repository root, `example/newstore/`.

## What the design left open

| Input | Where it goes |
|---|---|
| Decision 2: Nginx is the front door, who does what | Task 4, ADR 0024. The configuration is fixed in Contracts. |
| Decision 3: HTTPS with a certificate the container makes | Task 4 |
| Decision 4: the gateway trusts one proxy | Task 1 (the code), Task 4 (Compose's subnet and address) |
| Decision 5: `__Host-` cookie, `Secure`, `form_post` | Task 1 (the code, behind `Gateway:SecureCookies`), Task 4 (Compose turns it on) |
| Decision 6: rate limits in the gateway | Task 5, ADR 0025 |
| Decision 7: the trace starts at Nginx, `X-Trace-Id` | Task 4 |
| Decision 8: one purchase, one trace | Task 3, ADR 0026 |
| Decision 9: Tempo, Loki, Prometheus, Grafana | Task 2, ADR 0027 |
| Decision 10: consumer lag from the broker, messaging metrics | Task 6 (the instruments), Task 7 (the receiver) |
| Decision 11: checkout metrics, two dashboards, their check | Task 6, Task 7 |
| Decision 12: done | Task 8 |
| "How the gateway's tests drive `form_post` and a `Secure` cookie" | Task 1: the test origin becomes `https://localhost`, and the tests' `Browser` posts Keycloak's form (below). |
| "The exact Prometheus names of the .NET metrics" | Task 7 reads `/api/v1/label/__name__/values` on the running Prometheus before it writes a panel. Global Constraints lists the names to expect. |
| "Compose health checks for the four stores" | Task 2: a health check only where the image has a tool for one; otherwise the service counts as ready once it runs and CI's readiness call is the check, as ADR 0003 does for the collector. |
| "Tempo 3's retention setting" | Task 2 looks it up in Tempo 3's documentation and sets seven days; if there is no documented key, it leaves the default and says so in ADR 0027. |
| Stage 4 roadmap topics | The main session writes them in parallel with wave A, in `~/Dev/stdy/roadmap/stage-4-front-door-and-monitoring/`: `01-reverse-proxy-and-api-gateway.md`, `02-rate-limiting.md`, `04-opentelemetry-across-async-boundaries.md`, `05-metrics-logs-and-grafana.md`. `03-caching-with-hybridcache.md` exists. Each task names the one to read. |
| #92, the move to .NET 11 | Still waits; Phase 4 stays on .NET 10. |

Found while writing this plan, and checked:

- **An empty trusted-proxy list must not reach the middleware as two empty lists.** The breaking-change note says clearing `KnownNetworks` and `KnownProxies` is how "to allow any proxy or network to forward these headers" ([forwarded headers, unknown proxies](https://learn.microsoft.com/aspnet/core/breaking-changes/8/forwarded-headers-unknown-proxies?view=aspnetcore-10.0)). So when `Gateway:TrustedProxies` is empty the gateway adds no forwarded-headers middleware at all (Task 1).
- **The test server has no remote address, and .NET 10 then skips the trust check.** The .NET 12 note describes today's behaviour: "the middleware processed enabled forwarded headers when the connection had no remote IP address, even if known proxy or network lists were configured" ([forwarded headers, non-IP transports](https://learn.microsoft.com/aspnet/core/breaking-changes/12/forwarded-headers-non-ip-transports?view=aspnetcore-11.0)). Task 1's tests therefore set `Connection.RemoteIpAddress` themselves, in a startup filter, or "an untrusted sender is ignored" could never fail.
- **Kestrel may report an IPv4 peer in IPv6 form.** "If the server is using dual-mode sockets, IPv4 addresses are supplied in an IPv6 format (for example, `10.0.0.1` in IPv4 represented in IPv6 as `::ffff:10.0.0.1`)" ([proxy servers and load balancers](https://learn.microsoft.com/aspnet/core/host-and-deploy/proxy-load-balancer?view=aspnetcore-10.0)). Task 1 adds each IPv4 entry in both forms.
- **The scheme and the client address can be observed through YARP.** "X-Forwarded headers are also added by default"; the `For` value "is taken from `HttpContext.Connection.RemoteIpAddress`" and `Proto` "from `HttpContext.Request.Scheme`" ([YARP request transforms](https://learn.microsoft.com/aspnet/core/fundamentals/servers/yarp/transforms-request?view=aspnetcore-10.0)). Task 1's tests read them from the request the stubbed service received.
- **The sign-in pushes its request to Keycloak (PAR).** A redirect URI the realm does not list fails at the gateway: a 500 on `/auth/login`, with "Invalid parameter: redirect_uri" in its log (seen on the running stack, with a dev server on an unlisted port). So a wrong scheme or host behind Nginx shows there, not on Keycloak's page. Task 4 lists the new URIs in the realm before it turns HTTPS on.
- **With `form_post` Keycloak answers with a page that posts a form.** The tests' `Browser` (`tests/Gateway.Tests/Browser.cs`) follows redirects by hand today. Task 1 teaches it to submit that form.
- **The load test would trip a per-user buy limit.** Its steady buyers make 25 to 36 buys in 25 s each (`tests/load/README.md`). `compose.load.yaml` turns the limiter off (Task 5); the limiter's proof is its integration tests and one flood in CI's `e2e` job (Task 8).
- **Nginx needs three settings the defaults get wrong here** (measured in a throwaway Compose project): with the gateway stopped a request hung for 60 s (`proxy_connect_timeout` defaults to `60s`), and after the gateway came back Nginx answered "no live upstreams" for about 12 s. `proxy_connect_timeout 3s` and `max_fails=0` gave a 3 s failure and an immediate recovery; `resolve` on the upstream's server follows the gateway's address when its container is recreated ([upstream module](https://nginx.org/en/docs/http/ngx_http_upstream_module.html)).
- **Nginx's `add_header` is not inherited into a block that has its own.** "These directives are inherited from the previous configuration level if and only if there are no add_header directives defined on the current level" ([headers module](https://nginx.org/en/docs/http/ngx_http_headers_module.html)). The three security headers are a snippet that every location includes.
- **The image has no `openssl`.** `docker run --rm --entrypoint sh nginx:1.30.8-alpine-otel -c 'openssl version'` answers "not found"; the same image has `curl` and runs executable `*.sh` files in `/docker-entrypoint.d/`. The Dockerfile adds `openssl` with `apk`.
- **Grafana 13 needs one setting to fit.** Measured idle: 615–658 MiB by default (it was OOM-killed at 256 MiB), and 237–255 MiB with `GF_PLUGINS_PREINSTALL_DISABLED=true`, which keeps the Prometheus, Loki and Tempo data sources.
- **Prometheus renames the lag metric.** The receiver's unit is `1`, and Prometheus's default naming adds a unit suffix: the metric arrived as `kafka_consumer_group_lag_ratio`. A transform in the collector that sets the unit to `{message}` gave `kafka_consumer_group_lag` (Task 7).
- **Catalog is not part of a purchase.** Its edition snapshots come from Inventory's background sweep (`EditionSnapshotPublisher`), which runs outside any request, so their `traceparent` is null. The done-when's "every service" is the eight in Global Constraints.
- **A compose bind mount does not restart a container when the file changes.** After editing the collector's or Nginx's configuration, the task restarts that service (`docker compose restart <service>` or a rebuild); `up -d` alone left the old configuration running in the prototype.
- **Image tags, checked 2026-12-06 with `docker buildx imagetools inspect`:** every image in Global Constraints has a `linux/arm64` manifest.

## Global Constraints

`AGENTS.md` binds every step. This section adds what is specific to Phase 4.

- **Every walkthrough has at least one Mermaid diagram** of the flow the task adds or changes, with a few sentences under it, and **ends with three interview questions** its code answers; each task names both. **Each task names the roadmap topic** to read before reviewing it.
- **No new package.** `Directory.Packages.props`, `web/package.json` and `tests/e2e/package.json` do not change.
- **.NET stays on 10:** SDK 10.0.404, runtime 10.0.15.
- **The owner's rules for the Mac:** never `docker compose down -v`; no browser (Playwright runs in CI only); no Homebrew install, no `sudo`, no npm install script (`npm ci --ignore-scripts` when a task must install).
- **The front door** is `https://localhost:8443`. Always `localhost`, never `127.0.0.1`: the realm, the cookie and the certificate's first name are `localhost`.
- **Images, ports and memory:**

  | Service | Image | Limit | Host port | Volume |
  |---|---|---|---|---|
  | `nginx` | `newstore/web:local`, built from `web/Dockerfile` on `nginx:1.30.8-alpine-otel` | 64m | 8443 | `nginx-certs` at `/etc/nginx/certs` |
  | `tempo` | `grafana/tempo:3.1.1` | 384m | 3200 | `tempo-data` at `/var/tempo` |
  | `loki` | `grafana/loki:3.7.11` | 384m | 3100 | `loki-data` at `/loki` |
  | `prometheus` | `prom/prometheus:v3.16.0` | 256m | 9090 | `prometheus-data` at `/prometheus` |
  | `grafana` | `grafana/grafana:13.2.7` | 512m | 3000 | `grafana-data` at `/var/lib/grafana` |

  Every port is published on 127.0.0.1 only. The long-lived services' limits come to **11,840 MiB (11.56 GiB)**: 10,240 MiB today (the 17 services of `compose.yaml`; one-shot jobs are not counted) plus 1,600 MiB. A task that measures more raises a limit only with the main session, and never past 12 GB in all.
- **The Compose network:** the `default` network gets the subnet `172.31.250.0/24` with `ip_range: 172.31.250.128/25`, and `nginx` the address `172.31.250.10`. Nothing else gets a fixed address: Docker gives the others addresses from the upper half, so none can take `.10` first (Task 4 found Grafana on `.10` without it, and Nginx failed with "Address already in use"). Browsers then reach Nginx from the bridge's address, `172.31.250.128`.
- **ADR numbers,** assigned here: 0024 Task 4 (Nginx is the front door), 0025 Task 5 (rate limits), 0026 Task 3 (a purchase's trace crosses the callback), 0027 Task 2 (the telemetry stores).
- **Problems** keep the rule: `type` is `urn:newstore:problem:<slug>`. New slugs: `too-many-requests` (the gateway, 429, title "Too many requests. Try again in a moment."), `too-large` (Nginx, 413, "The request is too large.") and `unavailable` (Nginx, 503 for a gateway it cannot reach, "The service is not available. Try again in a moment.").
- **Settings:**

  | Setting | Default | Notes |
  |---|---|---|
  | `Gateway:SecureCookies` | `true` | `false` only in `appsettings.Development.json` and in the tests of that mode. Compose sets `"false"` from Task 1 until Task 4 removes the line. |
  | `Gateway:TrustedProxies` | empty | A list of IP addresses. Each must parse, or the gateway does not start. Empty means no forwarded-headers middleware. Compose (Task 4): `172.31.250.10`. |
  | `Gateway:PublicOrigins` (exists) | none, required | Compose (Task 4): `https://localhost:8443` and `https://localhost:4200`. Development stays `http://localhost:5100` and adds `https://localhost:4200`. |
  | `Gateway:RateLimiting:Enabled` | `true` | `compose.load.yaml` sets `"false"`. |
  | `Gateway:RateLimiting:General:TokenLimit` | 60 | ≥ 1 |
  | `Gateway:RateLimiting:General:TokensPerPeriod` | 20 | ≥ 1 |
  | `Gateway:RateLimiting:General:ReplenishmentPeriod` | 00:00:01 | > 0 |
  | `Gateway:RateLimiting:Checkout:PermitLimit` | 10 | ≥ 1 |
  | `Gateway:RateLimiting:Checkout:Window` | 00:01:00 | > 0 |
  | `Gateway:RateLimiting:Checkout:SegmentsPerWindow` | 6 | ≥ 1 |

- **Cookie names:** `__Host-newstore-session` when `SecureCookies` is true, `newstore-session` when it is false.
- **Telemetry names.** Activity sources and meters are named `NewStore.<Service>`, so `AddServiceDefaults` collects them without a change.

  | Instrument | Kind, unit | Tags | Recorded |
  |---|---|---|---|
  | `messaging.outbox.publish_delay` | histogram, `s` | `messaging.destination.name` | by the relay when Kafka acknowledged a message: now minus the row's `OccurredAt` |
  | `messaging.process.duration` | histogram, `s` | `messaging.destination.name`, `outcome` = `handled`, `duplicate`, `ignored`, `retried` or `dead_lettered` | by the consumer, once per attempt of a message |
  | `orders.transitions` | counter, `{order}` | `status` (the `OrderStatus` name the order moved to; `Reserved` when it is created) | by Orders, after the change is saved |
  | `orders.completion.delay` | histogram, `s` | none | by the saga when an order completes: now minus `PaymentSucceeded.OccurredAt` |
  | `payments.webhooks` | counter, `{webhook}` | `result` = `succeeded`, `failed`, `duplicate`, `unknown_session`, `no_change` or `refused` | by the webhook endpoint, once per delivery |

  Histograms in seconds declare their buckets with the instrument's advice ([`InstrumentAdvice<T>.HistogramBucketBoundaries`](https://learn.microsoft.com/dotnet/api/system.diagnostics.metrics.instrumentadvice-1.histogrambucketboundaries?view=net-10.0)): `0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60`.

  Spans: `payment callback` (source `NewStore.Payments`, Task 3). The tag `order.id` goes on the request span of `POST /orders` and `POST /orders/{id}/pay`, on `payment callback`, and on the `process` span of each of Orders' saga handlers.
- **Prometheus names to expect** (Task 7 confirms each against the running Prometheus). Prometheus sets `job` from `service.name`, turns dots into underscores and adds unit and type suffixes ([Prometheus and OpenTelemetry](https://prometheus.io/docs/guides/opentelemetry/)): `http_server_request_duration_seconds_bucket`, `orders_transitions_total`, `orders_completion_delay_seconds_bucket`, `payments_webhooks_total`, `inventory_reservations_total`, `messaging_outbox_publish_delay_seconds_bucket`, `messaging_process_duration_seconds_bucket`, `messaging_handler_transient_retries_total`, `aspnetcore_rate_limiting_requests_total`, `kafka_consumer_group_lag`.
- **The services of one purchase's trace** (`service.name`, which is each container's `OTEL_SERVICE_NAME`): `nginx`, `gateway`, `orders`, `inventory`, `payments`, `fakepay`, `media`, and `delivery` for a DVD. Not `catalog`, `media-worker` or `delivery-courier`.
- **Consumer groups today** (read from the stack's Kafka): `NewStore.Catalog`, `NewStore.Delivery`, `NewStore.Delivery.delivery.positions`, `NewStore.Media`, `NewStore.Orders`, `NewStore.Payments`.

## Contracts

Fixed here so that the tasks of one wave can run at once. A task that finds one of these unworkable stops and asks the main session; it doesn't change the shape on its own.

**The gateway's options (Task 1, Task 5):**

```csharp
public sealed class GatewayOptions
{
    public List<string> PublicOrigins { get; set; } = [];                    // exists
    public DestinationHealthCheckOptions DestinationHealthChecks { get; set; } = new();   // exists
    public bool SecureCookies { get; set; } = true;                          // Task 1
    public List<string> TrustedProxies { get; set; } = [];                   // Task 1
    public RateLimitingOptions RateLimiting { get; set; } = new();           // Task 5
}

public sealed class RateLimitingOptions
{
    public bool Enabled { get; set; } = true;
    public TokenBucketSettings General { get; set; } = new();     // TokenLimit 60, TokensPerPeriod 20, ReplenishmentPeriod 1 s
    public SlidingWindowSettings Checkout { get; set; } = new();  // PermitLimit 10, Window 1 min, SegmentsPerWindow 6
}
```

**The gateway's pipeline, in this order after Task 5:**

```csharp
app.MapDefaultEndpoints();
app.UseGatewayForwardedHeaders();   // Task 1: UseForwardedHeaders, or nothing when TrustedProxies is empty
app.UseAuthentication();
app.UseRateLimiter();               // Task 5: after authentication, so the key can be the user
app.UseCsrfHeader();
app.UseAuthorization();
```

`MapDefaultEndpoints` stays first (AGENTS.md); the forwarded-headers middleware "can run after diagnostics and error handling".

**Nginx (Task 4).** These files were run as written in a prototype, apart from the paths. Task 4's review amended `nginx.conf` (rulings P19, P20, P22): `valid=5s` to match `Retry-After: 5`, `^~` on `/api/` and `/auth/` so the `.js|.css` regex can't take them, and the security headers (plus `X-Trace-Id` on the 413) on Nginx's own answers.

`web/nginx/nginx.conf`:

```nginx
load_module modules/ngx_otel_module.so;
worker_processes auto;
error_log /dev/stderr warn;
pid /var/run/nginx.pid;
events { worker_connections 1024; }
http {
    include /etc/nginx/mime.types;
    default_type application/octet-stream;
    server_tokens off;

    otel_exporter { endpoint otel-collector:4317; }
    otel_service_name nginx;

    # $uri, not $request_uri: the query string (a session id, an OpenID Connect state) is never logged.
    log_format main escape=json '{"time":"$time_iso8601","remote_addr":"$remote_addr","method":"$request_method","path":"$uri","status":$status,"bytes":$body_bytes_sent,"request_time":$request_time,"upstream_time":"$upstream_response_time","trace_id":"$otel_trace_id"}';
    access_log /dev/stdout main;

    map $http_upgrade $connection_upgrade {
        default upgrade;
        ''      close;
    }

    # Docker's DNS. resolve follows the gateway's address when its container is recreated; max_fails=0 because a group of one
    # has nowhere else to send a request. valid=5s matches Retry-After: 5, so a client that waits once finds a restarted gateway.
    resolver 127.0.0.11 valid=5s ipv6=off;
    upstream gateway {
        zone gateway 64k;
        server gateway:8080 resolve max_fails=0;
    }

    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;

    server {
        listen 8443 ssl;
        server_name _;
        ssl_certificate /etc/nginx/certs/localhost.crt;
        ssl_certificate_key /etc/nginx/certs/localhost.key;
        ssl_protocols TLSv1.2 TLSv1.3;
        client_max_body_size 1m;
        root /usr/share/nginx/html;

        error_page 413 = @too_large;
        error_page 502 504 = @unavailable;

        location = /healthz {
            include snippets/security-headers.conf;
            access_log off;
            default_type text/plain;
            return 200 "ok\n";
        }
        location / {
            include snippets/security-headers.conf;
            try_files $uri $uri/ /index.html;
        }
        location = /index.html {
            include snippets/security-headers.conf;
            add_header Cache-Control "no-cache" always;
        }
        location ~* \.(?:js|css)$ {
            include snippets/security-headers.conf;
            add_header Cache-Control "public, max-age=31536000, immutable" always;
            try_files $uri =404;
        }
        # ^~: a matching prefix stops the search, so the .js|.css regex above never takes /api/anything.js from the gateway.
        location ^~ /api/ { include snippets/gateway.conf; }
        location ^~ /auth/ { include snippets/gateway.conf; }
        location = /signin-oidc { include snippets/gateway.conf; }
        location = /signout-callback-oidc { include snippets/gateway.conf; }

        # Each location that answers includes the security headers itself: add_header is inherited from the level above only when a
        # location has none of its own (headers module), and these add X-Trace-Id or Retry-After.
        location @too_large {
            default_type application/problem+json;
            include snippets/security-headers.conf;
            add_header X-Trace-Id $otel_trace_id always;
            return 413 '{"type":"urn:newstore:problem:too-large","title":"The request is too large.","status":413}';
        }
        location @unavailable {
            default_type application/problem+json;
            include snippets/security-headers.conf;
            add_header Retry-After 5 always;
            add_header X-Trace-Id $otel_trace_id always;
            return 503 '{"type":"urn:newstore:problem:unavailable","title":"The service is not available. Try again in a moment.","status":503}';
        }
    }
}
```

`web/nginx/snippets/security-headers.conf`:

```nginx
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
```

`web/nginx/snippets/gateway.conf`:

```nginx
otel_trace on;
otel_trace_context inject;            # a new trace: whatever traceparent the browser sent is replaced
include snippets/security-headers.conf;
add_header X-Trace-Id $otel_trace_id always;
proxy_pass http://gateway;
proxy_http_version 1.1;
proxy_set_header Host $http_host;
proxy_set_header X-Forwarded-For $remote_addr;    # set, not appended: Nginx is the first proxy
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $connection_upgrade;
proxy_connect_timeout 3s;
```

`proxy_read_timeout` keeps its default of 60 s: Nginx closes a proxied connection "if the proxied server does not transmit any data within 60 seconds" ([WebSocket proxying](https://nginx.org/en/docs/http/websocket.html)), and SignalR's server sends a ping every 15 seconds by default ([SignalR configuration](https://learn.microsoft.com/aspnet/core/signalr/configuration?view=aspnetcore-10.0)).

`web/nginx/05-certificate.sh` (executable, copied to `/docker-entrypoint.d/`):

```sh
#!/bin/sh
# Makes a self-signed certificate for localhost on the first start, and again when it has under 30 days left.
set -eu
dir=/etc/nginx/certs
crt="$dir/localhost.crt"
key="$dir/localhost.key"
if [ -s "$crt" ] && [ -s "$key" ] && openssl x509 -in "$crt" -noout -checkend 2592000 >/dev/null; then
    exit 0
fi
mkdir -p "$dir"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc -days 365 \
    -subj "/CN=localhost" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -addext "basicConstraints=critical,CA:FALSE" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=serverAuth" \
    -keyout "$key" -out "$crt"
echo "$0: made a self-signed certificate for localhost"
```

**The collector (Task 2; Task 7 adds the marked lines), `deploy/compose/otel-collector/config.yaml`:**

```yaml
receivers:
  otlp:
    protocols:
      grpc: { endpoint: 0.0.0.0:4317 }
      http: { endpoint: 0.0.0.0:4318 }
  kafka_metrics:                       # Task 7
    brokers: ["kafka:9092"]
    scrapers: [consumers, topics]
    collection_interval: 15s
processors:
  memory_limiter: { check_interval: 1s, limit_mib: 200, spike_limit_mib: 50 }
  batch: {}
  transform/kafka_units:               # Task 7: the receiver's unit 1 becomes the suffix _ratio in Prometheus
    metric_statements:
      - context: metric
        statements:
          - set(metric.unit, "{message}") where IsMatch(metric.name, "^kafka\\.(consumer_group|partition)\\..*(lag|offset)")
exporters:
  otlp_grpc/tempo: { endpoint: tempo:4317, tls: { insecure: true } }
  otlp_http/loki: { endpoint: http://loki:3100/otlp }
  otlp_http/prometheus: { endpoint: http://prometheus:9090/api/v1/otlp }
service:
  pipelines:
    traces:  { receivers: [otlp], processors: [memory_limiter, batch], exporters: [otlp_grpc/tempo] }
    metrics: { receivers: [otlp], processors: [memory_limiter, batch], exporters: [otlp_http/prometheus] }
    # Task 7: receivers [otlp, kafka_metrics], processors [memory_limiter, transform/kafka_units, batch]
    logs:    { receivers: [otlp], processors: [memory_limiter, batch], exporters: [otlp_http/loki] }
```

**Grafana's data sources (Task 2)** have the ids `prometheus`, `loki` and `tempo`. Dashboards (Task 7) have the ids `newstore-checkout` and `newstore-kafka`. Grafana answers without a sign-in, so CI and Task 8's test reach a store through `http://localhost:3000/api/datasources/proxy/uid/<id>/…`.

**`X-Trace-Id`** is the trace id as 32 lower-case hex characters, on every response Nginx proxied or refused on a proxied path.

## Running tasks at once

| Wave | Tasks, at the same time | Owns the Compose stack on the Mac | Issues |
|---|---|---|---|
| A | 1 The gateway behind a proxy ‖ 2 The telemetry stores and Grafana ‖ 3 One purchase, one trace | Task 2 | created after this plan merges |
| B | 4 Nginx, the front door ‖ 5 Rate limiting ‖ 6 Metrics for the checkout and messaging | Task 4 | |
| C | 7 Consumer lag and the dashboards | Task 7 | |
| D | 8 Phase 4 done | Task 8 | |

- A wave starts when every task of the previous wave has merged. Each task starts from that `main`, in its own worktree, on branch `phase-4/<slug>`. The slugs are `gateway-behind-proxy`, `telemetry-stores`, `purchase-trace`, `nginx-front-door`, `rate-limiting`, `metrics`, `dashboards` and `done-4`.
- **The Compose stack. At most one task starts it at a time,** the one named above: the Mac hit memory pressure in Phase 3's wave C. The others verify through Testcontainers and `docker compose config`, CI's `compose-smoke` and `e2e` verify their Compose changes, and a task whose project references change runs `docker compose build <service>`, which builds without starting the stack. The owning task uses `docker compose up -d --wait` and, for a realm change, `docker compose down` first; never `down -v`.
- **Merge order inside a wave:** any.
- **Shared files.** Tasks add lines to these and change nothing else in them:
  - `compose.yaml` (wave A: Task 1 adds one line to `gateway`, Task 2 adds four services and edits `otel-collector`), `.github/workflows/ci.yml`, `AGENTS.md`, the README's Repository layout;
  - `src/Gateway/Program.cs` and `src/Gateway/Auth/GatewayOptions.cs` (wave B: Task 4 removes the two static-file lines, Task 5 adds the rate limiter);
  - `src/Services/Payments/Payments/WebhookEndpoint.cs` (Task 3 in wave A, Task 6 in wave B: different waves, no conflict);
  - `compose.load.yaml` (Task 5 only).
- **Migrations.** Task 3's `TraceParent` migration in Payments is the only one.
- **After each merge,** the other tasks of the wave run `git merge origin/main`, resolve the additive conflicts, build, test and push. No rebase and no force-push. The main session diffs every shared file for removed lines after such a merge.
- **Docker memory.** In wave A, Task 2 runs the stack (10 GiB of limits; its containers used 2.9 GiB when measured on 2026-12-06) plus the four stores, while Tasks 1 and 3 run Testcontainers suites (Keycloak and Redis; PostgreSQL and Kafka). In wave B, Task 4 runs the stack while Tasks 5 and 6 run Testcontainers suites. That is the load Phase 3's wave A carried.

## Review Focus

1. **The gateway is reached without Nginx, or by something that pretends to be Nginx.** A request to port 8100 that carries `X-Forwarded-Proto: https` and `X-Forwarded-For` must not be believed: the scheme stays `http` and the address stays the sender's. Tests: `Untrusted_sender_cannot_set_the_scheme_or_the_address`, `No_trusted_proxy_means_the_headers_are_ignored`, `Only_the_last_forwarded_address_is_used` (Task 1).
2. **The gateway restarts, or is down, while the app is open.** The buyer gets a 503 problem within 3 s, not a 60 s hang and not an HTML page, and the first request after the gateway is back succeeds. Checks: Task 4's step "The gateway is stopped" on the Mac's stack.
3. **One buyer shares an address with many others, or one address hides many buyers.** A signed-in buyer's limit follows the buyer, not the address; two anonymous visitors behind one address share a bucket, and an anonymous flood does not lock out a signed-in buyer at the same address. Tests: `Signed_in_user_is_limited_by_sub_whatever_the_address`, `Anonymous_flood_does_not_limit_a_signed_in_user_at_the_same_address` (Task 5).
4. **The provider calls back twice, late, or for a payment made before this phase.** A duplicate webhook starts no second callback span and publishes nothing; an attempt without a stored trace is handled as today, in the webhook's own trace; a stored value that does not parse is ignored. Tests: `Duplicate_webhook_starts_no_callback_span`, `Attempt_without_a_stored_trace_keeps_the_webhooks_own_trace`, `Unparseable_stored_trace_is_ignored` (Task 3).
5. **A store is down or slow.** The collector, Tempo, Loki or Prometheus stopping must not fail a purchase or a readiness check: telemetry is dropped and the services keep working (ADR 0003). Check: Task 2's step "A store is stopped" on the Mac's stack; the browser tests never wait for telemetry except `trace.spec.ts` (Task 8).

## File Structure

```
newstore/
├── compose.yaml                     gateway: SecureCookies false (1), then TrustedProxies and https origins (4);
│                                    + tempo, loki, prometheus, grafana and their volumes (2); + nginx, the network's subnet (4)
├── compose.load.yaml                gateway: RateLimiting off (5)
├── deploy/compose/otel-collector/config.yaml      the three exporters (2); kafka_metrics and the unit transform (7)
├── deploy/compose/tempo/tempo.yaml                (2)
├── deploy/compose/loki/loki.yaml                  (2)
├── deploy/compose/prometheus/prometheus.yml       (2)
├── deploy/compose/grafana/
│   provisioning/datasources/datasources.yaml  provisioning/dashboards/dashboards.yaml   (2)
│   dashboards/checkout.json  dashboards/kafka.json  check-dashboards.sh  metrics-may-be-absent.txt   (7)
├── deploy/compose/keycloak/newstore-realm.json    the gateway client's https redirect URIs (4)
├── web/Dockerfile  web/.dockerignore  web/nginx/nginx.conf  web/nginx/snippets/*.conf  web/nginx/05-certificate.sh   (4)
├── web/proxy.conf.json, web/package.json          the dev server over HTTPS, to the front door (4)
├── src/Gateway/
│   Auth/GatewayOptions.cs  Auth/GatewayAuthExtensions.cs  Proxy/ForwardedHeadersExtensions.cs  appsettings.Development.json  (1)
│   Program.cs (1, 4, 5)  Dockerfile, wwwroot/ removed (4)
│   RateLimiting/RateLimitingExtensions.cs  Auth/Problems.cs  Proxy/ProxyExtensions.cs  (5)
├── src/Services/Payments/           Payments/PaymentAttempt.cs, PaymentService.cs, WebhookEndpoint.cs, PaymentsTelemetry.cs,
│                                    migration TraceParent (3); PaymentsMetrics.cs (6)
├── src/Services/Orders/             the order.id tag (3); OrdersMetrics.cs (6)
├── src/Shared/Messaging/            Telemetry/MessagingTelemetry.cs, Outbox/OutboxRelay.cs, Kafka/KafkaConsumerService.cs (6)
├── tests/Gateway.Tests/             ForwardedHeadersTests.cs, PlainHttpTests.cs, RemoteAddressFilter.cs, Browser.cs, GatewayKeycloak.cs (1); RateLimitingTests.cs (5)
├── tests/Payments.Tests/CallbackTraceTests.cs (3), MetricsTests.cs (6)
├── tests/Orders.Tests/TraceTagTests.cs (3), MetricsTests.cs (6)
├── tests/Messaging.Tests/MetricsTests.cs (6)
├── tests/Shared/NewStore.TestSupport/MetricRecorder.cs (6)
├── tests/e2e/                       playwright.config.ts, checkout.spec.ts (4); helpers.ts, trace.spec.ts (8)
└── docs/adr/0024, 0025, 0026, 0027; a dated note in 0003 and 0015
```

```mermaid
sequenceDiagram
    participant B as Browser
    participant N as Nginx
    participant G as Gateway
    participant O as Orders
    participant I as Inventory
    participant P as Payments
    participant F as FakePay
    participant K as Kafka
    participant M as Media
    participant D as Delivery
    B->>N: POST /api/orders/{id}/pay (HTTPS)
    Note over N: a new trace T, returned as X-Trace-Id
    N->>G: the same call, HTTP, traceparent T
    G->>O: with the user's access token
    O->>I: hold the reservation
    O->>P: create the payment
    Note over P: the attempt row keeps T
    P->>F: create the session
    B->>F: the buyer pays on FakePay's page
    F->>P: the webhook (its own trace W)
    Note over P: span "payment callback": parent T, link to W
    P--)K: PaymentSucceeded (outbox, T)
    K--)O: the saga
    O->>I: confirm: the copy number
    I--)K: CopyAssigned (outbox, T)
    K--)M: the copy's owner
    O--)K: ShipmentRequested (outbox, T)
    K--)D: the shipment
```

Every arrow after the Pay click belongs to trace T. The one gap a trace cannot cross by itself is the buyer paying on the provider's page; Payments closes it with the trace it stored.

---

### Task 1: The gateway behind a proxy

Branch `phase-4/gateway-behind-proxy`. No Compose stack. Read: topic 01 (reverse proxy and API gateway), and Stage 1's OAuth and OIDC topic for the cookies.

**Files:**
- Create: `src/Gateway/Proxy/ForwardedHeadersExtensions.cs`; `tests/Gateway.Tests/ForwardedHeadersTests.cs`, `PlainHttpTests.cs`, `RemoteAddressFilter.cs`
- Modify: `src/Gateway/Auth/GatewayOptions.cs`, `Auth/GatewayAuthExtensions.cs`, `Auth/OidcOptions.cs` (the comment), `Program.cs`, `appsettings.Development.json`; `compose.yaml` (`gateway`: `Gateway__SecureCookies: "false"`, with the comment "until Nginx ends TLS in front of the gateway (Phase 4, Task 4)"); `tests/Gateway.Tests/GatewayKeycloak.cs`, `GatewayApp.cs`, `Browser.cs`, `SignInTests.cs`; `docs/adr/0015-the-gateway-is-the-bff.md`

**Interfaces:**
- **Produces:** `GatewayOptions.SecureCookies` and `TrustedProxies` (Contracts); `IHostApplicationBuilder AddGatewayForwardedHeaders(this IHostApplicationBuilder)` and `IApplicationBuilder UseGatewayForwardedHeaders(this IApplicationBuilder)`; the constants `GatewayAuthExtensions.SecureSessionCookieName = "__Host-newstore-session"` and `PlainSessionCookieName = "newstore-session"`, replacing `SessionCookieName`.
- **Forwarded headers:** when `TrustedProxies` has entries, `ForwardedHeadersOptions` gets `ForwardedHeaders = XForwardedFor | XForwardedProto`, both known lists cleared, then each entry added to `KnownProxies`, an IPv4 entry also as `MapToIPv6()`; `ForwardLimit` stays 1. When it is empty, `UseGatewayForwardedHeaders` adds nothing. Validation at startup: every entry parses as an IP address ("Gateway:TrustedProxies must be IP addresses, such as 172.31.250.10.").
- **Cookies, `SecureCookies` true:** the session cookie is named `__Host-newstore-session`, `SecurePolicy = Always`, `Path = "/"`, no `Domain`; `HttpOnly` and `SameSite=Strict` as today. The OpenID Connect handler's `CorrelationCookie`, `NonceCookie` and `ResponseMode` are not set, so the handler's defaults apply (`SameSite=None`, `Secure`, `form_post`; ADR 0015 links the three).
- **Cookies, `SecureCookies` false:** exactly today's code path.
- **The tests' origin:** `GatewayKeycloak.GatewayOrigin` becomes `https://localhost`, and a second constant, `PlainGatewayOrigin = "http://localhost"`, is registered in the realm the same way. The test server takes the scheme from the client's base address, so no TLS is involved.
- **`RemoteAddressFilter`** (tests): an `IStartupFilter` that runs first and sets `Connection.RemoteIpAddress` from the header `X-Test-Remote-Addr` when a request has one. Task 5's tests use it too.
- **`Browser`:** after Keycloak's login it may receive a 200 HTML page with a form whose `action` is the gateway's `/signin-oidc`; it posts the form's hidden fields there (`application/x-www-form-urlencoded`) and carries on. It records every URL it requested in `RequestedUrls`.

- [x] **Step 1: Failing tests for forwarded headers**

`ForwardedHeadersTests`, on `GatewayHarness` with `Gateway:TrustedProxies:0 = 10.0.0.5` and `RemoteAddressFilter`, a startup filter (added through `GatewayApp.TestServices`) that sets `Connection.RemoteIpAddress` from the test header `X-Test-Remote-Addr`. Each test calls the anonymous route `GET /api/videos` and reads the request the stub received.
- `Trusted_proxy_sets_the_scheme_and_the_client_address`: remote `10.0.0.5`, `X-Forwarded-Proto: https`, `X-Forwarded-For: 203.0.113.7`. The stub's request has `X-Forwarded-Proto: https` and `X-Forwarded-For: 203.0.113.7`.
- `Untrusted_sender_cannot_set_the_scheme_or_the_address` (Review Focus 1): remote `10.0.0.9`, the same two headers, over the plain origin. The stub sees `http` and `10.0.0.9`.
- `Only_the_last_forwarded_address_is_used` (Review Focus 1): `X-Forwarded-For: 198.51.100.1, 203.0.113.7` from `10.0.0.5`. The stub sees `203.0.113.7`.
- `Trusted_proxy_in_ipv6_mapped_form_is_trusted`: remote `::ffff:10.0.0.5`.
- `No_trusted_proxy_means_the_headers_are_ignored` (Review Focus 1): no `TrustedProxies`; remote `10.0.0.5`; the stub sees `http` and `10.0.0.5`.
- `Trusted_proxy_that_is_not_an_address_fails_startup`: `TrustedProxies:0 = nginx` throws `OptionsValidationException` when the host starts.

Run `dotnet test --project tests/Gateway.Tests --filter-class "*ForwardedHeadersTests"`. Expected: they fail to compile, then fail.

- [x] **Step 2: Implement forwarded headers, run**

Expected: the six pass. Commit: `feat(gateway): trust one proxy for the scheme and the client address`.

- [x] **Step 3: Failing tests for the cookies**

In `SignInTests` (the harness now runs the secure mode on `https://localhost`):
- `Sign_in_sets_only_an_httponly_session_cookie` changes its expectations: the one cookie is `__Host-newstore-session`; its `Set-Cookie` has `secure`, `httponly`, `samesite=strict`, `path=/` and no `domain=`; the correlation and nonce cookies have `samesite=none` and `secure`.
- `Sign_in_returns_the_code_by_form_post`: after `SignInAsync`, no URL in `Browser.RequestedUrls` contains `code=`, and the gateway received one `POST /signin-oidc`.
- Every other test of the class passes unchanged in the secure mode.

`PlainHttpTests`, with `Gateway:SecureCookies = false` on `http://localhost`:
- `Plain_mode_keeps_the_phase_1b_cookies`: the assertions `Sign_in_sets_only_an_httponly_session_cookie` has today (`newstore-session`, no `secure` anywhere, `samesite=lax` handler cookies).
- `Plain_mode_signs_in_and_calls_an_api`.

Expected: they fail.

- [x] **Step 4: Implement, run everything**

Expected: `dotnet test --project tests/Gateway.Tests` passes. `docker compose config --quiet` passes with the new line. Commit: `feat(gateway): a __Host- session cookie and form_post when the front door is HTTPS`.

- [x] **Step 5: ADR 0015, pull request**

1. **ADR 0015:** a dated section, "2026-12, Phase 4": the setting, the two modes, what closed (the MUST for `Secure`, the `__Host-` prefix, the open question on `form_post`), and that the cross-site check of `Strict` is Task 4's browser run. Its "until Phase 4" sentences stay as history.
2. **Walkthrough diagram:** a sequence diagram of one request through Nginx to the gateway with the two headers, with the untrusted case beside it; and a before and after of the sign-in's return (a `GET` with `?code=` against a `POST` with the code in the body). Interview questions:
   - "Your app is behind a reverse proxy that ends TLS. What breaks, and how do you fix it safely?"
   - "Why is trusting `X-Forwarded-For` from anyone a vulnerability?"
   - "What does the `__Host-` prefix add to a `Secure` cookie?"

---

### Task 2: The telemetry stores and Grafana

Branch `phase-4/telemetry-stores`. Owns the Compose stack in wave A. Read: topic 05 (metrics, logs and Grafana), and ADR 0003.

**Files:**
- Create: `deploy/compose/tempo/tempo.yaml`, `deploy/compose/loki/loki.yaml`, `deploy/compose/prometheus/prometheus.yml`, `deploy/compose/grafana/provisioning/datasources/datasources.yaml`, `deploy/compose/grafana/provisioning/dashboards/dashboards.yaml`, `deploy/compose/grafana/dashboards/.gitkeep`; `docs/adr/0027-the-telemetry-stores.md`
- Modify: `compose.yaml`, `deploy/compose/otel-collector/config.yaml`, `.github/workflows/ci.yml` (`compose-smoke`), `docs/adr/0003-all-telemetry-goes-through-the-collector.md` (a dated note), `AGENTS.md` (ports, Commands), the README's layout line for `deploy/`

**Interfaces:**
- **Produces:** the four services of Global Constraints, the collector's configuration of Contracts without the Task 7 lines, and the three data source ids.
- **`tempo`:** `command: ["-target=all", "-config.file=/etc/tempo.yaml"]`. The file: `server.http_listen_port: 3200`, `server.log_level: warn`, an OTLP gRPC receiver on `0.0.0.0:4317` under `distributor.receivers`, `storage.trace.backend: local` with `wal.path: /var/tempo/wal` and `local.path: /var/tempo/blocks`, `usage_report.reporting_enabled: false`. This shape follows Tempo 3.1.1's own example ([single-binary](https://github.com/grafana/tempo/tree/v3.1.1/example/docker-compose/single-binary)); Tempo 2's `compactor` key no longer exists.
- **`loki`:** `command: ["-config.file=/etc/loki/config.yaml"]`. The file follows Loki's local configuration ([loki-local-config.yaml](https://github.com/grafana/loki/blob/v3.7.11/cmd/loki/loki-local-config.yaml)) with `path_prefix: /loki`, the `tsdb` store with schema `v13` on the filesystem, `limits_config.allow_structured_metadata: true` and `retention_period: 168h`, the compactor with `retention_enabled: true` and `delete_request_store: filesystem`, `analytics.reporting_enabled: false`, `log_level: warn`.
- **`prometheus`:** `command`: `--config.file=/etc/prometheus/prometheus.yml`, `--web.enable-otlp-receiver`, `--storage.tsdb.path=/prometheus`, `--storage.tsdb.retention.time=7d`. The file: `storage.tsdb.out_of_order_time_window: 30m` and nothing to scrape.
- **`grafana`:** environment `GF_AUTH_ANONYMOUS_ENABLED: "true"`, `GF_AUTH_ANONYMOUS_ORG_ROLE: Admin`, `GF_AUTH_DISABLE_LOGIN_FORM: "true"`, `GF_ANALYTICS_REPORTING_ENABLED: "false"`, `GF_ANALYTICS_CHECK_FOR_UPDATES: "false"`, `GF_PLUGINS_PREINSTALL_DISABLED: "true"`. Mounts: `provisioning/` at `/etc/grafana/provisioning`, `dashboards/` at `/etc/grafana/dashboards`, both read-only.
- **Data sources:** `prometheus` (default), `loki` and `tempo`, each `access: proxy` with its container URL. Tempo's `jsonData.tracesToLogsV2` names `loki` with `filterByTraceID: true` and a five-minute shift each way; Loki has one derived field of the type that matches a label, on `trace_id`, opening `tempo` ([Tempo data source](https://grafana.com/docs/grafana/latest/datasources/tempo/configure-tempo-data-source/provision/), [Loki data source](https://grafana.com/docs/grafana/latest/datasources/loki/configure/)).
- **The dashboards provider:** one provider, `newstore`, of type `file`, `options.path: /etc/grafana/dashboards`, `disableDeletion: true`, `allowUiUpdates: false`.
- **`otel-collector`** keeps its image and limit and gains `depends_on` the three stores (`service_started`).

- [x] **Step 1: The files, checked without the stack**

Write the files. Run `docker compose config --quiet`. Expected: it passes. Run the collector's own check: `docker run --rm -v "$PWD/deploy/compose/otel-collector/config.yaml:/etc/otelcol-contrib/config.yaml:ro" otel/opentelemetry-collector-contrib:0.166.0 validate --config=/etc/otelcol-contrib/config.yaml`. Expected: exit 0.

- [x] **Step 2: The stack**

`docker compose up -d --wait`. Expected:
- `curl -s http://localhost:3200/ready`, `http://localhost:3100/ready` and `http://localhost:9090/-/ready` answer 200, and `curl -s http://localhost:3000/api/health` has `"database":"ok"`;
- `curl -s http://localhost:3000/api/datasources/uid/<id>/health` says `OK` for all three ids;
- after `curl -s 'http://localhost:8100/api/videos?q=sourdough'`, within 90 s (a .NET service exports metrics every 60 s by default): Tempo has a trace of `gateway` (`curl -G -s http://localhost:3200/api/search --data-urlencode 'q={ resource.service.name = "gateway" }'` returns one), Loki has a line with `{service_name="catalog"}`, and Prometheus has `http_server_request_duration_seconds_count{job="catalog"}`. Write down the real metric name if it differs.
- Open a trace in Grafana's API through the proxy: `curl -s http://localhost:3000/api/datasources/proxy/uid/tempo/api/traces/<id>` returns it.

Commit: `feat(stack): Tempo, Loki, Prometheus and Grafana behind the collector`.

- [x] **Step 3: A store is stopped (Review Focus 5)**

`docker compose stop tempo loki prometheus`, then call `http://localhost:8101/health/ready` and `http://localhost:8100/api/videos?q=sourdough`. Expected: both answer 200. `docker compose start tempo loki prometheus`. Put the result in the walkthrough.

- [x] **Step 4: Measure, CI, ADR, pull request**

1. `docker stats --no-stream` for the five new and changed services after the load of step 2. Each must be under 70% of its limit; otherwise stop and report. The numbers go in ADR 0027.
2. **CI `compose-smoke`:** after "Run the last-copy load test", three steps with a 90 s retry each, through Grafana: a trace of `orders` exists, Loki has a line of `orders`, Prometheus has the request histogram of `orders`; and one step that all three data sources are healthy.
3. **ADR 0027:** Context (ADR 0003 left the stores open). Decision: four containers, OTLP to each, the versions, Grafana from files. Alternatives, each with the page it rests on: `grafana/otel-lgtm` ("bundles the OpenTelemetry Collector, Prometheus (metrics), Tempo (traces), Loki (logs), Pyroscope (profiles), and Grafana into a single container", "intended for development, demo, and testing environments", [README](https://github.com/grafana/docker-otel-lgtm/blob/v0.42.0/README.md)); the collector's Prometheus exporter with scraping; Grafana 12.4; Mimir. Consequences: 1,536 MiB more of limits before Nginx, the measured numbers, `GF_PLUGINS_PREINSTALL_DISABLED` and what it removes, anonymous Admin as a local-only credential, what `down -v` now also deletes.
4. **ADR 0003:** a dated note: the `debug` exporters are gone; the image stays `contrib` for the Kafka receiver of Task 7.
5. **AGENTS.md:** the ports table gains 3000, 3100, 3200 and 9090; Commands gains "Grafana: http://localhost:3000, no sign-in" and "after you change a mounted configuration file, restart that service: `up -d` does not".
6. **Walkthrough diagram:** the telemetry path as a flowchart, before (collector to `debug`) and after. Interview questions:
   - "Why do services send to a collector and not straight to Tempo, Loki and Prometheus?"
   - "Push or pull for metrics: what does each cost?"
   - "How does Grafana get from a span to its logs?"

---

### Task 3: One purchase, one trace

Branch `phase-4/purchase-trace`. No Compose stack. Advances the done-when. Read: topic 04 (OpenTelemetry across async boundaries), and Stage 1's outbox topic.

**Files:**
- Create: `src/Services/Payments/PaymentsTelemetry.cs`; a migration, `TraceParent`; `tests/Payments.Tests/CallbackTraceTests.cs`, `tests/Orders.Tests/TraceTagTests.cs`; `docs/adr/0026-a-purchases-trace-crosses-the-callback.md`
- Modify: `src/Services/Payments/Payments/PaymentAttempt.cs`, `PaymentsDbContext.cs`, `Payments/PaymentService.cs`, `Payments/WebhookEndpoint.cs`; `src/Services/Orders/Orders/OrderEndpoints.cs`, `Saga/PaymentEventHandlers.cs`

**Interfaces:**
- **`PaymentAttempt`** gains `string? TraceParent { get; init; }`, column `trace_parent`, nullable, at most 55 characters (a W3C `traceparent` is 55). The migration adds that one column.
- **`PaymentService.CreateAsync`** sets it when it creates an attempt: `Activity.Current.Id` when the current activity's format is W3C, else null, as `Outbox.Enqueue` does. An attempt that already exists keeps its value.
- **`PaymentsTelemetry`**: `public static readonly ActivitySource Source = new("NewStore.Payments")` and

  ```csharp
  /// The span that continues the Pay click's trace when the provider calls back. Null when the attempt has no stored trace,
  /// when it does not parse, or when nothing listens.
  public static Activity? StartCallback(PaymentAttempt attempt, Activity? webhookRequest);
  ```

  It starts `payment callback` with `ActivityKind.Internal`, the parsed `TraceParent` as the parent context, a link to `webhookRequest.Context` when there is one, and the tags `order.id` and `payment.id`.
- **`WebhookEndpoint.HandleAsync`** starts it right after the attempt is found, and disposes it after the commit, so the guarded move, the outbox row and the commit are inside it. A duplicate webhook and an unknown session return before it starts.
- **`order.id`:** `Activity.Current?.SetTag("order.id", order.Id.ToString())` in `BuyAsync` once the order has an id, in `PayAsync`, and in each of the three saga handlers.

- [x] **Step 1: Failing tests in Payments**

`CallbackTraceTests`, on `PaymentsFixture`, with `TestWebhooks` for the signed deliveries. `T` and `W` are two fixed trace ids.
- `Payment_attempt_remembers_the_trace_of_the_request_that_created_it`: `POST /payments` with `traceparent: 00-T-<span>-01`. The row's `trace_parent` starts with `00-T-`, and its span id is not the one sent (it is the request's own span).
- `Second_create_for_the_same_order_keeps_the_first_trace`.
- `Callback_span_continues_the_pay_trace_and_links_to_the_webhook`: create with `T`, deliver the completed webhook with `traceparent` of `W`. `WaitForSpanAsync(s => s.OperationName == "payment callback")` has `TraceId == T`, its `ParentSpanId` is the stored span id, it has one link whose trace id is `W`, and the tag `order.id`.
- `PaymentSucceeded_in_the_outbox_carries_the_pay_trace`: the outbox row's `trace_parent` starts with `00-T-`.
- `Duplicate_webhook_starts_no_callback_span` (Review Focus 4): the second delivery of one event id adds no `payment callback` span and no outbox row.
- `Attempt_without_a_stored_trace_keeps_the_webhooks_own_trace` (Review Focus 4): an attempt inserted with a null `trace_parent`; the webhook succeeds, there is no `payment callback` span, and the outbox row's `trace_parent` starts with `00-W-`.
- `Unparseable_stored_trace_is_ignored` (Review Focus 4): `trace_parent = 'not-a-trace'`; as the previous test.
- `Expired_session_callback_also_continues_the_pay_trace`: `PaymentFailed`'s outbox row starts with `00-T-`.

Run `dotnet test --project tests/Payments.Tests --filter-class "*CallbackTraceTests"`. Expected: they fail to compile, then fail.

- [x] **Step 2: Implement, generate the migration, run**

`ASPNETCORE_ENVIRONMENT=Development dotnet ef migrations add TraceParent --project src/Services/Payments`. Check that it adds one nullable column and nothing else. Expected: Payments.Tests pass. Commit: `feat(payments): the provider's callback continues the Pay click's trace`.

- [x] **Step 3: Failing tests in Orders, then code**

`TraceTagTests`, on `OrdersFixture`:
- `Buy_and_pay_spans_carry_the_order_id`: after a buy and a pay, the request spans of `POST /orders` and `POST /orders/{id}/pay` have the tag `order.id` with the order's id.
- `Saga_handler_span_carries_the_order_id`: after `PaymentSucceeded` is published (`KafkaServer.PublishAsync`, as `SagaTests` does), the `process payments.payments` span has it.
- `Saga_handler_continues_the_events_trace`: the event is published with `traceparent` of `T`; the `process` span, and the outbox row of `ShipmentRequested` for a DVD order, are in `T`. This pins the path Task 8 relies on.

Expected: they pass after the change. Commit: `feat(orders): the order id on the spans of a purchase`.

- [x] **Step 4: ADR 0026, pull request**

1. **ADR 0026, a purchase's trace crosses the callback.** Context: three traces per purchase today; the buyer pays on the provider's page, which carries no trace of ours. Decision: store the `traceparent` with the attempt, continue it at the callback as the parent, link to the webhook's request; what "one purchase" and "every service" mean (Global Constraints). Alternatives: the provider echoes our `traceparent` (FakePay could, Stripe will not); a link only (two traces; the done-when asks for one); joining the Buy click too (two requests of one person are two traces; the `order.id` tag finds the pair); tracing Inventory's snapshot sweep into the purchase. Consequences: a trace can stay open for as long as the payment session (30 minutes); a personal trace id sits in Payments' database, with no more meaning than the outbox's; the callback span has a parent that ended long ago, which a trace view shows as a gap.
2. **Walkthrough, deep (it extends the outbox's trick).** Diagram: the sequence diagram of this plan's File Structure, with the three old traces marked on it and the one new trace beside it. Suggest one change for the owner: remove the link in `StartCallback`, run `Callback_span_continues_the_pay_trace_and_links_to_the_webhook`, and read which assertion fails. Interview questions:
   - "How does a trace survive a queue, an outbox and a third party's webhook?"
   - "Parent or link: when do you use each?"
   - "The provider does not send your trace back. What do you store, and where?"

---

### Task 4: Nginx, the front door

Branch `phase-4/nginx-front-door`. Owns the Compose stack in wave B. Read: topic 01 (reverse proxy and API gateway), and `~/Dev/stdy/roadmap/proxy-in-production.html`.

**Files:**
- Create: `web/Dockerfile`, `web/.dockerignore`, `web/nginx/nginx.conf`, `web/nginx/snippets/security-headers.conf`, `web/nginx/snippets/gateway.conf`, `web/nginx/05-certificate.sh` (Contracts); `docs/adr/0024-nginx-is-the-front-door.md`
- Modify: `compose.yaml`, `deploy/compose/keycloak/newstore-realm.json`, `src/Gateway/Dockerfile`, `src/Gateway/Program.cs`, `web/proxy.conf.json`, `web/package.json`, `tests/e2e/playwright.config.ts`, `tests/e2e/checkout.spec.ts`, `tests/Gateway.Tests/ProxyTests.cs`, `tests/Gateway.Tests/GatewayApp.cs`, `.github/workflows/ci.yml` (`compose-smoke`, `e2e`), `.github/dependabot.yml` (the `docker` entry's directories gain `/web`), `docs/adr/0015-the-gateway-is-the-bff.md`, `AGENTS.md`, the README (layout)
- Delete: `src/Gateway/wwwroot/index.html`

**Interfaces:**
- **Consumes:** Task 1's two settings.
- **`web/Dockerfile`** (build context `./web`): a `node:26.12.1-alpine` stage that runs `npm ci` and `npm run build` as the gateway's Dockerfile does today, then `nginx:1.30.8-alpine-otel` with `apk add --no-cache openssl`, the script copied to `/docker-entrypoint.d/05-certificate.sh` and made executable, `/etc/nginx/conf.d/default.conf` removed, `nginx.conf` and `snippets/` copied to `/etc/nginx/`, and `dist/web/browser` copied to `/usr/share/nginx/html`. `web/.dockerignore`: `node_modules`, `dist`, `.angular`.
- **`compose.yaml`:**
  - the top-level `networks.default.ipam.config` gets `subnet: 172.31.250.0/24` and `ip_range: 172.31.250.128/25` (ruling P18);
  - `nginx`: `build: { context: ./web }`, `image: newstore/web:local`, `pull_policy: build`, `ports: ["127.0.0.1:8443:8443"]`, `volumes: [nginx-certs:/etc/nginx/certs]`, `networks: { default: { ipv4_address: 172.31.250.10 } }`, `depends_on` `gateway` healthy and `otel-collector` started, the health check `["CMD", "curl", "--fail", "--silent", "--insecure", "https://127.0.0.1:8443/healthz"]` every 5 s, limit 64m;
  - `gateway`: the `Gateway__SecureCookies` line goes; `Gateway__TrustedProxies__0: 172.31.250.10`; `Gateway__PublicOrigins__0: https://localhost:8443`, `__1: https://localhost:4200`;
  - `orders`: `Orders__WebBaseUrl: https://localhost:8443`;
  - `media-migrate`: `Media__Storage__CorsOrigins__0: https://localhost:8443`, `__1: https://localhost:4200`, and no third entry.
- **The realm's `gateway` client:** `redirectUris` are `https://localhost:8443/signin-oidc`, `https://localhost:4200/signin-oidc` and `http://localhost:5100/signin-oidc`; `post.logout.redirect.uris` are the same three origins with `/`.
- **The gateway** no longer serves files: `UseStaticFiles` and `MapFallbackToFile` go, and the Dockerfile's `web` stage and its `COPY --from=web` go. A path outside `/api`, `/auth`, `/health` and the OpenID Connect callbacks is a 404 problem.
- **The dev server:** `web/package.json`'s `start` becomes `ng serve --ssl`; every entry of `web/proxy.conf.json` targets `https://localhost:8443` with `"secure": false` and keeps `"changeOrigin": false` (the gateway must see `localhost:4200` as the host, to build the redirect URI).
- **Playwright:** `baseURL: 'https://localhost:8443'` and `ignoreHTTPSErrors: true` ("Whether to ignore HTTPS errors when sending network requests", [TestOptions](https://playwright.dev/docs/api/class-testoptions)).
- **CI gets the certificate** with `docker compose cp nginx:/etc/nginx/certs/localhost.crt ./localhost.crt` and passes `--cacert localhost.crt` to every `curl` of the front door.

- [x] **Step 1: The gateway stops serving the app**

In `ProxyTests`, `Unknown_non_api_path_serves_the_app` becomes `Unknown_non_api_path_is_a_404_problem` (`GET /videos/123` answers 404 `application/problem+json`). Run it: it fails. Remove the two lines, the placeholder page and the Dockerfile stage. Expected: Gateway.Tests pass; `docker compose build gateway` succeeds. Commit: `refactor(gateway): the gateway no longer serves the app`.

- [x] **Step 2: The image**

Write the six files. `docker compose build nginx`. Check the configuration without the stack: `docker run --rm --add-host gateway:127.0.0.1 --add-host otel-collector:127.0.0.1 --tmpfs /etc/nginx/certs newstore/web:local nginx -t`. Expected: "syntax is ok" and "test is successful", after the script's line "made a self-signed certificate for localhost". Commit: `feat(web): an Nginx image with the app, a certificate of its own and the OpenTelemetry module`.

- [x] **Step 3: Compose, the realm, the dev server, the browser tests' settings**

Make the Compose, realm, `proxy.conf.json`, `package.json`, Playwright and `checkout.spec.ts` changes. In `checkout.spec.ts` the cookie is `__Host-newstore-session` with `sameSite: 'Strict'`, `httpOnly: true`, `secure: true`. `docker compose config --quiet` passes; `cd tests/e2e && npm ci --ignore-scripts && npx tsc --noEmit` passes.

- [x] **Step 4: The stack**

`docker compose down`, then `docker compose up -d --wait` (the `down` is for the realm; no `-v`: there is no new database role). Then, with `docker compose cp nginx:/etc/nginx/certs/localhost.crt ./localhost.crt` and `C='--cacert localhost.crt'`:
- `curl -s $C https://localhost:8443/healthz` is `ok`.
- `curl -s $C https://localhost:8443/` and `https://localhost:8443/orders/x` both return the app's `index.html` (`<app-root`), with `Cache-Control: no-cache` and the three security headers; a `.js` file named in it has `Cache-Control: public, max-age=31536000, immutable`.
- `curl -s -D - $C 'https://localhost:8443/api/videos?q=sourdough'` has `"total":1` and an `X-Trace-Id` of 32 hex characters; sent with `traceparent: 00-11111111111111111111111111111111-2222222222222222-01`, the id in `X-Trace-Id` is a different one.
- The gateway believed the proxy: `curl -s -o /dev/null -D - $C https://localhost:8443/auth/login` is a 302 to Keycloak, not a 500 (a 500 with "Invalid parameter: redirect_uri" in `docker compose logs gateway` means the scheme or the host is wrong).
- The anonymous upgrade through Nginx is a 401: CI's existing upgrade step, with `https://localhost:8443` and `$C`.
- `head -c 2000000 /dev/zero | curl -s -D - $C -X POST --data-binary @- https://localhost:8443/api/orders` is 413 with the `too-large` problem.
- `docker compose logs nginx` shows JSON lines with `trace_id` and no query string.
- **The gateway is stopped (Review Focus 2):** `docker compose stop gateway`; `curl -s -D - -w '%{time_total}\n' $C https://localhost:8443/api/videos` is the 503 `unavailable` problem with `Retry-After: 5` and `X-Trace-Id`, in about 3 s. `docker compose start gateway`; once it is healthy the next call is a 200.
- `npm start` in `web/` (after `npm ci --ignore-scripts` if needed): `curl -sk 'https://localhost:4200/api/videos?q=sourdough'` has `"total":1`, and `curl -sk -o /dev/null -D - https://localhost:4200/auth/login` is a 302. Stop it.
- `docker stats --no-stream newstore-nginx-1` is under 45 MiB.

Delete `localhost.crt`. Commit: `feat(stack): Nginx is the front door, over HTTPS`.

- [x] **Step 5: CI**

- **`compose-smoke`:** "Gateway forwards a search", "answers 401 to an anonymous upload", "forwards the warehouse" and "answers 401 to an anonymous upgrade" go through `https://localhost:8443` with the certificate; "Gateway is ready" stays on 8100. New steps: the front door is healthy; it serves the app and an app route; the search has `X-Trace-Id`; the 413 problem.
- **`e2e`:** a step that the front door is healthy, before the browser tests.
- Push, and read CI: `e2e` proves the sign-in, FakePay's return and the video upload and playback from an HTTPS page. If the flow breaks at the return from Keycloak or FakePay, follow ADR 0015's fallback (`Lax`) and record it; if the video test fails on a blocked request to `http://localhost:4566`, stop and report: the design's mixed-content reading was wrong for Chrome.

- [x] **Step 6: ADR 0024, docs, pull request**

1. **ADR 0024, Nginx is the front door.** Context: the README's Front door line and ADR 0015's "until Phase 4". Decision: the table of who does what (the design's decision 2), HTTPS with the self-made certificate, the trace's start, the three settings found by measurement (Found while writing this plan), no HSTS and why, no HTTP/2 and why, which services stay on HTTP and why. Alternatives: the gateway alone with Kestrel's TLS; mkcert; `dotnet dev-certs`; a committed key; Nginx routing to the services; `auth_request`. Each claim cites the page this plan cites. Consequences: one more container and an image to build; a browser warning the owner accepts once per certificate; `down -v` makes a new certificate; the gateway's port 8100 is for tools.
2. **ADR 0015:** in the dated Phase 4 section, the result of the cross-site `Strict` check, with the CI run.
3. **AGENTS.md:** the ports table (8443 "Nginx in Compose: the browser's front door, HTTPS"; 8100 "Gateway in Compose, for tools with a bearer token"); the front-door paragraph; Commands (`npm start` is `ng serve --ssl` on https://localhost:4200, proxying to the front door); Local stack ("the certificate is made in the `nginx` container, in the volume `nginx-certs`").
4. **README:** the layout (`web/`: "the Nginx image builds and serves it"; `Gateway/` loses "serves the app").
5. **Walkthrough diagram:** the request path of the design (browser, Nginx, gateway, services), before and after. Interview questions:
   - "Reverse proxy or API gateway: which one does TLS, static files, authentication, rate limiting, and why?"
   - "Why does the front door start a new trace and not continue the browser's?"
   - "Your proxy answers 502 for ten seconds after every deploy of the app behind it. Where do you look?"

---

### Task 5: Rate limiting

Branch `phase-4/rate-limiting`. No Compose stack. Read: topic 02 (rate limiting).

**Files:**
- Create: `src/Gateway/RateLimiting/RateLimitingExtensions.cs`; `tests/Gateway.Tests/RateLimitingTests.cs`; `docs/adr/0025-rate-limits-live-in-the-gateway.md`
- Modify: `src/Gateway/Auth/GatewayOptions.cs`, `Auth/Problems.cs`, `Proxy/ProxyExtensions.cs`, `Program.cs`; `compose.load.yaml`; `tests/load/README.md` (one sentence); `AGENTS.md`

**Interfaces:**
- **Consumes:** the client address the forwarded-headers middleware set (Task 1), and Task 1's `RemoteAddressFilter`.
- **Produces:** `RateLimitingOptions` (Contracts), validated at startup with the bounds of Global Constraints; `AddGatewayRateLimiting(this IHostApplicationBuilder)`; the constant `RateLimitPolicies.Checkout = "checkout"`; `Problems.TooManyRequests()`.
- **The client key:** `"user:" + sub` when the request is authenticated (cookie or bearer), else `"ip:" + Connection.RemoteIpAddress`, else `"ip:unknown"`. Both come from the server's side: `sub` from a validated session or token, the address from the trusted proxy. The documentation's warning is the reason: "partitioning on unbounded user-controlled input can exhaust memory".
- **The global limiter:** `PartitionedRateLimiter.Create<HttpContext, string>`: no limiter for a path under `/health`; otherwise `RateLimitPartition.GetTokenBucketLimiter(key, …)` with the `General` settings and `QueueLimit = 0`.
- **The `checkout` policy:** `RateLimitPartition.GetSlidingWindowLimiter(key, …)` with the `Checkout` settings and `QueueLimit = 0`. `ProxyExtensions.Route` gains an optional `rateLimiterPolicy` parameter that sets `RouteConfig.RateLimiterPolicy`; `orders-create` and `orders-pay` pass `RateLimitPolicies.Checkout`.
- **`Enabled = false`:** no global limiter, and the `checkout` policy stays registered and returns `RateLimitPartition.GetNoLimiter`, because the two routes name it.
- **A refusal:** `OnRejected` sets 429, sets `Retry-After` to the lease's `MetadataName.RetryAfter` rounded up to whole seconds when the lease has one, and writes `Problems.TooManyRequests()`. The request is not forwarded.

- [x] **Step 1: Failing tests**

`RateLimitingTests`, on `GatewayHarness`. Each test sets small limits and a period of one hour, so nothing comes back during the test, unless it says otherwise.
- `Request_over_the_limit_is_a_429_problem_with_retry_after`: `General:TokenLimit = 3`. The fourth `GET /api/videos` is 429, `application/problem+json`, type `urn:newstore:problem:too-many-requests`, with a `Retry-After` of at least 1; the stub received three requests.
- `Tokens_come_back`: `TokenLimit = 1`, `TokensPerPeriod = 1`, `ReplenishmentPeriod = 00:00:05`. A second call at once is 429; a poll then finds a call that passes, no sooner than 5 s after the first. (The period was `00:00:01` until #220: a slow CI runner took longer than that between the first two calls.)
- `Two_users_have_separate_limits`.
- `Signed_in_user_is_limited_by_sub_whatever_the_address` (Review Focus 3): one user's requests from two forwarded addresses share one bucket.
- `Anonymous_requests_are_limited_by_the_forwarded_address`: two addresses behind the trusted proxy have a bucket each; one address shares its bucket.
- `Anonymous_flood_does_not_limit_a_signed_in_user_at_the_same_address` (Review Focus 3).
- `Bearer_request_is_limited_by_its_sub`: the load test's path.
- `Checkout_routes_have_their_own_limit`: `Checkout:PermitLimit = 2`. The third of `POST /api/orders`, `POST /api/orders/{id}/pay`, `POST /api/orders` is 429, while `GET /api/me/copies` still passes.
- `Checkout_limit_is_per_user`.
- `Health_is_never_limited`: `TokenLimit = 1`; ten calls of `/health/ready` are 200.
- `Disabled_limiter_lets_everything_through`: `Enabled = false`, `TokenLimit = 1`, `Checkout:PermitLimit = 1`; five reads and five buys pass.
- `Limiter_runs_before_the_csrf_check`: a cookie request without `X-CSRF`, over the limit, is 429, not 403.
- `Bad_limits_fail_startup`: `TokenLimit = 0`.

Run `dotnet test --project tests/Gateway.Tests --filter-class "*RateLimitingTests"`. Expected: they fail to compile, then fail.

- [x] **Step 2: Implement, run**

Expected: Gateway.Tests pass. Commit: `feat(gateway): rate limits by user, and a stricter one for buying`.

- [x] **Step 3: The load test's overlay**

`compose.load.yaml`, `gateway`: `Gateway__RateLimiting__Enabled: "false"`, with the comment "The steady buyers make up to 36 buys in 25 s each; this test measures the last copy, not the limiter." `docker compose -f compose.yaml -f compose.load.yaml config --quiet` passes. `tests/load/README.md` says the same in one sentence. CI's `compose-smoke` runs the load test with it. Commit: `test(load): the load test runs without the gateway's rate limit`.

- [x] **Step 4: ADR 0025, pull request**

1. **ADR 0025, rate limits live in the gateway.** Context: bots at a limited sale; the README's Services line. Decision: the two limits, the key, the 429. Alternatives, each with its page: Nginx's `limit_req` by address (and the measurement: every browser on the Mac reaches Nginx from one address); a limit in each service; counters in Redis ("The rate limiting middleware keeps its counters in memory in each app instance … The effective limit is the configured limit multiplied by the number of instances"); a concurrency limiter; a fixed window for the checkout. A short table of the four algorithms from the documentation's own descriptions. Consequences: per-instance counters (Phase 5 chooses again); anonymous visitors behind one address share a bucket; the load test runs without it; the default rejection status is 503, so the code sets 429.
2. **AGENTS.md, Architecture rules:** "A new gateway route for a scarce or costly action names a rate limiter policy; the client key is the user's `sub` or the address the trusted proxy reported, never a value from a header the client controls."
3. **Walkthrough diagram:** a flowchart of one request through the limiter: the key, the global bucket, the route's window, 429 or on to CSRF. Interview questions:
   - "Token bucket, sliding window, fixed window, concurrency: which one for which job?"
   - "By which key do you limit, and what goes wrong with the client's IP address?"
   - "You scale the gateway to three instances. What happens to the limits?"

---

### Task 6: Metrics for the checkout and messaging

Branch `phase-4/metrics`. No Compose stack. Read: topic 05 (metrics, logs and Grafana).

**Files:**
- Create: `src/Services/Orders/OrdersMetrics.cs`, `src/Services/Payments/PaymentsMetrics.cs`, `tests/Shared/NewStore.TestSupport/MetricRecorder.cs`, `tests/Messaging.Tests/MetricsTests.cs`, `tests/Orders.Tests/MetricsTests.cs`, `tests/Payments.Tests/MetricsTests.cs`
- Modify: `src/Shared/Messaging/Telemetry/MessagingTelemetry.cs`, `Outbox/OutboxRelay.cs`, `Kafka/KafkaConsumerService.cs`; `src/Services/Orders/Program.cs`, `Orders/OrderEndpoints.cs`, `Saga/PaymentEventHandlers.cs`; `src/Services/Payments/Program.cs`, `Payments/WebhookEndpoint.cs`

**Interfaces:**
- **Produces:** the five instruments of Global Constraints, with exactly those names, units and tags.
- **`MetricRecorder`** (test support): `new MetricRecorder(string meterName)` listens with a `MeterListener` to every instrument of that meter and keeps each measurement as `(string Instrument, double Value, IReadOnlyDictionary<string, object?> Tags)`; `Measurements(string instrument)`; `IDisposable`.
- **`OrdersMetrics`** and **`PaymentsMetrics`** are singletons shaped like `InventoryMetrics`: meters `NewStore.Orders` and `NewStore.Payments`, with `RecordTransition(OrderStatus status)`, `RecordCompletionDelay(TimeSpan delay)` and `RecordWebhook(string result)`.
- **Where each is recorded:**
  - `orders.transitions`: after the save that made the change succeeded, never before, so a retried save counts once;
  - `orders.completion.delay`: in `PaymentSucceededHandler`'s `Confirmed` branch, `now − integrationEvent.OccurredAt`, not below zero;
  - `payments.webhooks`: one result per delivery: `refused` (too large, bad signature, stale), `duplicate`, `unknown_session`, `succeeded` or `failed` (the move happened), `no_change` (the attempt was not in `Created`);
  - `messaging.outbox.publish_delay`: where the relay sets `PublishedAt`;
  - `messaging.process.duration`: around each attempt in `KafkaConsumerService.Process`, with the outcome of that attempt: `handled`, `duplicate` (the inbox had it), `ignored` (a declared or unknown type), `retried` (a transient failure), `dead_lettered`.

- [x] **Step 1: Failing tests**

`tests/Messaging.Tests/MetricsTests`, with `Scenario` and `TestModel`:
- `Published_event_records_its_wait_in_the_outbox`: one measurement of `messaging.outbox.publish_delay` with the topic's tag and a value between 0 and 30.
- `Handled_duplicate_ignored_retried_and_dead_lettered_are_told_apart`: five messages, one per outcome; `messaging.process.duration` has each `outcome` once, with the topic's tag.
- `Histograms_advise_buckets_in_seconds`: both instruments' `Advice.HistogramBucketBoundaries` start with `0.005` and end with `60`.

`tests/Orders.Tests/MetricsTests`, on `OrdersFixture`:
- `Buy_pay_and_completion_count_three_transitions`: `Reserved`, `Paying`, `Completed`, once each.
- `Failed_and_refunded_orders_are_counted_by_status`.
- `Repeated_payment_event_counts_nothing_more`.
- `Completion_records_the_delay_since_the_payment`: the event's `OccurredAt` is 3 s before the fake clock's now; the measurement is 3.

`tests/Payments.Tests/MetricsTests`, on `PaymentsFixture`:
- `Each_delivery_counts_one_result`: a completed webhook, its duplicate, one for an unknown session, one with a bad signature, an expired one for another attempt, and a completed one after an expiry give `succeeded`, `duplicate`, `unknown_session`, `refused`, `failed`, `no_change`, once each.

Run the three projects. Expected: they fail to compile, then fail.

- [x] **Step 2: Implement, run everything**

Expected: `dotnet test --solution NewStore.slnx` passes: the new instruments change no behaviour. Commit: `feat(messaging): how long an event waited and how its handling ended`, then `feat(orders): count order transitions and the payment-to-copy delay`, then `feat(payments): count webhook deliveries by result`.

- [x] **Step 3: Pull request**

**Walkthrough diagram:** the checkout's flow as a flowchart with each instrument on the arrow it measures (outbox wait, handler duration, transition, completion delay, webhook result). Interview questions:
- "Which four numbers tell you the checkout is healthy?"
- "Counter, gauge or histogram: which one for each of these, and why not an average?"
- "Why is a tag like the order id wrong on a metric and right on a span?"

---

### Task 7: Consumer lag and the dashboards

Branch `phase-4/dashboards`. Owns the Compose stack in wave C. Read: topic 05 again, and Stage 3's topic 03 for what lag means on a stream.

**Files:**
- Create: `deploy/compose/grafana/dashboards/checkout.json`, `kafka.json`, `deploy/compose/grafana/check-dashboards.sh`, `deploy/compose/grafana/metrics-may-be-absent.txt`
- Modify: `deploy/compose/otel-collector/config.yaml` (the Task 7 lines of Contracts), `compose.yaml` (`otel-collector` also `depends_on` `kafka` healthy), `.github/workflows/ci.yml` (`compose-smoke`), `AGENTS.md`, `docs/adr/0027-the-telemetry-stores.md` (the lag section); remove `deploy/compose/grafana/dashboards/.gitkeep`

**Interfaces:**
- **Consumes:** Task 6's instruments, Task 2's data sources, and Nginx's spans (Task 4).
- **`checkout.json`**, uid `newstore-checkout`, title "newstore: checkout", refresh 10 s, last 30 minutes. Panels:
  1. Buys and pays per second by status code (`http_server_request_duration_seconds_count`, `job="orders"`, the routes `/orders` and `/orders/{id}/pay`, method `POST`).
  2. Their p95 duration (`histogram_quantile(0.95, …_bucket)`).
  3. Reservations per second by `outcome` (`inventory_reservations_total`).
  4. Orders per minute by `status` (`orders_transitions_total`).
  5. Payment-to-copy delay, p50 and p95 (`orders_completion_delay_seconds_bucket`).
  6. Webhooks per minute by `result` (`payments_webhooks_total`).
  7. Refused requests per minute by limiter and route policy (`aspnetcore_rate_limiting_requests_total` where the result is not `acquired`, by `aspnetcore_rate_limiting_result` and `aspnetcore_rate_limiting_policy`).
  8. Recent purchases: a table on the `tempo` data source with the TraceQL query `{ resource.service.name = "nginx" && span.http.target =~ "/api/orders/.+/pay" }`; a row opens the trace. Nginx's spans carry `http.target` (seen in the prototype); confirm it on the stack.
- **`kafka.json`**, uid `newstore-kafka`, title "newstore: Kafka and messaging". Panels:
  1. Lag by group and topic (`max by (group, topic) (kafka_consumer_group_lag)`).
  2. Lag by partition for one group, chosen with a dashboard variable `group`.
  3. Outbox wait p95 by topic (`messaging_outbox_publish_delay_seconds_bucket`).
  4. Handler duration p95 by topic, and messages per second by `outcome` (`messaging_process_duration_seconds_*`).
  5. Transient retries per minute by topic (`messaging_handler_transient_retries_total`).
- Every Prometheus panel names its data source by uid `prometheus`. A panel that can be legitimately empty says so in its description.
- **`check-dashboards.sh [grafana-url] [prometheus-url]`** (defaults `http://localhost:3000`, `http://localhost:9090`; needs `jq` and `curl`): fails unless Grafana's `/api/search` lists both uids; then takes every `expr` of both files, extracts the metric names (identifiers that end in `_total`, `_bucket`, `_count`, `_sum`, or start with `kafka_`), and fails, naming the panel, for a name that is neither in Prometheus's `/api/v1/label/__name__/values` nor in `metrics-may-be-absent.txt`.
- **`metrics-may-be-absent.txt`:** one name per line, with a reason after `#`. It starts with `messaging_handler_transient_retries_total  # only after a dependency was down`.

- [x] **Step 1: The collector reads lag**

Add the marked lines. `docker run … validate` as in Task 2 passes. `docker compose up -d --wait`, then `docker compose restart otel-collector`. Expected within 30 s: `curl -s http://localhost:9090/api/v1/query --data-urlencode 'query=max by (group, topic) (kafka_consumer_group_lag)'` returns a series for each of the six groups of Global Constraints that has committed an offset (the receiver reports lag only after a group's first commit, so a fresh stack has none and the load test gives Catalog, Media and Orders; Ruling P23), and no `kafka_consumer_group_lag_ratio` exists. Commit: `feat(stack): the collector reads consumer lag from Kafka`.

- [x] **Step 2: Make lag visible**

A purchase needs a browser, which the Mac does not have, so this step uses the load test's purchases. Start the stack with the load overlay (`docker compose -f compose.yaml -f compose.load.yaml up -d --wait`), run `docker compose -f compose.yaml -f compose.load.yaml stop media`, then the k6 run of AGENTS.md with `--no-deps` (`run --rm --no-deps k6`: without it Compose starts `media` again, because the gateway depends on it): its winners pay, so Inventory publishes "copy assigned" to `inventory.copies`. Read `kafka_consumer_group_lag{group="NewStore.Media"}`: it is above zero. Start `media` again: within 30 s it is back to zero. Put both numbers in the walkthrough, then return to the base stack (`docker compose up -d --wait`).

- [x] **Step 3: The dashboards and their check, test first**

Write `check-dashboards.sh` and run it: it fails ("no dashboard newstore-checkout"). List the real names: `curl -s http://localhost:9090/api/v1/label/__name__/values | jq -r '.data[]'`, and the label names of the request histogram. Write the two dashboards with those names; where one differs from Global Constraints' list, use the real one and say so in the pull request. `docker compose restart grafana`. Run the script after a purchase: it passes. Break one metric name in a copy of a dashboard and run the script against it: it fails and names the panel. Commit: `feat(grafana): dashboards for the checkout and for Kafka, with a check`.

- [x] **Step 4: CI, docs, pull request**

1. **CI `compose-smoke`:** after the load test and Task 2's three steps, wait 75 s for a metrics export (as built: rerun the check every 2 s for up to 2 minutes, Ruling P7), then run `deploy/compose/grafana/check-dashboards.sh`; and a step that `kafka_consumer_group_lag` has a series for `NewStore.Orders`.
2. **AGENTS.md:** Local stack: "A dashboard is a JSON file in `deploy/compose/grafana/dashboards/`; edit it in Grafana, export it, and commit the file. `check-dashboards.sh` fails on a metric name Prometheus does not have." Architecture rules, under Events: "Consumer lag is read from the broker by the collector; a new consumer group needs no change."
3. **ADR 0027** gains "Consumer lag": the receiver, the unit transform and why, and the two rejected sources (`danielqsj/kafka-exporter`; each consumer's own client statistics).
4. **Walkthrough diagram:** a flowchart of where each number on the Kafka dashboard comes from (the broker's offsets through the collector; the relay; the consumer). Interview questions:
   - "What is consumer lag, and why measure it at the broker and not in the consumer?"
   - "Lag in messages or lag in time: which do you alert on?"
   - "A dashboard is empty. Is the system quiet or is the dashboard broken? How do you know?"

---

### Task 8: Phase 4 done

Branch `phase-4/done-4`. Owns the Compose stack. Read: topics 01, 02, 04 and 05 again, for the mock interview.

**Files:**
- Create: `tests/e2e/helpers.ts`, `tests/e2e/trace.spec.ts`
- Modify: `tests/e2e/delivery.spec.ts` (it uses the helper), `tests/e2e/playwright.config.ts` (the `chromium` project's `testMatch` gains `trace.spec.ts`), `.github/workflows/ci.yml` (`e2e`), `AGENTS.md` (Commands), the README (status line, layout), `docs/getting-started.md`

**Interfaces:**
- **`helpers.ts`:** `registerBuyer(page): Promise<void>` (the sign-up both specs repeat) and `buyDvd(page): Promise<{ payTraceId: string }>`: steps 3 to 5 of `delivery.spec.ts` as they are today (search, the Dvd edition, the address and the pin, `confirm-buy`, `pay`, `fakepay-pay`, wait for `copy-number`), reading `x-trace-id` from the response of `POST …/api/orders/{id}/pay` (`page.waitForResponse`). `delivery.spec.ts` calls both and keeps its own assertions.
- **`trace.spec.ts`**, "one purchase is one trace through every service, in Grafana", with `test.setTimeout(180_000)` and the tile route of `delivery.spec.ts`:
  1. `registerBuyer`, `buyDvd`. `payTraceId` matches `/^[0-9a-f]{32}$/`.
  2. `expect.poll` for up to 90 s on `GET http://localhost:3000/api/datasources/proxy/uid/tempo/api/traces/${payTraceId}` (the `request` fixture): the set of `service.name` values over the trace's resource spans contains `nginx`, `gateway`, `orders`, `inventory`, `payments`, `fakepay`, `media` and `delivery`.
  3. The trace has a span named `payment callback`, and a span of `delivery` named `process orders.orders`. Checked inside step 2's poll, as a precaution: the SDK exports a span only after it ends, in batches ([batching processor](https://opentelemetry.io/docs/specs/otel/trace/sdk/#batching-processor)), and a parent ends after its children, so all eight services could be there before these two spans are.
  4. `expect.poll` for up to 60 s on `GET http://localhost:3000/api/datasources/proxy/uid/loki/loki/api/v1/query_range` with the query `{service_name="orders"} | trace_id="<payTraceId>"`: at least one line.
- **CI `e2e`:** readiness of Grafana before the tests; after them, `deploy/compose/grafana/check-dashboards.sh`, and "The gateway refuses a flood": 150 parallel anonymous requests of `https://localhost:8443/api/videos` (`curl --parallel --parallel-max 50`, with the certificate) give at least one 429 whose body has `too-many-requests` and whose headers have `Retry-After`, and at least 60 answers of 200.

- [x] **Step 1: The browser test**

Write the helper, the spec, the project line and the CI steps. Type-check without a browser: `cd tests/e2e && npm ci --ignore-scripts && npx tsc --noEmit`. Run it in CI only. Expected: green. If the trace lacks a service, open the trace's JSON from the job's artifact (the spec attaches the last response), find the last span that is in it, and stop and report if the cause is outside this task. Commit: `test(e2e): one purchase is one trace through every service`.

- [x] **Step 2: The owner's path on the Mac, checked without a browser**

`docker compose up -d --wait`. With a sample user's token on port 8100 a purchase cannot produce the full trace (it bypasses Nginx), so check the parts: `check-dashboards.sh` passes; `curl -s http://localhost:3000/api/dashboards/uid/newstore-checkout` and `…/newstore-kafka` answer 200; the flood step of CI, run by hand against `https://localhost:8443`, gives a 429. Write the owner's steps (below) into the pull request.

- [x] **Step 3: Docs, pull request**

1. **README:** the status line says Phase 4 is done, waiting for the owner's checks; the layout's e2e line adds "and one purchase is one trace in Grafana".
2. **AGENTS.md, Commands:** "`trace.spec.ts` buys a DVD and reads its trace and logs through Grafana (http://localhost:3000)."
3. **`docs/getting-started.md`:** the Phase 4 row says done, with the date.
4. **Walkthrough:** what each check proves. Diagram: the sequence diagram of this plan, with the eight services the test asserts marked. Interview questions:
   - "How do you prove, in CI, that tracing works end to end?"
   - "Which services are missing from the purchase's trace, and why is that right?"
   - "A buyer says their payment went through but no copy arrived. Walk me from their report to the cause."

---

## Phase 4 is done when

1. **In CI:** on `main`, `build-test`, `web`, `compose-smoke` and `e2e` are green.
   - `e2e` has a new buyer buy the DVD edition at `https://localhost:8443`, and finds that purchase's trace in Tempo, through Grafana, with spans from `nginx`, `gateway`, `orders`, `inventory`, `payments`, `fakepay`, `media` and `delivery`, and a log line of `orders` with the same trace id in Loki. It checks both dashboards against Prometheus and gets a 429 problem from a flood.
   - `compose-smoke` reaches the app, a search, the 413 problem and the hub's refusal through the front door with the stack's own certificate, finds a trace, a log line and a metric of `orders` in the three stores, and finds consumer lag for `NewStore.Orders`.
   - `build-test` includes the gateway's forwarded-headers, cookie and rate-limit tests and Payments' callback-trace tests.
2. **On a clean clone, on the Mac:** `docker compose down` once (the realm changed), then `docker compose up -d --wait`, then the owner, in their own browser:
   - opens `https://localhost:8443`, accepts the browser's warning about the stack's own certificate, signs in, buys the DVD edition of "Hot Sauce for Dulled Taste" and pays on FakePay;
   - opens `http://localhost:3000`, the dashboard "newstore: checkout", and clicks the purchase in "Recent purchases": one trace, from `nginx` through `gateway`, `orders`, `inventory`, `payments` and `fakepay`, then `payment callback`, `orders`, `inventory`, `media` and `delivery`;
   - opens a span of `orders` and follows it to its log lines;
   - opens "newstore: Kafka and messaging" and buys a digital copy of "Sourdough in Zero Gravity"; when "Lag by group and topic" shows `NewStore.Media` on `inventory.copies` (at 0, within about 30 s), runs `docker compose stop media`, signs in as another sample user (one buyer holds one copy of an edition) and buys a digital copy of the same edition, and sees that lag rise to 1, then fall to 0 after `docker compose start media`. The same edition matters: lag exists only per partition the group has committed (ADR 0027), and `CopyAssigned` is keyed by the edition id, so a different edition can land on a partition Media has never committed and show nothing;
   - runs `docker compose stop gateway` and reloads the home page: it shows "Could not load videos." (Nginx answers `/api/videos` with the 503 `unavailable` problem); a page that needs a signed-in user (My copies) sends the browser to `/auth/login`, which answers with Nginx's 503 `unavailable` problem as JSON. Then `docker compose start gateway`.
3. **Owner:** sprint 6 ends with the five-question mock interview on Stage 4's topics, and the Review and Retro sections of `docs/sprints/sprint-06.md`.
