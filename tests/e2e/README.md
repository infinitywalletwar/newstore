# Browser tests

Playwright specs that drive the web app in a real browser. They run in CI only: the owner's rule is no browser on the
Mac ([`AGENTS.md`](../../AGENTS.md), "On the Mac").

`tests/e2e` is the contract of the web app: [`web/ARCHITECTURE.md`](../../web/ARCHITECTURE.md) lists every
`data-testid` the specs use. Do not edit a spec to fit a page.

## The specs

| Spec | Browser | Note |
|---|---|---|
| `checkout.spec.ts` | Chromium | |
| `delivery.spec.ts` | Chromium | Needs the courier's trip short (below). |
| `trace.spec.ts` | Chromium | Buys a DVD and reads its trace and logs through Grafana (http://localhost:3000). |
| `video.spec.ts` | Chrome | Chromium lacks some codecs. |
| `social.spec.ts` | Chrome | A new viewer reads the sample's quality menu (H.264), likes it, subscribes and finds it in Subscriptions (Phase 8a). |

## Where they run

- **A pull request runs them on the cluster.** CI's `kind-e2e` job installs it with `deploy/kind/up.sh --values e2e`,
  makes `tests/e2e/fixtures/` with the worker image's FFmpeg, then runs the specs against `https://localhost:8443`,
  then `check-dashboards.sh` and `flood.sh`:

  ```sh
  cd tests/e2e && npm ci && npx playwright install --with-deps chromium chrome && npx playwright test
  ```

- **Compose's run is `nightly.yml`'s `e2e` job**, every night and on `gh workflow run nightly` (the owner's go-ahead first), against
  `docker compose up -d --wait`. After the dashboards' check it runs the four specs before Phase 8 again with Community stopped,
  because watching and buying must not need it (Phase 8a):

  ```sh
  docker compose -f compose.yaml -f compose.e2e.yaml stop community
  cd tests/e2e && npx playwright test checkout.spec.ts delivery.spec.ts video.spec.ts trace.spec.ts
  ```
- `delivery.spec.ts` needs the courier's trip short: the e2e values
  (`deploy/helm/services/delivery/values-e2e.yaml`) and `compose.e2e.yaml` shorten it to 30 s, so use them for that
  test only (`docker compose -f compose.yaml -f compose.e2e.yaml up -d --wait`).

## Without a browser

Type-check the specs:

```sh
cd tests/e2e && npm ci --ignore-scripts && npx tsc --noEmit
```
