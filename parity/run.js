/**
 * Runs every scenario against one target and writes results/<target>.json.
 *
 *   node run.js --target old                                  the current app, started on an in-memory database
 *   node run.js --target platform --set platform              the new platform, built and started in test mode on a
 *                                                             throwaway local PostgreSQL database (lib/platform.js)
 *   node run.js --name new --base http://localhost:4300/admin --control http://localhost:4301
 *   add --only <text> to run the scenarios whose id contains it
 *   --set <name>: which scenario set: the current app's API (default, scenarios/) or the platform's (platform:
 *   scenarios-platform/, the same business steps, check names and fact keys through the platform's own API)
 *   --no-build: with --target platform, start the last build
 *   --port <n>: the port to start the target on (else PARITY_OLD_PORT / PARITY_PLATFORM_PORT, else 4204 / 4300)
 *
 * Each scenario starts from an empty, freshly seeded database (POST <control>/reset). It records
 *   checks: business rules that must hold on every target (a failed check fails the run)
 *   facts:  what happened, as plain values (no ids, no dates), compared between targets by compare.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOld, remote, reset } from './lib/target.js';
import { startPlatform } from './lib/platform.js';
import { client } from './lib/client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** JSON with every object's keys sorted */
const stable = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (name) => process.argv.includes(`--${name}`);
const SETS = { default: 'scenarios', platform: 'scenarios-platform' };
const setName = arg('set') || 'default';
if (!SETS[setName]) { console.error(`Unknown scenario set ${setName} (${Object.keys(SETS).join(', ')})`); process.exit(2); }
const setDir = path.join(here, SETS[setName]);

const scenarioFiles = () => {
  const dir = setDir;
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
  const id = path.relative(setDir, file).replace(/\.js$/, '');
  const session = await reset(target);
  const facts = {};
  const checks = [];
  const t = {
    api: client(target, session.token),
    approver: client(target, session.approver?.token || session.token),
    // The public site, not signed in (paths from the site root, e.g. a supplier's quotation link /vendor-quote/api/…)
    site: client({ ...target, baseUrl: target.baseUrl.replace(/\/admin$/, '') }),
    // The target's control server (test mode), for the platform scenarios' stand-ins (e.g. a Job Card)
    control: client({ ...target, baseUrl: target.control }),
    session,
    fact: (key, value) => { facts[key] = value === undefined ? null : JSON.parse(JSON.stringify(value)); },
    // Equal by content, whatever the order of an object's keys (as compare.js compares facts)
    check: (name, actual, expected) => {
      const ok = stable(actual) === stable(expected);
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
  // Ports: --port, else PARITY_OLD_PORT / PARITY_PLATFORM_PORT (two kits running side by side), else 4204 / 4300
  const target = arg('target') === 'old'
    ? await startOld({ port: Number(arg('port') || process.env.PARITY_OLD_PORT || 4204) })
    : arg('target') === 'platform'
      ? await startPlatform({ port: Number(arg('port') || process.env.PARITY_PLATFORM_PORT || 4300), build: !flag('no-build') })
      : await remote({ name: arg('name') || 'new', baseUrl: arg('base'), control: arg('control') });
  const name = arg('name') || target.name;
  const only = arg('only');
  const results = [];
  try {
    for (const file of scenarioFiles()) {
      // Matched on the scenario id (folder/file), never on the folders above the kit
      if (only && !path.relative(setDir, file).includes(only)) continue;
      const r = await runOne(target, file);
      results.push(r);
      const bad = r.checks.filter((c) => !c.ok);
      const mark = r.error || bad.length ? 'FAIL' : 'ok  ';
      console.log(`${mark} ${r.id} (${r.checks.length} checks, ${Object.keys(r.facts).length} facts, ${(r.ms / 1000).toFixed(1)}s)`);
      if (r.error) console.log(`     error: ${r.error}`);
      bad.forEach((c) => console.log(`     ✕ ${c.name}: got ${JSON.stringify(c.actual)}, expected ${JSON.stringify(c.expected)}`));
    }
  } finally {
    await target.stop();
  }
  const file = path.join(here, 'results', `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ target: name, set: setName, ranAt: new Date().toISOString(), scenarios: results }, null, 1));
  const failed = results.filter((r) => r.error || r.checks.some((c) => !c.ok));
  console.log(`\n${results.length} scenarios, ${failed.length} failed → ${path.relative(process.cwd(), file)}`);
  process.exit(failed.length ? 1 : 0);
};

main().catch((e) => { console.error(e); process.exit(1); });
