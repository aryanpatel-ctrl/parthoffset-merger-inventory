#!/usr/bin/env node
/**
 * The whole backend suite in parallel (owner 2026-12-22: "ERPNext tests at a very high level"; ERPNext's CI splits its
 * tests across machines): N vitest processes, each with its own share of the test files (--shard) and its own throwaway
 * database (test/global-setup.ts makes one per process), then one summary.
 *
 *   node scripts/test-parallel.mjs                 (npm test)
 *   TEST_SHARDS=6 node scripts/test-parallel.mjs   (more processes; default: half the cores, at most 6)
 *   node scripts/test-parallel.mjs --update-actions  (write the list of lifecycle actions no test takes yet)
 *
 * The files are shared out by how long each took in the last full run (test/fixtures/test-timings.json, written by every
 * full run): the longest first, each to the shard with the least time so far, so the shards end together. Without
 * timings (or with arguments) vitest's own --shard shares them by count.
 *
 * It fails when a test fails, and when a lifecycle action of a document type is taken by no test and is not on the
 * list of actions not tested yet (test/fixtures/untested-actions.json): a new action comes with its test. An action on
 * the list that a test now takes is reported, so the list only shrinks.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, createWriteStream } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const results = join(root, '.test-results');
const baselineFile = join(root, 'test/fixtures/untested-actions.json');
const timingsFile = join(root, 'test/fixtures/test-timings.json');
const shards = Math.max(1, Number(process.env.TEST_SHARDS) || Math.min(6, Math.floor(cpus().length / 2)));
const extra = process.argv.slice(2).filter((a) => a !== '--update-actions');
const updateActions = process.argv.includes('--update-actions');

/** Every test file (vitest.config.mts: test/**\/*.test.ts), relative to the backend */
const testFiles = (dir = 'test') => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? testFiles(`${dir}/${e.name}`) : e.name.endsWith('.test.ts') ? [`${dir}/${e.name}`] : []);
/** The files of each shard by the last timings (a new file counts as the average), or null to let vitest share by count */
const plan = () => {
  if (extra.length || !existsSync(timingsFile)) return null;
  const times = JSON.parse(readFileSync(timingsFile, 'utf8')).seconds ?? {};
  const known = Object.values(times);
  const average = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 10;
  const all = testFiles().map((f) => ({ f, t: times[f] ?? average })).sort((a, b) => b.t - a.t);
  const bins = Array.from({ length: shards }, () => ({ t: 0, files: [] }));
  for (const x of all) { const b = bins.reduce((m, c) => (c.t < m.t ? c : m)); b.t += x.t; b.files.push(x.f); }
  return bins;
};
const bins = plan();

rmSync(results, { recursive: true, force: true });
mkdirSync(results, { recursive: true });

const started = Date.now();
const run = (i) => new Promise((resolve) => {
  const log = createWriteStream(join(results, `shard-${i}.log`));
  // Whole paths: vitest takes a file argument as a filter on the path, so a short one could catch another file too
  const share = bins ? bins[i - 1].files.map((f) => join(root, f)) : [`--shard=${i}/${shards}`];
  const child = spawn(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', ...share,
    '--reporter=default', '--reporter=json', `--outputFile.json=${join(results, `shard-${i}.json`)}`, ...extra], {
    cwd: root, env: { ...process.env, TEST_RESULTS_DIR: results, FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  child.on('close', (code) => { console.log(`shard ${i}/${shards} done in ${Math.round((Date.now() - started) / 1000)} s (exit ${code})`); resolve(code); });
});

console.log(`${shards} shards, each on its own database; logs in .test-results/shard-<n>.log`);
if (bins) console.log(`shared by the last timings: ${bins.map((b) => `${b.files.length} files ~${Math.round(b.t / 60)} min`).join(' · ')}`);
// Started a few seconds apart: processes started at the same instant find no test files (vite's cache is written by the
// first while the others read it; seen with 5 at once, 2026-12-22)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const codes = await Promise.all(Array.from({ length: shards }, async (_, k) => { await sleep(k * 4000); return run(k + 1); }));

// ---- the tests
let files = 0; let passed = 0; let failed = 0; let skipped = 0;
const failures = []; const seconds = {};
for (let i = 1; i <= shards; i++) {
  const f = join(results, `shard-${i}.json`);
  if (!existsSync(f)) { failures.push(`shard ${i}: no results (see .test-results/shard-${i}.log)`); continue; }
  const r = JSON.parse(readFileSync(f, 'utf8'));
  for (const file of r.testResults ?? []) {
    files++;
    const name = file.name.replace(root, '');
    if (file.startTime && file.endTime) seconds[name] = Math.round((file.endTime - file.startTime) / 100) / 10;
    if (file.status === 'failed' && !(file.assertionResults ?? []).some((a) => a.status === 'failed')) failures.push(`${name}: ${String(file.message || 'failed outside its tests').split('\n')[0]}`);
    for (const a of file.assertionResults ?? []) {
      if (a.status === 'passed') passed++;
      else if (a.status === 'failed') { failed++; failures.push(`${name} › ${a.fullName || a.title}: ${String(a.failureMessages?.[0] ?? '').split('\n')[0]}`); }
      else skipped++;
    }
  }
}

// Shared by hand: every test file ran (none lost between the shards)
if (bins) { const ran = new Set(Object.keys(seconds)); const lost = testFiles().filter((f) => !ran.has(f)); if (lost.length && !failures.some((x) => x.startsWith('shard '))) failures.push(`not run: ${lost.join(', ')}`); }

// A full run keeps its timings for the next one's sharing
if (extra.length === 0 && Object.keys(seconds).length) {
  const sorted = Object.fromEntries(Object.entries(seconds).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(timingsFile, `${JSON.stringify({ note: 'Seconds each test file took in the last full run (scripts/test-parallel.mjs shares the files by them)', seconds: sorted }, null, 2)}\n`);
}

// ---- the lifecycle actions no test takes
const defined = new Set(); const taken = new Set();
for (const f of readdirSync(results)) {
  if (/^actions-\d+\.json$/.test(f)) JSON.parse(readFileSync(join(results, f), 'utf8')).defined.forEach((x) => defined.add(x));
  if (/^taken-.+\.json$/.test(f)) JSON.parse(readFileSync(join(results, f), 'utf8')).forEach((x) => taken.add(x));
}
const untested = [...defined].filter((a) => !taken.has(a)).sort();
const baseline = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')).actions : [];
const newlyUntested = untested.filter((a) => !baseline.includes(a));
const nowTested = baseline.filter((a) => taken.has(a) || !defined.has(a));
// Only a full run knows every action taken (a run of some files only does not judge the coverage)
const fullRun = extra.length === 0;
if (updateActions && fullRun) {
  writeFileSync(baselineFile, `${JSON.stringify({ note: 'Lifecycle actions of document types that no test takes yet (scripts/test-parallel.mjs). Only shrinks: a new action comes with its test.', actions: untested }, null, 2)}\n`);
}

console.log(`\n${files} files · ${passed} passed · ${failed} failed · ${skipped} skipped · ${Math.round((Date.now() - started) / 60000)} min`);
if (failures.length) console.log(`\nFailed:\n  ${failures.join('\n  ')}`);
if (fullRun && defined.size) {
  console.log(`\nLifecycle actions: ${defined.size} defined, ${defined.size - untested.length} taken by a test, ${untested.length} not yet`);
  if (newlyUntested.length && !updateActions) console.log(`New actions no test takes (write their test):\n  ${newlyUntested.join('\n  ')}`);
  if (nowTested.length && !updateActions) console.log(`Tested now or gone: take them off test/fixtures/untested-actions.json (--update-actions):\n  ${nowTested.join('\n  ')}`);
}
const bad = codes.some((c) => c !== 0) || failures.length > 0 || (fullRun && !updateActions && newlyUntested.length > 0);
process.exit(bad ? 1 : 0);
