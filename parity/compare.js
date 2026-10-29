/**
 * Compares the facts of two runs (normally the current app and the new platform):
 *   node compare.js results/old.json results/new.json
 * Every fact must be equal, except the agreed bug fixes listed in intended-changes.json:
 *   [{ "scenario": "orderFlow/…", "fact": "…", "problem": "5", "note": "what is fixed", "expected": <the new value> }]
 * An intended change passes only when the new value is the agreed one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [aFile, bFile] = process.argv.slice(2);
if (!aFile || !bFile) {
  console.error('Usage: node compare.js results/old.json results/new.json');
  process.exit(2);
}
const load = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const a = load(aFile);
const b = load(bFile);
const intended = fs.existsSync(path.join(here, 'intended-changes.json'))
  ? JSON.parse(fs.readFileSync(path.join(here, 'intended-changes.json'), 'utf8'))
  : [];
const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);

let differences = 0;
let allowed = 0;
const byId = new Map(b.scenarios.map((s) => [s.id, s]));
for (const sa of a.scenarios) {
  const sb = byId.get(sa.id);
  if (!sb) { console.log(`MISSING  ${sa.id}: not run on ${b.target}`); differences += 1; continue; }
  const keys = new Set([...Object.keys(sa.facts), ...Object.keys(sb.facts)]);
  for (const key of keys) {
    if (eq(sa.facts[key], sb.facts[key])) continue;
    const change = intended.find((c) => c.scenario === sa.id && c.fact === key);
    if (change && eq(sb.facts[key], change.expected)) {
      allowed += 1;
      console.log(`fixed    ${sa.id} · ${key} (problem ${change.problem}): ${JSON.stringify(sa.facts[key])} → ${JSON.stringify(sb.facts[key])}`);
      continue;
    }
    differences += 1;
    console.log(`DIFFERS  ${sa.id} · ${key}\n         ${a.target}: ${JSON.stringify(sa.facts[key])}\n         ${b.target}: ${JSON.stringify(sb.facts[key])}`);
  }
}
console.log(`\n${a.scenarios.length} scenarios compared: ${differences} unexpected difference(s), ${allowed} agreed fix(es).`);
process.exit(differences ? 1 : 0);
