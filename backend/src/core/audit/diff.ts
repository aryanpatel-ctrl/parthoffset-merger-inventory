/** One changed field of a change document */
export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

const stable = (v: unknown): string => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]]))
  : x)) ?? 'undefined';

/** The fields that differ between two versions (only `fields` when given), values as stored */
export const diff = (before: Record<string, unknown>, after: Record<string, unknown>, fields?: string[]): FieldChange[] => {
  const keys = fields || [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys
    .filter((k) => stable(before[k]) !== stable(after[k]))
    .map((k) => ({ field: k, from: before[k] ?? null, to: after[k] ?? null }));
};
