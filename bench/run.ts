// Phase 1 benchmark: Obscura vs Playwright Chromium, inside the ai-qa-agent container.
//
//   docker compose run --rm bench
//
// Writes bench/results.json (raw numbers) and refreshes the generated tables in bench/RESULTS.md.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';

const BENCH_DIR = import.meta.dirname;
const FIXTURES_DIR = path.join(BENCH_DIR, 'fixtures');
const RESULTS_JSON = path.join(BENCH_DIR, 'results.json');
const RESULTS_MD = path.join(BENCH_DIR, 'RESULTS.md');

const RUNS = Number(process.env.BENCH_RUNS ?? 5);
const WARMUP = 1;
const SETTLE_MS = 1_000;
const PARALLEL_NS = (process.env.BENCH_PARALLEL ?? '1,5,10').split(',').map(Number);
const REMOTE_URL = 'https://the-internet.herokuapp.com/login';
const OBSCURA_BIN = process.env.OBSCURA_BIN ?? 'obscura';
// Stop a test before the container's 4 GiB limit triggers the OOM killer.
const CGROUP_DIR = '/sys/fs/cgroup';
const MEM_LIMIT = readCgroupNumber('memory.max');
const MEM_GUARD = Number(process.env.BENCH_MEM_GUARD ?? Math.floor((MEM_LIMIT ?? 4 * 1024 ** 3) * 0.875));

type Kind = 'obscura' | 'chromium';
const KINDS: Kind[] = ['obscura', 'chromium'];

interface Stats { median: number; min: number; max: number; runs: number[]; warmup: number[] }

// ---------------------------------------------------------------- helpers

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const now = () => performance.now();
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

function stats(values: number[], warmup: number[] = []): Stats {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { median: round(median), min: round(sorted[0]), max: round(sorted[sorted.length - 1]), runs: values.map((v) => round(v)), warmup: warmup.map((v) => round(v)) };
}

// Alternate which browser goes first on every run.
const orderFor = (run: number): Kind[] => (run % 2 === 0 ? KINDS : [...KINDS].reverse());

function readCgroupNumber(file: string): number | undefined {
  try {
    const value = readFileSync(path.join(CGROUP_DIR, file), 'utf8').trim();
    return value === 'max' ? undefined : Number(value);
  } catch {
    return undefined;
  }
}

function readCgroupAnon(): number | undefined {
  try {
    const line = readFileSync(path.join(CGROUP_DIR, 'memory.stat'), 'utf8').split('\n').find((l) => l.startsWith('anon '));
    return line ? Number(line.split(' ')[1]) : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- process tree (ps)

interface Proc { pid: number; ppid: number; rssKb: number; stat: string; comm: string }

function descendants(root = process.pid): Proc[] {
  const ps = spawnSync('ps', ['-e', '-o', 'pid=,ppid=,rss=,stat=,comm='], { encoding: 'utf8' });
  const procs: Proc[] = ps.stdout.trim().split('\n').map((line) => {
    const [pid, ppid, rss, stat, ...comm] = line.trim().split(/\s+/);
    return { pid: Number(pid), ppid: Number(ppid), rssKb: Number(rss), stat, comm: comm.join(' ') };
  }).filter((p) => p.pid !== ps.pid);
  const children = new Map<number, Proc[]>();
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const out: Proc[] = [];
  const queue = [...(children.get(root) ?? [])];
  while (queue.length) {
    const p = queue.shift()!;
    out.push(p);
    queue.push(...(children.get(p.pid) ?? []));
  }
  return out;
}

function pssKb(pid: number): number {
  try {
    const line = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').split('\n').find((l) => l.startsWith('Pss:'));
    return line ? Number(line.split(/\s+/)[1]) : 0;
  } catch {
    return 0;
  }
}

interface TreeMemory { rssMb: number; pssMb: number; processes: number }

// Sum over every browser process: all descendants of this Node process.
function treeMemory(): TreeMemory {
  const procs = descendants().filter((p) => !p.stat.startsWith('Z'));
  const rss = procs.reduce((sum, p) => sum + p.rssKb, 0);
  const pss = procs.reduce((sum, p) => sum + pssKb(p.pid), 0);
  return { rssMb: round(rss / 1024), pssMb: round(pss / 1024), processes: procs.length };
}

function killTree(): void {
  for (const p of descendants()) {
    try { process.kill(p.pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

const leftovers: { test: string; kind: Kind; processes: string[] }[] = [];

// After a browser is closed, every child process must be gone within 5 s.
async function assertNoLeftovers(test: string, kind: Kind): Promise<void> {
  const deadline = Date.now() + 5_000;
  let procs = descendants().filter((p) => !p.stat.startsWith('Z'));
  while (procs.length && Date.now() < deadline) {
    await sleep(50);
    procs = descendants().filter((p) => !p.stat.startsWith('Z'));
  }
  if (procs.length) {
    leftovers.push({ test, kind, processes: procs.map((p) => `${p.pid} ${p.comm}`) });
    console.warn(`  ! ${kind} left ${procs.length} process(es) after ${test}; killing them`);
    killTree();
    await sleep(200);
  }
}

// ---------------------------------------------------------------- fixture server

async function startFixtureServer(): Promise<{ server: Server; base: string }> {
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };
  const server = createServer(async (req, res) => {
    const name = path.basename(new URL(req.url ?? '/', 'http://x').pathname);
    try {
      const body = await readFile(path.join(FIXTURES_DIR, name));
      res.writeHead(200, { 'content-type': types[path.extname(name)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture server has no port');
  return { server, base: `http://127.0.0.1:${address.port}` };
}

// ---------------------------------------------------------------- browsers

interface Handle { kind: Kind; browser: Browser; close(): Promise<void> }

let nextObscuraPort = 9300;

async function launchObscura(): Promise<Handle> {
  const port = nextObscuraPort++;
  const stateDir = await mkdtemp(path.join(tmpdir(), 'obscura-'));
  const readyFile = path.join(stateDir, 'ready');
  // --allow-private-network is required to reach the 127.0.0.1 fixture server; --quiet only silences logs.
  const proc: ChildProcess = spawn(
    OBSCURA_BIN,
    ['serve', '--host', '127.0.0.1', '--port', String(port), '--ready-file', readyFile, '--allow-private-network', '--quiet'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  proc.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2_000); });
  let exited: string | undefined;
  proc.once('exit', (code, signal) => { exited = `code=${code} signal=${signal}`; });

  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const gone = new Promise((resolve) => proc.once('exit', resolve));
      proc.kill('SIGTERM');
      await Promise.race([gone, sleep(3_000)]);
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    }
    await rm(stateDir, { recursive: true, force: true });
  };

  try {
    const deadline = Date.now() + 15_000;
    while (!existsSync(readyFile) || !readFileSync(readyFile, 'utf8').trim()) {
      if (exited) throw new Error(`obscura serve exited early (${exited}): ${stderr}`);
      if (Date.now() > deadline) throw new Error('obscura serve not ready after 15 s');
      await sleep(2);
    }
    const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}/devtools/browser`, { timeout: 15_000 });
    return {
      kind: 'obscura',
      browser,
      close: async () => {
        await browser.close().catch(() => {});
        await stop();
      },
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function launchChromium(): Promise<Handle> {
  const browser = await chromium.launch();
  return { kind: 'chromium', browser, close: () => browser.close().catch(() => {}) };
}

const launch = (kind: Kind) => (kind === 'obscura' ? launchObscura() : launchChromium());

async function openPage(kind: Kind): Promise<{ handle: Handle; page: Page }> {
  const handle = await launch(kind);
  const context = await handle.browser.newContext();
  const page = await context.newPage();
  return { handle, page };
}

// In-page Navigation Timing, relative to navigation start. null if the browser has no usable API.
interface NavTiming { api: string; responseStart: number; responseEnd: number; domContentLoadedEventEnd: number; loadEventEnd: number; raw: Record<string, number> }

async function navTiming(page: Page): Promise<NavTiming | { unsupported: string }> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await page.evaluate(() => {
      const perf = (globalThis as { performance?: Performance }).performance;
      if (!perf) return { unsupported: 'no window.performance' };
      const entries = typeof perf.getEntriesByType === 'function' ? perf.getEntriesByType('navigation') : [];
      const e = entries[0] as PerformanceNavigationTiming | undefined;
      if (e) {
        return { api: 'PerformanceNavigationTiming', responseStart: e.responseStart, responseEnd: e.responseEnd, domContentLoadedEventEnd: e.domContentLoadedEventEnd, loadEventEnd: e.loadEventEnd, raw: e.toJSON() as Record<string, number> };
      }
      const t = perf.timing;
      if (t && t.navigationStart) {
        const rel = (v: number) => (v ? v - t.navigationStart : 0);
        return { api: 'performance.timing (legacy)', responseStart: rel(t.responseStart), responseEnd: rel(t.responseEnd), domContentLoadedEventEnd: rel(t.domContentLoadedEventEnd), loadEventEnd: rel(t.loadEventEnd), raw: JSON.parse(JSON.stringify(t)) as Record<string, number> };
      }
      return { unsupported: `getEntriesByType('navigation') returned ${entries.length} entries; performance.timing ${t ? 'has navigationStart=0' : 'missing'}` };
    });
    // loadEventEnd is only filled in after the load handlers return; give it a moment.
    if ('unsupported' in result || result.loadEventEnd > 0) return result;
    await sleep(50);
  }
  return { unsupported: 'loadEventEnd stayed 0' };
}

// ---------------------------------------------------------------- tests

const log = (msg: string) => console.log(msg);

async function testStartupAndIdleRam() {
  const startup: Record<Kind, number[]> = { obscura: [], chromium: [] };
  const idle: Record<Kind, TreeMemory[]> = { obscura: [], chromium: [] };
  const warm: Record<Kind, number[]> = { obscura: [], chromium: [] };
  for (let run = 0; run < WARMUP + RUNS; run++) {
    for (const kind of orderFor(run)) {
      const t0 = now();
      const { handle } = await openPage(kind);
      const ms = now() - t0;
      await sleep(SETTLE_MS);
      const mem = treeMemory();
      await handle.close();
      await assertNoLeftovers('startup', kind);
      if (run < WARMUP) { warm[kind].push(ms); continue; }
      startup[kind].push(ms);
      idle[kind].push(mem);
      log(`  startup ${kind} run ${run}: ${round(ms)} ms, idle RSS ${mem.rssMb} MB (${mem.processes} procs)`);
    }
  }
  return { startup, idle, warm };
}

interface LoadRun { wallMs: number; nav: NavTiming | { unsupported: string }; mem?: TreeMemory; check?: Record<string, unknown>; pageErrors: string[] }

async function testLoad(url: string, label: string, withRam: boolean) {
  const runs: Record<Kind, LoadRun[]> = { obscura: [], chromium: [] };
  const warm: Record<Kind, LoadRun[]> = { obscura: [], chromium: [] };
  for (let run = 0; run < WARMUP + RUNS; run++) {
    for (const kind of orderFor(run)) {
      const { handle, page } = await openPage(kind);
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      try {
        const t0 = now();
        await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
        const wallMs = now() - t0;
        const nav = await navTiming(page);
        const check = await page.evaluate(() => ({
          title: document.title,
          elements: document.getElementsByTagName('*').length,
          orderRows: document.querySelectorAll('#orders tbody tr').length,
          buttons: document.querySelectorAll('button').length,
          lightJsRan: document.getElementById('year')?.textContent !== '',
        }));
        let mem: TreeMemory | undefined;
        if (withRam) {
          await sleep(SETTLE_MS);
          mem = treeMemory();
        }
        const result = { wallMs, nav, mem, check, pageErrors };
        (run < WARMUP ? warm : runs)[kind].push(result);
        if (run >= WARMUP) log(`  ${label} ${kind} run ${run}: ${round(wallMs)} ms${mem ? `, RSS ${mem.rssMb} MB` : ''}`);
      } finally {
        await handle.close();
        await assertNoLeftovers(label, kind);
      }
    }
  }
  return { runs, warm };
}

interface ParallelRun { wallMs: number; peakContainerMb: number; peakAnonMb: number; baselineContainerMb: number; loadedTreeRssMb: number; failures: string[] }

async function parallelOnce(kind: Kind, n: number, url: string): Promise<ParallelRun & { aborted?: string }> {
  const baseline = readCgroupNumber('memory.current') ?? 0;
  let peak = baseline;
  let peakAnon = readCgroupAnon() ?? 0;
  let aborted: string | undefined;

  const memTimer = setInterval(() => {
    const cur = readCgroupNumber('memory.current') ?? 0;
    peak = Math.max(peak, cur);
    peakAnon = Math.max(peakAnon, readCgroupAnon() ?? 0);
    if (cur > MEM_GUARD && !aborted) {
      aborted = `container memory ${round(cur / 1024 ** 2)} MB passed the ${round(MEM_GUARD / 1024 ** 2)} MB guard`;
      killTree();
    }
  }, 10);

  const handles: Handle[] = [];
  const failures: string[] = [];
  const t0 = now();
  await Promise.all(Array.from({ length: n }, async (_, i) => {
    try {
      const handle = await launch(kind);
      handles.push(handle);
      const page = await (await handle.browser.newContext()).newPage();
      await page.goto(url, { waitUntil: 'load', timeout: 120_000 });
    } catch (err) {
      failures.push(`#${i}: ${(err as Error).message.split('\n')[0]}`);
    }
  }));
  const wallMs = now() - t0;
  clearInterval(memTimer);
  // ps is only run after the timed section: spawnSync would block the event loop mid-run.
  const loadedTreeRssMb = treeMemory().rssMb;

  await Promise.all(handles.map((h) => h.close()));
  await assertNoLeftovers(`parallel N=${n}`, kind);
  return { wallMs, peakContainerMb: round(peak / 1024 ** 2), peakAnonMb: round(peakAnon / 1024 ** 2), baselineContainerMb: round(baseline / 1024 ** 2), loadedTreeRssMb, failures, aborted };
}

async function testParallel(url: string) {
  const out: Record<string, { runs: ParallelRun[]; warm: ParallelRun[]; aborted?: string }> = {};
  const stopped: Partial<Record<Kind, string>> = {};
  for (const n of PARALLEL_NS) {
    for (const kind of KINDS) out[`${kind}:${n}`] = { runs: [], warm: [] };
    for (let run = 0; run < WARMUP + RUNS; run++) {
      for (const kind of orderFor(run)) {
        const slot = out[`${kind}:${n}`];
        if (stopped[kind] || slot.aborted) continue;
        const result = await parallelOnce(kind, n, url);
        if (result.aborted) {
          slot.aborted = result.aborted;
          stopped[kind] = `N=${n}: ${result.aborted}`;
          log(`  parallel ${kind} N=${n} ABORTED: ${result.aborted}`);
          continue;
        }
        (run < WARMUP ? slot.warm : slot.runs).push(result);
        if (run >= WARMUP) log(`  parallel ${kind} N=${n} run ${run}: ${round(result.wallMs)} ms, peak ${result.peakContainerMb} MB${result.failures.length ? `, ${result.failures.length} failed` : ''}`);
      }
    }
  }
  return { results: out, stopped };
}

// ---------------------------------------------------------------- report

const fmt = (s: Stats, unit = '') => `${s.median}${unit} | ${s.min}${unit} | ${s.max}${unit}`;
const fmtRange = (s: Stats) => `${s.median} (${s.min}–${s.max})`;
const ratio = (a: number, b: number) => `Obscura ÷ Chromium = ${round(a / b, 2)}×`;

function renderTables(r: Results): string {
  const lines: string[] = [];
  const s = r.summary;
  lines.push(`_Generated ${r.meta.finishedAt} — ${RUNS} measured runs + ${WARMUP} warm-up per cell (warm-up discarded). Values in ms or MB: median | min | max._`, '');

  lines.push('### 1. Startup (launch → connected → blank page ready, ms)', '', '| Browser | median | min | max |', '|---|---|---|---|');
  for (const k of KINDS) lines.push(`| ${k} | ${fmt(s.startupMs[k])} |`);
  lines.push('', `Median ${ratio(s.startupMs.obscura.median, s.startupMs.chromium.median)}.`, '');

  lines.push('### 2. Engine speed (page.goto → load event, local fixture, ms)', '', '| Page | Browser | wall median | min | max | in-page loadEventEnd median |', '|---|---|---|---|---|---|');
  for (const page of ['light', 'heavy'] as const) {
    for (const k of KINDS) {
      const nav = s.inPageLoadEventEndMs[page][k];
      lines.push(`| ${page}.html | ${k} | ${fmt(s.loadMs[page][k])} | ${nav ? nav.median : 'n/a'} |`);
    }
  }
  lines.push('');
  for (const page of ['light', 'heavy'] as const) lines.push(`- ${page}.html, median wall: ${ratio(s.loadMs[page].obscura.median, s.loadMs[page].chromium.median)}.`);
  lines.push('');

  lines.push('### 3. RAM of the browser process tree (MB, median (min–max))', '', '| Browser | idle RSS | idle PSS | after heavy.html RSS | after heavy.html PSS | processes (idle / heavy) |', '|---|---|---|---|---|---|');
  for (const k of KINDS) {
    const m = s.ram[k];
    lines.push(`| ${k} | ${fmtRange(m.idleRss)} | ${fmtRange(m.idlePss)} | ${fmtRange(m.heavyRss)} | ${fmtRange(m.heavyPss)} | ${m.idleProcs} / ${m.heavyProcs} |`);
  }
  lines.push('', 'RSS is the plain sum from `ps` (counts shared pages once per process, so it overstates multi-process Chromium). PSS splits shared pages fairly between processes.', '');

  lines.push('### 4. Parallel: N separate browsers, each opening heavy.html at once', '', '| N | Browser | wall ms median (min–max) | peak container MB median (min–max) | peak above baseline MB | peak anon MB | tree RSS when all loaded MB | failures |', '|---|---|---|---|---|---|---|---|');
  for (const n of PARALLEL_NS) {
    for (const k of KINDS) {
      const p = s.parallel[`${k}:${n}`];
      if (!p) continue;
      if (p.aborted) { lines.push(`| ${n} | ${k} | **aborted**: ${p.aborted} | | | | | |`); continue; }
      lines.push(`| ${n} | ${k} | ${fmtRange(p.wallMs)} | ${fmtRange(p.peakContainerMb)} | ${p.peakAboveBaselineMb.median} | ${p.peakAnonMb.median} | ${p.loadedTreeRssMb.median} | ${p.failures} |`);
    }
  }
  lines.push('', 'Wall time runs from the first launch call until every page has fired `load` (startup included). Container memory is cgroup `memory.current` sampled every 10 ms (includes page cache); anon is `memory.stat` anon (process heap/stack only).', '');

  lines.push(`### 5. Remote page breakdown (${REMOTE_URL}, ms)`, '', '| Browser | timing API | network (0 → responseEnd) | processing (responseEnd → loadEventEnd) | loadEventEnd | wall goto→load |', '|---|---|---|---|---|---|');
  for (const k of KINDS) {
    const rem = s.remote[k];
    if ('unsupported' in rem) lines.push(`| ${k} | **not supported**: ${rem.unsupported} | | | | ${fmtRange(rem.wallMs)} |`);
    else lines.push(`| ${k} | ${rem.api} | ${fmtRange(rem.networkMs)} | ${fmtRange(rem.processingMs)} | ${fmtRange(rem.loadEventEndMs)} | ${fmtRange(rem.wallMs)} |`);
  }
  lines.push('');

  lines.push('### Rendering check (first measured run; both browsers must build the same DOM for the timings to be comparable)', '', '| Page | Browser | title | elements | order rows (JS-built) | buttons | page JS errors (all runs) |', '|---|---|---|---|---|---|---|');
  for (const page of ['light', 'heavy'] as const) {
    for (const k of KINDS) {
      const c = s.checks[page][k].check as Record<string, unknown>;
      const errors = s.checks[page][k].pageErrors;
      lines.push(`| ${page}.html | ${k} | ${c.title} | ${c.elements} | ${page === 'heavy' ? c.orderRows : '–'} | ${c.buttons} | ${errors.length ? errors.join('; ') : 'none'} |`);
    }
  }
  const same = (page: 'light' | 'heavy') => JSON.stringify(s.checks[page].obscura.check) === JSON.stringify(s.checks[page].chromium.check);
  lines.push('', `Same DOM in both browsers: light.html ${same('light') ? 'yes' : '**NO**'}, heavy.html ${same('heavy') ? 'yes' : '**NO**'}.`);
  lines.push('', `Leftover processes after close: ${r.leftovers.length ? r.leftovers.map((l) => `${l.kind} after ${l.test}: ${l.processes.join(', ')}`).join('; ') : 'none (checked after every run)'}.`);
  return lines.join('\n');
}

async function writeResultsMd(r: Results): Promise<void> {
  const start = '<!-- tables:start (generated by bench/run.ts) -->';
  const end = '<!-- tables:end -->';
  const block = `${start}\n${renderTables(r)}\n${end}`;
  let md: string;
  try {
    md = await readFile(RESULTS_MD, 'utf8');
    const a = md.indexOf(start);
    const b = md.indexOf(end);
    md = a >= 0 && b > a ? md.slice(0, a) + block + md.slice(b + end.length) : `${md.trimEnd()}\n\n${block}\n`;
  } catch {
    md = `# Phase 1 benchmark: Obscura vs Chromium\n\n## Verdict\n\n_TODO_\n\n## Results\n\n${block}\n`;
  }
  await writeFile(RESULTS_MD, md);
}

// ---------------------------------------------------------------- main

type Results = Awaited<ReturnType<typeof runAll>>;

async function runAll() {
  const startedAt = new Date().toISOString();
  const { server, base } = await startFixtureServer();
  const lightUrl = `${base}/light.html`;
  const heavyUrl = `${base}/heavy.html`;
  log(`fixtures at ${base}; memory limit ${MEM_LIMIT ? round(MEM_LIMIT / 1024 ** 2) : 'none'} MB, guard ${round(MEM_GUARD / 1024 ** 2)} MB`);

  const obscuraVersion = spawnSync(OBSCURA_BIN, ['--version'], { encoding: 'utf8' }).stdout.trim();
  const versionOf = async (kind: Kind) => { const h = await launch(kind); const v = h.browser.version(); await h.close(); await assertNoLeftovers('version', kind); return v; };
  const reportedVersions = { obscura: await versionOf('obscura'), chromium: await versionOf('chromium') };

  try {
    log('1+3a. startup and idle RAM');
    const startup = await testStartupAndIdleRam();
    log('2. light.html');
    const light = await testLoad(lightUrl, 'light', false);
    log('2+3b. heavy.html (+RAM)');
    const heavy = await testLoad(heavyUrl, 'heavy', true);
    log('4. parallel');
    const parallel = await testParallel(heavyUrl);
    log('5. remote');
    const remote = await testLoad(REMOTE_URL, 'remote', false);

    const navMedian = (runs: LoadRun[]) => {
      const ok = runs.map((x) => x.nav).filter((n): n is NavTiming => !('unsupported' in n));
      return ok.length === runs.length ? stats(ok.map((n) => n.loadEventEnd)) : undefined;
    };
    const remoteSummary = (k: Kind) => {
      const runs = remote.runs[k];
      const wallMs = stats(runs.map((x) => x.wallMs));
      const bad = runs.find((x) => 'unsupported' in x.nav);
      if (bad) return { unsupported: (bad.nav as { unsupported: string }).unsupported, wallMs };
      const navs = runs.map((x) => x.nav as NavTiming);
      return {
        api: navs[0].api,
        networkMs: stats(navs.map((n) => n.responseEnd)),
        processingMs: stats(navs.map((n) => n.loadEventEnd - n.responseEnd)),
        loadEventEndMs: stats(navs.map((n) => n.loadEventEnd)),
        wallMs,
      };
    };

    const summary = {
      startupMs: { obscura: stats(startup.startup.obscura, startup.warm.obscura), chromium: stats(startup.startup.chromium, startup.warm.chromium) },
      loadMs: {
        light: Object.fromEntries(KINDS.map((k) => [k, stats(light.runs[k].map((x) => x.wallMs), light.warm[k].map((x) => x.wallMs))])) as Record<Kind, Stats>,
        heavy: Object.fromEntries(KINDS.map((k) => [k, stats(heavy.runs[k].map((x) => x.wallMs), heavy.warm[k].map((x) => x.wallMs))])) as Record<Kind, Stats>,
      },
      inPageLoadEventEndMs: {
        light: Object.fromEntries(KINDS.map((k) => [k, navMedian(light.runs[k])])) as Record<Kind, Stats | undefined>,
        heavy: Object.fromEntries(KINDS.map((k) => [k, navMedian(heavy.runs[k])])) as Record<Kind, Stats | undefined>,
      },
      ram: Object.fromEntries(KINDS.map((k) => [k, {
        idleRss: stats(startup.idle[k].map((m) => m.rssMb)),
        idlePss: stats(startup.idle[k].map((m) => m.pssMb)),
        heavyRss: stats(heavy.runs[k].map((x) => x.mem!.rssMb)),
        heavyPss: stats(heavy.runs[k].map((x) => x.mem!.pssMb)),
        idleProcs: startup.idle[k][0].processes,
        heavyProcs: heavy.runs[k][0].mem!.processes,
      }])) as Record<Kind, { idleRss: Stats; idlePss: Stats; heavyRss: Stats; heavyPss: Stats; idleProcs: number; heavyProcs: number }>,
      parallel: Object.fromEntries(Object.entries(parallel.results).map(([key, v]) => [key, v.runs.length === 0 ? { aborted: v.aborted ?? 'no runs' } : {
        aborted: v.aborted,
        wallMs: stats(v.runs.map((x) => x.wallMs)),
        peakContainerMb: stats(v.runs.map((x) => x.peakContainerMb)),
        peakAboveBaselineMb: stats(v.runs.map((x) => x.peakContainerMb - x.baselineContainerMb)),
        peakAnonMb: stats(v.runs.map((x) => x.peakAnonMb)),
        loadedTreeRssMb: stats(v.runs.map((x) => x.loadedTreeRssMb)),
        failures: v.runs.reduce((sum, x) => sum + x.failures.length, 0),
      }])) as Record<string, { aborted?: string; wallMs: Stats; peakContainerMb: Stats; peakAboveBaselineMb: Stats; peakAnonMb: Stats; loadedTreeRssMb: Stats; failures: number }>,
      remote: { obscura: remoteSummary('obscura'), chromium: remoteSummary('chromium') },
      checks: Object.fromEntries((['light', 'heavy'] as const).map((page) => {
        const src = page === 'light' ? light : heavy;
        return [page, Object.fromEntries(KINDS.map((k) => [k, {
          check: src.runs[k][0].check,
          pageErrors: [...new Set([...src.warm[k], ...src.runs[k]].flatMap((x) => x.pageErrors))],
        }]))];
      })) as Record<'light' | 'heavy', Record<Kind, { check: Record<string, unknown> | undefined; pageErrors: string[] }>>,
    };

    return {
      meta: {
        startedAt,
        finishedAt: new Date().toISOString(),
        runs: RUNS,
        warmup: WARMUP,
        settleMs: SETTLE_MS,
        cpus: (await import('node:os')).cpus().length,
        memoryLimitMb: MEM_LIMIT ? round(MEM_LIMIT / 1024 ** 2) : null,
        memoryGuardMb: round(MEM_GUARD / 1024 ** 2),
        obscura: { binary: obscuraVersion, reportedVersion: reportedVersions.obscura, flags: ['--allow-private-network', '--quiet'] },
        chromium: { reportedVersion: reportedVersions.chromium, binary: 'chrome-headless-shell (what chromium.launch() runs by default when headless)', launch: 'chromium.launch() defaults' },
        playwright: '1.65.1',
        node: process.version,
      },
      summary,
      raw: { startup, light, heavy, parallel, remote },
      leftovers,
    };
  } finally {
    server.close();
  }
}

const results = await runAll();
await writeFile(RESULTS_JSON, `${JSON.stringify(results, null, 2)}\n`);
await writeResultsMd(results);
log(`\nwrote ${RESULTS_JSON} and ${RESULTS_MD}`);
