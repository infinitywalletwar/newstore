# AGENTS.md

Guidance for AI coding agents working on newstore.

This file holds what every task needs. The rules of one area and the how-to are in the files the last section names.
Read the ones for your task before you change or run anything.

## What this project is

newstore is the owner's practice project for senior ASP.NET Core backend skills.

- `README.md` is the overview: what newstore is, the system and its flows as diagrams, the stack.
- The design is in `docs/`: the user stories in `requirements.md`, the details in `architecture.md`, the phases with
  their "done when" tests in `phases.md`, the decisions in `decisions.md`.
- Read the README and the parts your task touches before starting work.
- Work through the phases in order, and finish each phase's "done when" test before starting the next.
- Each phase has an implementation plan in `docs/plans/`. The rules in this file and in the files it names apply to
  every plan.

## Who writes what

The agent writes the code and presents it to the owner in small pieces:

- Deliver each piece as a pull request that covers one user story or one part of a phase.
- The pull request description is the walkthrough: what the code does, how to run it, and the reasoning described in
  "Teach while building".
- The owner reviews and merges every pull request.

The hard parts get a deeper walkthrough:

- reservations and copy numbers
- the outbox
- the checkout saga
- idempotent consumers
- the courier's live updates
- a rollout and a node drain that drop no request (Phase 5)
- the last copy with two copies of each service (Phase 5)

For each of these, explain the code step by step and show the test that proves it works. Then suggest one small
change the owner can make to check their understanding.

## Teach while building

The owner is learning, so every change comes with its reasoning:

- why this approach was chosen
- the main alternative, and the trade-off between them
- the question an interviewer would ask about it

Keep it to a few sentences per decision.

Every statement about how a framework or tool behaves is checked against its documentation or a command you ran, with
the source linked. Unchecked, it stays out of the walkthrough.

Every walkthrough also has at least one Mermaid diagram (a `mermaid` code block, which GitHub renders) of the flow the
change adds or changes:

- a sequence diagram for calls between services, a state diagram for statuses, a flowchart for a decision;
- when the change alters existing behaviour, the diagram shows what changes, as a before and after or with the new
  steps marked;
- a few sentences under each diagram walk through it.

The owner asked for this at Sprint 3's retro: diagrams are how they learn the logic of a pull request.

## Git, pull requests and the board

- Each task gets its own branch, `phase-<n>/<slug>`, for example `phase-0/catalog-health`, and becomes one pull
  request.
- Start each branch from the latest `main`, after the owner has merged the previous pull request.
- Commit messages follow Conventional Commits: `feat(catalog): …`, `ci: …`, `docs: …`.
- The pull request body contains `Closes #<issue>`, so merging closes the issue.
- Keep the task's card current on the GitHub Projects board: set it to In progress when work starts and to Review
  when the pull request opens. Merging closes the issue, and the board's workflow moves the card to Done.
- Each task's pull request also ticks that task's checkboxes in its plan, so the plan shows how far the phase has
  got. `docs/getting-started.md` explains how a fresh session finds where work stopped.
- A pull request merges only after CI passes, so `main` stays green.

## The owner's standing rules

They hold on every task.

- **An agent never merges or closes a pull request** and never works around branch protection. The owner merges.
- **A remote branch** is deleted only on the owner's explicit yes.
- **Never a bare `git stash`:** worktrees share the stash.
- **No `sudo` and no Homebrew install** by an agent.
- **`gh workflow run`** only with the owner's go-ahead; a larger, paid runner never without it.
- **A failed CI run is read before it is rerun.**
- **OrbStack** (the Mac's Docker) is started or stopped only on the owner's word.
- **Never `docker compose down -v` without the owner's word:** it wipes the stack's data. `docs/local-stack.md` says
  when the stack needs it and what is lost.
- **Other projects on the Mac are never touched.** Never stop, restart or remove a container of `sql-labs`,
  `azure-local`, `skycast`, `bilet` or `r2gaps`.

## Rules that hold everywhere

Design:

- Each service reads and writes only its own database. It learns about other services' data through their APIs and
  Kafka events.
- Publish every event through the transactional outbox, and make every consumer idempotent.
- A service validates tokens with `AddNewStoreAuth` and calls another service only through `AddServiceClient`
  (ADR 0012).
- Each service enforces its own permissions with authorization policies, in addition to the gateway's token check.
- Record any choice with a real trade-off as a decision record in `docs/adr/`. Check each claim about an alternative
  against its documentation before writing it, and link the page.
- When a change affects something the design describes, update the README or the document in `docs/` that describes
  it in the same change.

Secrets and checks:

- **No secret value in git, a values file included.** `.claude/rules/cluster.md` has the secret store and the only
  exceptions; `.claude/rules/local-stack.md` has where the local stack's fixed credentials may appear.
- **The same tests, unchanged.** A check moves to the cluster by changing where it looks, not what it asserts. A
  threshold changes only with measurements and the owner's word.

## On the Mac

The rules for running anything on the owner's Mac.

- **Compose is the daily stack; the cluster is for a session.** Compose and the cluster never run at the same time:
  they use the same ports and the same memory. `deploy/kind/up.sh` refuses to start while the Compose project
  `newstore` has running containers.
- **One task at a time owns the Mac's cluster;** the plan says which. A task that does not own it checks its work
  with `helm lint`, `helm template`, kubeconform and the kind jobs in CI, where every pull request gets a cluster of
  its own.
- **Only one of the tasks that run in parallel may start the Compose stack on the Mac;** the plan says which.
- **The cluster belongs to the checkout that created it:** its control plane node bind-mounts that checkout's
  `deploy/kind/kubeadm-patches` (`up.sh` prints the path; ADR 0028). To work from another checkout or before deleting
  a worktree, recreate the cluster from the checkout you keep: `down.sh` there, then `up.sh` from the one you keep.
- **Nothing is installed on the Mac for the cluster** beyond kind, Helm and kubectl. Any other tool (kubeconform, k6)
  runs in a container or as a chart in the cluster.
- **No browser on the Mac** (the owner's rule): the browser tests in `tests/e2e` run in CI only.
- **Memory is budgeted in both stacks,** so a new container or pod needs room made for it first:
  `.claude/rules/local-stack.md` for Compose, `.claude/rules/cluster.md` for the cluster.

## Commands

- Build: `dotnet build NewStore.slnx`
- Test everything: `dotnet test --solution NewStore.slnx` (needs Docker running, for Testcontainers)
- One test: `dotnet test --project tests/Catalog.Tests --filter-method "*<TestName>"`
- Start the local stack: `docker compose up -d --wait`. Stop it: `docker compose down`.
- Every other command: `docs/commands.md`.

## A change that adds something

A rule often sits in another area than the file you start in. Each row names rules that exist; the last column is
where they are (a bare name is a file in `.claude/rules/`).

| You add | It also needs | Rules in |
|---|---|---|
| a service | the next port numbers, a memory limit, `init: true`, a role and database, a Dockerfile, a line in `NewStore.slnx`, a chart, budget room | `local-stack.md`, `dotnet.md`, `cluster.md` |
| a call from one service to another | `AddServiceClient`; a line in the callee's `callers` and in `deploy/kind/paths.txt` | `cluster.md` |
| an event, a topic or a consumer | the outbox and the inbox; the smallest topic's partition count caps the consumer's autoscaler | `messaging.md`, `cluster.md` |
| a background loop | a test that runs two hosts on one database | `dotnet.md` |
| a public path or a gateway route | an `HTTPRoute` in the service's chart; a rate limiter policy for a scarce or costly action | `front-door.md` |
| a proxy, a trusted network or a read of the client's address | forwarded headers believed only from the listed ones; never `ASPNETCORE_FORWARDEDHEADERS_ENABLED` | `front-door.md` |
| a database, a role or a realm client | a database is a row in `postgres.roles`; a Compose stack from before the change needs fresh volumes | `cluster.md`, `docs/local-stack.md` |
| a pod, a container or more memory | room in the budget, made first | `local-stack.md`, `cluster.md` |
| a metric, a span or a dashboard | fixed tags, `NewStore.<Something>` names, `check-dashboards.sh` | `telemetry.md` |
| a project reference or a package | the `.csproj` in each Dockerfile that needs it; the version in `Directory.Packages.props` | `dotnet.md` |
| a version pin or an image tag | `deploy/kind/versions.env` and nowhere else; exact tags and arm64 in `compose.yaml` | `cluster.md`, `local-stack.md` |
| a newer .NET SDK or runtime | the SDK, the `aspnet` image tag and the packages together | `dotnet.md` |

## Before you touch an area, read its files

The rules of one area are in `.claude/rules/`. Claude Code loads a rules file by itself when you read or edit a file
its paths match. It does not when you only run commands, list or search, or edit with `sed`, and another tool never
does. Then open the rules file yourself, before you change or run anything in its area.

| Rules file | Paths it covers | Read it by hand when you |
|---|---|---|
| `.claude/rules/dotnet.md` | `src/`; C# and project files in `tests/`; `Directory.*.props`, `global.json`, `NewStore.slnx`, `.config/` | write C#, a test or a project file, or change the SDK |
| `.claude/rules/messaging.md` | C# in `src/Services/`; `src/Shared/Messaging/` and `Contracts/`, the health checks, `tests/Messaging.Tests/` | publish or consume a Kafka message, or touch readiness |
| `.claude/rules/front-door.md` | `src/Gateway/`, its tests and chart, `web/nginx/`, hubs, tracking, `compose*.yaml`, two chart templates | change a route, a public path, Nginx, a hub or a proxy |
| `.claude/rules/telemetry.md` | C# in `src/`; `web/nginx/`, `deploy/compose/`, `deploy/helm/addons/`, the Gateway template, `tests/smoke/telemetry.sh` | add a metric, a span or a dashboard |
| `.claude/rules/local-stack.md` | `compose*.yaml`, `deploy/compose/`, Dockerfiles, `web/nginx/`, `appsettings*.json`, the realm file | change a container, a port, a credential or a mounted file |
| `.claude/rules/cluster.md` | `deploy/kind/`, `deploy/helm/`, `.github/`, `tests/smoke/`, `tests/load/` | change a chart, a kind script, a workflow, a pin, a smoke test or a load test |
| `.claude/rules/web.md` | `web/`, `tests/e2e/` | change the web app or a browser test |

The how-to and the reference. Nothing loads these: open the one you need.

| Document | Read it before you |
|---|---|
| `docs/commands.md` | run a command this file does not list |
| `docs/local-stack.md` | start, stop or wipe the Compose stack, or look for a port, the certificate or Grafana |
| `deploy/kind/README.md` | run a script of the cluster, reach it or undo something on it |
| `tests/load/README.md` | run a load test or touch one of its bounds |
| `tests/e2e/README.md` | change a browser test |
| `web/ARCHITECTURE.md`, `web/README.md` | write a page of the web app, or run it |
| `docs/getting-started.md` | start or resume a phase |
| `docs/adr/` | ask why a rule is as it is; each rule names its record |

Sections this file used to hold, for a plan or a record that cites one by name:

- "Architecture rules": the first two and the last four bullets are under "Rules that hold everywhere"; Events and
  Streams are in `messaging.md`; Live updates and the front door in `front-door.md`; traces and metrics in
  `telemetry.md`.
- "Code" and "Tests": `dotnet.md`.
- "Local stack": the rules are in `local-stack.md`, dashboards in `telemetry.md`, the ports table and the certificate
  in `docs/local-stack.md`.
- "Cluster": the rules are in `cluster.md`, the scripts and the ports in `deploy/kind/README.md`, who may run it
  under "On the Mac".
- "Commands": `docs/commands.md` and the documents it names.
