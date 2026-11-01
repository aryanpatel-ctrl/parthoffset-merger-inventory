/**
 * Where code may reach (ARCHITECTURE.md: one owner per record, layers): read from the import lines of every file in src.
 *  - common/, db/ and core/ sit below the business modules and import nothing from them (core's own routes excepted:
 *    they take the sign-in guard like every route)
 *  - a module is reached from outside only through what it offers: its services, its Nest module, its guard, its hooks,
 *    its types file and its domain/ rules; never its controllers or other inner files. A helper every module needs
 *    (field checks, local dates, rounding, the data scope) lives in common/ or core/, not inside one business module
 *  - stock, purchasing and receiving (the inventory of the current app, split as SAP's IM / Purchasing / goods receipt)
 *    depend one way; stock asks the others through its hooks (ProcurementHooks, ReturnHoldHooks), purchasing asks
 *    receiving through ReceiptHooks
 *  - a module reads the tables of the modules below it (a list joins them, as SAP's views do), never of one above it
 *    (each schema file is its owner module's); inside another module's JSON (a Job Card's rows, an SOB's print sides)
 *    only through what the owner offers (MrJobHooks.describe, sales/sob-views.ts). The compatibility layer and the data
 *    move, both temporary, are left out
 * A new import across that line fails here, so moving a helper is a decision, not an accident.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const SRC = path.resolve(__dirname, '..', '..', 'src');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));

/** The area a file belongs to: modules/<name>, or the top folder (core, common, compat …) */
const areaOf = (file: string) => {
  const parts = path.relative(SRC, file).split(path.sep);
  return parts[0] === 'modules' ? `modules/${parts[1]}` : parts[0];
};

/** Every relative import of src: the importing file, its area, and the file and area it reaches */
const imports = walk(SRC).flatMap((file) => [...fs.readFileSync(file, 'utf8').matchAll(/from\s+'(\.[^']+)'/g)].map((m) => {
  const target = path.resolve(path.dirname(file), m[1]);
  return { file: path.relative(SRC, file), from: areaOf(file), to: areaOf(`${target}.ts`), inner: path.relative(SRC, target) };
}));

/** What a module offers to the others */
const OFFERED = [/\.(service|module|guard)$/, /-hooks$/, /-types$/, /-views$/, /\/domain\//, /^modules\/auth\/request-meta$/];

describe('module boundaries', () => {
  test('common, db and core import nothing from the business modules (core\'s routes take the sign-in guard)', () => {
    const below = imports.filter((i) => ['common', 'db', 'core'].includes(i.from) && i.to.startsWith('modules/'))
      .filter((i) => !(i.from === 'core' && i.file.endsWith('.controller.ts') && /^modules\/auth\/auth\.(guard|service)$/.test(i.inner)));
    expect(below.map((i) => `${i.file} → ${i.inner}`)).toEqual([]);
  });

  test('a module is reached only through its services, module, guard, hooks, types and domain rules', () => {
    const reached = imports.filter((i) => i.to.startsWith('modules/') && i.to !== i.from && i.file !== 'app.module.ts')
      .filter((i) => !OFFERED.some((re) => re.test(i.inner)));
    expect(reached.map((i) => `${i.file} → ${i.inner}`)).toEqual([]);
  });

  test('the inventory modules depend one way: stock ← purchasing ← receiving (stock asks the others only through its hooks)', () => {
    const rank: Record<string, number> = { 'modules/stock': 0, 'modules/purchasing': 1, 'modules/receiving': 2 };
    const upward = imports.filter((i) => i.from in rank && i.to in rank && rank[i.to] > rank[i.from]);
    expect(upward.map((i) => `${i.file} → ${i.inner}`)).toEqual([]);
  });

  test('a module never reads the tables of a module above it (stock below purchasing and production; purchasing below receiving)', () => {
    const SCHEMA = path.join(SRC, 'db', 'schema');
    const tablesIn = (files: string[]) => files.flatMap((f) => [...fs.readFileSync(path.join(SCHEMA, f), 'utf8').matchAll(/export const (\w+) = pgTable\('(\w+)'/g)].map((m) => ({ object: m[1], name: m[2] })));
    const OWNED: Record<string, string[]> = {
      'modules/purchasing': ['purchasing.ts'], 'modules/receiving': ['receiving.ts'], 'modules/production': ['production.ts'],
    };
    const ABOVE: Record<string, string[]> = { 'modules/stock': ['modules/purchasing', 'modules/receiving', 'modules/production'], 'modules/purchasing': ['modules/receiving', 'modules/production'] };
    const found: string[] = [];
    for (const file of walk(SRC)) {
      const area = areaOf(file);
      const src = fs.readFileSync(file, 'utf8');
      for (const upper of ABOVE[area] ?? []) {
        for (const t of tablesIn(OWNED[upper])) {
          const raw = new RegExp(`\\b(from|join)\\s+${t.name}\\b`).test(src);
          const object = new RegExp(`\\b(from|innerJoin|leftJoin|rightJoin|fullJoin|update|insert|delete)\\(\\s*${t.object}\\b`).test(src);
          if (raw || object) found.push(`${path.relative(SRC, file)} reads ${t.name} (${upper})`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  test('inside another module\'s JSON only through what it offers: a Job Card\'s rows (production), an SOB\'s print sides (sales)', () => {
    const OWN_JSON = [
      { owner: 'modules/production', what: /jobCards\.rows|jsonb_array_elements\(\s*\w+\.rows\s*\)/ },
      { owner: 'modules/sales', what: /->'(colors|coatingIds|pantoneInkIds)'|->>'foils'/ },
    ];
    const found = walk(SRC).filter((file) => !['compat', 'data-move'].includes(areaOf(file))).flatMap((file) => {
      const src = fs.readFileSync(file, 'utf8');
      return OWN_JSON.filter((j) => areaOf(file) !== j.owner && j.what.test(src)).map((j) => `${path.relative(SRC, file)} reads inside ${j.owner}'s JSON`);
    });
    expect(found).toEqual([]);
  });

  test('the shared helpers are in common and core: no business module offers them any more', () => {
    const gone = ['modules/reports/report-scope.ts', 'modules/inventory'];
    expect(gone.filter((f) => fs.existsSync(path.join(SRC, f)))).toEqual([]);
    const moved = { 'modules/masters/domain/fields.ts': /export const (textOf|masterName|optionalText|idOf|statusOf)\b/, 'modules/stock/domain/posting-date.ts': /export const (localToday|endOfLocalDay)\b/, 'modules/stock/domain/movement-types.ts': /export const roundTo\b/ };
    expect(Object.entries(moved).filter(([f, re]) => re.test(fs.readFileSync(path.join(SRC, f), 'utf8'))).map(([f]) => f)).toEqual([]);
  });
});
