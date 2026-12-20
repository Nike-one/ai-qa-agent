# AI QA Agent

Phase 0: Playwright with Chromium in one Docker image. Obscura is parked till Obscura 1.x, so it is not in the image. Nothing runs on the host and no ports are published.

## Pinned versions

| Component | Version |
|---|---|
| Obscura | Parked till Obscura 1.x, not in the image. Last used: `v0.2.7` (commit `0ecc41770da5c5300227dd83a15bfa1e5100d5d4`), prebuilt `obscura-aarch64-linux.tar.gz` (aarch64 only), sha256 `4ee0aeeb38fa8bb2cb004ba104abe1c79f1bdfd02f51672c694e8234a5ae0e5c` |
| Base image | `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579` (Node 26.13.1) |
| npm | `@anthropic-ai/sdk` 1.23.0, `openai` 7.80.0, `@playwright/test` 1.65.1, `typescript` 7.0.2, `@types/node` 26.6.11 (exact, locked) |

To bump Playwright, change the npm version and the base image tag and digest together.

## Run

```bash
mkdir -p output                       # create it as your user, before compose does it as root
docker compose build
QA_BROWSER=chromium docker compose run --rm qa
docker compose run --rm qa npx tsc --noEmit   # typecheck
```

`src/snapshot.ts` opens the target URL (default `https://the-internet.herokuapp.com/login`, override with `TARGET_URL`). It prints `page.locator('body').ariaSnapshot()` and writes it to `output/snapshot-<browser>.txt` together with the load time (`page.goto` until `load`, in ms).

- `obscura`: parked till Obscura 1.x; the image has no Obscura binary, so this fails until it is added back. The code starts `obscura serve` on 127.0.0.1:9222 inside the container with a random per-run `OBSCURA_CDP_TOKEN`, then connects with `chromium.connectOverCDP`.
- `chromium`: Playwright's bundled Chromium via `chromium.launch()`.

The container runs as `HOST_UID:HOST_GID` (default 1000:1000, the Codespace user). On a Linux host where `id -u` is not 1000, put `HOST_UID` and `HOST_GID` in `.env` so files in `output/` stay owned by you. Docker Desktop on Mac and Windows maps ownership, so no change is needed there. It has a 4 GB memory limit and no swap.

## LLM client

`src/llm/client.ts` exports `complete(prompt)`, which returns the reply `text` and the `model` that answered. `LLM_PROVIDER` picks the model: `anthropic` (Claude Haiku 5.5) or `openai` (GPT-6 Luna). There is no default, and any other value is an error. Output is capped at 16,000 tokens unless the caller passes its own limit. Each attempt times out after 60 s and a failed call is retried once. Provider, model, tokens and time are logged to stderr. Keys: see [CONTRIBUTING.md](CONTRIBUTING.md#secrets).

```bash
npm test                                      # no real API calls
docker compose run --rm qa npm run smoke:llm  # one real, paid call to each provider; ignores LLM_PROVIDER
```

## Benchmark (Phase 1)

```bash
docker compose run --rm bench
```

Parked with Obscura: the bench runs both Obscura and Chromium, so it needs the Obscura binary and does not run on the current image. When Obscura reaches 1.x, add the binary back and re-run it to compare the first stable release against these results.

Compares Obscura and Chromium on startup, engine speed, RAM, parallel load (N = 1, 5, 10) and a remote page's network/processing split. The local fixtures in `bench/fixtures/` are served from 127.0.0.1 inside the container. It writes `bench/results.json` and refreshes the tables in `bench/RESULTS.md`; the verdict text there is kept. It takes about 2 minutes. Optional env vars: `BENCH_RUNS` (default 5), `BENCH_PARALLEL` (default `1,5,10`), `BENCH_MEM_GUARD` (bytes; default 87.5% of the container limit, at which a parallel run is killed and reported as aborted).

## How this project is run

This project is run the way a product team runs its work, even though one person builds it. Every code change starts as a ticket in a Jira project (key `AIQA`), is built on its own branch cut from `develop`, goes through a pull request and a review, and is closed only after it is released to `main` at the end of the sprint. The Jira site is private, so this section shows how the work flows.

```mermaid
flowchart TD
    A[To Do] --> B[In Analysis]
    B --> C[Ready for Development]
    C --> D["In Development<br/>feature branch AIQA-n-short-name, cut from develop"]
    D --> E["Ready For Test<br/>PR to develop opened, label claude-verify"]
    E --> F["In Test<br/>PR reviewed against acceptance criteria"]
    F -- gaps found --> D
    F -- passes --> G["Ready for release<br/>PR approved, merged to develop"]
    G -- "sprint-end release PR develop → main" --> H[Done]
```

- **Branches:** `main` is production and only changes at a release. `develop` collects approved work during the sprint. Every feature branch is cut from `develop`, and its PR targets `develop`.
- **Sprints:** one-week sprints, Friday to Thursday, with one release per week. At the end of each sprint, one release PR from `develop` to `main` is merged, and every ticket in Ready for release moves to Done with a release comment. Anything not yet in Ready for release carries over to the next sprint.
- **Planning:** work is split into epics and tasks, and every task is estimated in story points. Sprint size is set by points, not by ticket count.
- **Traceability:** the ticket key goes in the branch name, the commit message and the PR title, and the GitHub for Jira app links them back to the Jira ticket. See [CONTRIBUTING.md](CONTRIBUTING.md) for the exact format.
- **Review:** a ticket in Ready For Test gets the `claude-verify` label, which asks an AI reviewer (Claude) to check the PR against the ticket's acceptance criteria. It either comments the gaps and sends the ticket back to In Development, or comments that the PR is approved, merges it into `develop` and moves the ticket to Ready for release. Nothing reaches `main` until the sprint-end release.

### Screenshots

Sprint board, with tickets moving through the workflow:

![Jira sprint board](docs/jira-board.png)

Sprint backlog, with each ticket's epic, status and story points:

![Jira sprint backlog](docs/jira-sprint-backlog.png)

One ticket (AIQA-17) with its acceptance criteria, the reviewer's comments and the linked PR:

![Jira ticket with linked PR](docs/jira-ticket.png)
