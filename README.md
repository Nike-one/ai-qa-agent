# AI QA Agent

Phase 0: Playwright + Obscura in one Docker image. Nothing runs on the host and no ports are published.

## Pinned versions

| Component | Version |
|---|---|
| Obscura | `v0.2.7` (commit `0ecc41770da5c5300227dd83a15bfa1e5100d5d4`), prebuilt `obscura-aarch64-linux.tar.gz`, sha256 checked during the build |
| Base image | `mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579` (Node 26.13.1) |
| npm | `@playwright/test` 1.65.1, `typescript` 7.0.2, `@types/node` 26.6.11 (exact, locked) |

To bump Obscura, change `OBSCURA_VERSION` and `OBSCURA_SHA256` in the `Dockerfile` (and the build arg in `docker-compose.yml`). To bump Playwright, change the npm version and the base image tag and digest together.

## Run

```bash
mkdir -p output                       # create it as your user, before compose does it as root
docker compose build
BROWSER=obscura  docker compose run --rm qa
BROWSER=chromium docker compose run --rm qa
docker compose run --rm qa npx tsc --noEmit   # typecheck
```

`src/snapshot.ts` opens the target URL (default `https://the-internet.herokuapp.com/login`, override with `TARGET_URL`). It prints `page.locator('body').ariaSnapshot()` and writes it to `output/snapshot-<browser>.txt` together with the load time (`page.goto` until `load`, in ms).

- `obscura`: starts `obscura serve` on 127.0.0.1:9222 inside the container with a random per-run `OBSCURA_CDP_TOKEN`, then connects with `chromium.connectOverCDP`.
- `chromium`: Playwright's bundled Chromium via `chromium.launch()`.

The container runs as `HOST_UID:HOST_GID` (default 1001:1001). It has a 4 GB memory limit and no swap.
