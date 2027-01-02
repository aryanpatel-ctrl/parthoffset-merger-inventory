/**
 * The checks run after every test file on what that file made (owner 2026-12-22: "test like ERPNext, very high level").
 * ERPNext checks every doctype the same way (its links, its cancel, its stock ledger) instead of each test saying it
 * again; here the same: whatever document or stock posting a test file made, these rules hold for it, or the file fails
 * and names the document. Read-only, as the database owner (row-level security does not hide another tenant's rows).
 *
 * Documents
 *   parent-link     a document always made from another one carries its parent link (document_links)
 *   cancel-guard    a cancelled document has nothing open made from it (its cancel waits for them: requiresNoOpenSuccessors)
 *   numbered        a document has its number (a late-numbered type: once past its first status)
 *   same-company    a link never joins two companies or two tenants
 * Stock (ERPNext: the stock ledger and the bin agree; SAP: material documents and the stock tables)
 *   stock-balance   each lot's balance is the sum of its movements, quantity and value
 *   stock-zero      a lot with nothing in it is worth nothing
 *   stock-reversal  a reversal is its line turned round: same lot, the quantity negated (its value may differ: a lot
 *                   shared by two receipts is valued at its average, and the reversal takes what is left at that
 *                   average; stock-balance and stock-zero keep the value right)
 *   stock-lines     a material document has lines
 *   stock-direction an in movement adds, an out movement takes, a transfer leaves nothing behind per item
 *   stock-place     a movement's plant and company are its storage location's
 *   stock-cancelled a cancelled document's postings are all reversed
 *   stock-draft     a draft has posted nothing
 *   stock-kept      what is counted outside the store is in the stock ledger too (0375): our blanks at tooling vendors,
 *                   and reusable waste (its process's count less what was used, scrapped or stayed at a job worker)
 */
import type { Pool } from 'pg';
import { MOVEMENT_TYPES } from '../src/modules/stock/domain/movement-types';

export type Rule =
  | 'parent-link' | 'cancel-guard' | 'numbered' | 'same-company'
  | 'stock-balance' | 'stock-zero' | 'stock-reversal' | 'stock-lines' | 'stock-direction' | 'stock-place' | 'stock-cancelled' | 'stock-draft' | 'stock-kept';

export const RULES: Rule[] = ['parent-link', 'cancel-guard', 'numbered', 'same-company', 'stock-balance', 'stock-zero', 'stock-reversal', 'stock-lines', 'stock-direction', 'stock-place', 'stock-cancelled', 'stock-draft', 'stock-kept'];

declare global {
  // eslint-disable-next-line no-var
  var __invariantSkips: { rules: Rule[]; why: string }[] | undefined;
  // eslint-disable-next-line no-var
  var __invariantTestSkips: Rule[] | undefined;
}

/** This test file breaks these rules on purpose (why: what it tests). Called at the top of the file */
export const allowInvariantBreaks = (rules: Rule[], why: string) => {
  if (!why || why.trim().length < 10) throw new Error('Say why this file breaks the rules on purpose');
  (globalThis.__invariantSkips ??= []).push({ rules, why });
};

/** Only the running test breaks these rules on purpose (why: what it sets up); the next test is checked in full again */
export const allowInvariantBreaksInThisTest = (rules: Rule[], why: string) => {
  if (!why || why.trim().length < 10) throw new Error('Say why this test breaks the rules on purpose');
  (globalThis.__invariantTestSkips ??= []).push(...rules);
};

/** The rules this test file, and the running test, break on purpose; ended: the running test's are forgotten */
export const invariantSkips = (): Rule[] => [...(globalThis.__invariantSkips ?? []).flatMap((s) => s.rules), ...(globalThis.__invariantTestSkips ?? [])];
export const endTestSkips = () => { globalThis.__invariantTestSkips = []; };

/** What the checks need of each document type's lifecycle (read from the registry when the run starts: global-setup) */
export interface LifecycleInfo {
  initial: string;
  closed: string[];
  numberOn?: string;
  actions: Record<string, { from: string[]; to: string; guard: boolean }>;
}
export interface Lifecycles { types: Record<string, LifecycleInfo>; passive: string[] }

/**
 * Documents always made from another one, in inventory and manufacturing: each must carry its parent link, or the
 * flow panel, the trail and the cancel guard (openSuccessors) cannot see it (ERP deep dive 2026-12-22, finding 7.1).
 * Starting documents (a store's own MR, a stock entry, an adjustment, a transfer, a Customer PO …) are not in the list.
 * A job's MR (job_doc_id set) is checked too
 */
export const CHILD_TYPES = ['MI', 'GRN', 'PR', 'DN', 'QR'];

type Q = Pick<Pool, 'query'>;
/** An amendment is made from its cancelled original on purpose (ERPNext: amended_from): no cancel waits for it */
const AMENDMENTS = ['amended_as'];
/**
 * Types whose draft posts by design: a Purchase Return's material review (keep / scrap / retest) moves the rejected goods
 * out of blocked stock before the return is sent (purchase-returns.service review)
 */
const POSTS_WHILE_DRAFT = ['PR'];
const QTY = 0.0005;
const VALUE = 0.01;

const IN_TYPES = Object.entries(MOVEMENT_TYPES).filter(([, t]) => t.direction === 'in').map(([c]) => c);
const OUT_TYPES = Object.entries(MOVEMENT_TYPES).filter(([, t]) => t.direction === 'out').map(([c]) => c);
const TRANSFER_TYPES = Object.entries(MOVEMENT_TYPES).filter(([, t]) => t.direction === 'transfer').map(([c]) => c);

/** The child documents with no parent link (since: made from then on; null: all) */
export const unparented = async (db: Q, since: Date | null = null) => (await db.query<{ doc_type: string; number: string | null }>(`
  select d.doc_type, d.number from documents d
  where ($2::timestamptz is null or d.created_at >= $2)
    and (d.doc_type = any($1) or (d.doc_type = 'MR' and exists (select 1 from material_requisitions m where m.id = d.id and m.job_doc_id is not null)))
    and not exists (select 1 from document_links l where l.to_id = d.id)
  order by d.doc_type, d.number`, [CHILD_TYPES, since])).rows.map((r) => `${r.doc_type} ${r.number ?? '(draft)'}`);

const name = (r: { doc_type: string; number: string | null; id?: string }) => `${r.doc_type} ${r.number ?? `(draft ${String(r.id ?? '').slice(0, 8)})`}`;

/** Every rule's breaks among what was made or changed since `since`: { rule: ["GRN-2026-0003: …"] }, only rules with breaks */
export const checkInvariants = async (db: Q, since: Date, life: Lifecycles, skip: Rule[] = []): Promise<Partial<Record<Rule, string[]>>> => {
  const out: Partial<Record<Rule, string[]>> = {};
  const add = (rule: Rule, lines: string[]) => { if (lines.length && !skip.includes(rule)) out[rule] = lines.slice(0, 20).concat(lines.length > 20 ? [`… and ${lines.length - 20} more`] : []); };
  const on = (rule: Rule) => !skip.includes(rule);

  // ---- documents
  if (on('parent-link')) add('parent-link', (await unparented(db, since)).map((d) => `${d}: no document it was made from`));

  const open = (type: string, status: string) => !(life.types[type]?.closed ?? ['cancelled']).includes(status);
  if (on('cancel-guard')) {
    const rows = (await db.query<{ doc_type: string; number: string | null; id: string; c_type: string; c_number: string | null; c_status: string; relation: string }>(`
      select p.doc_type, p.number, p.id, c.doc_type c_type, c.number c_number, c.status c_status, l.relation
      from documents p join document_links l on l.from_id = p.id join documents c on c.id = l.to_id
      where p.status = 'cancelled' and p.updated_at >= $1 and not (l.relation = any($2))`, [since, [...life.passive, ...AMENDMENTS]])).rows;
    add('cancel-guard', rows.filter((r) => open(r.c_type, r.c_status) && life.types[r.doc_type])
      .map((r) => `${name(r)} is cancelled but ${r.c_type} ${r.c_number ?? '(draft)'} made from it (${r.relation}) is ${r.c_status}`));
  }

  if (on('numbered')) {
    const rows = (await db.query<{ doc_type: string; status: string; id: string }>(`select doc_type, status, id from documents where number is null and created_at >= $1`, [since])).rows;
    add('numbered', rows.filter((r) => {
      const t = life.types[r.doc_type];
      if (!t) return false;
      // A late-numbered type: no number while in its first status, or cancelled / deleted before it was numbered
      if (t.numberOn) return r.status !== t.initial && r.status !== 'cancelled' && !(t.actions[t.numberOn]?.from ?? []).includes(r.status);
      return true;
    }).map((r) => `${r.doc_type} (${r.id.slice(0, 8)}) is ${r.status} with no number`));
  }

  if (on('same-company')) {
    add('same-company', (await db.query<{ f: string; t: string; relation: string }>(`
      select f.doc_type || ' ' || coalesce(f.number, '(draft)') f, t.doc_type || ' ' || coalesce(t.number, '(draft)') t, l.relation
      from document_links l join documents f on f.id = l.from_id join documents t on t.id = l.to_id
      where l.created_at >= $1 and (f.company_id <> t.company_id or f.tenant_id <> t.tenant_id or l.tenant_id <> f.tenant_id)`, [since])).rows
      .map((r) => `${r.f} → ${r.t} (${r.relation}) joins two companies`));
  }

  // ---- stock: the lots touched since then
  const lots = `select distinct tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref from stock_movements where created_at >= $1`;
  if (on('stock-balance') || on('stock-zero')) {
    const rows = (await db.query<{ item: string; loc: string; batch: string; stock_type: string; special: string; mq: string; mv: string; bq: string | null; bv: string | null }>(`
      with t as (${lots}),
      m as (select t.*, sum(s.quantity) mq, sum(s.value) mv from t join stock_movements s using (tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref)
            group by t.tenant_id, t.storage_location_id, t.item_id, t.batch, t.stock_type, t.special_stock, t.special_ref)
      select i.name item, l.code loc, m.batch, m.stock_type, m.special_stock special, m.mq, m.mv, b.quantity bq, b.value bv
      from m left join stock_balances b using (tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref)
      left join items i on i.id = m.item_id left join storage_locations l on l.id = m.storage_location_id`, [since])).rows;
    const lot = (r: typeof rows[number]) => `${r.item} at ${r.loc}${r.batch ? ` batch ${r.batch}` : ''} (${r.stock_type}${r.special ? `, ${r.special}` : ''})`;
    add('stock-balance', rows.filter((r) => Math.abs(Number(r.mq) - Number(r.bq ?? 0)) > QTY || Math.abs(Number(r.mv) - Number(r.bv ?? 0)) > VALUE)
      .map((r) => `${lot(r)}: movements add up to ${Number(r.mq)} worth ${Number(r.mv)}, the balance says ${Number(r.bq ?? 0)} worth ${Number(r.bv ?? 0)}`));
    add('stock-zero', rows.filter((r) => Math.abs(Number(r.bq ?? 0)) <= QTY && Math.abs(Number(r.bv ?? 0)) > VALUE)
      .map((r) => `${lot(r)}: nothing in it but worth ${Number(r.bv)}`));
  }

  if (on('stock-reversal')) {
    add('stock-reversal', (await db.query<{ number: string | null; mt: string }>(`
      select d.number, r.movement_type mt from stock_movements r join stock_movements o on o.id = r.reversal_of join documents d on d.id = r.material_doc_id
      where r.created_at >= $1 and (r.quantity <> -o.quantity or r.item_id <> o.item_id or r.storage_location_id <> o.storage_location_id
        or r.batch <> o.batch or r.stock_type <> o.stock_type or r.special_stock <> o.special_stock or r.special_ref <> o.special_ref)`, [since])).rows
      .map((r) => `${r.number ?? 'a material document'}: its ${r.mt} reversal is not its line turned round`));
  }

  if (on('stock-lines')) {
    add('stock-lines', (await db.query<{ number: string | null }>(`
      select d.number from material_documents m join documents d on d.id = m.id
      where m.created_at >= $1 and not exists (select 1 from stock_movements s where s.material_doc_id = m.id)`, [since])).rows
      .map((r) => `${r.number ?? 'a material document'} has no lines`));
  }

  if (on('stock-direction')) {
    const wrongSign = (await db.query<{ number: string | null; mt: string; q: string; rev: boolean }>(`
      select d.number, s.movement_type mt, s.quantity q, s.reversal_of is not null rev from stock_movements s join documents d on d.id = s.material_doc_id
      where s.created_at >= $1 and s.quantity <> 0 and (
        (s.movement_type = any($2) and (s.quantity > 0) = (s.reversal_of is not null)) or
        (s.movement_type = any($3) and (s.quantity < 0) = (s.reversal_of is not null)))`, [since, IN_TYPES, OUT_TYPES])).rows
      .map((r) => `${r.number ?? 'a material document'}: ${r.mt}${r.rev ? ' reversal' : ''} of ${Number(r.q)} goes the wrong way`);
    const leftBehind = (await db.query<{ number: string | null; mt: string; item: string; q: string; v: string }>(`
      select d.number, s.movement_type mt, i.name item, sum(s.quantity) q, sum(s.value) v from stock_movements s join documents d on d.id = s.material_doc_id join items i on i.id = s.item_id
      where s.material_doc_id in (select material_doc_id from stock_movements where created_at >= $1) and s.movement_type = any($2)
      group by d.number, s.material_doc_id, s.movement_type, i.name having abs(sum(s.quantity)) > ${QTY} or abs(sum(s.value)) > ${VALUE}`, [since, TRANSFER_TYPES])).rows
      .map((r) => `${r.number ?? 'a material document'}: its ${r.mt} of ${r.item} leaves ${Number(r.q)} worth ${Number(r.v)} behind`);
    add('stock-direction', [...wrongSign, ...leftBehind]);
  }

  if (on('stock-place')) {
    add('stock-place', (await db.query<{ number: string | null; mt: string }>(`
      select d.number, s.movement_type mt from stock_movements s join storage_locations l on l.id = s.storage_location_id join plants p on p.id = l.plant_id
      join material_documents m on m.id = s.material_doc_id join documents d on d.id = m.id
      where s.created_at >= $1 and (s.plant_id <> l.plant_id or s.company_id <> p.company_id or s.company_id <> m.company_id)`, [since])).rows
      .map((r) => `${r.number ?? 'a material document'}: its ${r.mt} line is booked to another plant or company than its storage location's`));
  }

  if (on('stock-cancelled')) {
    add('stock-cancelled', (await db.query<{ doc_type: string; number: string | null; id: string; item: string; q: string }>(`
      with own as (select d.id doc_id, md.id md_id from documents d join material_documents md on md.reference_doc_id = d.id where d.status = 'cancelled' and d.updated_at >= $1),
      every as (select doc_id, md_id from own union select o.doc_id, r.id from own o join material_documents r on r.reversal_of = o.md_id),
      net as (select e.doc_id, s.item_id, sum(s.quantity) q from every e join stock_movements s on s.material_doc_id = e.md_id
              group by e.doc_id, s.item_id, s.storage_location_id, s.batch, s.stock_type, s.special_stock, s.special_ref having abs(sum(s.quantity)) > ${QTY})
      select d.doc_type, d.number, d.id, i.name item, n.q from net n join documents d on d.id = n.doc_id join items i on i.id = n.item_id`, [since])).rows
      .map((r) => `${name(r)} is cancelled but ${Number(r.q)} of ${r.item} it posted is still there`));
  }

  if (on('stock-draft')) {
    add('stock-draft', (await db.query<{ doc_type: string; number: string | null; id: string }>(`
      select distinct d.doc_type, d.number, d.id from documents d join material_documents md on md.reference_doc_id = d.id
      where d.status = 'draft' and md.created_at >= $1 and md.reversal_of is null and not (d.doc_type = any($2))`, [since, POSTS_WHILE_DRAFT])).rows
      .map((r) => `${name(r)} is a draft but has posted stock`));
  }

  if (on('stock-kept')) {
    const blanks = (await db.query<{ name: string; kind: string; counted: number; ledger: string }>(`
      select s.name, v.kind, sum(v.quantity)::int counted, coalesce((select sum(b.quantity) from stock_balances b join items i on i.id = b.item_id join storage_locations l on l.id = b.storage_location_id
        where i.tenant_id = v.tenant_id and i.system_key = 'blank_' || v.kind and l.supplier_id = v.supplier_id), 0) ledger
      from vendor_tool_stock_moves v join suppliers s on s.id = v.supplier_id
      where v.supplier_id in (select supplier_id from vendor_tool_stock_moves where created_at >= $1) group by v.tenant_id, v.supplier_id, s.name, v.kind`, [since])).rows
      .filter((r) => Number(r.counted) !== Number(r.ledger)).map((r) => `${r.name} has ${r.counted} of our ${r.kind}, the stock ledger says ${Number(r.ledger)}`);
    const waste = (await db.query<{ number: string; seq: number; there: string; ledger: string }>(`
      select d.number, l.seq, greatest(0,
          coalesce((select sum(o.scrap_qty - o.scrap_final_qty) from work_order_outputs o where o.wo_id = l.wo_id and o.seq = l.seq and o.cancelled_at is null and o.order_id is null), 0)
          + coalesce((select sum(q.scrap_qty - q.scrap_final_qty) from work_order_qc_decisions q where q.wo_id = l.wo_id and q.seq = l.seq and q.cancelled_at is null), 0)
          + coalesce((select sum(i.sorting_rejected_qty - i.sorting_final_qty) from work_order_inspections i where i.wo_id = l.wo_id and i.seq = l.seq and i.cancelled_at is null), 0)
          - coalesce((select sum(u.quantity) from work_order_make_ready_uses u join work_order_runs r on r.id = u.run_id where u.from_seq = l.seq and coalesce(u.from_wo_id, r.wo_id) = l.wo_id), 0)
          - coalesce((select sum(m.quantity) from reusable_waste_moves m where m.wo_id = l.wo_id and m.seq = l.seq and m.kind = 'scrap' and m.cancelled_at is null), 0)
          - coalesce((select sum(case when m.kind = 'job_work_out' then m.quantity else -m.quantity end) from reusable_waste_moves m join documents j on j.id = m.job_work_id and j.status = 'closed'
              where m.wo_id = l.wo_id and m.seq = l.seq and m.kind <> 'scrap' and m.cancelled_at is null), 0)) there,
        coalesce((select sum(b.quantity) from stock_balances b join items i on i.id = b.item_id where i.tenant_id = l.tenant_id and i.system_key like 'reusable_%' and b.batch = d.number || '/' || l.seq), 0) ledger
      from reusable_waste_lots l join documents d on d.id = l.wo_id
      -- Only where scrap is kept apart (the sheet flow): elsewhere no reusable waste is kept
      where exists (select 1 from work_order_runs r where r.wo_id = l.wo_id and r.seq = l.seq and r.scrap_apart and r.phase is not null)`)).rows
      .filter((r) => Number(r.there) !== Number(r.ledger)).map((r) => `${r.number} operation ${r.seq} has ${Number(r.there)} reusable, the stock ledger says ${Number(r.ledger)}`);
    add('stock-kept', [...blanks, ...waste]);
  }

  return out;
};

/** The lifecycle actions taken since then, per type ("GRN.submit"), from the change documents */
export const actionsTaken = async (db: Q, since: Date): Promise<string[]> => (await db.query<{ a: string }>(`
  select distinct doc_type || '.' || (meta ->> 'action') a from change_log where meta ? 'action' and at >= $1
  union select distinct doc_type || '.create' from change_log where action = 'create' and at >= $1`, [since])).rows.map((r) => r.a).sort();

/** Every lifecycle action of every type ("GRN.submit"), with create for each type */
export const actionsDefined = (life: Lifecycles): string[] =>
  Object.entries(life.types).flatMap(([type, t]) => [`${type}.create`, ...Object.keys(t.actions).map((a) => `${type}.${a}`)]).sort();
