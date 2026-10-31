import type { MoveReport } from './run';

/** The run's report: per object type what was read and what it becomes, what was written, and the notes */
export const reportText = (r: MoveReport): string => {
  const out: string[] = [];
  out.push(`Data move ${r.mode === 'apply' ? 'APPLIED' : 'DRY RUN (written in a transaction rolled back: nothing stays)'}: ${r.sourceDb} → tenant ${r.tenantId}`);
  for (const p of r.plans) {
    const w = r.written.find((x) => x.type === p.type);
    const tables = Object.entries(p.rows).map(([t, n]) => {
      const inserted = w?.tables[t]?.inserted;
      return `${t} ${n}${inserted !== undefined && inserted !== n ? ` (${inserted} new, ${n - inserted} there already)` : ''}`;
    }).join(', ');
    out.push(`\n== ${p.label}: ${p.read} read → ${tables || 'nothing'}`);
    for (const s of p.summary) out.push(`   ${s}`);
  }
  if (r.notes.length) {
    out.push('\nNotes:');
    for (const n of r.notes) out.push(`  - ${n}`);
  }
  return out.join('\n');
};

export const printReport = (r: MoveReport): void => {
  console.log(reportText(r));
};
