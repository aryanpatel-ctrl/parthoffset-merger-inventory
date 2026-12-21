import { Injectable } from '@nestjs/common';
import { eq, sql, SQL } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { roundTo } from '../../common/numbers';
import { DataScope, inScope } from '../../core/authz/data-scope';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { items, stockBatches } from '../../db/schema';
import { TRANSFERS } from '../stock/domain/movement-types';
import { lastSteps, receiptLinks, RunFact, RunFrom, runCode, runLinks } from '../manufacturing/domain/run-batches';
import type { StepFacts } from '../manufacturing/domain/step-flow';

/** The right a trace is read with: the stock ledger's (what it shows is limited to the plants where the user holds it) */
export const BATCH_TRACE_READ = 'stock_read';
/** How many batches one trace follows each way (a batch split again and again stops there, said in the answer) */
const MAX_FAMILY = 25;

/** What happened to a batch's stock, one kind per line of the trace */
export type TraceKind =
  | 'receipt' | 'opening' | 'production' | 'from_batch' | 'back_from_job' | 'count_more'
  | 'issue' | 'to_job' | 'to_supplier' | 'scrap' | 'delivery' | 'to_batch' | 'count_less';
const IN_KINDS: TraceKind[] = ['receipt', 'opening', 'production', 'from_batch', 'back_from_job', 'count_more'];

/** A document a trace line names: its id, type and number */
export interface TraceDoc { id: string; type: string; number: string | null }
export interface TraceLine {
  batch: string; kind: TraceKind; quantity: number; firstOn: string; lastOn: string; document: TraceDoc | null;
  purchaseOrder: TraceDoc | null; supplier: { id: string; name: string } | null; supplierBatch: string | null;
  requisition: TraceDoc | null; job: TraceDoc | null; otherBatch: string | null; otherStockType: string | null;
  /** Finished goods: the order they are made for; a delivery: its customer and challan */
  order: TraceDoc | null; client: { id: string; name: string } | null; challanNo: string | null;
}
/** What a job made (its finished goods batches, for their orders) and where they went (dispatches to customers) */
export interface JobOutput {
  job: TraceDoc;
  /** fromRuns (owner 2026-12-14): the last step's runs its receipts took, first in first out (domain/run-batches.ts) */
  made: { itemId: string; itemName: string; batch: string; quantity: number; order: TraceDoc | null; fromRuns: RunFrom[] }[];
  dispatched: { itemId: string; itemName: string; batch: string; quantity: number; dispatch: TraceDoc; challanNo: string | null; challanDate: string | null; client: { id: string; name: string } | null; order: TraceDoc | null }[];
  /**
   * The runs that worked it (owner 2026-12-13, the workflow PDF: "trace which runs used it"): the job's step entries (not
   * reversed), the first step's being the ones that took its paper; and what went to job workers for it
   */
  runs: { card: TraceDoc; code: string; operation: string; side: string | null; firstStep: boolean; rowNo: number; entryDate: string; machine: string | null; good: number; waste: number;
    /** The runs of the step before it this one took, in that step's unit (owner 2026-12-14: a batch number per run) */
    from: RunFrom[]; fromUnit: string | null; unitOut: string | null }[];
  jobWork: { challan: TraceDoc; operation: string; supplier: string; pieces: number | null; status: string; challanDate: string | null }[];
}

/** Movements that take store stock into a job's (or a job worker's for the job) and back: the job is the other leg's */
const JOB_TRANSFERS = ['issue_to_job', 'return_from_job', 'supply_to_job_worker', 'supplied_back_to_store', 'to_rework', 'from_rework'];
export interface TraceBatch {
  batch: string; level: number; record: { expiryDate: string | null; status: string; follows: string | null } | null;
  cameFrom: TraceLine[]; wentTo: TraceLine[]; now: { storageLocationId: string; location: string; plantId: string; stockType: string; quantity: number }[];
  totals: { in: number; out: number; now: number; matches: boolean };
}

type Row = Record<string, string | null>;

/**
 * Batch trace (SAP: batch where-used list / batch information cockpit, both directions; Dynamics 365: batch tracing
 * forward and backward), read from the stock ledger and the documents its postings name: where a batch came from (the
 * GRN, its PO, the supplier and the supplier's own batch; opening stock; the batch it was moved out of, and theirs in
 * turn), where it went (material issues to MRs and their Job Cards, net of what came back; returns to the supplier;
 * scrap; count differences; the batches it was moved into, and theirs in turn), what is left and where, and its own
 * check (in − out = now). A cancelled posting and its reversal cancel each other. Moves inside the batch (bin to bin,
 * into blocked stock) are its movements, not where it went. Owner 2026-11-22 (the ERPNext check: batch traceability
 * through the Manufacture entry): a batch taken by a job (issued to its work in process, used at an Operation Card's
 * entry, supplied to its job worker) names the job, and what that job made (its finished goods batches, for their
 * orders) and where they went (each dispatch, its challan and customer); a finished goods batch (its order's stock) is
 * traced too: made by its job, reworked, delivered. Backward from a job: the batches it took (its MRs' issues, its work
 * in process, its floor stock, its job worker's supply) and where each came from, and what it made. Only the plants
 * where the user holds the right; it never writes.
 */
@Injectable()
export class BatchTraceService {
  /** Batches and jobs a text names: our batch, the supplier's batch on a GRN, a GRN number, the number of a job MRs are for (a Job Card) */
  async search(ctx: Ctx, scope: DataScope, text: string) {
    const q = String(text ?? '').trim();
    if (q.length < 2) throw new DomainError('Give at least 2 characters of a batch, a supplier\'s batch, a GRN or a Job Card number', 422);
    const like = likeText(q);
    const [batches, bySupplier, byGrn, jobs] = await Promise.all([
      ctx.tx.execute<Row>(sql`
        select m.item_id, i.name as item_name, i.item_type, m.batch, max(m.moment) as last_at from stock_movements m join items i on i.id = m.item_id
        where m.batch <> '' and m.batch ilike ${like} ${this.scoped(scope, sql`m.company_id`, sql`m.plant_id`)} group by m.item_id, i.name, i.item_type, m.batch order by max(m.moment) desc limit 30`),
      ctx.tx.execute<Row>(sql`
        select distinct gl.item_id, i.name as item_name, i.item_type, gl.batch, gl.supplier_batch, d.number as grn_number from grn_lines gl
        join grns g on g.id = gl.grn_id join documents d on d.id = g.id join items i on i.id = gl.item_id
        where gl.supplier_batch <> '' and gl.supplier_batch ilike ${like} ${this.scoped(scope, sql`g.company_id`, sql`g.plant_id`)} limit 30`),
      ctx.tx.execute<Row>(sql`
        select distinct gl.item_id, i.name as item_name, i.item_type, gl.batch, gl.supplier_batch, d.number as grn_number from grn_lines gl
        join grns g on g.id = gl.grn_id join documents d on d.id = g.id join items i on i.id = gl.item_id
        where gl.batch <> '' and d.number ilike ${like} ${this.scoped(scope, sql`g.company_id`, sql`g.plant_id`)} limit 30`),
      ctx.tx.execute<Row>(sql`
        select d.id, d.doc_type, d.number from documents d
        where d.number ilike ${like} and exists (select 1 from material_requisitions mr where mr.job_doc_id = d.id) ${this.scoped(scope, sql`d.company_id`, sql`d.plant_id`)}
        order by d.created_at desc limit 20`),
    ]);
    const out = new Map<string, { itemId: string; itemName: string; itemType: string; batch: string; supplierBatch: string | null; grnNumber: string | null; found: 'batch' | 'supplier batch' | 'GRN' }>();
    const add = (r: Row, found: 'batch' | 'supplier batch' | 'GRN') => {
      const key = `${r.item_id}|${r.batch}`;
      if (!out.has(key)) out.set(key, { itemId: r.item_id as string, itemName: r.item_name as string, itemType: r.item_type as string, batch: r.batch as string, supplierBatch: r.supplier_batch || null, grnNumber: r.grn_number ?? null, found });
    };
    batches.rows.forEach((r) => add(r, 'batch'));
    bySupplier.rows.forEach((r) => add(r, 'supplier batch'));
    byGrn.rows.forEach((r) => add(r, 'GRN'));
    return { batches: [...out.values()], jobs: jobs.rows.map((j) => ({ id: j.id as string, type: j.doc_type as string, number: j.number })) };
  }

  /** One batch of one item, traced both ways */
  async trace(ctx: Ctx, scope: DataScope, itemId: string, batchName: string) {
    const batch = String(batchName ?? '').trim();
    if (!batch) throw new DomainError('Which batch? (only stock with a batch can be traced)', 422);
    const [item] = await ctx.tx.select({ id: items.id, name: items.name, itemType: items.itemType, uom: items.stockUom }).from(items).where(eq(items.id, itemId)).limit(1);
    if (!item) throw new DomainError('Item not found', 404);
    const first = await this.batchRows(ctx, scope, item.id, batch);
    if (!first.length) throw new DomainError(`No stock of ${item.name} has ever been in batch ${batch}${scope === 'all' ? '' : ' at a plant you may see'}`, 404);

    // The family: this batch, the batches it was moved into (and theirs), the batches it was moved out of (and theirs)
    const family = new Map<string, { level: number; rows: Row[] }>([[batch, { level: 0, rows: first }]]);
    let cut = false;
    const walk = async (start: string, step: 1 | -1) => {
      const queue = [start];
      while (queue.length) {
        const at = queue.shift() as string;
        const here = family.get(at) as { level: number; rows: Row[] };
        for (const next of this.otherBatches(here.rows, at, step)) {
          if (family.has(next)) continue;
          if (family.size >= MAX_FAMILY * 2) { cut = true; return; }
          family.set(next, { level: here.level + step, rows: await this.batchRows(ctx, scope, item.id, next) });
          queue.push(next);
        }
      }
    };
    await walk(batch, 1);
    await walk(batch, -1);

    const names = [...family.keys()];
    const [records, supplierBatches, balances] = await Promise.all([
      ctx.tx.execute<Row>(sql`
        select b.batch, b.expiry_date::text as expiry_date, b.status, pb.batch as follows, root.expiry_date::text as root_expiry, root.status as root_status from stock_batches b
        left join stock_batches pb on pb.id = b.parent_id left join stock_batches root on root.id = coalesce(b.parent_id, b.id)
        where b.item_id = ${item.id} and b.batch in ${names}`),
      ctx.tx.execute<Row>(sql`select grn_id, batch, supplier_batch from grn_lines where item_id = ${item.id} and batch in ${names} and supplier_batch <> ''`),
      ctx.tx.execute<Row>(sql`
        select b.batch, b.storage_location_id, l.name as location, b.plant_id, b.stock_type, b.quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id
        where b.item_id = ${item.id} and b.batch in ${names} and b.special_stock in ('', 'order') and b.quantity > 0 ${this.scoped(scope, sql`b.company_id`, sql`b.plant_id`)}
        order by l.name, b.stock_type`),
    ]);
    const recordOf = new Map(records.rows.map((r) => [r.batch as string, { expiryDate: r.root_expiry, status: (r.root_status ?? r.status) as string, follows: r.follows }]));
    const supplierBatchOf = new Map(supplierBatches.rows.map((r) => [`${r.grn_id}|${r.batch}`, r.supplier_batch as string]));

    const traced: TraceBatch[] = [...family.entries()].map(([name, f]) => {
      const lines = this.linesOf(f.rows, name, supplierBatchOf);
      const now = balances.rows.filter((b) => b.batch === name).map((b) => ({ storageLocationId: b.storage_location_id as string, location: b.location as string, plantId: b.plant_id as string, stockType: b.stock_type as string, quantity: Number(b.quantity) }));
      const cameFrom = lines.filter((l) => IN_KINDS.includes(l.kind));
      const wentTo = lines.filter((l) => !IN_KINDS.includes(l.kind));
      const totals = { in: q3(cameFrom.reduce((t, l) => t + l.quantity, 0)), out: q3(wentTo.reduce((t, l) => t + l.quantity, 0)), now: q3(now.reduce((t, l) => t + l.quantity, 0)) };
      return { batch: name, level: f.level, record: recordOf.get(name) ?? null, cameFrom, wentTo, now, totals: { ...totals, matches: q3(totals.in - totals.out) === totals.now } };
    }).sort((a, b) => a.level - b.level || a.batch.localeCompare(b.batch));

    // The jobs the batch went into (or came from): what each made and where it went
    const jobIds = [...new Set(traced.flatMap((b) => [...b.cameFrom, ...b.wentTo]).map((l) => l.job?.id).filter(Boolean))] as string[];
    return {
      item: { id: item.id, name: item.name, itemType: item.itemType, uom: item.uom }, batch,
      batches: traced, cut, jobs: await this.outputOf(ctx, scope, jobIds),
      movements: first.map((r) => ({
        id: r.id as string, at: r.moment, postingDate: r.posting_date, movementType: r.movement_type, stockType: r.stock_type, quantity: Number(r.quantity),
        storageLocationId: r.storage_location_id, location: r.location, document: r.matdoc_id ? { id: r.matdoc_id, type: 'MATDOC', number: r.matdoc_number } : null,
        reference: r.ref_id ? { id: r.ref_id, type: r.ref_type, number: r.ref_number } : null, otherBatch: r.pair_batch !== r.batch ? r.pair_batch : null,
        reversalOf: r.reversal_of, reason: r.reason, by: r.user_id,
      })),
    };
  }

  /** Backward from a job: the batches its MRs were issued (net of what came back) and where each came from */
  async job(ctx: Ctx, scope: DataScope, jobDocId: string) {
    const [job] = (await ctx.tx.execute<Row>(sql`select id, doc_type, number, company_id, plant_id from documents where id = ${jobDocId}`)).rows;
    if (!job) throw new DomainError('Job not found', 404);
    // What it took out of the stores: its MRs' issues, its work in process (issued, returned), its floor stock used at
    // its Operation Cards' entries, what its job worker was supplied (net of what came back)
    const used = await ctx.tx.execute<Row>(sql`
      select m.item_id, i.name as item_name, i.item_type, i.stock_uom as uom, m.batch, -sum(m.quantity) as quantity, string_agg(distinct coalesce(mrd.number, rd.number), ', ') as mrs
      from stock_movements m join items i on i.id = m.item_id
      join material_documents md on md.id = m.material_doc_id
      left join material_documents om on om.id = md.reversal_of
      left join documents rd on rd.id = coalesce(om.reference_doc_id, md.reference_doc_id)
      left join material_issues mi on mi.id = rd.id
      left join material_requisitions mr on mr.id = coalesce(mi.mr_id, rd.id)
      left join documents mrd on mrd.id = mr.id
      left join operation_cards oc on oc.id = rd.id
      left join lateral (
        select x.special_ref from stock_movements x
        where m.movement_type in ${JOB_TRANSFERS} and x.material_doc_id = m.material_doc_id and x.item_id = m.item_id and x.movement_type = m.movement_type and x.quantity = -m.quantity and x.id <> m.id
        order by abs(x.line_no - m.line_no) limit 1
      ) p on true
      where m.special_stock = '' and m.movement_type in ${['issue', 'issue_return', ...JOB_TRANSFERS]}
        and coalesce(mr.job_doc_id, oc.card_id, p.special_ref) = ${job.id} ${this.scoped(scope, sql`m.company_id`, sql`m.plant_id`)}
      group by m.item_id, i.name, i.item_type, i.stock_uom, m.batch
      having sum(m.quantity) <> 0
      order by i.name, m.batch`);
    const materials = [];
    for (const u of used.rows) {
      const origin = u.batch ? (await this.trace(ctx, scope, u.item_id as string, u.batch)).batches.filter((b) => b.level <= 0).flatMap((b) => b.cameFrom.filter((l) => ['receipt', 'opening', 'production'].includes(l.kind))) : [];
      materials.push({ itemId: u.item_id as string, itemName: u.item_name as string, itemType: u.item_type as string, uom: u.uom as string, batch: u.batch || null, quantity: q3(Number(u.quantity)), requisitions: u.mrs, origin });
    }
    const [output] = await this.outputOf(ctx, scope, [job.id as string]);
    return { job: { id: job.id as string, type: job.doc_type as string, number: job.number }, materials, made: output?.made ?? [], dispatched: output?.dispatched ?? [], runs: output?.runs ?? [], jobWork: output?.jobWork ?? [] };
  }

  /** What each job made (its production receipts' finished goods, net of cancels) and where those batches went (dispatches) */
  private async outputOf(ctx: Ctx, scope: DataScope, jobIds: string[]): Promise<JobOutput[]> {
    if (!jobIds.length) return [];
    const [jobs, made] = await Promise.all([
      ctx.tx.execute<Row>(sql`select id, doc_type, number from documents where id in ${jobIds}`),
      ctx.tx.execute<Row>(sql`
        select pr.card_id, m.item_id, i.name as item_name, m.batch, m.special_ref as order_id, od.number as order_number, od.doc_type as order_type, sum(m.quantity) as quantity
        from stock_movements m join items i on i.id = m.item_id
        join material_documents md on md.id = m.material_doc_id
        left join material_documents om on om.id = md.reversal_of
        join production_receipts pr on pr.id = coalesce(om.reference_doc_id, md.reference_doc_id)
        left join documents od on od.id = m.special_ref
        where m.movement_type = 'production_receipt' and pr.card_id in ${jobIds} ${this.scoped(scope, sql`m.company_id`, sql`m.plant_id`)}
        group by pr.card_id, m.item_id, i.name, m.batch, m.special_ref, od.number, od.doc_type
        having sum(m.quantity) <> 0
        order by i.name, m.batch`),
    ]);
    const lots = made.rows.map((r) => sql`(${r.item_id}::uuid, ${r.batch}::text, ${r.order_id}::uuid)`);
    const sent = lots.length ? (await ctx.tx.execute<Row>(sql`
      select m.item_id, i.name as item_name, m.batch, m.special_ref as order_id, od.number as order_number, od.doc_type as order_type,
             dd.id as dispatch_id, dd.doc_type as dispatch_type, dd.number as dispatch_number, dsp.challan_no, dsp.challan_date::text as challan_date,
             c.id as client_id, c.name as client_name, -sum(m.quantity) as quantity
      from stock_movements m join items i on i.id = m.item_id
      join material_documents md on md.id = m.material_doc_id
      left join material_documents om on om.id = md.reversal_of
      join dispatches dsp on dsp.id = coalesce(om.reference_doc_id, md.reference_doc_id)
      join documents dd on dd.id = dsp.id
      left join clients c on c.id = dsp.client_id
      left join documents od on od.id = m.special_ref
      where m.movement_type = 'delivery' and (m.item_id, m.batch, m.special_ref) in (${sql.join(lots, sql`, `)}) ${this.scoped(scope, sql`m.company_id`, sql`m.plant_id`)}
      group by m.item_id, i.name, m.batch, m.special_ref, od.number, od.doc_type, dd.id, dd.doc_type, dd.number, dsp.challan_no, dsp.challan_date, c.id, c.name
      having sum(m.quantity) <> 0
      order by dsp.challan_date, dd.number`)).rows : [];
    const orderOf = (r: Row): TraceDoc | null => (r.order_id ? { id: r.order_id, type: r.order_type as string, number: r.order_number } : null);
    // The runs (step entries) and the job work of these jobs
    const [runs, work] = await Promise.all([
      ctx.tx.execute<Row>(sql`
        select o.card_id, o.id as opc_id, od.doc_type as opc_type, od.number as opc_number, coalesce(ot.label, o.operation) as operation, o.side,
               (o.seq = (select min(f.seq) from operation_cards f join documents fd on fd.id = f.id where f.card_id = o.card_id and f.kind = 'step' and fd.status <> 'cancelled')) as first_step,
               r.row_no::text as row_no, r.entry_date::text as entry_date, mc.name as machine, r.good, r.waste,
               r.id as row_id, r.not_accounted, extract(epoch from r.created_at)::text as at, o.kind, o.seq::text as seq, o.sob_id, o.planned_in, o.allowance, o.planned_out, o.unit_in, o.unit_out
        from operation_card_rows r join operation_cards o on o.id = r.card_id join documents od on od.id = o.id
        left join operation_types ot on ot.tenant_id = o.tenant_id and ot.code = o.operation
        left join machines mc on mc.id = r.machine_id
        where o.card_id in ${jobIds} and r.reversed_at is null ${this.scoped(scope, sql`o.company_id`, sql`o.plant_id`)}
        order by o.seq, r.row_no`),
      ctx.tx.execute<Row>(sql`
        select c.card_id, c.id, d.doc_type, d.number, d.status, coalesce(ot.label, o.operation) as operation, s.name as supplier, c.pieces, d.created_at::date::text as challan_date
        from job_work_challans c join documents d on d.id = c.id join operation_cards o on o.id = c.opc_id join suppliers s on s.id = c.supplier_id
        left join operation_types ot on ot.tenant_id = o.tenant_id and ot.code = o.operation
        where c.card_id in ${jobIds} and d.status <> 'cancelled' ${this.scoped(scope, sql`c.company_id`, sql`c.plant_id`)}
        order by d.created_at`),
    ]);
    // Owner 2026-12-14 (a batch number per run): the job's steps (live cards, from their plan), their runs, and its
    // receipts' lines in the order posted, to link them first in, first out
    const [cards, lines] = await Promise.all([
      ctx.tx.execute<Row>(sql`
        select o.card_id, o.id, o.seq::text as seq, o.sob_id, o.planned_in, o.allowance, o.planned_out, o.unit_out
        from operation_cards o join documents d on d.id = o.id where o.card_id in ${jobIds} and o.kind = 'step' and d.status <> 'cancelled'`),
      ctx.tx.execute<Row>(sql`
        select pr.card_id, l.id, l.sob_id, l.item_id, l.batch, l.order_id, l.quantity, pr.extra_pieces, l.line_no from production_receipt_lines l join production_receipts pr on pr.id = l.receipt_id
        join documents d on d.id = pr.id where pr.card_id in ${jobIds} and d.status = 'posted' order by pr.created_at, l.line_no`),
    ]);
    const chainOf = (jobId: string) => {
      const steps: StepFacts[] = cards.rows.filter((c) => c.card_id === jobId).map((c) => ({
        id: c.id as string, seq: Number(c.seq), sobId: c.sob_id, plannedIn: Number(c.planned_in), allowance: Number(c.allowance), plannedOut: Number(c.planned_out), good: 0, waste: 0, notAccounted: 0, final: false,
      }));
      const facts: RunFact[] = runs.rows.filter((r) => r.card_id === jobId && r.kind === 'step').map((r) => ({
        id: r.row_id as string, stepId: r.opc_id as string, code: runCode(String(r.opc_number), Number(r.row_no)), at: Number(r.at), good: Number(r.good), waste: Number(r.waste), notAccounted: Number(r.not_accounted),
      }));
      const links = runLinks(steps, facts);
      // Each finished lot (item, batch, order): the last step's runs of its product its receipt lines took
      const lots = new Map<string, RunFrom[]>();
      for (const last of lastSteps(steps)) {
        const mine = lines.rows.filter((l) => l.card_id === jobId && (last.sobId === null || l.sob_id === last.sobId));
        // A receipt's extra pieces (owner 2026-12-13: the last step gave beyond the order and its overs) came from the same
        // runs, after its lines; they go into its first line's lot
        const demand = mine.flatMap((l) => [{ key: l.id as string, quantity: Number(l.quantity) },
          ...(Number(l.line_no) === 1 && Number(l.extra_pieces ?? 0) > 0 ? [{ key: `extra:${l.id}`, quantity: Number(l.extra_pieces) }] : [])]);
        for (const [key, from] of receiptLinks(last, facts, demand)) {
          const lineId = key.replace(/^extra:/, '');
          const l = mine.find((x) => x.id === lineId) as Row;
          const k = `${l.item_id}|${l.batch}|${l.order_id}`;
          const all = lots.get(k) ?? [];
          for (const f of from) {
            const same = all.find((a) => a.code === f.code);
            if (same) same.quantity = q3(same.quantity + f.quantity);
            else all.push({ ...f });
          }
          lots.set(k, all);
        }
      }
      const sourceUnit = (stepId: string) => {
        const me = steps.find((s) => s.id === stepId);
        const src = me ? steps.filter((s) => s.seq < me.seq && (s.sobId === null || s.sobId === me.sobId)).sort((a, b) => b.seq - a.seq)[0] : null;
        return src ? (cards.rows.find((c) => c.id === src.id)?.unit_out ?? null) : null;
      };
      return { links, lots, sourceUnit };
    };
    return jobs.rows.map((j) => {
      const chain = chainOf(j.id as string);
      const mine = made.rows.filter((r) => r.card_id === j.id);
      const key = (r: Row) => `${r.item_id}|${r.batch}|${r.order_id}`;
      const lotsOfJob = new Set(mine.map(key));
      return {
        job: { id: j.id as string, type: j.doc_type as string, number: j.number },
        made: mine.map((r) => ({ itemId: r.item_id as string, itemName: r.item_name as string, batch: r.batch as string, quantity: q3(Number(r.quantity)), order: orderOf(r), fromRuns: chain.lots.get(key(r)) ?? [] })),
        dispatched: sent.filter((r) => lotsOfJob.has(key(r))).map((r) => ({
          itemId: r.item_id as string, itemName: r.item_name as string, batch: r.batch as string, quantity: q3(Number(r.quantity)),
          dispatch: { id: r.dispatch_id as string, type: r.dispatch_type as string, number: r.dispatch_number }, challanNo: r.challan_no, challanDate: r.challan_date,
          client: r.client_id ? { id: r.client_id as string, name: r.client_name as string } : null, order: orderOf(r),
        })),
        runs: runs.rows.filter((r) => r.card_id === j.id).map((r) => ({
          card: { id: r.opc_id as string, type: r.opc_type as string, number: r.opc_number }, code: runCode(String(r.opc_number), Number(r.row_no)), operation: r.operation as string, side: r.side, firstStep: !!(r.first_step as unknown),
          rowNo: Number(r.row_no), entryDate: r.entry_date as string, machine: r.machine, good: q3(Number(r.good)), waste: q3(Number(r.waste)),
          from: chain.links.get(r.row_id as string) ?? [], fromUnit: chain.sourceUnit(r.opc_id as string), unitOut: r.unit_out,
        })),
        jobWork: work.rows.filter((r) => r.card_id === j.id).map((r) => ({
          challan: { id: r.id as string, type: r.doc_type as string, number: r.number }, operation: r.operation as string, supplier: r.supplier as string,
          pieces: r.pieces === null ? null : q3(Number(r.pieces)), status: r.status as string, challanDate: r.challan_date,
        })),
      };
    });
  }

  private scoped(scope: DataScope, companyId: SQL, plantId: SQL) {
    const seen = inScope(scope, companyId, plantId);
    return seen ? sql`and ${seen}` : sql``;
  }

  /** Every posting of one batch of the item (all its stock types; its own stock or its order's finished goods, not a job's work in process), with what it names */
  private async batchRows(ctx: Ctx, scope: DataScope, itemId: string, batch: string) {
    const res = await ctx.tx.execute<Row>(sql`
      select m.id, m.movement_type, m.storage_location_id, sl.name as location, m.plant_id, m.batch, m.stock_type, m.quantity, m.moment, m.reversal_of,
             md.id as matdoc_id, md.posting_date::text as posting_date, md.reason, md.user_id, d.number as matdoc_number,
             rd.id as ref_id, rd.doc_type as ref_type, rd.number as ref_number,
             p.batch as pair_batch, p.stock_type as pair_stock_type, p.special_ref as pair_special_ref,
             g.id as grn_id, pod.id as po_id, pod.doc_type as po_type, pod.number as po_number, s.id as supplier_id, s.name as supplier_name,
             mrd.id as mr_id, mrd.doc_type as mr_type, mrd.number as mr_number, jd.id as job_id, jd.doc_type as job_type, jd.number as job_number,
             od.id as order_id, od.doc_type as order_type, od.number as order_number, dsp.challan_no, c.id as client_id, c.name as client_name
      from stock_movements m
      join material_documents md on md.id = m.material_doc_id
      join documents d on d.id = md.id
      join storage_locations sl on sl.id = m.storage_location_id
      left join material_documents om on om.id = md.reversal_of
      left join documents rd on rd.id = coalesce(om.reference_doc_id, md.reference_doc_id)
      left join lateral (
        select x.batch, x.stock_type, x.special_ref from stock_movements x
        where m.movement_type in ${TRANSFERS} and x.material_doc_id = m.material_doc_id and x.item_id = m.item_id and x.movement_type = m.movement_type and x.quantity = -m.quantity and x.id <> m.id
        order by abs(x.line_no - m.line_no) limit 1
      ) p on true
      left join grns g on g.id = rd.id
      left join documents pod on pod.id = g.po_id
      left join suppliers s on s.id = g.supplier_id
      left join material_issues mi on mi.id = rd.id
      left join material_requisitions mr on mr.id = coalesce(mi.mr_id, rd.id)
      left join documents mrd on mrd.id = mr.id
      left join operation_cards oc on oc.id = rd.id
      left join production_receipts pr on pr.id = rd.id
      left join documents jd on jd.id = coalesce(mr.job_doc_id, oc.card_id, pr.card_id, case when m.movement_type in ${JOB_TRANSFERS} then p.special_ref end)
      left join documents od on od.id = case when m.special_stock = 'order' then m.special_ref end
      left join dispatches dsp on dsp.id = rd.id
      left join clients c on c.id = dsp.client_id
      where m.item_id = ${itemId} and m.batch = ${batch} and m.special_stock in ('', 'order') ${this.scoped(scope, sql`m.company_id`, sql`m.plant_id`)}
      order by m.moment, m.created_at, m.material_doc_id, m.line_no`);
    return res.rows;
  }

  /** The batches this one's stock was moved into (step 1) or out of (step −1) */
  private otherBatches(rows: Row[], batch: string, step: 1 | -1) {
    const out = new Set<string>();
    for (const r of rows) {
      if (!r.pair_batch || r.pair_batch === batch || r.movement_type !== 'transfer') continue;
      if (Math.sign(Number(r.quantity)) * (r.reversal_of ? -1 : 1) === -step) out.add(r.pair_batch);
    }
    return [...out];
  }

  /**
   * A batch's postings as trace lines: one per kind and document (and the other batch, the job), net: a cancelled
   * posting and its reversal cancel out, and what came back from the floor nets with its material issue (one line: what
   * the MR's job kept); moves inside the batch left out
   */
  private linesOf(rows: Row[], batch: string, supplierBatchOf: Map<string, string>) {
    const lines = new Map<string, TraceLine & { signed: number; firstAt: string }>();
    for (const r of rows) {
      const q = Number(r.quantity);
      // Its direction as first posted: a reversal's leg is the opposite of the leg it undoes
      const dir = Math.sign(q) * (r.reversal_of ? -1 : 1);
      const kind = kindOf(r, batch, dir);
      if (!kind) continue;
      const doc = r.ref_id ? { id: r.ref_id, type: r.ref_type as string, number: r.ref_number } : null;
      const key = `${kind}|${r.ref_id ?? r.matdoc_id}|${r.pair_batch ?? ''}|${r.job_id ?? ''}`;
      const line = lines.get(key) ?? {
        batch, kind, quantity: 0, signed: 0, firstAt: String(r.moment), firstOn: r.posting_date as string, lastOn: r.posting_date as string, document: doc ?? (r.matdoc_id ? { id: r.matdoc_id, type: 'MATDOC', number: r.matdoc_number } : null),
        purchaseOrder: r.po_id ? { id: r.po_id, type: r.po_type as string, number: r.po_number } : null,
        supplier: r.supplier_id ? { id: r.supplier_id, name: r.supplier_name as string } : null,
        supplierBatch: r.grn_id ? supplierBatchOf.get(`${r.grn_id}|${batch}`) ?? null : null,
        requisition: r.mr_id ? { id: r.mr_id, type: r.mr_type as string, number: r.mr_number } : null,
        job: r.job_id ? { id: r.job_id, type: r.job_type as string, number: r.job_number } : null,
        otherBatch: kind === 'from_batch' || kind === 'to_batch' ? r.pair_batch : null, otherStockType: kind === 'from_batch' || kind === 'to_batch' ? r.pair_stock_type : null,
        order: r.order_id ? { id: r.order_id, type: r.order_type as string, number: r.order_number } : null,
        client: r.client_id ? { id: r.client_id, name: r.client_name as string } : null, challanNo: r.challan_no ?? null,
      };
      line.signed += q;
      if ((r.posting_date as string) < line.firstOn) line.firstOn = r.posting_date as string;
      if ((r.posting_date as string) > line.lastOn) line.lastOn = r.posting_date as string;
      lines.set(key, line);
    }
    // In the order they first happened (the rows come in ledger order)
    const out: TraceLine[] = [];
    for (const { signed, firstAt: _at, ...l } of lines.values()) {
      const quantity = q3(IN_KINDS.includes(l.kind) ? signed : -signed);
      if (Math.abs(quantity) > 1e-9) out.push({ ...l, quantity });
    }
    return out;
  }
}

const q3 = (n: number) => roundTo(n, 3);

/** What a posting of the batch was, as first posted (dir: + in, − out); null: a move inside the batch */
const kindOf = (r: Row, batch: string, dir: number): TraceKind | null => {
  switch (r.movement_type) {
    case 'receipt': return 'receipt';
    case 'opening': return 'opening';
    case 'production_receipt': return 'production';
    case 'issue': case 'issue_return': return 'issue';
    case 'return_supplier': return 'to_supplier';
    case 'scrap': return 'scrap';
    case 'delivery': return 'delivery';
    case 'adjustment_in': case 'receipt_count_more': case 'material_receipt': return 'count_more';
    case 'adjustment_out': case 'receipt_count_less': case 'material_issue': return 'count_less';
    // A Repack (package P4): the batch consumed, or made from another item's
    case 'repack_out': return 'count_less';
    case 'repack_in': case 'repack_finished': return 'count_more';
    // Into a job's work in process (or its job worker's) and back: the store's leg (the finished goods' leg, a rework)
    case 'issue_to_job': case 'supply_to_job_worker': case 'to_rework': return dir < 0 ? 'to_job' : null;
    case 'return_from_job': case 'supplied_back_to_store': case 'from_rework': return dir > 0 ? 'back_from_job' : null;
    case 'transfer': return r.pair_batch && r.pair_batch !== batch ? (dir > 0 ? 'from_batch' : 'to_batch') : null;
    default: return null;
  }
};
