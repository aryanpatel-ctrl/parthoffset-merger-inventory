/**
 * Where code may reach (ARCHITECTURE.md: one owner per record, layers): read from the import lines of every file in src.
 *  - common/, db/ and core/ sit below the business modules and import nothing from them (core's own routes excepted:
 *    they take the sign-in guard like every route)
 *  - a module is reached from outside only through what it offers: its services, its Nest module, its guard, its hooks,
 *    its types file and its domain/ rules; never its controllers or other inner files. A helper every module needs
 *    (field checks, local dates, rounding, the data scope) lives in common/ or core/, not inside one business module
 *  - stock, purchasing and receiving (the inventory of the current app, split as SAP's IM / Purchasing / goods receipt)
 *    depend one way; stock asks the others through its hooks (ProcurementHooks, ReturnHoldHooks)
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
const OFFERED = [/\.(service|module|guard)$/, /-hooks$/, /-types$/, /\/domain\//, /^modules\/auth\/request-meta$/];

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

  test('the shared helpers are in common and core: no business module offers them any more', () => {
    const gone = ['modules/reports/report-scope.ts', 'modules/inventory'];
    expect(gone.filter((f) => fs.existsSync(path.join(SRC, f)))).toEqual([]);
    const moved = { 'modules/masters/domain/fields.ts': /export const (textOf|masterName|optionalText|idOf|statusOf)\b/, 'modules/stock/domain/posting-date.ts': /export const (localToday|endOfLocalDay)\b/, 'modules/stock/domain/movement-types.ts': /export const roundTo\b/ };
    expect(Object.entries(moved).filter(([f, re]) => re.test(fs.readFileSync(path.join(SRC, f), 'utf8'))).map(([f]) => f)).toEqual([]);
  });
});
