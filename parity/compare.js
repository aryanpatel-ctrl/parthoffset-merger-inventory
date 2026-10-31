/**
 * Compares the facts of two runs (normally the current app and the new platform):
 *   node compare.js results/old.json results/new.json
 *   node compare.js results/old.json results/platform.json --answers refused --json results/compare-inventory.json
 * Every fact must be equal (objects whatever the order of their keys), except the agreed changes listed in
 * intended-changes.json:
 *   [{ "scenario": "orderFlow/…", "fact": "…", "problem": "5", "note": "what is fixed", "expected": <the new value> }]
 *   An entry may name a part of the fact, "path": "mrPaper.inRfq" ("*" for any key or list position), when only that
 *   part changed on purpose; "expected" is then the new value there. A text that holds a number the platform gives
 *   itself (its own document numbering, JS-{YYYY}-{####}, owner decision) is agreed by "pattern" instead of "expected":
 *   a regular expression the new text must match, written anchored ("^Artwork removed from Job Sheet JS-\\d{4}-\\d{4}$").
 * An intended change passes only when the new value is the agreed one; any other difference is reported, part by
 * part (path: old → new).
 *   --answers refused   an answer { status, message } counts only as refused (4xx) or not: the platform answers with
 *                       its own messages and codes (409 / 422 / 403 where the current app says 400; owner decision)
 *   --only <text>       only the scenarios whose id contains the text
 *   --json <file>       also writes the comparison, scenario by scenario, as JSON
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const files = args.filter((x, i) => !x.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const [aFile, bFile] = files;
if (!aFile || !bFile) {
  console.error('Usage: node compare.js results/old.json results/new.json [--answers refused] [--only <text>] [--json <file>]');
  process.exit(2);
}
const load = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const a = load(aFile);
const b = load(bFile);
const intended = fs.existsSync(path.join(here, 'intended-changes.json'))
  ? JSON.parse(fs.readFileSync(path.join(here, 'intended-changes.json'), 'utf8'))
  : [];
const byRefusal = opt('answers') === 'refused';
const only = opt('only');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** { status: <number>, message, …rest } → { refused, …rest } */
const normalise = (v) => {
  if (!byRefusal) return v;
  if (Array.isArray(v)) return v.map(normalise);
  if (!isObject(v)) return v;
  const out = {};
  const isAnswer = typeof v.status === 'number' && 'message' in v;
  for (const [k, x] of Object.entries(v)) {
    if (isAnswer && (k === 'status' || k === 'message')) continue;
    out[k] = normalise(x);
  }
  return isAnswer ? { refused: v.status >= 400, ...out } : out;
};
/** Same value, whatever the order of an object's keys (two backends build their objects in their own order) */
const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
const eq = (x, y) => JSON.stringify(canonical(x)) === JSON.stringify(canonical(y));

/** The parts where x and y differ, as paths (lists of keys / positions); a list of another length differs whole */
const diffPaths = (x, y, at = []) => {
  if (eq(x, y)) return [];
  if (isObject(x) && isObject(y)) return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((k) => diffPaths(x[k], y[k], [...at, k]));
  if (Array.isArray(x) && Array.isArray(y) && x.length === y.length) return x.flatMap((v, i) => diffPaths(v, y[i], [...at, i]));
  return [at];
};
const valueAt = (v, p) => p.reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), v);
const show = (p) => (p.length ? p.join('.') : '(whole fact)');
const short = (v) => { const s = JSON.stringify(v); return s === undefined ? 'undefined' : (s.length > 160 ? `${s.slice(0, 157)}…` : s); };

/** The new value is the agreed one: equal to "expected", or a text matching "pattern" */
const agreed = (c, value) => (c.pattern !== undefined ? typeof value === 'string' && new RegExp(c.pattern).test(value) : eq(value, normalise(c.expected)));

/** The intended change that covers this part of the fact (its new value being the agreed one), if any */
const covering = (id, fact, leaf, newFact) => intended.find((c) => {
  if (c.scenario !== id || c.fact !== fact) return false;
  if (!c.path) return agreed(c, normalise(newFact));
  const parts = c.path.split('.');
  if (parts.length > leaf.length) return false;
  const concrete = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] !== '*' && parts[i] !== String(leaf[i])) return false;
    concrete.push(leaf[i]);
  }
  // Read on the fact as compared (normalised): a path may end in an answer's "refused"
  return agreed(c, valueAt(normalise(newFact), concrete));
});

const checksOf = (s) => (s ? { passed: s.checks.filter((c) => c.ok).length, total: s.checks.length, failed: s.checks.filter((c) => !c.ok).map((c) => c.name), error: s.error || null } : null);

let differences = 0;
let allowed = 0;
const report = [];
const byId = new Map(b.scenarios.map((s) => [s.id, s]));
for (const sa of a.scenarios.filter((s) => !only || s.id.includes(only))) {
  const sb = byId.get(sa.id);
  const entry = { id: sa.id, checks: { [a.target]: checksOf(sa), [b.target]: checksOf(sb) }, facts: { equal: 0, intended: 0, differing: 0 }, intended: [], differences: [] };
  report.push(entry);
  if (!sb) { console.log(`MISSING  ${sa.id}: not run on ${b.target}`); differences += 1; continue; }
  const keys = [...new Set([...Object.keys(sa.facts), ...Object.keys(sb.facts)])];
  for (const key of keys) {
    const x = normalise(sa.facts[key]);
    const y = normalise(sb.facts[key]);
    if (eq(x, y)) { entry.facts.equal += 1; continue; }
    const leaves = diffPaths(x, y);
    const open = [];
    const notes = new Set();
    for (const leaf of leaves) {
      const c = covering(sa.id, key, leaf, sb.facts[key]);
      if (c) notes.add(c.note || c.problem || 'intended');
      else open.push(leaf);
    }
    if (!open.length) {
      allowed += 1;
      entry.facts.intended += 1;
      entry.intended.push({ fact: key, paths: leaves.map(show), notes: [...notes] });
      console.log(`intended ${sa.id} · ${key}: ${[...notes].join('; ')}`);
      continue;
    }
    differences += 1;
    entry.facts.differing += 1;
    entry.differences.push({
      fact: key, intendedParts: leaves.length - open.length, intendedNotes: [...notes],
      paths: open.map((p) => ({ path: show(p), [a.target]: valueAt(x, p) ?? null, [b.target]: valueAt(y, p) ?? null })),
    });
    console.log(`DIFFERS  ${sa.id} · ${key}${leaves.length > open.length ? ` (${leaves.length - open.length} part(s) intended)` : ''}`);
    for (const p of open) console.log(`         ${show(p)}: ${a.target} ${short(valueAt(x, p))} → ${b.target} ${short(valueAt(y, p))}`);
  }
}
if (opt('json')) {
  fs.mkdirSync(path.dirname(path.resolve(opt('json'))), { recursive: true });
  fs.writeFileSync(opt('json'), JSON.stringify({ a: a.target, b: b.target, answersByRefusal: byRefusal, scenarios: report }, null, 1));
}
console.log(`\n${report.length} scenarios compared: ${differences} unexpected difference(s), ${allowed} agreed change(s).`);
process.exit(differences ? 1 : 0);
