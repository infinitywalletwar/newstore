---
paths:
  - "/web/**"
  - "/tests/e2e/**"
---

# The web app and the browser tests

The web app is in `web/` (Node 26.12.1; React, ADR 0037). Its rules are in `web/ARCHITECTURE.md`: read it before you
write or change a page.

- `tests/e2e` is the contract of the web app: keep every `data-testid` it uses (`web/ARCHITECTURE.md` has the list)
  and do not edit the specs to fit a page.
- `web/README.md` has the commands. Install with `npm ci --ignore-scripts`: the lock file is the list, and no
  package's install script runs (ADR 0037).
- `npm run start:mock` is for looking at a page, never proof.
- The browser tests run in CI only: no browser on the Mac (`AGENTS.md`, "On the Mac"). `tests/e2e/README.md` says how
  CI runs them and how to type-check them without a browser.
- A page that talks to a SignalR hub follows `front-door.md` in this folder, "Live updates".
