# 0024. Nginx is the front door; the gateway stays the BFF behind it

## Status

Accepted

## Date

2026-12-06

## Context

The README's stack names a front door: "Nginx handles HTTPS and serves the Angular app, then passes `/api`, `/auth` and WebSocket traffic to the YARP gateway." Until Phase 4 the gateway was the front door itself, on plain HTTP: it served the app (`UseStaticFiles`, `MapFallbackToFile`) and its image built it. ADR 0015 recorded the cost as "a known deviation from a MUST": the session cookie had no `Secure` flag and no `__Host-` prefix "because the local stack has no HTTPS until Phase 4". Phase 4 closes it, and with a proxy in front of the gateway it can also teach the split between a reverse proxy and an API gateway.

## Decision

Nginx, in an image built from `web/Dockerfile` on `nginx:1.30.8-alpine-otel` with the Angular build inside, is the browser's only address: `https://localhost:8443`. It passes `/api/`, `/auth/`, `/signin-oidc` and `/signout-callback-oidc` to the gateway and serves everything else from the build. `/api/` and `/auth/` are `^~` prefix locations: "If the longest matching prefix location has the “`^~`” modifier, then regular expressions and predicate locations are not checked" ([core module, `location`](https://nginx.org/en/docs/http/ngx_http_core_module.html#location)), so the `.js|.css` regex location for the app's files can't take `GET /api/anything.js` away from the gateway. The rule for who does what: Nginx does what needs no knowledge of the user, and the gateway does what does.

| Job | Nginx | Gateway (YARP) |
|---|---|---|
| TLS | ends it | plain HTTP inside the network |
| The app's files | serves them; `index.html` is `no-cache`, `.js` and `.css` are `public, max-age=31536000, immutable` (the build hashes their names) | no longer serves them: any path it doesn't own is a 404 problem |
| Headers on every response | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, from one snippet that every location includes, its own 413 and 503 too: `add_header` is inherited "if and only if there are no `add_header` directives defined on the current level" ([headers module](https://nginx.org/en/docs/http/ngx_http_headers_module.html)) | |
| Limits that need no identity | body size 1 MiB, connect timeout 3 s | |
| Its own errors | 413 `too-large` and 503 `unavailable` as `application/problem+json`, each with `X-Trace-Id` | |
| The trace | starts it, returns `X-Trace-Id` | continues it |
| The session, tokens, CSRF | | all of it (ADR 0015, ADR 0023) |
| Which path goes to which service | only "to the gateway or a file" | the route table |
| Rate limits | none (ADR 0025) | by user and by route |

**HTTPS with a certificate the container makes for itself.** `web/nginx/05-certificate.sh` runs from `/docker-entrypoint.d/` before Nginx starts: on the first start, and again when under 30 days are left (`openssl x509 -checkend 2592000`), it makes a self-signed EC P-256 certificate for `localhost` (`DNS:localhost`, `IP:127.0.0.1`, 365 days) into the named volume `nginx-certs`. The image's entrypoint runs a `*.sh` file there only `if [ -x "$f" ]` (read from `/docker-entrypoint.sh` in the image), so the Dockerfile copies it with `--chmod=755`; the base image has no `openssl`, so the Dockerfile adds it with `apk`. Nothing is installed on the Mac and no key is in git.

**The trace starts here.** The proxied locations set `otel_trace on` and `otel_trace_context inject`, which "adds a new context to the request, overwriting existing headers, if any" ([ngx_otel_module](https://nginx.org/en/docs/ngx_otel_module.html)). Nginx exports its span to the collector over OTLP/gRPC, writes `$otel_trace_id` into its JSON access log and returns it as `X-Trace-Id`, its own 503 included. W3C Trace Context describes this restart as the job of "services that are defined as a front gate into secure networks" (section 3.4), and warns that a service that continues any trace it is sent lets "a malicious attacker ... overwhelm an application with tracing overhead" (section 7.2, [Trace Context](https://www.w3.org/TR/trace-context/)). The access log has `$uri`, not `$request_uri`, so a query string (a session id, an OpenID Connect `state`) is never written. The span is different: the module adds `http.target` automatically ([ngx_otel_module](https://nginx.org/en/docs/ngx_otel_module.html), "The following span attributes are added automatically"), and on the stack (2026-12-08) Nginx's span for `GET /api/videos?q=sourdough` had `http.target` = `/api/videos?q=sourdough`. So a query string does reach Tempo, and is kept for its retention. `otel_span_attr` "Adds a custom OTel span attribute"; the page does not say it can replace one the module adds, so that change waits for a check against the module's source and the stack. Until then, nothing secret belongs in a query string of a proxied path; the sign-in's `code` and `state` come back by `form_post` (ADR 0015), not in the query.

**The gateway trusts this one proxy.** Compose gives the default network the subnet `172.31.250.0/24` and Nginx the address `172.31.250.10`, and the gateway's `Gateway:TrustedProxies` names that address (ADR 0015's Phase 4 section, Task 1). Nginx sets, not appends, `X-Forwarded-For: $remote_addr`, sends `X-Forwarded-Proto: $scheme` and passes the browser's `Host`. Docker gives every other container an address from `ip_range: 172.31.250.128/25` ("Range of IPs from which to allocate container IPs", [Compose networks](https://docs.docker.com/reference/compose-file/networks/)). Without it the first `docker compose up --wait` failed: Grafana, the 9th container to start, got `172.31.250.10`, and Nginx failed with "failed to set up container networking: Address already in use".

**Three settings found by measurement.** In the design's prototype, with the gateway stopped, a request hung for 60 s, the default of `proxy_connect_timeout` ("Default: proxy_connect_timeout 60s", [proxy module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)), and after the gateway came back Nginx answered "no live upstreams" for about 12 s. So:

- `proxy_connect_timeout 3s`: a stopped gateway is a 503 `unavailable` in 3 s. Measured on this stack: 3.008 s, with `Retry-After: 5` and `X-Trace-Id`.
- `max_fails=0` on the upstream's one server: "The zero value disables the accounting of attempts" ([upstream module](https://nginx.org/en/docs/http/ngx_http_upstream_module.html)), so one failed attempt no longer marks the only server unavailable for `fail_timeout` (10 s by default).
- `resolve`, with `resolver 127.0.0.11 valid=5s` and a shared `zone`: it "monitors changes of the IP addresses that correspond to a domain name of the server, and automatically modifies the upstream configuration without the need of restarting nginx" (the upstream module page; open source since 1.27.3). `127.0.0.11` is Docker's embedded DNS server ([Docker networking](https://docs.docker.com/engine/network/)). So a recreated gateway container with a new address is found without restarting Nginx. The cost, measured: while the gateway is stopped its name doesn't resolve ("gateway could not be resolved (3: Host not found)" in Nginx's log), and after `docker compose start gateway` Nginx keeps answering the 503 until its next lookup. `valid=` overrides how long an answer is cached ("An optional `valid` parameter allows overriding it", [core module, `resolver`](https://nginx.org/en/docs/http/ngx_http_core_module.html#resolver)), so it bounds that wait. With `valid=10s` the 503 went on for 4.1 s after the gateway's health check passed; with `valid=5s`, which matches `Retry-After: 5`, the first 200 came 0.2 s, 0.7 s and 0.1 s after healthy in three restarts.

**No HSTS.** RFC 6797 says the policy "applies to HTTP (only) over any TCP port of the issuing host" ([section 1](https://www.rfc-editor.org/rfc/rfc6797.html)). The host is `localhost`, so a browser would then force Keycloak (8180), Floci (4566), FakePay (8105) and `ng serve` to HTTPS too. It waits for a domain of its own in Phase 6.

**No HTTP/2.** Nginx's `http2` directive defaults to `off` ([HTTP/2 module](https://nginx.org/en/docs/http/ngx_http_v2_module.html)), and it stays off: ADR 0023's CSRF check and the `hubs-tracking` route know only the HTTP/1.1 upgrade, and "HTTP/2 WebSockets use CONNECT requests rather than GET" (ADR 0023). Nginx talks HTTP/1.1 to the gateway (`proxy_http_version 1.1`, with `Upgrade` and `Connection` passed for the hub).

**What stays on HTTP, and why.** Keycloak (8180), Floci (4566) and FakePay (8105) stand in for outside services (an identity provider, S3, a payment provider), each on its own port, so the front door doesn't proxy them. The browser reaches them from an HTTPS page: MDN counts "content accessed from loopback addresses such as `http://127.0.0.1/` or `http://localhost/`" as from secure origins, and "navigation requests from a secure context that target insecure target top-level browsing contexts are not considered mixed content" ([MDN, Mixed content](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Mixed_content)). CI's video test in Chrome is the proof for Floci. The gateway's own port 8100 stays for tools that carry a bearer token (the load test, `curl`).

## Alternatives considered

- **The gateway alone, with Kestrel's TLS.** Kestrel can end TLS itself: "Kestrel supports securing endpoints with HTTPS" and loads a `.pem`/`.crt` and `.key` pair ([Kestrel endpoints, Configure HTTPS](https://learn.microsoft.com/aspnet/core/fundamentals/servers/kestrel/endpoints?view=aspnetcore-10.0#configure-https)). It would save a container, but it leaves a .NET process serving the app's files and puts TLS, file caching and the BFF in one place, so there is no second role to compare, which is what this phase is meant to teach.
- **mkcert.** It "automatically creates and installs a local CA in the system root store", and its `rootCA-key.pem` "gives complete power to intercept secure requests from your machine" ([mkcert README](https://github.com/FiloSottile/mkcert)). That is a change to the Mac's trust store and a Homebrew install, both of which the owner's rules keep off this project.
- **`dotnet dev-certs https`.** "By default, the newly created certificate is not trusted. To trust the certificate, use the `--trust` option" ([dotnet dev-certs](https://learn.microsoft.com/dotnet/core/tools/dotnet-dev-certs#commands)): the same change to the Mac's trust store. Nginx would also need the certificate exported from the Mac into the container on every machine and in CI.
- **A key committed to the repository.** A private key in a public repository; `.gitignore` already refuses `*.key` and `*.pem`.
- **Nginx routing straight to the services** for anonymous reads. Two route tables, Nginx's and YARP's, to keep equal, and a path that skips the gateway's limits and logs.
- **Nginx checking the session with `auth_request`.** The module "implements client authorization based on the result of a subrequest" ([auth_request module](https://nginx.org/en/docs/http/ngx_http_auth_request_module.html)). It would split the BFF's logic in two: the session lives in the gateway's Redis, so Nginx would ask the gateway on every request and the gateway would still swap the cookie for a token.

## Consequences

- One more container (64 MiB limit; 18.57 MiB measured with `docker stats --no-stream` after the checks) and one more image to build: `docker compose build nginx` after a change to `web/` or `web/nginx/`, because the configuration is in the image, not mounted. The stack's long-lived limits come to 11,840 MiB (ADR 0027 counted Nginx's 64 MiB).
- The owner's browser shows a certificate warning once per certificate; the owner continues to `localhost`. CI copies the certificate out (`docker compose cp nginx:/etc/nginx/certs/localhost.crt ./localhost.crt`) and gives it to `curl --cacert`; Playwright runs with `ignoreHTTPSErrors`.
- `docker compose down -v` deletes `nginx-certs`, so the next start makes a new certificate and the browser warns again.
- `npm start` is `ng serve --ssl` on `https://localhost:4200`, proxying to the front door, because a `__Host-` cookie needs an HTTPS page. The realm lists `https://localhost:8443`, `https://localhost:4200` and, for `dotnet run`, `http://localhost:5100`; it no longer lists `http://localhost:8100`, so a browser can't sign in on the gateway's port.
- Locally every browser reaches Nginx from the bridge's address: `172.31.250.128` on this network, read from the access log, the start of `ip_range`, where the design's prototype without `ip_range` saw `172.31.250.1`. So a limit by client address at Nginx would be one shared bucket (ADR 0025).
