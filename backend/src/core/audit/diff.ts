/**
 * One changed field of a change document. The older rows have field, from and to only; a change recorded through an
 * audit spec (diffDoc) also says what the screen calls the field, and for a line of a table which table and which
 * line, and whether that line was added, removed or changed (Frappe's Version: changed, added, removed, row_changed)
 */
export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
  /** The field as the screen calls it ("Rate", "Delivery date") */
  label?: string;
  /** A line of a table: the table as the screen calls it ("Items"), the line ("line 2: Kraft 250 gsm") and what happened to it */
  table?: string;
  row?: string;
  op?: 'added' | 'removed' | 'changed';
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

type Row = Record<string, unknown>;

/**
 * A field the history follows: its label, and the key holding what the screen shows for it when that is not the
 * value itself (supplierId compared, supplierName shown: the history reads right after the supplier is renamed)
 */
export interface AuditField { label: string; show?: string }

/** A table of lines: its label, how a line is known across versions (its id, or line number), how it is named */
export interface AuditTable { label: string; key: (row: Row) => string; rowLabel: (row: Row) => string; fields: Record<string, AuditField> }

/**
 * What a document's history follows (Frappe: the DocType's fields with track_changes): its fields and its tables of
 * lines. Fields left out (updatedAt, figures worked out, snapshots) are never recorded
 */
export interface AuditSpec { fields: Record<string, AuditField>; tables?: Record<string, AuditTable> }

const shown = (row: Row, key: string, f: AuditField): unknown => {
  const v = row[f.show ?? key];
  return v === undefined ? null : v;
};

/** A line as one phrase: its fields with values ("Quantity 1,200, Rate 14.5") */
const summary = (row: Row, fields: Record<string, AuditField>): string => Object.entries(fields)
  .map(([k, f]) => [f.label, shown(row, k, f)] as const)
  .filter(([, v]) => v !== null && v !== '')
  .map(([l, v]) => `${l} ${typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : String(v)}`)
  .join(', ');

/**
 * What changed between two versions of a document, as the screen names it: each followed field that differs; each
 * line added, removed, or changed field by field (lines matched by the table's key, so a line deleted and written
 * again with the same key is the same line)
 */
export const diffDoc = (spec: AuditSpec, before: Row, after: Row): FieldChange[] => {
  const out: FieldChange[] = [];
  for (const [key, f] of Object.entries(spec.fields)) {
    if (stable(before[key] ?? null) === stable(after[key] ?? null)) continue;
    out.push({ field: key, label: f.label, from: shown(before, key, f), to: shown(after, key, f) });
  }
  for (const [name, t] of Object.entries(spec.tables ?? {})) {
    const was = new Map(((before[name] ?? []) as Row[]).map((r) => [t.key(r), r]));
    const now = new Map(((after[name] ?? []) as Row[]).map((r) => [t.key(r), r]));
    for (const [k, r] of now) {
      const old = was.get(k);
      if (!old) { out.push({ field: name, label: t.label, table: t.label, row: t.rowLabel(r), op: 'added', from: null, to: summary(r, t.fields) }); continue; }
      for (const [fk, f] of Object.entries(t.fields)) {
        if (stable(old[fk] ?? null) === stable(r[fk] ?? null)) continue;
        out.push({ field: `${name}.${fk}`, label: f.label, table: t.label, row: t.rowLabel(r), op: 'changed', from: shown(old, fk, f), to: shown(r, fk, f) });
      }
    }
    for (const [k, r] of was) if (!now.has(k)) out.push({ field: name, label: t.label, table: t.label, row: t.rowLabel(r), op: 'removed', from: summary(r, t.fields), to: null });
  }
  return out;
};
