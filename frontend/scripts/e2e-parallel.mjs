#!/usr/bin/env node
/**
 * The browser tests in parallel (owner 2026-12-22: a full run in minutes, not hours; ERPNext splits its UI tests across
 * machines): the platform built once, then N Playwright processes, each with its own share of the specs (--shard), its
 * own servers on its own ports and its own throwaway database (playwright.config.js: PW_API_PORT), then one report.
 *
 *   node scripts/e2e-parallel.mjs                   (every spec)
 *   E2E_SHARDS=4 node scripts/e2e-parallel.mjs      (default 3)
 *   node scripts/e2e-parallel.mjs e2e/rfq.spec.js   (some specs only, still split)
 *
 * Ports: shard n's API on 4700 + 10·n (its screens 1000 lower, its control server 1 higher): never the dev servers'
 * (4604 / 3604) nor the owner's UAT copy's (4204 / 3204). Merged report: playwright-report/ (npx playwright show-report)
 */
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const backend = join(root, '../backend');
const shards = Math.max(1, Number(process.env.E2E_SHARDS) || 3);
const specs = process.argv.slice(2);
const out = join(root, 'e2e-results');
const started = Date.now();

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'blobs'), { recursive: true });

console.log('building the platform once');
const build = spawnSync(process.execPath, [join(backend, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json'], { cwd: backend, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const run = (i) => new Promise((resolve) => {
  const log = createWriteStream(join(out, `shard-${i}.log`));
  const child = spawn(process.execPath, [join(root, 'node_modules/@playwright/test/cli.js'), 'test', `--shard=${i}/${shards}`, '--reporter=line,blob', ...specs], {
    cwd: root,
    env: {
      ...process.env, E2E_NO_BUILD: '1', PW_API_PORT: String(4700 + 10 * i), PW_OUT: join(out, `shard-${i}`),
      PLAYWRIGHT_BLOB_OUTPUT_DIR: join(out, `blob-${i}`), FORCE_COLOR: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  child.on('close', (code) => { console.log(`shard ${i}/${shards} done in ${Math.round((Date.now() - started) / 60000)} min (exit ${code})`); resolve(code); });
});

console.log(`${shards} shards, each with its own servers and database; logs in e2e-results/shard-<n>.log`);
const codes = await Promise.all(Array.from({ length: shards }, (_, k) => run(k + 1)));

// One report of every shard
for (let i = 1; i <= shards; i++) {
  const dir = join(out, `blob-${i}`);
  if (existsSync(dir)) for (const f of readdirSync(dir)) cpSync(join(dir, f), join(out, 'blobs', f));
}
spawnSync(process.execPath, [join(root, 'node_modules/@playwright/test/cli.js'), 'merge-reports', '--reporter=list,html', join(out, 'blobs')], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
  .stdout?.toString().split('\n').filter((l) => /^\s+\d+ (passed|failed|flaky|skipped)|^\s+\d+\) /.test(l)).forEach((l) => console.log(l));
console.log(`${Math.round((Date.now() - started) / 60000)} min in all; report: npx playwright show-report`);
process.exit(codes.some((c) => c !== 0) ? 1 : 0);
