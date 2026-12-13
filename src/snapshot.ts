// Phase 0: open a page with Obscura (over CDP) or Playwright's Chromium,
// print its ARIA snapshot and save it with the page-load time.
//
//   QA_BROWSER=obscura|chromium node src/snapshot.ts
//
// Not BROWSER: Codespaces and many desktops set BROWSER to a URL-opener command.

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from '@playwright/test';

const TARGET_URL = process.env.TARGET_URL ?? 'https://the-internet.herokuapp.com/login';
const OUTPUT_DIR = path.resolve(process.env.OUTPUT_DIR ?? 'output');
const OBSCURA_BIN = process.env.OBSCURA_BIN ?? 'obscura';
const OBSCURA_PORT = Number(process.env.OBSCURA_PORT ?? 9222);
const NAV_TIMEOUT_MS = 30_000;

type BrowserKind = 'obscura' | 'chromium';

function browserKind(): BrowserKind {
  const value = (process.env.QA_BROWSER ?? 'chromium').toLowerCase();
  if (value !== 'obscura' && value !== 'chromium') {
    throw new Error(`QA_BROWSER must be "obscura" or "chromium", got "${value}"`);
  }
  return value;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// Starts `obscura serve` on loopback and waits until it reports its bound address.
async function startObscura(token: string): Promise<{ proc: ChildProcess; stateDir: string }> {
  const stateDir = await mkdtemp(path.join(tmpdir(), 'obscura-'));
  const readyFile = path.join(stateDir, 'ready');
  const proc = spawn(
    OBSCURA_BIN,
    ['serve', '--host', '127.0.0.1', '--port', String(OBSCURA_PORT), '--ready-file', readyFile, '--quiet'],
    { env: { ...process.env, OBSCURA_CDP_TOKEN: token }, stdio: ['ignore', 'inherit', 'inherit'] },
  );

  let exited: string | undefined;
  proc.once('exit', (code, signal) => { exited = `code=${code} signal=${signal}`; });
  proc.once('error', (err) => { exited = err.message; });

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`obscura serve exited early (${exited})`);
    const address = await readFile(readyFile, 'utf8').catch(() => '');
    if (address.trim()) return { proc, stateDir };
    await sleep(50);
  }
  proc.kill('SIGTERM');
  throw new Error('obscura serve did not become ready within 15s');
}

async function stopObscura(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  proc.kill('SIGTERM');
  await Promise.race([exited, sleep(3_000)]);
  if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
}

async function main(): Promise<void> {
  const kind = browserKind();
  let browser: Browser | undefined;
  let obscura: { proc: ChildProcess; stateDir: string } | undefined;

  try {
    if (kind === 'obscura') {
      const token = randomBytes(32).toString('hex');
      obscura = await startObscura(token);
      browser = await chromium.connectOverCDP(`ws://127.0.0.1:${OBSCURA_PORT}/devtools/browser`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 15_000,
      });
    } else {
      browser = await chromium.launch();
    }

    const context = await browser.newContext();
    const page = await context.newPage();

    const started = performance.now();
    await page.goto(TARGET_URL, { waitUntil: 'load', timeout: NAV_TIMEOUT_MS });
    const loadMs = Math.round(performance.now() - started);

    const snapshot = await page.locator('body').ariaSnapshot();

    const report = [
      `browser: ${kind}`,
      `version: ${browser.version()}`,
      `url: ${TARGET_URL}`,
      `load_ms: ${loadMs}`,
      `captured_at: ${new Date().toISOString()}`,
      '---',
      snapshot,
      '',
    ].join('\n');

    await mkdir(OUTPUT_DIR, { recursive: true });
    const outFile = path.join(OUTPUT_DIR, `snapshot-${kind}.txt`);
    await writeFile(outFile, report);

    console.log(report);
    console.log(`saved ${outFile}`);
    await context.close();
  } finally {
    await browser?.close().catch(() => {});
    if (obscura) {
      await stopObscura(obscura.proc);
      await rm(obscura.stateDir, { recursive: true, force: true });
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  process.exitCode = 1;
});
