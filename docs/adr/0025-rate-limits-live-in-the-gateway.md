# 0025. Rate limits live in the gateway, keyed by the user

## Status

Accepted

## Date

2026-12-06

## Context

A limited sale draws bots: a script that presses "buy" a thousand times a second takes the copies before a person has found the button, and its calls cost the services work. The README's Services table says the gateway, from Phase 4, "also limits request rates, by user", and its Phases row for Phase 4 names rate limiting as a thing to practise, and the plan puts the front door's two roles apart: Nginx does what needs no knowledge of the user (ADR 0024), the gateway does what does. A fair limit needs to know who is calling, and the gateway is the first place that does: it holds the session, swaps it for a token, and already refuses a caller who is not signed in.

## Decision

Two limits in the gateway, with the ASP.NET Core rate limiting middleware (`UseRateLimiter`, placed after `UseAuthentication` and before the CSRF check), both with `QueueLimit = 0` so a refused request is never held:

- **General: a token bucket** on every request except a path under `/health`. 60 tokens, 20 added each second (`Gateway:RateLimiting:General`). It allows a page's burst of calls and stops a loop.
- **Checkout: a sliding window** on the two routes that buy, `orders-create` and `orders-pay`, through `RouteConfig.RateLimiterPolicy = "checkout"`. 10 requests per minute in 6 segments (`Gateway:RateLimiting:Checkout`). A person buys a few times a minute; a bot buys until the stock is gone.
- **The key** is `"user:" + sub` when the request is authenticated (session cookie or bearer token), else `"ip:" + the client address`, else `"ip:unknown"`. `sub` comes from a validated session or token, and the address from the forwarded-headers middleware, which believes `X-Forwarded-For` only from `Gateway:TrustedProxies` (Task 1). Neither is a value the client chooses. The documentation's own warning is why: "Each distinct key creates and caches its own limiter, so partitioning on unbounded user-controlled input can exhaust memory (a DoS risk)" ([Rate limiting middleware, Chain limiters in a named policy](https://learn.microsoft.com/aspnet/core/performance/rate-limit?view=aspnetcore-10.0#chain-limiters-in-a-named-policy)).
- **A refusal** is `429` with `Retry-After` when the lease has one (the lease's `MetadataName.RetryAfter`, rounded up to whole seconds; the token bucket's has it, the sliding window's does not) and an `application/problem+json` body of type `urn:newstore:problem:too-many-requests`. The request is not forwarded. The code sets 429 itself because the middleware's default status is 503 ([`RateLimiterOptions.RejectionStatusCode`](https://learn.microsoft.com/dotnet/api/microsoft.aspnetcore.ratelimiting.ratelimiteroptions.rejectionstatuscode)).
- **`Gateway:RateLimiting:Enabled = false`** removes the global limiter, and the `checkout` policy stays registered as a no-limiter, because the two routes name it. `compose.load.yaml` sets it, because the steady buyers of the load test make up to 36 buys in 25 s each and the test measures the last copy, not the limiter.

The four algorithms, in the documentation's own words ([Rate limiter algorithms](https://learn.microsoft.com/aspnet/core/performance/rate-limit?view=aspnetcore-10.0#rate-limiter-algorithms)):

| Algorithm | The documentation says | Used here |
|---|---|---|
| Fixed window | "uses a fixed time window to limit requests. When the time window expires, a new time window starts and the request limit resets." | no |
| Sliding window | "similar to the fixed window limiter but adds segments per window. The window slides one segment each segment interval." | checkout |
| Token bucket | "a fixed number of tokens are added each replenishment period. The tokens added each segment can't increase the available tokens to a number higher than the token bucket limit." | general |
| Concurrency | "limits only the number of concurrent requests and doesn't cap the number of requests in a time period." | no |

## Alternatives considered

- **Nginx's `limit_req` by address.** It is a real option: "A client IP address serves as a key" and "The limitation is done using the 'leaky bucket' method" ([ngx_http_limit_req_module](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html)). It lost on the key. The design's prototype measured that every request from the Mac reached Nginx from the bridge's address, `172.31.250.1`, so locally every browser would share one bucket; and in production an address says little about a customer behind a company's or a phone carrier's NAT. A real edge limit by address belongs to the cloud's WAF in Phase 6.
- **A limit in each service.** The same code in six places, with no user in the anonymous services' reach and a different 429 in each. The gateway sees every call once.
- **Counters in Redis, shared by every gateway instance.** The middleware does not do this: "The rate limiting middleware keeps its counters in memory in each app instance. ... The effective limit is the configured limit multiplied by the number of instances" ([Rate limiting with multiple app instances](https://learn.microsoft.com/aspnet/core/performance/rate-limit?view=aspnetcore-10.0#rate-limiting-with-multiple-app-instances)); the same page says a shared limit needs "a shared layer, such as an API gateway, or write a custom rate limiter that stores its counters in a shared store". One gateway instance runs today, so a custom limiter is cost without a benefit yet. Phase 5 chooses again.
- **A concurrency limiter.** It protects the capacity (how many calls run at once), not fairness between buyers: a bot that sends a request, waits and sends another never has two running. It would not stop the bot at all.
- **A fixed window for the checkout.** The window resets at its boundary, so by the documentation's description a caller can spend the limit at the end of one window and again at the start of the next, twice the limit at the boundary. A sliding window narrows that but does not remove it: the documentation says requests from the segment one window back are added to the current segment, so with a 60 s window in 6 segments (10 s each), 10 buys at t = 9.9 s come back at t = 60 s, and 20 buys can land within about 50 s (the window minus one segment). The most a client gets is twice the limit, spread over at least the window minus one segment, not at one instant. The segments cost 6 counters per client, not one.

## Consequences

- **Counters are per instance.** Three gateway instances allow three times the limit. Phase 5 chooses between a shared store and limiting at the ingress.
- **Anonymous visitors behind one address share a bucket.** A school or an office is one address. The bucket is 60 tokens refilling at 20 a second, which an anonymous browsing session does not reach; a buyer is signed in, so the buyer has a bucket of their own, and a bot flooding an address does not lock them out (the test `Anonymous_flood_does_not_limit_a_signed_in_user_at_the_same_address`).
- **The checkout refusal has no `Retry-After`.** `OnRejected` copies the lease's `MetadataName.RetryAfter` when there is one. The token bucket's lease has it; the sliding window's lease does not (the test `Checkout_routes_have_their_own_limit` asserts the header is absent). A client of the buying routes is told 429 and not when to return; computing a time from the window would be a guess.
- **The limiter runs before the CSRF check,** so a flood of cookie requests without `X-CSRF` is refused with 429, not answered with 403 each time (the test `Limiter_runs_before_the_csrf_check`).
- **The OIDC callbacks are not limited.** `/signin-oidc` and `/signout-callback-oidc` are answered inside `UseAuthentication`, before `UseRateLimiter`, so they never reach the limiter. Other gateway paths, such as `/auth/login`, count against the general bucket: by address before the session exists, by user after it.
- **The load test runs without the limit,** so the load test says nothing about the limiter's cost. The tests of the limiter are in `RateLimitingTests`.
- **The default rejection status is 503.** Without the code that sets 429, a limited client would read an overload.
- **A new gateway route for a scarce or costly action must name a policy.** AGENTS.md says so, in "Architecture rules".

## 2026-12-17, Phase 5: two or three gateway pods, a limit each

On the cluster the gateway runs two pods, and its HPA may add a third (ADR 0035). The limiter's counters stay in each pod's memory, so the documentation's sentence applies as it stands: "The effective limit is the configured limit multiplied by the number of instances" ([Rate limiting with multiple app instances](https://learn.microsoft.com/aspnet/core/performance/rate-limit?view=aspnetcore-10.0#rate-limiting-with-multiple-app-instances)). Envoy spreads a client's requests over the pods, so one client can get up to twice the limit with two pods and three times with three: the general bucket's 60 tokens and 20 a second become up to 120 and 40, or 180 and 60; the checkout's 10 a minute becomes up to 20, or 30.

**What would fix it.** A store that every pod shares: counters in Redis (the gateway already uses it for sessions), through a custom `RateLimiter` or a library that implements one, which the same page names ("write a custom rate limiter that stores its counters in a shared store"); or a limit at the edge, in Envoy Gateway, whose global rate limit keeps its counters in a rate limit service backed by Redis ([Envoy Gateway, global rate limit](https://gateway.envoyproxy.io/docs/tasks/traffic/global-rate-limit/)). Neither is built: each adds a component on the request path, and for a limit that exists to slow a bot, a ceiling of two or three times the number is still a ceiling. Phase 6's WAF is the place for a limit by address.

**Why the flood check was resized.** Compose's flood check sent 150 anonymous searches, 50 at a time: enough for one bucket of 60 plus its refill. Split over two pods, each with its own bucket, 150 can all be answered 200 (2 × (60 + 20 × seconds) passes 150 within the first second), and the check would see no 429. Phase 5 Task 2 moved it into `tests/smoke/flood.sh` with 400 searches, 100 at a time, and kept its two assertions: at least 60 answers of 200 (true even if one pod took every request) and at least one 429 problem with `Retry-After` (`git show 5c76340`). With the HPA's third pod the most that passes is 3 × (60 + 20 × seconds), which stays under 400 for a flood that lasts a few seconds, so the check holds at the maximum too.
