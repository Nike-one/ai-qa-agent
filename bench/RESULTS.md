# Phase 1 benchmark: Obscura vs Chromium

Obscura 0.2.7 (`obscura serve`, connected with `chromium.connectOverCDP`) vs Playwright 1.65.1's default headless Chromium (`chromium.launch()`, which runs `chrome-headless-shell` 159.0.8154.6). Both ran in the same `ai-qa-agent` container: 4 CPUs, 4 GiB memory limit, no swap. Local pages came from a Node static server on 127.0.0.1 inside the container. Each cell is 1 warm-up + 5 measured runs, the browsers go in alternating order, and every browser is closed and checked for leftover processes after each run. Re-run with `docker compose run --rm bench`.

## Verdict

**Obscura wins on everything local: startup, engine speed, memory and parallel load. The margin is biggest on memory.** Chromium wins on the real remote site and on API coverage.

| What | Obscura | Chromium | Winner, by how much (medians) |
|---|---|---|---|
| Startup to blank page | 39.5 ms | 86.8 ms | Obscura, **2.2× faster** |
| light.html goto→load | 17.7 ms | 27.2 ms | Obscura, **1.5× faster** |
| heavy.html goto→load (5,111 elements, 250 JS-built rows) | 115.5 ms | 192.9 ms | Obscura, **1.7× faster** |
| RAM idle (PSS) | 29.9 MB | 165.3 MB | Obscura, **5.5× less** (12× by raw RSS) |
| RAM after heavy.html (PSS) | 54.5 MB | 226.8 MB | Obscura, **4.2× less** (8.3× by raw RSS) |
| 10 parallel browsers on heavy.html: wall time | 514 ms | 1,350 ms | Obscura, **2.6× faster** |
| 10 parallel browsers: container peak above baseline | 188 MB | 1,024 MB | Obscura, **5.4× less** (about 19 MB vs 102 MB per extra browser) |
| Remote herokuapp login, goto→load | 4,441 ms | 3,100 ms | **Chromium, 1.43× faster** |
| Remote: network up to responseEnd of the main document | 857 ms | 617 ms | **Chromium**, 240 ms sooner |

What this means for the agent:
- **Parallel agents:** at 10 at once, Chromium peaked at about 1.15 GB of container memory and Obscura at about 0.33 GB. Extrapolating linearly, the 4 GB limit allows roughly 35 Chromium instances and well over 100 Obscura instances. That counts memory only: with 4 CPUs, CPU will run out first. Neither came close to the guard at N=10.
- **Engine work on a page that's already loaded is faster in Obscura.** On the remote site, though, Obscura's network side loses. Its first response arrives later, and it fetches more subresources (every font fallback; see below). Those losses outweigh the engine advantage, so for slow real-world sites the end-to-end time favours Chromium.
- **Variance:** Obscura's 5-way parallel wall time varied a lot (286–640 ms) but was still under Chromium's best run (695 ms). One Chromium heavy.html run was an outlier at 66.7 ms (DOMContentLoaded at 46 ms against ~187 ms normally). The median is unaffected.

## What Obscura failed to do or did differently

1. **`HTMLTableElement.createTHead()` is missing.** It throws `TypeError: table.createTHead is not a function`; `createTBody()` and `insertRow`/`insertCell` work. The first version of heavy.js used it, so under Obscura the script died at line 23 and none of the table was built (2,348 elements vs 5,111). The load *looked* 4× faster but was invalid. heavy.js now uses `createElement('thead')`, and the benchmark records page JS errors and checks that both browsers build an identical DOM (table below). **For QA, this means a page can silently render differently in Obscura. Always check JS errors.**
2. **No Navigation Timing Level 2 and no Resource Timing.** `performance.getEntriesByType('navigation')` and `('resource')` return 0 entries. Only the legacy `performance.timing` is filled in, and only partly: it has `navigationStart`, `fetchStart`, `responseEnd`, `domInteractive`, `domContentLoadedEventEnd` and `loadEventStart/End`. It has no `domainLookup*`, `connect*`, `requestStart` or `responseStart`. So test 5 can split network vs processing from the legacy fields, but it can't break the network part down further (DNS/TLS/TTFB), and it can't time individual subresources.
3. **CDP network events arrive only after the page has loaded.** Playwright's `request` / `requestfinished` events for all 16 requests came in a burst after `load`, each with start = end. Request timing from Playwright is useless with Obscura, and request interception or `waitForResponse`-style waits may behave differently. That needs testing in Phase 2.
4. **It downloads more on the remote page:** 16 requests vs Chromium's 14. It fetched `fontawesome-webfont.woff2`, `.woff` *and* `.ttf`, plus `atkinson-hyperlegible-mono`, which Chromium never requested. It also never sent the Optimizely `log.optimizely.com/event` beacon that Chromium sends. The extra font downloads probably explain part of its slower remote "processing" time. That time includes subresource downloads in both browsers, so it is not pure engine time.
5. **Its identity isn't consistent.** `browser.version()` reports `145.0.0.0`. Page requests went out with a *Windows* Chrome User-Agent, but `fetch()` from inside the page used an *X11 Linux* one. Anti-bot systems can detect that mismatch.
6. **It needs `--allow-private-network` to load 127.0.0.1 pages.** That's SSRF protection, on by default. Testing local apps needs the flag. Otherwise launch options were default (plus `--quiet`, which only hides logs).

## Method notes

- **Startup:** from the launch call (spawning `obscura serve` and waiting for its `--ready-file`, or `chromium.launch()`) until `newContext()` + `newPage()` resolve.
- **Engine speed:** wall time of `page.goto(url, { waitUntil: 'load' })` measured in Node, with a fresh browser each run. The in-page `loadEventEnd` column agrees within about 5 ms.
- **RAM:** the sum over all descendants of the bench Node process (the browser process tree), from `ps`, taken 1 s after startup or after load. PSS comes from `/proc/<pid>/smaps_rollup`.
- **Parallel:** N browsers launched with `Promise.all`; each opens heavy.html. Container memory is sampled every 10 ms. The cgroup's own `memory.peak` can't be reset by a non-root process, and the baseline (~115–145 MB: Node, Playwright, page cache) is subtracted in the "above baseline" column.
- **Noise:** this is a shared 4-core VPS (n8n idles alongside). Absolute numbers will vary; the ratios were stable across runs.

## Results

<!-- tables:start (generated by bench/run.ts) -->
_Generated 2026-11-30T17:35:21.009Z — 5 measured runs + 1 warm-up per cell (warm-up discarded). Values in ms or MB: median | min | max._

### 1. Startup (launch → connected → blank page ready, ms)

| Browser | median | min | max |
|---|---|---|---|
| obscura | 39.5 | 37 | 53.3 |
| chromium | 86.8 | 82.1 | 100.6 |

Median Obscura ÷ Chromium = 0.46×.

### 2. Engine speed (page.goto → load event, local fixture, ms)

| Page | Browser | wall median | min | max | in-page loadEventEnd median |
|---|---|---|---|---|---|
| light.html | obscura | 17.7 | 17.2 | 18.4 | 14 |
| light.html | chromium | 27.2 | 24.1 | 32.1 | 24.8 |
| heavy.html | obscura | 115.5 | 112.5 | 115.7 | 110 |
| heavy.html | chromium | 192.9 | 66.7 | 222.9 | 188.8 |

- light.html, median wall: Obscura ÷ Chromium = 0.65×.
- heavy.html, median wall: Obscura ÷ Chromium = 0.6×.

### 3. RAM of the browser process tree (MB, median (min–max))

| Browser | idle RSS | idle PSS | after heavy.html RSS | after heavy.html PSS | processes (idle / heavy) |
|---|---|---|---|---|---|
| obscura | 30.6 (30.6–30.6) | 29.9 (29.8–29.9) | 55.3 (55.2–56.5) | 54.5 (54.3–55.7) | 1 / 1 |
| chromium | 380.1 (380–380.2) | 165.3 (165.2–165.4) | 459.1 (458–471.2) | 226.8 (226.3–239) | 6 / 6 |

RSS is the plain sum from `ps` (counts shared pages once per process, so it overstates multi-process Chromium). PSS splits shared pages fairly between processes.

### 4. Parallel: N separate browsers, each opening heavy.html at once

| N | Browser | wall ms median (min–max) | peak container MB median (min–max) | peak above baseline MB | peak anon MB | tree RSS when all loaded MB | failures |
|---|---|---|---|---|---|---|---|
| 1 | obscura | 155.9 (151.6–156.5) | 132.1 (131.8–132.6) | 16.8 | 126.7 | 54.3 | 0 |
| 1 | chromium | 295.2 (282.8–326.7) | 211.6 (210.4–218.5) | 96.5 | 195.8 | 454.5 | 0 |
| 5 | obscura | 438.6 (285.7–640.3) | 206.5 (204.5–208.1) | 90.5 | 197 | 276 | 0 |
| 5 | chromium | 1066.3 (694.8–1317.8) | 618.1 (598.9–643.6) | 502.4 | 561.2 | 2291.7 | 0 |
| 10 | obscura | 514.3 (498.9–561.6) | 329.3 (306.1–332.3) | 188.2 | 314.7 | 558.3 | 0 |
| 10 | chromium | 1350.1 (1324.7–1363.7) | 1150.5 (1139.3–1191.4) | 1023.5 | 1037.7 | 4613.8 | 0 |

Wall time runs from the first launch call until every page has fired `load` (startup included). Container memory is cgroup `memory.current` sampled every 10 ms (includes page cache); anon is `memory.stat` anon (process heap/stack only).

### 5. Remote page breakdown (https://the-internet.herokuapp.com/login, ms)

| Browser | timing API | network (0 → responseEnd) | processing (responseEnd → loadEventEnd) | loadEventEnd | wall goto→load |
|---|---|---|---|---|---|
| obscura | performance.timing (legacy) | 857 (848–873) | 3576 (3332–5012) | 4434 (4189–5885) | 4441.3 (4195.8–5891.7) |
| chromium | PerformanceNavigationTiming | 617.1 (570.5–628.6) | 2477.8 (2148–7178.2) | 3094.9 (2718.5–7806.8) | 3099.6 (2721.3–7810.1) |

### Rendering check (first measured run; both browsers must build the same DOM for the timings to be comparable)

| Page | Browser | title | elements | order rows (JS-built) | buttons | page JS errors (all runs) |
|---|---|---|---|---|---|---|
| light.html | obscura | Login (light fixture) | 24 | – | 1 | none |
| light.html | chromium | Login (light fixture) | 24 | – | 1 | none |
| heavy.html | obscura | Catalog (heavy fixture) | 5111 | 250 | 500 | none |
| heavy.html | chromium | Catalog (heavy fixture) | 5111 | 250 | 500 | none |

Same DOM in both browsers: light.html yes, heavy.html yes.

Leftover processes after close: none (checked after every run).
<!-- tables:end -->
