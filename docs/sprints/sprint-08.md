# Sprint 8

**Dates:** from 2026-12-15 to the owner's checks and the mock interview. Wave C merged on 2026-12-14, ahead of sprint 7's end date (2026-12-23), so wave D started then, as the earlier sprints did.

**Goal:** Phase 5, second half: the system on the cluster behaves like production. In CI, on `main`, every test of the design's Decision 21 passes against the cluster; the last copy sells exactly 10 copies with two copies of Orders and of Inventory; a rolling restart of the gateway and Catalog and a drain of a worker lose no request; an HPA and KEDA's `ScaledObject` are each seen to add a pod; `build-test`, `web` and `compose-smoke` stay green, and the nightly run of Compose's browser tests passes once. On the Mac, `deploy/kind/up.sh` brings the whole system up from nothing, and the other projects on the Mac are untouched.

Sprint 7's review and retro, with its mock interview, go in [`sprint-07.md`](sprint-07.md).

## Plan

The tasks of [the Phase 5 plan](../plans/2026-12-10-phase-5-kubernetes.md), waves D and E. Task 11 started after Task 10 had merged, and Task 12 after Task 11.

| Wave | Issue | Task | Pull requests | The Mac's cluster (the plan) |
|---|---|---|---|---|
| D | #231 | 10 Probes, shutdown and rollouts | #247, #249 | owns |
| D | #232 | 11 Autoscaling and the last copy | #259 | after Task 10 has merged |
| E | #233 | 12 Phase 5 done | #293 | owns (its step 3, with the owner) |

The owner's checks (the plan's "Phase 5 is done when", item 4):

- [ ] `deploy/kind/down.sh`, `docker stats --no-stream` for `sql-labs` and `azure-local`, then `deploy/kind/up.sh` from nothing: every Deployment Available, and the other projects' containers untouched (`docker stats` again).
- [ ] Buy a DVD at `https://localhost:8443` in your own browser, watch the courier, and open the purchase's trace in Grafana at `http://localhost:3000`: one trace from `front-door` to Delivery.
- [ ] During a trip, delete a Delivery pod (`kubectl -n newstore delete pod <a delivery pod>`) and watch the map keep moving.
- [ ] Drain a worker (`kubectl drain newstore-worker2 --ignore-daemonsets --delete-emptydir-data --timeout=5m`) and keep using the site; then `kubectl uncordon newstore-worker2`. Without `--timeout` a drain can wait for ever (its default, `0s`, "means infinite"). If it ends with "global timeout reached", `newstore-worker` had no room for a pod whose budget allows only one copy down: uncordon, note the pod it names, and count the step as not passed.
- [ ] `helm -n newstore rollback orders` and keep searching.
- [ ] Make the small change that Task 10's and Task 11's walkthroughs suggest.
- [ ] `deploy/kind/down.sh`, then `docker compose up -d --wait`: Compose works as before.
- [ ] After #293 merges: `gh workflow run nightly`, and its `e2e` job (Compose's browser tests) passes.

Open when the sprint's code was built: nightly's `kind-drain` has never passed on `main`. It failed six nights in a row, in three ways: the kept worker had no room for the drained pods, the drain did not finish, or requests stalled during the drain and k6 dropped arrivals (#258). What happens to the drain is the owner's decision and a separate task. Also open: the pod network between the gateway and the k6 Job stalls on AWS-hosted runners (#261); the autoscalers' proof can miss Delivery's lag on an AWS-hosted runner (#292).

The sprint ends with a mock interview on topics 02, 03, 04 and 08: probes and graceful shutdown, rollouts and zero downtime, resources and autoscaling, and troubleshooting.

## Review

## Retro

### What I learned

### What was hard

### Open questions

### What the sprint built (Claude)

### How the agent worked (Claude)
