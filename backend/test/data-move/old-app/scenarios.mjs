/**
 * Runs the parity kit's current-app scenarios (test/parity/scenarios) against the current app (server.cjs, in-memory
 * MongoDB) and keeps each scenario's database as it ended (a snapshot database per scenario), for the data move to read.
 *   const old = await startOldApp({ port });
 *   const runs = await runScenarios(old, { only: ['inventory/'] });   // [{ id, snapshot, error, failedChecks }]
 *   await old.stop();
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const parityDir = path.resolve(here, '../../parity');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const startOldApp = async ({ port = 4710 } = {}) => {
  const child = spawn(process.execPath, [path.join(here, 'server.cjs')], {
    // Where the current app's code is (test/old-app-dir.cjs) goes through; nothing else of this environment does
    env: { PATH: process.env.PATH, HOME: process.env.HOME, OLD_APP_PORT: String(port), LOG_LEVEL: 'error', ...(process.env.OLD_APP_DIR ? { OLD_APP_DIR: process.env.OLD_APP_DIR } : {}) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  const control = `http://127.0.0.1:${port + 1}`;
  const until = Date.now() + 180000;
  for (;;) {
    try {
      const res = await fetch(`${control}/session`);
      if ((await res.json())?.token) break;
    } catch { /* not up yet */ }
    if (child.exitCode !== null || Date.now() > until) { child.kill(); throw new Error(`The current app did not start: ${stderr}`); }
    await sleep(500);
  }
  const mongo = await (await fetch(`${control}/mongo`)).json();
  return {
    name: 'old', baseUrl: `http://127.0.0.1:${port}/admin`, control, mongo,
    stop: () => new Promise((resolve) => { child.once('exit', resolve); child.kill('SIGTERM'); setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 10000); }),
  };
};

/** The parity kit's current-app scenarios, then the data move's own (test/data-move/scenarios: what the kit has none of) */
const scenarioFiles = () => {
  const out = [];
  for (const [dir, prefix] of [[path.join(parityDir, 'scenarios'), ''], [path.join(here, '..', 'scenarios'), 'dataMove/']]) {
    if (!fs.existsSync(dir)) continue;
    const files = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name) && !e.name.startsWith('_')) files.push(p);
    });
    walk(dir);
    out.push(...files.sort().map((file) => ({ file, id: prefix + path.relative(dir, file).replace(/\.m?js$/, '').split(path.sep).join('/') })));
  }
  return out;
};

/** Each scenario from a fresh seeded database, its database kept as snapshot `dm_<n>` */
export const runScenarios = async (target, { only = null } = {}) => {
  const { client } = await import(pathToFileURL(path.join(parityDir, 'lib/client.js')).href);
  const runs = [];
  let n = 0;
  // A scenario that calls the current app outside its API client (a public page) finds it here
  process.env.DATA_MOVE_OLD_APP_URL = target.baseUrl;
  for (const { file, id } of scenarioFiles()) {
    if (only && !only.some((o) => id.includes(o))) continue;
    n += 1;
    const mod = await import(pathToFileURL(file).href);
    const session = await (await fetch(`${target.control}/reset`, { method: 'POST' })).json();
    const checks = [];
    const t = {
      api: client(target, session.token),
      approver: client(target, session.approver?.token || session.token),
      site: client({ ...target, baseUrl: target.baseUrl.replace(/\/admin$/, '') }),
      control: client({ ...target, baseUrl: target.control }),
      session,
      fact: () => {},
      check: (name, actual, expected) => { const ok = JSON.stringify(actual) === JSON.stringify(expected); checks.push({ name, ok }); return ok; },
    };
    let error = null;
    try { await mod.run(t); } catch (e) { error = e.message; }
    // The owner's fix before the move (lead decision 2026-10-31: a client needs its state): the parity kit's client has
    // only its office address text, so its office state is set through the current app's own client edit
    if (!error) {
      const list = await t.api.get('/client?limit=100');
      for (const c of list.body?.data?.data ?? []) {
        if (c.officeState) continue;
        const r = await t.api.put(`/client/${c._id}`, { clientName: c.clientName, officeAddress: c.officeAddress || 'Ahmedabad', officeState: { name: 'Gujarat', iso2: 'GJ' } });
        if (r.status >= 400) error = `the owner's fix of client ${c.clientName} was refused: ${r.body?.message}`;
      }
    }
    const snapshot = `dm_${String(n).padStart(2, '0')}_${id.replace(/[^a-zA-Z0-9]+/g, '_')}`.slice(0, 60);
    const snap = await (await fetch(`${target.control}/snapshot`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: snapshot }) })).json();
    runs.push({ id, snapshot, docs: snap.docs, error, failedChecks: checks.filter((c) => !c.ok).map((c) => c.name) });
  }
  return runs;
};

// Run directly: node scenarios.mjs [--only text] [--keep]: prints each snapshot and keeps the app up with --keep
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const old = await startOldApp({ port: Number(arg('port') || 4710) });
  console.log(JSON.stringify(old.mongo));
  const runs = await runScenarios(old, { only: arg('only') ? arg('only').split(',') : null });
  for (const r of runs) console.log(JSON.stringify(r));
  if (process.argv.includes('--keep')) { console.log('kept running; Ctrl-C to stop'); await new Promise(() => {}); }
  await old.stop();
}
