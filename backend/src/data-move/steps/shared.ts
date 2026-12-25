import { pushTo } from '../../common/collections';
import { Doc, dateOf, localDay, refId, text } from '../core';
import { Move } from '../context';

/**
 * Helpers several steps share (kept from the process approval step when it was taken out, owner 2026-12-24): a
 * record's time, its cancel reason, the audit log by record, numbering in the order made, a machine by its name
 */
const low = (v: unknown) => String(v ?? '').trim().toLowerCase();

/** The current app's machines (not deleted) of this name or identifier, case and spaces aside */
export const machinesNamed = (m: Move, name: string) => m.src.all('machines').filter((x) => x.status !== 2 && (low(x.machineName) === low(name) || low(x.machineIdentifier) === low(name)));

/** When a record was made (its _id's time when it has no createdAt) */
export const createdOf = (d: Doc): Date => dateOf(d.createdAt) ?? new Date(parseInt(String(d._id).slice(0, 8), 16) * 1000);

/**
 * A cancelled step's reason (rule process_steps.cancelled): the record's own, else the reason of its delete or cancel
 * in the audit log, else none given; a deleted one says it was deleted
 */
export const cancelReasonOf = (d: Doc, logs: Doc[]): string => {
  const generic = ['', 'soft deleted', 'cancelled', 'no reason provided', 'updated'];
  const own = text(d.cancelReason);
  const logged = logs.filter((a) => ['DELETE', 'CANCEL'].includes(String(a.action)) && !generic.includes(low(a.reason)))
    .sort((x, y) => (dateOf(y.createdAt)?.getTime() ?? 0) - (dateOf(x.createdAt)?.getTime() ?? 0))[0];
  const why = own && !generic.includes(low(own)) ? own : text(logged?.reason);
  if (d.status === 2) return why ? `Deleted in the current app: ${why}` : 'Deleted in the current app (no reason given)';
  return why ?? 'Cancelled in the current app (no reason given)';
};

/** The audit log by model and record (its reasons) */
export const auditIndex = (m: Move): Map<string, Doc[]> => {
  const out = new Map<string, Doc[]>();
  for (const a of m.src.all('auditlogs')) {
    const k = `${a.moduleName}|${refId(a.documentId)}`;
    pushTo(out, k, a);
  }
  return out;
};

/** The records in the order they were made, each with its platform number (rule process_steps.numbers) */
export const numbered = (m: Move, records: Doc[], prefix: string): { d: Doc; number: string; createdAt: Date }[] => {
  const perYear = new Map<string, number>();
  return records.map((d) => ({ d, createdAt: createdOf(d) }))
    .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || String(x.d._id).localeCompare(String(y.d._id)))
    .map(({ d, createdAt }) => {
      const year = (localDay(createdAt, m.cfg.timeZone) as string).slice(0, 4);
      const n = (perYear.get(year) ?? 0) + 1;
      perYear.set(year, n);
      return { d, createdAt, number: `${prefix}-${year}-${String(n).padStart(4, '0')}` };
    });
};
