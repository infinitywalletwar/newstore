# Start or resume a phase

This is the checklist for starting a newstore phase in a fresh Claude Code session, or picking one up where it stopped. It gives the order and who does what. The steps of each task are in that phase's plan in [`plans/`](plans/). The rules every task follows start in [`AGENTS.md`](../AGENTS.md): its last section names the rules file of each area and the how-to documents.

| Phase | Plan | Sprint note |
|---|---|---|
| 0 Foundation (done 2026-11-05) | [`2026-11-03-phase-0-foundation.md`](plans/2026-11-03-phase-0-foundation.md) | [`sprint-01.md`](sprints/sprint-01.md) |
| 1a Buy the last copy (done 2026-11-07; mock interview 2026-11-11) | [`2026-11-06-phase-1a-last-copy.md`](plans/2026-11-06-phase-1a-last-copy.md) | [`sprint-02.md`](sprints/sprint-02.md) |
| 1b Checkout (done 2026-11-13; mock interview to come) | [`2026-11-09-phase-1b-checkout.md`](plans/2026-11-09-phase-1b-checkout.md) | [`sprint-03.md`](sprints/sprint-03.md) |
| 2 Video pipeline (done 2026-11-15; the owner's checks and mock interview to come) | [`2026-11-14-phase-2-video-pipeline.md`](plans/2026-11-14-phase-2-video-pipeline.md) | [`sprint-04.md`](sprints/sprint-04.md) |
| 3 Delivery tracking (done 2026-12-05; the owner's by-hand check passed 2026-12-06, and the mock interview ran 2026-12-05 and 2026-12-06) | [`2026-11-24-phase-3-delivery.md`](plans/2026-11-24-phase-3-delivery.md) | [`sprint-05.md`](sprints/sprint-05.md) |
| 4 Front door and monitoring (done 2026-12-08; the owner's checks and mock interview to come) | [`2026-12-06-phase-4-front-door.md`](plans/2026-12-06-phase-4-front-door.md) | [`sprint-06.md`](sprints/sprint-06.md) |
| 5 Kubernetes (built 2026-12-23; not done: the drain proof (`kind-drain`, started by hand since 2026-12-30, #333), which failed six nights in three ways, #258 among them, and Compose's nightly browser run must each pass once on `main`, then the owner's checks and the mock interviews) | [`2026-12-10-phase-5-kubernetes.md`](plans/2026-12-10-phase-5-kubernetes.md) | [`sprint-07.md`](sprints/sprint-07.md) for waves A to C; [`sprint-08.md`](sprints/sprint-08.md) for waves D and E |

## Already decided

- Execution: the `code-writer` agent in `~/.claude/agents/code-writer.md` builds each task. The main session coordinates, reviews the agent's work, and asks you before anything leaves the Mac. From Phase 1a on, independent tasks run in parallel, each agent in its own git worktree and branch.
- The repository is public: `infinitywalletwar/newstore`. The commit identity is set for this repository only.
- You merge every pull request. Claude never merges, closes or deletes for you.

## 1. Check the Mac

| Check | Command | Expected |
|---|---|---|
| .NET 10 SDK | `dotnet --list-sdks` | a line starting with `10.0.405` |
| Docker is running, on arm64 | `docker version --format '{{.Server.Arch}}'` | `arm64` (Docker runs on OrbStack) |
| gh account and scopes | `gh auth status` | account `infinitywalletwar`, with `project`, `repo` and `workflow` among the scopes |
| Tools | `command -v jq curl nc` | three paths |
| Node, for the web app (from Phase 1b) | `node --version` | `v26.12.1` or later: `web/package.json` asks for `>=26.12.1`, the version CI uses |
| FFmpeg, for Media's tests (from Phase 2) | `ffmpeg -version` | a first line starting with `ffmpeg version`; the owner installs it with `brew install ffmpeg` |
| kind, Helm and kubectl (from Phase 5) | `kind version`, `helm version --short`, `kubectl version --client` | `kind v0.33.0`, `v4.3.2`, and a client `v1.33.9`. Nothing else is installed for Phase 5: any other tool runs in a container. |
| Room for the cluster (from Phase 5) | `docker compose ls` and `docker ps` | The Compose project `newstore` is not running: the cluster uses the same ports and the same memory. Other projects' containers stay as they are (`AGENTS.md`, "The owner's standing rules", names them). |

If gh is missing a scope, Claude runs `gh auth refresh -h github.com -s <scope>` in the background and passes on the one-time code it prints. Approve the code at https://github.com/login/device while the browser is signed in as `infinitywalletwar`. Typing `! gh auth refresh` in the prompt fails, because the command needs an interactive terminal.

## 2. Read before building

The roadmap's learning loop says to read the stage's topics before the phase starts. They're in `~/Dev/stdy/roadmap/`. If you'd rather read as you go, read each task's topics before you review its pull request.

**Phase 5** reads Stage 5 topics 01 to 08: Cluster and workloads, Probes and graceful shutdown, Rollouts and zero downtime, Resources and autoscaling, Configuration and secrets, Networking, Jobs and Helm, and Troubleshooting (`stage-5-kubernetes/`). The stage's labs (`stage-5-kubernetes/labs/`) use the same three-node kind cluster. Three subjects the plan leans on are added to topics 01, 05 and 04 while wave A runs: operators and stateful workloads, External Secrets, and KEDA. Sprint 7's mock interview covers topics 01, 05, 06 and 07; sprint 8's covers 02, 03, 04 and 08.

**Phase 4** read Stage 4 topics 01, 02, 04 and 05: Reverse proxy and API gateway, Rate limiting, OpenTelemetry across async boundaries, and Metrics, logs and Grafana (`stage-4-front-door-and-monitoring/`). Topic 03, Caching with HybridCache, was read for Phase 1a. `proxy-chain.html` and `proxy-in-production.html` in the roadmap's root go with its Task 4.

**Phase 3** read Stage 3 topics 01 to 03: Real-time on the web and SignalR, Scaling SignalR, and High-frequency events: a stream versus an event (`stage-3-delivery-tracking/`). Its tasks also point back to Stage 1's saga and idempotent-consumer topics and Stage 2's lease.

**Phase 2** read Stage 2 topics 01 to 03: S3 and presigned URLs, Background processing and resumable work, and Large files and streaming (`stage-2-video-pipeline/`). **Phase 1b** read Stage 1 topics 08 to 13: Sagas, OAuth 2.0, OIDC and JWT, Async/await in depth, Authorization policies, API gateway with YARP and Resilience. **Phase 1a** read Stage 1 topics 01 to 07 and Stage 4's caching with HybridCache. **Phase 0** read Stage 0 topics 01 to 09. Each plan's task headings say which topic goes with which task.

## 3. Start the session

Start Claude Code in `~/Dev/stdy`, not in `example/newstore`, because Claude's memory for this project belongs to that folder. Then paste one of:

```text
Start Phase 5 of newstore. Follow example/newstore/docs/getting-started.md.
```

```text
Continue Phase 5 of newstore from where we stopped.
```

## 4. Who does what

| Step | Claude | You |
|---|---|---|
| The plan | Writes the phase's plan and opens a pull request for it. | Read it, ask about anything unclear, and merge it. |
| Each task | Builds it on its own branch, keeps its card on the board current, and opens a pull request with the walkthrough. | Read the pull request, ask about anything unclear, run it if you like, and merge it once CI is green. For the hard parts, make the small change the walkthrough suggests. |
| Parallel tasks | Runs them at the same time in separate worktrees. Only one of them may start the Compose stack on the Mac; the plan says which. In Phase 5 the same holds for the kind cluster: one task at a time uses it, and the others check their work in CI. Both rules are in `AGENTS.md`, "On the Mac". | Expect several pull requests at once. Merge them one at a time; Claude merges `main` into the others after each. |
| End of phase | Gives a five-question mock interview on the phase's topics, then runs its own retro on how the agent worked. | Answer in your own words, then fill in Review and Retro in the sprint note. |

Serial tasks start only after you merge the previous one. A phase is done when the checks in the plan's last section, "… is done when", all pass.

## Follow the work

The working files live in `example/newstore/.superpowers/sdd/<plan name>/`. Git ignores that folder, and Claude deletes it when the phase is done.

| Where | What it shows |
|---|---|
| The agent's row below the prompt | The agent working live. Select the row with ↑ or ↓ and press Enter to read its transcript; Esc goes back. |
| `task-<N>-report.md` | The task's steps, each added when it passes, with its commit. Test output and concerns follow below the list. |
| `task-<N>-pr.md` | The walkthrough that becomes the pull request description. |
| `progress.md` | One line per event across the phase: a task started, its review result, its pull request opened, merged, and every ruling Claude made on its own. Claude keeps it. |
| `~/.claude/scripts/agent-usage` | What each agent run spent: requests, tokens, how much came from the cache, the cost at API prices, and the largest tool outputs. It works while the agent is still running. When a task finishes, Claude adds its one-line summary (`--line`) to `progress.md`. |
| The plan's checkboxes, the pull requests and the board | The record that stays after the folder is deleted. |

At the end of the phase, `agent-usage --type code-writer` lists every run. Read it next to the review findings in `progress.md` to decide what to change in `code-writer.md`, `AGENTS.md` or a rules file in `.claude/rules/` before the next phase, and record the changes in the sprint retro.

## Pick up where we stopped

If you only closed Claude Code, run `claude --continue` in `~/Dev/stdy`. That reopens the session, and Claude can resume the same agent with its history.

In a new session, again started in `~/Dev/stdy`, paste the "Continue" prompt above. Claude finds the place from these:

- **`gh pr list --repo infinitywalletwar/newstore`:** an open pull request means that task is waiting for your review.
- **`progress.md` and the task reports:** the last lines of `progress.md` name the tasks in flight, and each task's report lists the steps already done. A new agent continues from the first step that isn't.
- **The plan's checkboxes:** each task's pull request ticks its own steps.
- **The board:** the cards in In progress or Review are the current tasks.
- **Worktrees:** `git worktree list` shows a parallel task's checkout if its agent was interrupted.
