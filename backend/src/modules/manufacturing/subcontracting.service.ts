import { randomUUID } from 'node:crypto';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { addDays, localToday } from '../../common/local-dates';
import { likeText } from '../../common/like';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { qualified } from '../../db/sql-helpers';
import {
  companies, documents, jobWorkChallans, operationCards, subcontractingOrders, subcontractingReceiptItems, subcontractingReceipts, suppliers,
} from '../../db/schema';
import { OperationTypesService } from '../masters/operation-types.service';
import { JobWorkService } from './job-work.service';
import { OperationCardService } from './operation-card.service';

/** ERPNext's Subcontracting Order and Subcontracting Receipt (owner 2026-12-02: their documents, no BOM) */
export const SCO = 'SCO';
export const SCR = 'SCR';
/** ERPNext's status words */
export const SCO_WORDS: Record<string, string> = {
  draft: 'Draft', open: 'Open', partial_material_transferred: 'Partial Material Transferred', material_transferred: 'Material Transferred',
  partially_received: 'Partially Received', completed: 'Completed', closed: 'Closed', cancelled: 'Cancelled',
};
export const SCR_WORDS: Record<string, string> = { draft: 'Draft', completed: 'Completed', cancelled: 'Cancelled' };
const LIVE = ['open', 'partial_material_transferred', 'material_transferred', 'partially_received', 'completed'];
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const qtyText = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });
const dayOf = (v: unknown, what: string, fallback: string) => {
  const d = String(v || fallback).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new DomainError(`${what} is a date (YYYY-MM-DD)`, 422);
  return d;
};
const numOf = (v: unknown, what: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new DomainError(`${what} is 0 or more`, 422);
  return q3(n);
};

export interface OrderInput { qty?: number | null; rate?: number | null; transactionDate?: string | null; scheduleDate?: string | null; note?: string | null }
export interface TransferInput { pieces?: number | null; challanDate?: string | null; dueBack?: string | null; vehicleNo?: string | null; note?: string | null }
export interface ReceiptItemInput {
  challanId?: string; receivedQty?: number | null; acceptedQty?: number | null; rejectedQty?: number | null; rejectedAs?: 'rework' | 'waste' | null; rejectionReason?: string | null;
  wasteReasonId?: string | null; lines?: { lineNo?: number; back?: number; used?: number }[] | null;
}
export interface ReceiptInput { postingDate?: string | null; supplierDocNo?: string | null; vehicleNo?: string | null; remarks?: string | null; isFinal?: boolean; items?: ReceiptItemInput[] }

/**
 * Subcontracting as ERPNext, without a BOM (owner 2026-12-02): an outside step's **Subcontracting Order** to its job
 * worker for the step's service (its process) on a quantity of the step's pieces at a rate (Amount; the job worker's bill
 * stays in the accounts software); its **Send to Subcontractor** challans (our Job Work Challan, GST Rule 55: the job's own
 * work and the store material the job worker uses, the order's rate on them); its **Subcontracting Receipts**, each a
 * draft first (nothing moves), whose Submit records every challan's inward and its QC (Accepted Qty the step's good,
 * Rejected Qty back for rework on the same order or the step's waste). The order's status follows ERPNext's: Open →
 * Partial Material Transferred → Material Transferred → Partially Received → Completed; Closed by hand; Cancelled while
 * nothing went. ERPNext's checks and words: "{0} {1} is cancelled or closed", "Accepted Qty and Rejected Qty can't be zero
 * at the same time", "Posting Date cannot be future date"
 */
@Injectable()
export class SubcontractingService implements OnModuleInit {
  constructor(private readonly docs: DocumentService, private readonly work: JobWorkService, private readonly opcs: OperationCardService, private readonly opTypes: OperationTypesService) {}

  onModuleInit() {
    // A challan of an order changed (sent, back, QC, cancelled): the order's status follows
    this.work.onChallanChanged(async (ctx, challanId) => {
      const [c] = await ctx.tx.select({ o: jobWorkChallans.subcontractingOrderId }).from(jobWorkChallans).where(eq(jobWorkChallans.id, challanId)).limit(1);
      if (c?.o) await this.follow(ctx, c.o);
    });
  }

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
    return localToday(c?.timeZone ?? 'Asia/Kolkata');
  }

  /** What a step's live orders cover: each its qty, a closed one only what came back of it */
  private async covered(ctx: Ctx, opcId: string, except?: string) {
    const rows = await ctx.tx.select({ id: subcontractingOrders.id, number: documents.number, status: documents.status, qty: subcontractingOrders.qty }).from(subcontractingOrders)
      .innerJoin(documents, eq(documents.id, subcontractingOrders.id))
      .where(and(eq(subcontractingOrders.opcId, opcId), ne(documents.status, 'cancelled'), except ? ne(subcontractingOrders.id, except) : undefined));
    let total = 0;
    for (const r of rows) total += r.status === 'closed' ? (await this.figures(ctx, r.id)).received : Number(r.qty);
    return { total: q3(total), numbers: rows.map((r) => r.number) };
  }

  /**
   * The step's pieces an order may still be made for: its planned pieces (or what it was given, when more) less what it
   * did in the plant (owner 2026-12-03: a step sent out while its machine is down sends only the rest) less what live
   * orders cover
   */
  private async room(ctx: Ctx, opcId: string, except?: string) {
    const opc = await this.opcs.get(ctx, opcId);
    const cover = await this.covered(ctx, opcId, except);
    const [own] = (await ctx.tx.execute<{ q: string }>(sql`
      select coalesce(sum(r.good + r.waste + r.not_accounted), 0) as q from operation_card_rows r
      where r.card_id = ${opcId} and r.reversed_at is null and not exists (select 1 from job_work_inwards i where i.row_id = r.id)`)).rows;
    return { room: q3(Math.max(opc.plannedIn, opc.totals.available + opc.totals.taken) - Number(own.q) - cover.total), opc, cover };
  }

  /**
   * What the Outward popup shows (owner 2026-12-03): the Job Workers list (those who ran this process before first), the
   * pieces the order may take (what it did in the plant and live orders taken off), what goes with them (the paper for
   * them and the step's own material), Required By's default, and why it can't go yet (the step before not complete)
   */
  async outwardForm(ctx: Ctx, opcId: string) {
    const opc = await this.opcs.get(ctx, opcId);
    const { room } = await this.room(ctx, opcId);
    const workers = (await ctx.tx.execute<{ id: string; name: string; city: string | null; phone: string | null; did: boolean }>(sql`
      select s.id, s.name, s.city, s.phone,
        (exists (select 1 from machines m where m.supplier_id = s.id and m.outside and ${opc.operation} = any(m.operation_kinds))
          or exists (select 1 from operation_cards c where c.supplier_id = s.id and c.operation = ${opc.operation})) as did
      from suppliers s where s.status = 1 and 'job_work' = any(s.roles) order by 5 desc, s.name`)).rows;
    const pieces = Math.max(0, room);
    let goes: Awaited<ReturnType<JobWorkService['linesFor']>> = [];
    try { goes = pieces > 0 ? await this.work.linesFor(ctx, opcId, pieces) : []; } catch { goes = []; }
    const today = await this.today(ctx, opc.companyId);
    const before = opc.source as { label: string; complete?: boolean };
    return {
      opcId, number: opc.number, label: opc.label, unitIn: opc.unitIn, operation: opc.operation, qty: pieces, plannedIn: opc.plannedIn, done: q3(opc.totals.taken),
      jobWorkers: workers.map((w) => ({ id: w.id, name: w.name, city: w.city, phone: w.phone, did: w.did })),
      supplierId: opc.outside ? opc.supplierId : null,
      goes: goes.map((l) => ({ itemName: l.itemName, quantity: l.quantity, uom: l.uom, batch: l.batch, from: l.source === 'store' ? 'Store' : 'Work in process' })),
      transactionDate: today, scheduleDate: addDays(today, 7),
      notYet: before.complete === false ? `${before.label} is not complete yet: the order is made once the step before is complete` : null,
    };
  }

  /**
   * Outward (owner 2026-12-03): the step goes to the job worker chosen from the Job Workers list (when it is opened Ready,
   * or while its machine is down) and its draft Subcontracting Order is made: Submit on the order goes on from there
   */
  async outward(ctx: Ctx, opcId: string, input: OrderInput & { supplierId?: string | null }) {
    if (!input.supplierId) throw new DomainError('Choose the job worker', 422);
    await this.opcs.makeOutward(ctx, opcId, input.supplierId);
    return this.create(ctx, opcId, input);
  }

  /** An outside step's new order (a draft): its job worker, the step's pieces still to order, Required By (the step's plan, else a week) */
  async create(ctx: Ctx, opcId: string, input: OrderInput = {}) {
    await ctx.tx.execute(sql`select id from operation_cards where id = ${opcId} for update`);
    const [op] = await ctx.tx.select({ op: operationCards, status: documents.status, number: documents.number, jobStatus: sql<string>`(select status from documents jd where jd.id = ${qualified(operationCards.cardId)})` })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).where(eq(operationCards.id, opcId)).limit(1);
    if (!op) throw new DomainError('Operation Card not found', 404);
    if (!op.op.outside || !op.op.supplierId) throw new DomainError(`${op.number} is done in the plant: only an outside step has a Subcontracting Order`, 422);
    if (['completed', 'cancelled'].includes(op.status)) throw new DomainError(`${op.number} is ${op.status}`, 409);
    if (['completed', 'closed', 'cancelled'].includes(op.jobStatus)) throw new DomainError(`The job is ${op.jobStatus}`, 409);
    // Owner 2026-12-02: Send for Subcontracting Order once the step before is fully complete
    const before = (await this.opcs.get(ctx, opcId)).source as { label: string; complete?: boolean };
    if (!before.complete) throw new DomainError(`${before.label} is not complete yet: ${op.number}'s Subcontracting Order is made once the step before is complete`, 409);
    const f = await this.fields(ctx, op.op.companyId, opcId, input);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: SCO, companyId: op.op.companyId, plantId: op.op.plantId, from: { id: opcId, relation: 'subcontracted_as' } });
    await ctx.tx.insert(subcontractingOrders).values({
      id, tenantId: ctx.tenantId, companyId: op.op.companyId, plantId: op.op.plantId, opcId, cardId: op.op.cardId, supplierId: op.op.supplierId,
      transactionDate: f.transactionDate, scheduleDate: f.scheduleDate, qty: String(f.qty), rate: String(f.rate), note: f.note, createdBy: ctx.userId,
    });
    return this.get(ctx, id);
  }

  private async fields(ctx: Ctx, companyId: string, opcId: string, input: OrderInput, before?: Awaited<ReturnType<SubcontractingService['get']>>) {
    const today = await this.today(ctx, companyId);
    const transactionDate = dayOf(input.transactionDate ?? before?.transactionDate, 'Date', today);
    if (transactionDate > today) throw new DomainError('The order Date cannot be in the future', 422);
    const scheduleDate = dayOf(input.scheduleDate ?? before?.scheduleDate, 'Required By', addDays(transactionDate, 7));
    if (scheduleDate < transactionDate) throw new DomainError('Required By cannot be before the order Date', 422);
    const { room, opc, cover } = await this.room(ctx, opcId, before?.id);
    const asked = input.qty === undefined || input.qty === null || (input.qty as unknown) === '' ? before?.qty ?? room : numOf(input.qty, 'Qty');
    if (!(asked > 0)) throw new DomainError(room > 0 ? `Enter the ${opc.unitIn} the job worker does (up to ${qtyText(room)})` : `${opc.number} is ordered in full (${cover.numbers.join(', ')})`, 422);
    if (q3(asked - room) > 0) throw new DomainError(`${opc.number} may be ordered for ${qtyText(Math.max(0, room))} ${opc.unitIn} more (its ${qtyText(opc.plannedIn)} planned, less what ${cover.numbers.join(', ') || 'its orders'} cover)`, 422);
    const rate = input.rate === undefined ? before?.rate ?? 0 : input.rate === null || (input.rate as unknown) === '' ? 0 : numOf(input.rate, 'Rate');
    const note = input.note === undefined ? before?.note ?? null : String(input.note ?? '').trim() || null;
    if (note && note.length > 1000) throw new DomainError('The note is at most 1000 characters', 422);
    return { transactionDate, scheduleDate, qty: asked, rate, note };
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from subcontracting_orders where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** A draft changed: Qty, Rate, Date, Required By, note */
  async update(ctx: Ctx, id: string, input: OrderInput) {
    const o = await this.locked(ctx, id);
    if (o.status !== 'draft') throw new DomainError(`${o.number} is ${o.statusLabel}: only a draft is changed`, 409);
    const f = await this.fields(ctx, o.companyId, o.opcId, input, o);
    await ctx.tx.update(subcontractingOrders).set({ ...f, qty: String(f.qty), rate: String(f.rate), updatedAt: new Date() }).where(eq(subcontractingOrders.id, id));
    return this.get(ctx, id);
  }

  /** Submitted: Open (checked again: the step's pieces still to order) */
  async submit(ctx: Ctx, id: string) {
    const o = await this.locked(ctx, id);
    if (o.status !== 'draft') throw new DomainError(`Can't submit ${o.number}: it is ${o.statusLabel}`, 409);
    await this.fields(ctx, o.companyId, o.opcId, {}, o);
    await this.docs.transition(ctx, { id, action: 'submit' });
    await ctx.tx.update(subcontractingOrders).set({ submittedAt: new Date(), updatedAt: new Date() }).where(eq(subcontractingOrders.id, id));
    return this.get(ctx, id);
  }

  /** ERPNext's "{0} {1} is cancelled or closed": an order that takes no more transfers or receipts */
  private assertOpen(o: { number: string; status: string; statusLabel: string }) {
    if (['cancelled', 'closed'].includes(o.status)) throw new DomainError(`Subcontracting Order ${o.number} is cancelled or closed`, 409);
    if (o.status === 'draft') throw new DomainError(`${o.number} is a draft: submit it first`, 409);
  }

  /**
   * Transfer Material (ERPNext: Send to Subcontractor): a draft challan of the order's pieces still to send (or those
   * asked), at the order's rate; its Submit sends them
   */
  async transfer(ctx: Ctx, id: string, input: TransferInput = {}) {
    const o = await this.locked(ctx, id);
    this.assertOpen(o);
    const left = q3(o.qty - o.onChallans);
    if (left <= 0) throw new DomainError(`Every piece of ${o.number} is on a Send to Subcontractor already (${o.challans.filter((c) => c.kind === 'send' && c.status !== 'cancelled').map((c) => c.number).join(', ')})`, 409);
    const pieces = input.pieces === undefined || input.pieces === null || (input.pieces as unknown) === '' ? null : numOf(input.pieces, 'The pieces');
    if (pieces !== null && q3(pieces - left) > 0) throw new DomainError(`${o.number} has ${qtyText(left)} ${o.uom} still to send`, 422);
    const may = (await this.work.form(ctx, o.opcId)).may;
    const send = pieces ?? Math.min(left, may);
    return this.work.draft(ctx, o.opcId, { pieces: send, rate: o.rate, challanDate: input.challanDate, dueBack: input.dueBack, vehicleNo: input.vehicleNo, note: input.note ?? `${o.number}` }, { orderId: id });
  }

  /** What an order's challans sent and what came back of them (accepted, and rejected as waste: not coming again) */
  private async figures(ctx: Ctx, id: string) {
    const [r] = (await ctx.tx.execute<{ on_challans: string; sent: string; accepted: string; rejected: string; wasted: string; out: string }>(sql`
      select
        coalesce(sum(c.pieces) filter (where c.kind = 'send' and d.status <> 'cancelled'), 0) as on_challans,
        coalesce(sum(c.pieces) filter (where c.kind = 'send' and d.status not in ('cancelled', 'draft')), 0) as sent,
        coalesce((select sum(coalesce(w.accepted, 0)) from job_work_inwards w join job_work_challans x on x.id = w.challan_id where x.subcontracting_order_id = ${id} and w.cancelled_at is null), 0) as accepted,
        coalesce((select sum(coalesce(w.rejected, 0)) from job_work_inwards w join job_work_challans x on x.id = w.challan_id where x.subcontracting_order_id = ${id} and w.cancelled_at is null), 0) as rejected,
        coalesce((select sum(coalesce(w.rejected, 0)) from job_work_inwards w join job_work_challans x on x.id = w.challan_id where x.subcontracting_order_id = ${id} and w.cancelled_at is null and w.rejected_as = 'waste'), 0) as wasted,
        coalesce(sum(c.pieces - coalesce((select sum(coalesce(w.received, 0)) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null), 0)) filter (where d.status in ('sent', 'partly_received')), 0) as out
      from job_work_challans c join documents d on d.id = c.id where c.subcontracting_order_id = ${id}`)).rows;
    const accepted = q3(Number(r.accepted));
    return { onChallans: q3(Number(r.on_challans)), sent: q3(Number(r.sent)), accepted, rejected: q3(Number(r.rejected)), wasted: q3(Number(r.wasted)), received: q3(accepted + Number(r.wasted)), out: q3(Number(r.out)) };
  }

  /** ERPNext's update_status: Completed / Partially Received by what came back, else (Partial) Material Transferred by what went */
  async follow(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    if (!LIVE.includes(doc.status)) return;
    const [o] = await ctx.tx.select({ qty: subcontractingOrders.qty }).from(subcontractingOrders).where(eq(subcontractingOrders.id, id)).limit(1);
    const f = await this.figures(ctx, id);
    const qty = Number(o.qty);
    const want = f.received >= qty ? 'completed' : f.received > 0 ? 'partially_received' : f.sent >= qty ? 'material_transferred' : f.sent > 0 ? 'partial_material_transferred' : 'open';
    if (want !== doc.status) await this.docs.transition(ctx, { id, action: `to_${want}` });
  }

  /** Closed by hand (ERPNext: Close): the rest is not coming; never while its goods are still at the job worker */
  async close(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the order is closed (at least ${MIN_REASON} characters)`, 422);
    const o = await this.locked(ctx, id);
    if (!LIVE.includes(o.status)) throw new DomainError(`${o.number} is ${o.statusLabel}: only a submitted order is closed`, 409);
    if (o.out > 0) throw new DomainError(`${qtyText(o.out)} ${o.uom} of ${o.number} are still at ${o.supplierName}: receive them first`, 409);
    const drafts = o.challans.filter((c) => c.status === 'draft');
    if (drafts.length) throw new DomainError(`${o.number} has the draft ${drafts.map((c) => c.number).join(', ')}: send or cancel it first`, 409);
    await this.docs.transition(ctx, { id, action: 'close', reason: why });
    await ctx.tx.update(subcontractingOrders).set({ closedAt: new Date(), updatedAt: new Date() }).where(eq(subcontractingOrders.id, id));
    return this.get(ctx, id);
  }

  /** Re-opened (ERPNext: Re-open): its status follows again */
  async reopen(ctx: Ctx, id: string) {
    const o = await this.locked(ctx, id);
    if (o.status !== 'closed') throw new DomainError(`${o.number} is ${o.statusLabel}: only a closed order is re-opened`, 409);
    await this.fields(ctx, o.companyId, o.opcId, {}, o);
    await this.docs.transition(ctx, { id, action: 'reopen' });
    await ctx.tx.update(subcontractingOrders).set({ closedAt: null, updatedAt: new Date() }).where(eq(subcontractingOrders.id, id));
    await this.follow(ctx, id);
    return this.get(ctx, id);
  }

  /** Cancelled with a reason: a draft, or an open one nothing went on (its draft challans cancelled with it) */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the order is cancelled (at least ${MIN_REASON} characters)`, 422);
    const o = await this.locked(ctx, id);
    if (!['draft', 'open'].includes(o.status)) throw new DomainError(`${o.number} is ${o.statusLabel}: cancel its Send to Subcontractor and Receipts first`, 409);
    const went = o.challans.filter((c) => !['draft', 'cancelled'].includes(c.status));
    if (went.length) throw new DomainError(`${o.number} has Send to Subcontractor ${went.map((c) => c.number).join(', ')}: cancel them first`, 409);
    const receipts = o.receipts.filter((r) => r.status !== 'cancelled');
    if (receipts.length) throw new DomainError(`${o.number} has Subcontracting Receipt ${receipts.map((r) => r.number).join(', ')}: cancel them first`, 409);
    for (const c of o.challans.filter((x) => x.status === 'draft')) await this.work.cancel(ctx, c.id, `${o.number} cancelled: ${why}`);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(subcontractingOrders).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(subcontractingOrders.id, id));
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select({ o: subcontractingOrders, supplierName: suppliers.name, gstin: suppliers.gstin, operation: operationCards.operation, unitIn: operationCards.unitIn,
      opcNumber: sql<string>`(select number from documents x where x.id = ${qualified(subcontractingOrders.opcId)})`, jobNumber: sql<string>`(select number from documents x where x.id = ${qualified(subcontractingOrders.cardId)})` })
      .from(subcontractingOrders).innerJoin(suppliers, eq(suppliers.id, subcontractingOrders.supplierId)).innerJoin(operationCards, eq(operationCards.id, subcontractingOrders.opcId))
      .where(eq(subcontractingOrders.id, id)).limit(1);
    if (!h) throw new DomainError('Subcontracting Order not found', 404);
    const o = h.o;
    const f = await this.figures(ctx, id);
    const challans = await ctx.tx.select({ id: jobWorkChallans.id, number: documents.number, status: documents.status, kind: jobWorkChallans.kind, pieces: jobWorkChallans.pieces, challanDate: jobWorkChallans.challanDate, dueBack: jobWorkChallans.dueBack })
      .from(jobWorkChallans).innerJoin(documents, eq(documents.id, jobWorkChallans.id)).where(eq(jobWorkChallans.subcontractingOrderId, id)).orderBy(asc(documents.createdAt));
    const receipts = await ctx.tx.select({ id: subcontractingReceipts.id, number: documents.number, status: documents.status, postingDate: subcontractingReceipts.postingDate })
      .from(subcontractingReceipts).innerJoin(documents, eq(documents.id, subcontractingReceipts.id)).where(eq(subcontractingReceipts.scoId, id)).orderBy(asc(documents.createdAt));
    // ERPNext's Supplied Items: what went on its challans, item by item (Supplied, Consumed: used up there, Returned: back)
    const supplied = (await ctx.tx.execute<{ item_id: string; item_name: string; uom: string; source: string; supplied: string; back: string; used: string }>(sql`
      select l.item_id, i.name as item_name, i.stock_uom as uom, l.source, sum(l.quantity) as supplied,
        coalesce(sum((select sum(coalesce((e->>'back')::numeric, 0)) from job_work_inwards w cross join jsonb_array_elements(w.lines) e where w.challan_id = l.challan_id and w.cancelled_at is null and (e->>'lineNo')::int = l.line_no)), 0) as back,
        coalesce(sum((select sum(coalesce((e->>'used')::numeric, 0)) from job_work_inwards w cross join jsonb_array_elements(w.lines) e where w.challan_id = l.challan_id and w.cancelled_at is null and (e->>'lineNo')::int = l.line_no)), 0) as used
      from job_work_challan_lines l join job_work_challans c on c.id = l.challan_id join documents d on d.id = c.id join items i on i.id = l.item_id
      where c.subcontracting_order_id = ${id} and d.status not in ('draft', 'cancelled') group by l.item_id, i.name, i.stock_uom, l.source order by i.name`)).rows;
    const qty = Number(o.qty);
    const rate = Number(o.rate);
    return {
      id, number: doc.label, status: doc.status, statusLabel: SCO_WORDS[doc.status] ?? doc.status, companyId: o.companyId, plantId: o.plantId,
      opcId: o.opcId, opcNumber: h.opcNumber, cardId: o.cardId, jobNumber: h.jobNumber, supplierId: o.supplierId, supplierName: h.supplierName, gstin: h.gstin,
      transactionDate: o.transactionDate, scheduleDate: o.scheduleDate, note: o.note,
      // ERPNext's Service Items row: the step's process for the qty at the rate; its Items row: the step's pieces done
      service: kinds.label(h.operation), qty, uom: h.unitIn, rate, amount: Math.round(qty * rate * 100) / 100,
      onChallans: f.onChallans, sent: f.sent, out: f.out, accepted: f.accepted, rejected: f.rejected, wasted: f.wasted, received: f.received,
      perReceived: qty ? Math.min(100, Math.round((f.received / qty) * 10000) / 100) : 0,
      suppliedItems: supplied.map((s) => ({ itemId: s.item_id, itemName: s.item_name, uom: s.uom, fromStore: s.source === 'store', suppliedQty: Number(s.supplied), consumedQty: Number(s.used), returnedQty: Number(s.back), atJobWorker: q3(Number(s.supplied) - Number(s.used) - Number(s.back)) })),
      challans: challans.map((c) => ({ ...c, pieces: c.pieces === null ? null : Number(c.pieces) })), receipts,
      submittedAt: o.submittedAt, closedAt: o.closedAt, cancelledAt: o.cancelledAt, cancelReason: o.cancelReason, createdAt: o.createdAt,
    };
  }

  /** Orders of the plants, newest first; searched by number, job worker, the job, the step */
  async list(ctx: Ctx, input: { plantIds: string[]; statuses?: string[]; q?: string | null; page?: number; limit?: number }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.max(1, Math.floor(input.limit ?? 25));
    const empty = { data: [], pagination: { total: 0, page, limit, totalPages: 0, hasNextPage: false, hasPrevPage: false } };
    if (!input.plantIds.length) return empty;
    const like = input.q?.trim() ? likeText(input.q.trim()) : null;
    const where = and(
      inArray(subcontractingOrders.plantId, input.plantIds), input.statuses?.length ? inArray(documents.status, input.statuses) : undefined,
      like ? sql`(${documents.number} ilike ${like} or ${suppliers.name} ilike ${like} or (select number from documents x where x.id = ${qualified(subcontractingOrders.cardId)}) ilike ${like} or (select number from documents x where x.id = ${qualified(subcontractingOrders.opcId)}) ilike ${like})` : undefined,
    );
    const ids = await ctx.tx.select({ id: subcontractingOrders.id }).from(subcontractingOrders).innerJoin(documents, eq(documents.id, subcontractingOrders.id)).innerJoin(suppliers, eq(suppliers.id, subcontractingOrders.supplierId))
      .where(where).orderBy(desc(documents.createdAt)).limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(subcontractingOrders).innerJoin(documents, eq(documents.id, subcontractingOrders.id)).innerJoin(suppliers, eq(suppliers.id, subcontractingOrders.supplierId)).where(where);
    const data = (await Promise.all(ids.map((r) => this.get(ctx, r.id)))).map(({ suppliedItems: _s, challans: _c, receipts: _r, ...o }) => o);
    return { data, pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 } };
  }

  // ── Subcontracting Receipt ────────────────────────────────────────────────────────────────────────────────────────

  /** A receipt's rows checked against their challans (ERPNext's checks and words) */
  private async receiptItems(ctx: Ctx, o: Awaited<ReturnType<SubcontractingService['get']>>, items: ReceiptItemInput[], self?: string) {
    if (!items.length) throw new DomainError('Add the Send to Subcontractor that came back (at least one row)', 422);
    const seen = new Set<string>();
    const out = [];
    for (const [i, it] of items.entries()) {
      const row = i + 1;
      const ch = o.challans.find((c) => c.id === it.challanId);
      if (!ch) throw new DomainError(`Row ${row}: that Send to Subcontractor is not ${o.number}'s`, 422);
      if (seen.has(ch.id)) throw new DomainError(`Row ${row}: ${ch.number} is on this receipt already`, 422);
      seen.add(ch.id);
      if (!['sent', 'partly_received'].includes(ch.status)) throw new DomainError(`Row ${row}: ${ch.number} is ${ch.status.replace(/_/g, ' ')}: nothing more comes back on it`, 422);
      const [other] = (await ctx.tx.execute<{ number: string }>(sql`
        select d.number from subcontracting_receipt_items i join documents d on d.id = i.receipt_id
        where i.challan_id = ${ch.id} and d.status = 'draft' ${self ? sql`and i.receipt_id <> ${self}` : sql``} limit 1`)).rows;
      if (other) throw new DomainError(`Row ${row}: ${ch.number} is on the draft ${other.number}: submit or cancel that first`, 409);
      const full = await this.work.get(ctx, ch.id);
      const stillOut = full.piecesOut ?? 0;
      const received = numOf(it.receivedQty ?? stillOut, `Row ${row}: Received Qty`);
      const accepted = it.acceptedQty === undefined || it.acceptedQty === null ? q3(received - Number(it.rejectedQty ?? 0)) : numOf(it.acceptedQty, `Row ${row}: Accepted Qty`);
      const rejected = it.rejectedQty === undefined || it.rejectedQty === null ? q3(received - accepted) : numOf(it.rejectedQty, `Row ${row}: Rejected Qty`);
      if (!(accepted > 0) && !(rejected > 0)) throw new DomainError(`Row ${row}: Accepted Qty and Rejected Qty can't be zero at the same time.`, 422);
      if (Math.abs(accepted + rejected - received) > 0.0005) throw new DomainError(`Row ${row}: Accepted Qty and Rejected Qty make the Received Qty (${qtyText(received)})`, 422);
      if (q3(received - stillOut) > 0) throw new DomainError(`Row ${row}: only ${qtyText(stillOut)} ${o.uom} of ${ch.number} are still at ${o.supplierName}`, 422);
      const rejectedAs = rejected > 0 ? (it.rejectedAs ?? 'rework') : null;
      if (rejectedAs && !['rework', 'waste'].includes(rejectedAs)) throw new DomainError(`Row ${row}: rejected pieces go back for rework or are waste`, 422);
      const reason = String(it.rejectionReason ?? '').trim() || null;
      out.push({ challanId: ch.id, receivedQty: received, acceptedQty: accepted, rejectedQty: rejected, rejectedAs, rejectionReason: reason, wasteReasonId: rejectedAs === 'waste' ? it.wasteReasonId ?? null : null, lines: it.lines?.length ? it.lines.map((l) => ({ lineNo: Number(l.lineNo), back: Number(l.back ?? 0), used: Number(l.used ?? 0) })) : null });
    }
    return out;
  }

  private async receiptHead(ctx: Ctx, companyId: string, input: ReceiptInput, before?: Awaited<ReturnType<SubcontractingService['receipt']>>) {
    const today = await this.today(ctx, companyId);
    const postingDate = dayOf(input.postingDate ?? before?.postingDate, 'Date', today);
    if (postingDate > today) throw new DomainError('Posting Date cannot be future date', 422);
    const text = (v: unknown, was: unknown, max: number, what: string) => {
      const s = String(v === undefined ? was ?? '' : v ?? '').trim();
      if (s.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
      return s || null;
    };
    return {
      postingDate, supplierDocNo: text(input.supplierDocNo, before?.supplierDocNo, 60, 'The job worker\'s challan number'),
      vehicleNo: text(input.vehicleNo, before?.vehicleNo, 20, 'Vehicle Number')?.toUpperCase() ?? null, remarks: text(input.remarks, before?.remarks, 1000, 'Remarks'),
      isFinal: input.isFinal === undefined ? before?.isFinal ?? false : !!input.isFinal,
    };
  }

  /** A new receipt (a draft, nothing moves): every challan of the order still out, all of it back and accepted, unless given */
  async newReceipt(ctx: Ctx, scoId: string, input: ReceiptInput = {}) {
    const o = await this.locked(ctx, scoId);
    this.assertOpen(o);
    const items = input.items?.length ? input.items : o.challans.filter((c) => ['sent', 'partly_received'].includes(c.status)).map((c) => ({ challanId: c.id }));
    if (!items.length) throw new DomainError(`Nothing of ${o.number} is at ${o.supplierName} now: send it first`, 409);
    const rows = await this.receiptItems(ctx, o, items);
    const head = await this.receiptHead(ctx, o.companyId, input);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: SCR, companyId: o.companyId, plantId: o.plantId, from: { id: scoId, relation: 'received_as' } });
    await ctx.tx.insert(subcontractingReceipts).values({ id, tenantId: ctx.tenantId, companyId: o.companyId, plantId: o.plantId, scoId, supplierId: o.supplierId, ...head, createdBy: ctx.userId });
    await this.writeItems(ctx, id, rows);
    return this.receipt(ctx, id);
  }

  private async writeItems(ctx: Ctx, receiptId: string, rows: Awaited<ReturnType<SubcontractingService['receiptItems']>>) {
    await ctx.tx.delete(subcontractingReceiptItems).where(eq(subcontractingReceiptItems.receiptId, receiptId));
    await ctx.tx.insert(subcontractingReceiptItems).values(rows.map((r, i) => ({
      tenantId: ctx.tenantId, receiptId, lineNo: i + 1, challanId: r.challanId, receivedQty: String(r.receivedQty), acceptedQty: String(r.acceptedQty), rejectedQty: String(r.rejectedQty),
      rejectedAs: r.rejectedAs, rejectionReason: r.rejectionReason, wasteReasonId: r.wasteReasonId, lines: r.lines,
    })));
  }

  private async lockedReceipt(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from subcontracting_receipts where id = ${id} for update`);
    return this.receipt(ctx, id);
  }

  /** A draft receipt changed */
  async updateReceipt(ctx: Ctx, id: string, input: ReceiptInput) {
    const r = await this.lockedReceipt(ctx, id);
    if (r.status !== 'draft') throw new DomainError(`${r.number} is ${r.statusLabel}: only a draft is changed`, 409);
    const o = await this.get(ctx, r.scoId);
    const head = await this.receiptHead(ctx, o.companyId, input, r);
    const rows = await this.receiptItems(ctx, o, input.items ?? r.items.map((x) => ({ ...x })), id);
    await ctx.tx.update(subcontractingReceipts).set({ ...head, updatedAt: new Date() }).where(eq(subcontractingReceipts.id, id));
    await this.writeItems(ctx, id, rows);
    return this.receipt(ctx, id);
  }

  /**
   * Submitted (Completed): each row's challan gets its inward (what came back into the job's work in process, the store
   * material used and returned) and its QC (Accepted the step's good at the order's rate; Rejected back for rework on a
   * draft challan of the same order, or the step's waste with its reason). A final receipt makes the step complete
   */
  async submitReceipt(ctx: Ctx, id: string) {
    const r = await this.lockedReceipt(ctx, id);
    if (r.status !== 'draft') throw new DomainError(`Can't submit ${r.number}: it is ${r.statusLabel}`, 409);
    const o = await this.locked(ctx, r.scoId);
    this.assertOpen(o);
    const rows = await this.receiptItems(ctx, o, r.items.map((x) => ({ ...x })), id);
    for (const [i, row] of rows.entries()) {
      if (row.rejectedQty > 0 && String(row.rejectionReason ?? '').length < MIN_REASON) throw new DomainError(`Row ${i + 1}: say why ${qtyText(row.rejectedQty)} ${o.uom} are rejected (at least ${MIN_REASON} characters)`, 422);
      const done = await this.work.inward(ctx, row.challanId, { inwardDate: r.postingDate, supplierDocNo: r.supplierDocNo, received: row.receivedQty, lines: row.lines ?? undefined });
      const inwardNo = Math.max(...done.inwards.filter((w) => !w.cancelledAt).map((w) => w.inwardNo));
      await this.work.qc(ctx, row.challanId, inwardNo, {
        accepted: row.acceptedQty, rejected: row.rejectedQty, rejectedAs: row.rejectedAs ?? undefined, reason: row.rejectionReason, wasteReasonId: row.wasteReasonId,
        final: r.isFinal && i === rows.length - 1, entryDate: r.postingDate,
      });
      await ctx.tx.update(subcontractingReceiptItems).set({ inwardNo }).where(and(eq(subcontractingReceiptItems.receiptId, id), eq(subcontractingReceiptItems.challanId, row.challanId)));
    }
    await this.docs.transition(ctx, { id, action: 'submit' });
    await ctx.tx.update(subcontractingReceipts).set({ submittedAt: new Date(), updatedAt: new Date() }).where(eq(subcontractingReceipts.id, id));
    await this.follow(ctx, r.scoId);
    return this.receipt(ctx, id);
  }

  /** Cancelled with a reason: a draft at once; a submitted one's inwards cancelled (the latest row first; its entries reversed) */
  async cancelReceipt(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the receipt is cancelled (at least ${MIN_REASON} characters)`, 422);
    const r = await this.lockedReceipt(ctx, id);
    if (r.status === 'cancelled') throw new DomainError(`${r.number} is already cancelled`, 409);
    if (r.status === 'completed') {
      for (const row of [...r.items].reverse()) if (row.inwardNo) await this.work.cancelInward(ctx, row.challanId, row.inwardNo, `${r.number} cancelled: ${why}`);
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(subcontractingReceipts).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(subcontractingReceipts.id, id));
    await this.follow(ctx, r.scoId);
    return this.receipt(ctx, id);
  }

  async receipt(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select({ r: subcontractingReceipts, supplierName: suppliers.name, scoNumber: sql<string>`(select number from documents x where x.id = ${qualified(subcontractingReceipts.scoId)})` })
      .from(subcontractingReceipts).innerJoin(suppliers, eq(suppliers.id, subcontractingReceipts.supplierId)).where(eq(subcontractingReceipts.id, id)).limit(1);
    if (!h) throw new DomainError('Subcontracting Receipt not found', 404);
    const rows = await ctx.tx.select({ i: subcontractingReceiptItems, challanNumber: documents.number, kind: jobWorkChallans.kind, challanDate: jobWorkChallans.challanDate, sent: jobWorkChallans.pieces,
      // What came back on the challan before (its live inwards other than this receipt's own)
      before: sql<string>`(select coalesce(sum(coalesce(w.received, 0)), 0) from job_work_inwards w where w.challan_id = ${qualified(subcontractingReceiptItems.challanId)} and w.cancelled_at is null and (${qualified(subcontractingReceiptItems.inwardNo)} is null or w.inward_no <> ${qualified(subcontractingReceiptItems.inwardNo)}))`,
      reworkNumber: sql<string | null>`(select d2.number from job_work_inwards w join documents d2 on d2.id = w.rework_id where w.challan_id = ${qualified(subcontractingReceiptItems.challanId)} and w.inward_no = ${qualified(subcontractingReceiptItems.inwardNo)})` })
      .from(subcontractingReceiptItems).innerJoin(jobWorkChallans, eq(jobWorkChallans.id, subcontractingReceiptItems.challanId)).innerJoin(documents, eq(documents.id, jobWorkChallans.id))
      .where(eq(subcontractingReceiptItems.receiptId, id)).orderBy(asc(subcontractingReceiptItems.lineNo));
    const o = await this.get(ctx, h.r.scoId);
    const r = h.r;
    return {
      id, number: doc.label, status: doc.status, statusLabel: SCR_WORDS[doc.status] ?? doc.status, companyId: r.companyId, plantId: r.plantId,
      scoId: r.scoId, scoNumber: h.scoNumber, supplierId: r.supplierId, supplierName: h.supplierName, service: o.service, uom: o.uom, rate: o.rate, opcId: o.opcId, opcNumber: o.opcNumber, jobNumber: o.jobNumber,
      postingDate: r.postingDate, supplierDocNo: r.supplierDocNo, vehicleNo: r.vehicleNo, remarks: r.remarks, isFinal: r.isFinal,
      items: rows.map(({ i, challanNumber, kind, reworkNumber, challanDate, sent, before }) => ({
        lineNo: i.lineNo, challanId: i.challanId, challanNumber, rework: kind === 'rework', challanDate,
        // Against the Transfer Material: what went, what came back before, what was still there (before this receipt)
        sentQty: sent === null ? null : Number(sent), receivedBefore: Number(before), stillOut: sent === null ? null : q3(Number(sent) - Number(before)), receivedQty: Number(i.receivedQty), acceptedQty: Number(i.acceptedQty), rejectedQty: Number(i.rejectedQty),
        rejectedAs: i.rejectedAs, rejectionReason: i.rejectionReason, wasteReasonId: i.wasteReasonId, lines: i.lines, inwardNo: i.inwardNo, reworkNumber,
        amount: Math.round(Number(i.acceptedQty) * o.rate * 100) / 100,
      })),
      totalAccepted: q3(rows.reduce((t, x) => t + Number(x.i.acceptedQty), 0)), totalRejected: q3(rows.reduce((t, x) => t + Number(x.i.rejectedQty), 0)),
      submittedAt: r.submittedAt, cancelledAt: r.cancelledAt, cancelReason: r.cancelReason, createdAt: r.createdAt,
    };
  }

  async receipts(ctx: Ctx, input: { plantIds: string[]; statuses?: string[]; q?: string | null; page?: number; limit?: number }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.max(1, Math.floor(input.limit ?? 25));
    if (!input.plantIds.length) return { data: [], pagination: { total: 0, page, limit, totalPages: 0, hasNextPage: false, hasPrevPage: false } };
    const like = input.q?.trim() ? likeText(input.q.trim()) : null;
    const where = and(
      inArray(subcontractingReceipts.plantId, input.plantIds), input.statuses?.length ? inArray(documents.status, input.statuses) : undefined,
      like ? sql`(${documents.number} ilike ${like} or ${suppliers.name} ilike ${like} or ${subcontractingReceipts.supplierDocNo} ilike ${like} or (select number from documents x where x.id = ${qualified(subcontractingReceipts.scoId)}) ilike ${like})` : undefined,
    );
    const ids = await ctx.tx.select({ id: subcontractingReceipts.id }).from(subcontractingReceipts).innerJoin(documents, eq(documents.id, subcontractingReceipts.id)).innerJoin(suppliers, eq(suppliers.id, subcontractingReceipts.supplierId))
      .where(where).orderBy(desc(documents.createdAt)).limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(subcontractingReceipts).innerJoin(documents, eq(documents.id, subcontractingReceipts.id)).innerJoin(suppliers, eq(suppliers.id, subcontractingReceipts.supplierId)).where(where);
    const data = (await Promise.all(ids.map((r) => this.receipt(ctx, r.id)))).map(({ items, ...r }) => ({ ...r, received: q3(items.reduce((t, x) => t + x.receivedQty, 0)) }));
    return { data, pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 } };
  }

  /** A step's orders (its page's connections) */
  async ofStep(ctx: Ctx, opcId: string) {
    return ctx.tx.select({ id: subcontractingOrders.id, number: documents.number, status: documents.status, qty: subcontractingOrders.qty })
      .from(subcontractingOrders).innerJoin(documents, eq(documents.id, subcontractingOrders.id)).where(eq(subcontractingOrders.opcId, opcId)).orderBy(asc(documents.createdAt))
      .then((rows) => rows.map((r) => ({ ...r, qty: Number(r.qty), statusLabel: SCO_WORDS[r.status] ?? r.status })));
  }
}

