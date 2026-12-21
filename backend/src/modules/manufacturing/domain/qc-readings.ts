/**
 * A quality check's readings judged (backend/docs/erpnext-gap-review.md Q1; ERPNext: Quality Inspection's readings
 * against its template, quality_inspection.py). Rules only, no database.
 *
 * - A parameter is numeric (readings 1–10, each within its min and max where they are set) or a text (its value as the
 *   expected one, case and spaces aside). A numeric parameter with no reading fails; a text one with no expected value
 *   is judged by hand.
 * - A row judged by hand (manual: its parameter is a text with no expected value) keeps the result given: pass, fail
 *   or not applicable. A request's own "manual" never makes a number or an expected text judged by hand.
 * - The check fails when any row fails.
 */
import type { QcParameter, QcReading, QcResult } from '../../../db/schema';

export type { QcParameter, QcReading, QcResult };

export const MAX_READINGS = 10;

/**
 * The setting (owner 2026-12-14: "just only pass and fail, how many pass and how many fail"): a quality check, final or
 * in-process, asks only how many passed and how many failed; no check list, readings or sample. Off: the check lists'
 * readings as before
 */
export const QC_COUNTS_ONLY = 'manufacturing.qc_counts_only';

const words = (s: string | null | undefined) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const fmt = (n: number) => String(Math.round(n * 10000) / 10000);

/** What the parameter asks, in words: "2.5 to 3 mm", "at least 2", "Matches the OK sheet" */
export const specOf = (p: QcParameter) => {
  const unit = p.unit ? ` ${p.unit}` : '';
  if (!p.numeric) return p.expected ? `Is "${p.expected}"` : 'Judged by hand';
  const lo = p.min ?? null;
  const hi = p.max ?? null;
  if (lo !== null && hi !== null) return `${fmt(lo)} to ${fmt(hi)}${unit}`;
  if (lo !== null) return `At least ${fmt(lo)}${unit}`;
  if (hi !== null) return `At most ${fmt(hi)}${unit}`;
  return `Measured${unit}`;
};

/** A row's result from its readings (a manual row keeps its own) */
export const judge = (r: Omit<QcReading, 'result'> & { result?: QcResult | null }): QcResult => {
  if (r.manual) return r.result ?? 'pass';
  if (r.numeric) {
    const got = (r.readings ?? []).filter((x): x is number => x !== null && x !== undefined && Number.isFinite(Number(x))).map(Number);
    if (!got.length) return 'fail';
    const lo = r.min ?? null;
    const hi = r.max ?? null;
    return got.every((x) => (lo === null || x >= lo) && (hi === null || x <= hi)) ? 'pass' : 'fail';
  }
  if (!r.expected) return r.result ?? 'pass';
  return words(r.value) === words(r.expected) ? 'pass' : 'fail';
};

/**
 * Each row as given, its readings checked and its result judged; refused (an error's words) when a row is not one of
 * its check list's, a reading is not a number, or there are more than 10
 */
export const judgeAll = (params: QcParameter[], given: Partial<QcReading>[]): { rows: QcReading[]; error: string | null } => {
  const rows: QcReading[] = [];
  for (const p of params) {
    const g = given.find((x) => words(x?.parameter) === words(p.parameter)) ?? {};
    const readings = Array.isArray(g.readings) ? g.readings.map((x) => (x === null || x === undefined || (x as unknown) === '' ? null : Number(x))) : [];
    if (readings.length > MAX_READINGS) return { rows, error: `${p.parameter}: at most ${MAX_READINGS} readings` };
    if (readings.some((x) => x !== null && !Number.isFinite(x))) return { rows, error: `${p.parameter}: a reading is a number` };
    // Judged by hand only when the check list says so (a text with no expected value), never because the request says manual
    const manual = !p.numeric && !p.expected;
    const asked = ['pass', 'fail', 'na'].includes(String(g.result)) ? (g.result as QcResult) : null;
    if (manual && !asked) return { rows, error: `${p.parameter}: pass, fail or not applicable` };
    const row = { ...p, readings: p.numeric ? readings : null, value: p.numeric ? null : String(g.value ?? '').trim().slice(0, 200) || null, manual, note: g.note?.trim()?.slice(0, 300) || null };
    rows.push({ ...row, result: judge({ ...row, result: asked }) });
  }
  return { rows, error: null };
};

export const failedOf = (rows: QcReading[]) => rows.filter((r) => r.result === 'fail');

/**
 * The QC template marked by the inspector (owner 2026-12-14, the final flow, with counts only on): each parameter Pass
 * or Defect, no readings and no sample; every parameter marked. Refused (an error's words) when one is not
 */
export const markAll = (params: QcParameter[], given: Partial<QcReading>[]): { rows: QcReading[]; error: string | null } => {
  const rows: QcReading[] = [];
  for (const p of params) {
    const g = given.find((x) => words(x?.parameter) === words(p.parameter)) ?? {};
    const r = String(g.result ?? '');
    if (!['pass', 'fail'].includes(r)) return { rows, error: `${p.parameter}: Pass or Defect?` };
    rows.push({ ...p, readings: null, value: null, manual: true, result: r as QcResult, note: g.note?.trim()?.slice(0, 300) || null });
  }
  return { rows, error: null };
};
