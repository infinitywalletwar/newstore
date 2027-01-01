---
paths:
  - "/src/Gateway/**"
  - "/tests/Gateway.Tests/**"
  - "/web/nginx/**"
  - "/src/**/*Hub*.cs"
  - "/src/Services/Delivery/Tracking/**"
  - "/web/src/pages/tracking/**"
  - "/deploy/helm/services/gateway/**"
  - "/deploy/helm/newstore-service/templates/_route.tpl"
  - "/deploy/helm/platform/templates/gateway.yaml"
  - "/deploy/helm/tests/gateway.assert.jq"
  - "/compose*.yaml"
---

# The front door, the gateway and live updates

The rules for everything between a browser and a service: Nginx, the cluster's Gateway, the gateway service, and
SignalR hubs.

## The front door

- A browser reaches the app only through Nginx, at `https://localhost:8443` (ADR 0024).
- Nginx does what needs no knowledge of the user. Anything that needs the session, the token or the route table
  belongs in the gateway.
- In the cluster a browser reaches the app only through the Gateway `newstore`. A new public path is an `HTTPRoute`
  in its service's chart.

## Forwarded headers

- The gateway believes `X-Forwarded-For` and `X-Forwarded-Proto` only from `Gateway:TrustedProxies` and
  `Gateway:TrustedNetworks`.
- A network is listed only where a NetworkPolicy limits who can open a connection to the gateway.
- Never set `ASPNETCORE_FORWARDEDHEADERS_ENABLED`, and never leave both of the middleware's known lists empty: that
  trusts every sender.

## Rate limits

- A new gateway route for a scarce or costly action names a rate limiter policy.
- The client key is the user's `sub` or the address the trusted proxy reported, never a value from a header the
  client controls (ADR 0025).

## Live updates (ADR 0023)

- A SignalR hub is mapped under `/hubs/` in its service, accepts WebSockets only, and sets
  `CloseOnAuthenticationExpiration`. The gateway routes it as `/api/hubs/...`.
- A browser client connects with WebSockets only and `skipNegotiation`, so instances behind the gateway need no
  sticky sessions.
- The client calls its subscribe method again after every reconnect, because SignalR doesn't keep group membership
  across one, and it drops a message it has already shown by its sequence number.
- A browser can't add `X-CSRF` to a WebSocket, so the gateway accepts a cookie-authenticated WebSocket upgrade under
  `/api/hubs/` by its `Origin` instead, which must be one of `Gateway:PublicOrigins`.
- Every other cookie request still needs `X-CSRF: 1`.
