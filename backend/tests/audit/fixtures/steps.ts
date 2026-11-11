/**
 * The audit's step recorder: each check runs on its own, its result (PASS, FAIL with the error, BLOCKED when a step it
 * needs failed) and its evidence (the figures it saw) are kept, and written to tests/audit/out/<file>.json for the report.
 * A FAIL never hides the steps after it: they still run when they can.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface StepRow { id: string; name: string; result: 'PASS' | 'FAIL' | 'BLOCKED' | 'PARTIAL'; facts?: unknown; error?: string; needs?: string[] }

export const recorder = (file: string) => {
  const rows: StepRow[] = [];
  const failed = new Set<string>();
  /** fn returns its evidence; throw (or a failed expect) is a FAIL; return { partial: '…' } marks it PARTIAL */
  const step = async <T>(id: string, name: string, fn: () => Promise<T>, needs: string[] = []): Promise<T | undefined> => {
    const missing = needs.filter((n) => failed.has(n));
    if (missing.length) {
      rows.push({ id, name, result: 'BLOCKED', needs: missing });
      failed.add(id);
      return undefined;
    }
    try {
      const facts = await fn();
      const partial = (facts as { partial?: string } | undefined)?.partial;
      rows.push({ id, name, result: partial ? 'PARTIAL' : 'PASS', facts });
      return facts;
    } catch (e) {
      const err = e as Error & { cause?: Error };
      rows.push({ id, name, result: 'FAIL', error: `${err.message}${err.cause?.message ? ` (cause: ${err.cause.message})` : ''}`.slice(0, 1500) });
      failed.add(id);
      return undefined;
    }
  };
  const save = () => {
    const dir = join(__dirname, '..', 'out');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${file}.json`), JSON.stringify(rows, null, 2));
  };
  return { step, save, rows };
};
