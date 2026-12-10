# Sprint 7

**Dates:** 2026-12-10 to 2026-12-23

**Goal:** Phase 5, first half: the whole system runs on a kind cluster. In CI, `kind-smoke` creates the cluster and installs everything, from the secret store's first secret to the last service, and `kind-e2e` runs the four browser tests against `https://localhost:8443` on the cluster without a change to a spec. On the Mac, `deploy/kind/up.sh` does the same from nothing, and the other projects on the Mac are untouched.

Sprint 6 reached its goal ahead of its end date, as Sprints 3 to 5 did, so this sprint starts on 2026-12-10. Sprint 6's review and retro, with the Phase 4 mock interview, go in [`sprint-06.md`](sprint-06.md).

Phase 5 takes two sprints (the owner's answer of 2026-12-10). Sprint 8 is waves D and E of the same plan: probes, shutdown and rollouts, autoscaling and the last copy with two copies of each service, and "Phase 5 done". It ends with its own mock interview.

## Plan

The tasks of [the Phase 5 plan](../plans/2026-12-10-phase-5-kubernetes.md), waves A to C. A wave starts when the previous one has merged; up to three tasks run at once, and exactly one of them at a time uses the cluster on the Mac. The Compose stack stays down while the cluster is up.

| Wave | Issue | Task | The Mac's cluster |
|---|---|---|---|
| A | to be created | 1 The cluster and its add-ons | owns |
| A | to be created | 2 Services ready to run twice | no |
| A | to be created | 3 The library chart, with Catalog as the first service | after Task 1 has merged |
| B | to be created | 4 Secrets and data | owns |
| B | to be created | 5 The front door | CI, then after Task 4 has merged |
| B | to be created | 6 Keycloak and FakePay | CI |
| C | to be created | 7 Telemetry in the cluster | owns |
| C | to be created | 8 The checkout on the cluster | CI, then after Task 7 has merged |
| C | to be created | 9 Video and tracking on the cluster | CI |

Inside a wave the pull requests merge in the order of their numbers, except Task 2, which can merge at any time.

The Stage 5 roadmap topics exist (`~/Dev/stdy/roadmap/stage-5-kubernetes/`, topics 01 to 08). Three subjects the plan leans on have only a few lines there: operators and stateful workloads, External Secrets, and KEDA. They are added to topics 01, 05 and 04 while wave A runs.

The sprint ends with a mock interview on topics 01, 05, 06 and 07: cluster and workloads, configuration and secrets, networking, and Jobs and Helm.

## Review

## Retro

### What I learned

### What was hard

### Open questions

### What the sprint built (Claude)

### How the agent worked (Claude)
