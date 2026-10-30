/**
 * Runs every scenario against one target and writes results/<target>.json.
 *
 *   node run.js --target old                                  the current app, started on an in-memory database
 *   node run.js --name new --base http://localhost:4300/admin --control http://localhost:4301
 *   add --only <text> to run the scenarios whose id contains it
 *
 * Each scenario starts from an empty, freshly seeded database (POST <control>/reset). It records
 *   checks: business rules that must hold on every target (a failed check fails the run)
 *   facts:  what happened, as plain values (no ids, no dates), compared between targets by compare.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOld, remote, reset } from './lib/target.js';
import { client } from './lib/client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };

const scenarioFiles = () => {
  const dir = path.join(here, 'scenarios');
  const out = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js') && !e.name.startsWith('_')) out.push(p);
  });
  walk(dir);
  return out.sort();
};

const runOne = async (target, file) => {
  const mod = await import(file);
  const id = path.relative(path.join(here, 'scenarios'), file).replace(/\.js$/, '');
  const session = await reset(target);
  const facts = {};
  const checks = [];
  const t = {
    api: client(target, session.token),
    approver: client(target, session.approver?.token || session.token),
    // The public site, not signed in (paths from the site root, e.g. a supplier's quotation link /vendor-quote/api/…)
    site: client({ ...target, baseUrl: target.baseUrl.replace(/\/admin$/, '') }),
    session,
    fact: (key, value) => { facts[key] = value === undefined ? null : JSON.parse(JSON.stringify(value)); },
    check: (name, actual, expected) => {
      const ok = JSON.stringify(actual) === JSON.stringify(expected);
      checks.push({ name, ok, ...(ok ? {} : { actual, expected }) });
      return ok;
    },
  };
  const started = Date.now();
  try {
    await mod.run(t);
    return { id, title: mod.title, facts, checks, ms: Date.now() - started };
  } catch (e) {
    return { id, title: mod.title, facts, checks, error: e.message, ms: Date.now() - started };
  }
};

const main = async () => {
  const target = arg('target') === 'old'
    ? await startOld({ port: Number(arg('port') || 4204) })
    : await remote({ name: arg('name') || 'new', baseUrl: arg('base'), control: arg('control') });
  const only = arg('only');
  const results = [];
  try {
    for (const file of scenarioFiles()) {
      // Matched on the scenario id (folder/file), never on the folders above the kit
      if (only && !path.relative(path.join(here, 'scenarios'), file).includes(only)) continue;
      const r = await runOne(target, file);
      results.push(r);
      const bad = r.checks.filter((c) => !c.ok);
      const mark = r.error || bad.length ? 'FAIL' : 'ok  ';
      console.log(`${mark} ${r.id} (${r.checks.length} checks, ${Object.keys(r.facts).length} facts, ${(r.ms / 1000).toFixed(1)}s)`);
      if (r.error) console.log(`     error: ${r.error}`);
      bad.forEach((c) => console.log(`     ✕ ${c.name}: got ${JSON.stringify(c.actual)}, expected ${JSON.stringify(c.expected)}`));
    }
  } finally {
    target.stop();
  }
  const file = path.join(here, 'results', `${target.name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ target: target.name, ranAt: new Date().toISOString(), scenarios: results }, null, 1));
  const failed = results.filter((r) => r.error || r.checks.some((c) => !c.ok));
  console.log(`\n${results.length} scenarios, ${failed.length} failed → ${path.relative(process.cwd(), file)}`);
  process.exit(failed.length ? 1 : 0);
};

main().catch((e) => { console.error(e); process.exit(1); });
