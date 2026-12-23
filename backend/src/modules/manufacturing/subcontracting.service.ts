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
import { ToolsService } from '../masters/tools.service';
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
  challanId?: string; receivedQty?: number | null; acceptedQty?: number | null; rejectedQty?: number | null;
  /** Short (owner 2026-12-04): sent, not come back and not coming: the job worker's waste */
  shortQty?: number | null; rejectedAs?: 'rework' | 'waste' | null; rejectionReason?: string | null;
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
  constructor(private readonly docs: DocumentService, private readonly work: JobWorkService, private readonly opcs: OperationCardService, private readonly opTypes: OperationTypesService, private readonly tools: ToolsService) {}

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

  /**
   * What goes with the work (owner 2026-12-04: the product's die when die cutting is done outside, store material, a
   * reference sample): kept on the order while it is not done. A tool from the Tool master, an item of the Item master
   * with its quantity, a reference in words. Said on the order (the store sends them with the challan)
   */
  async setGoesWith(ctx: Ctx, id: string, lines: unknown) {
    const o = await this.locked(ctx, id);
    if (['completed', 'closed', 'cancelled'].includes(o.status)) throw new DomainError(`${o.number} is ${o.statusLabel}: what goes with it is kept as it was`, 409);
    if (!Array.isArray(lines)) throw new DomainError('What goes with the order is a list', 422);
    if (lines.length > 40) throw new DomainError('At most 40 lines go with one order', 422);
    const out: { kind: 'tool' | 'inventory' | 'reference'; toolId?: string | null; itemId?: string | null; name: string; quantity?: number | null; uom?: string | null; note?: string | null }[] = [];
    for (const [i, raw] of (lines as Record<string, unknown>[]).entries()) {
      const row = i + 1;
      const kind = raw?.kind;
      const note = String(raw?.note ?? '').trim().slice(0, 300) || null;
      const quantity = raw?.quantity === undefined || raw?.quantity === null || raw?.quantity === '' ? null : Number(raw.quantity);
      if (quantity !== null && !(Number.isFinite(quantity) && quantity > 0)) throw new DomainError(`Row ${row}: the quantity is above 0`, 422);
      if (kind === 'tool') {
        const [t] = (await ctx.tx.execute<{ id: string; code: string; name: string; status: number }>(sql`select id, code, name, status from tools where id = ${String(raw.toolId ?? '')}::uuid`).catch(() => ({ rows: [] }))).rows;
        if (!t || t.status !== 1) throw new DomainError(`Row ${row}: choose an active tool of the Tool master`, 422);
        const [away] = (await ctx.tx.execute<{ number: string; supplier: string }>(sql`
          select d.number, s.name as supplier from tools x join documents d on d.id = x.out_order_id left join suppliers s on s.id = x.out_supplier_id where x.id = ${t.id} and x.out_order_id is not null and x.out_order_id <> ${id}`)).rows;
        if (away) throw new DomainError(`Row ${row}: ${t.code} is at ${away.supplier ?? 'a job worker'} on ${away.number}: mark it returned there first`, 409);
        out.push({ kind, toolId: t.id, name: `${t.code} · ${t.name}`, quantity: quantity ?? 1, uom: 'Nos', note });
      } else if (kind === 'inventory') {
        const [it] = (await ctx.tx.execute<{ id: string; name: string; uom: string }>(sql`select id, name, stock_uom as uom from items where id = ${String(raw.itemId ?? '')}::uuid and status = 1`).catch(() => ({ rows: [] }))).rows;
        if (!it) throw new DomainError(`Row ${row}: choose an item of the Item master`, 422);
        if (quantity === null) throw new DomainError(`Row ${row}: how much ${it.name} goes?`, 422);
        out.push({ kind, itemId: it.id, name: it.name, quantity, uom: it.uom, note });
      } else if (kind === 'reference') {
        const name = String(raw?.name ?? '').trim().slice(0, 140);
        if (!name) throw new DomainError(`Row ${row}: say what the reference is (an approved sample, a proof)`, 422);
        out.push({ kind, name, quantity: quantity ?? 1, uom: 'Nos', note });
      } else throw new DomainError(`Row ${row}: a tool, inventory or a reference sample`, 422);
    }
    await ctx.tx.update(subcontractingOrders).set({ goesWith: out, updatedAt: new Date() }).where(eq(subcontractingOrders.id, id));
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
    // The store material the order says goes with the work (owner 2026-12-04): on this challan as "from the store" lines,
    // once (what an earlier challan of the order already carries is not sent again), from the free store lots
    const extra: { itemId: string; batch: string; quantity: number; source: 'store'; storageLocationId: string }[] = [];
    const inventory = (o.goesWith ?? []).filter((g) => g.kind === 'inventory' && g.itemId && Number(g.quantity) > 0);
    if (inventory.length) {
      const form = await this.work.form(ctx, o.opcId);
      for (const g of inventory) {
        const [had] = (await ctx.tx.execute<{ q: string }>(sql`
          select coalesce(sum(l.quantity), 0) as q from job_work_challan_lines l join job_work_challans c on c.id = l.challan_id join documents d on d.id = c.id
          where c.subcontracting_order_id = ${id} and d.status <> 'cancelled' and l.source = 'store' and l.item_id = ${g.itemId as string}`)).rows;
        let want = q3(Number(g.quantity) - Number(had.q));
        for (const lot of form.storeLots.filter((x) => x.itemId === g.itemId && !x.boughtFor)) {
          if (want <= 0) break;
          const take = q3(Math.min(want, lot.quantity));
          if (take > 0) extra.push({ itemId: lot.itemId, batch: lot.batch, quantity: take, source: 'store', storageLocationId: lot.storageLocationId });
          want = q3(want - take);
        }
        if (want > 0) throw new DomainError(`${g.name}: ${qtyText(want)} ${g.uom ?? ''} more is needed in the store to send with ${o.number} (change "Goes with the order", or receive stock first)`, 422);
      }
    }
    const lines = extra.length ? [...(await this.work.linesFor(ctx, o.opcId, send)).map((l) => ({ itemId: l.itemId, batch: l.batch, quantity: l.quantity, source: l.source, storageLocationId: l.storageLocationId })), ...extra] : undefined;
    return this.work.draft(ctx, o.opcId, { pieces: send, rate: o.rate, challanDate: input.challanDate, dueBack: input.dueBack, vehicleNo: input.vehicleNo, note: input.note ?? `${o.number}`, ...(lines ? { lines } : {}) }, { orderId: id });
  }

  /** What an order's challans sent and what came back of them (accepted, and rejected as waste: not coming again) */
  private async figures(ctx: Ctx, id: string) {
    const [r] = (await ctx.tx.execute<{ on_challans: string; sent: string; accepted: string; rejected: string; wasted: string; out: string; waiting: string; held: string }>(sql`
      select
        coalesce(sum(c.pieces) filter (where c.kind = 'send' and d.status <> 'cancelled'), 0) as on_challans,
        coalesce(sum(c.pieces) filter (where c.kind = 'send' and d.status not in ('cancelled', 'draft')), 0) as sent,
        coalesce((select sum(coalesce(w.accepted, 0)) from job_work_inwards w join job_work_challans x on x.id = w.challan_id where x.subcontracting_order_id = ${id} and w.cancelled_at is null), 0) as accepted,
        coalesce((select sum(coalesce(w.rejected, 0)) from job_work_inwards w join job_work_challans x on x.id = w.challan_id where x.subcontracting_order_id = ${id} and w.cancelled_at is null), 0) as rejected,
        coalesce((select sum(coalesce(w.rejected, 0)) from job_work_inwards w join job_work_challans x on x.id = w.challan_id where x.subcontracting_order_id = ${id} and w.cancelled_at is null and w.rejected_as = 'waste'), 0)
          -- Rejected pieces a Rejection Note made scrap or waste (owner 2026-12-04)
          + coalesce((select sum(n.scrap + n.waste) from rejection_notes n join documents nd on nd.id = n.id where n.sco_id = ${id} and nd.status = 'submitted'), 0) as wasted,
        coalesce((select sum(coalesce(w.rejected, 0)) from job_work_inwards w join job_work_challans x on x.id = w.challan_id where x.subcontracting_order_id = ${id} and w.cancelled_at is null and w.rejected_as = 'hold'
          and not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'submitted')), 0) as held,
        coalesce((select sum(coalesce(w.received, 0)) from job_work_inwards w join job_work_challans x on x.id = w.challan_id where x.subcontracting_order_id = ${id} and w.cancelled_at is null and w.qc_status = 'pending'), 0) as waiting,
        coalesce(sum(c.pieces - coalesce((select sum(coalesce(w.received, 0)) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null), 0)) filter (where d.status in ('sent', 'partly_received')), 0) as out
      from job_work_challans c join documents d on d.id = c.id where c.subcontracting_order_id = ${id}`)).rows;
    const accepted = q3(Number(r.accepted));
    return { onChallans: q3(Number(r.on_challans)), sent: q3(Number(r.sent)), accepted, rejected: q3(Number(r.rejected)), wasted: q3(Number(r.wasted)), received: q3(accepted + Number(r.wasted)), out: q3(Number(r.out)), waitingQc: q3(Number(r.waiting)), waitingDecision: q3(Number(r.held)) };
  }

  /** ERPNext's update_status: Completed / Partially Received by what came back, else (Partial) Material Transferred by what went */
  async follow(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    if (!LIVE.includes(doc.status)) return;
    const [o] = await ctx.tx.select({ qty: subcontractingOrders.qty }).from(subcontractingOrders).where(eq(subcontractingOrders.id, id)).limit(1);
    const f = await this.figures(ctx, id);
    const qty = Number(o.qty);
    // A tool still at the job worker keeps it from Completed (owner 2026-12-04: a die is never forgotten there)
    const toolsOut = f.received >= qty ? (await this.toolsOut(ctx, id)).length : 0;
    const want = f.received >= qty ? (toolsOut ? 'partially_received' : 'completed') : f.received > 0 ? 'partially_received' : f.sent >= qty ? 'material_transferred' : f.sent > 0 ? 'partial_material_transferred' : 'open';
    if (want !== doc.status) await this.docs.transition(ctx, { id, action: `to_${want}` });
  }

  /** The order's tools still at the job worker */
  private async toolsOut(ctx: Ctx, id: string) {
    return (await ctx.tx.execute<{ id: string; code: string; name: string; since: string }>(sql`select id, code, name, out_since as since from tools where out_order_id = ${id} order by code`)).rows;
  }

  /** Tools back from the job worker (owner 2026-12-04): marked returned; the order's status follows (Completed once all is back) */
  async toolsReturned(ctx: Ctx, id: string, toolIds: string[]) {
    const o = await this.locked(ctx, id);
    const out = await this.toolsOut(ctx, id);
    const back = out.filter((t) => toolIds.includes(t.id));
    if (!back.length) throw new DomainError(`None of those tools is at the job worker on ${o.number}`, 409);
    await this.tools.markBack(ctx, { orderId: id, toolIds: back.map((t) => t.id) });
    await this.follow(ctx, id);
    return this.get(ctx, id);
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
    // What each challan has back and waiting for its Quality check (owner 2026-12-04)
    const waitingOf = new Map((await ctx.tx.execute<{ challan_id: string; n: string }>(sql`
      select w.challan_id, sum(coalesce(w.received, 0)) as n from job_work_inwards w join job_work_challans c on c.id = w.challan_id
      where c.subcontracting_order_id = ${id} and w.cancelled_at is null and w.qc_status = 'pending' group by w.challan_id`)).rows.map((r) => [r.challan_id, Number(r.n)]));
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
    // Owner 2026-12-04: the order says first what it is for: the product, the process, and where its quantity comes
    // from (the step before: what it took, gave good and wasted; this step takes what it gave)
    const card = await this.opcs.get(ctx, o.opcId);
    const products = (await ctx.tx.execute<{ product: string; client: string; sob: string | null }>(sql`
      select r.product_name as product, r.client_name as client, (select number from documents sd where sd.id = r.sob_id) as sob
      from job_card_rows r where r.card_id = ${o.cardId}
        and ((select c.sob_id from operation_cards c where c.id = ${o.opcId}) is null or r.sob_id = (select c.sob_id from operation_cards c where c.id = ${o.opcId}))`)).rows;
    const src = card.source as { id?: string | null; label: string; given?: number; complete?: boolean };
    const before = src?.id ? await this.opcs.get(ctx, src.id) : null;
    const toolRows = (await ctx.tx.execute<{ id: string; kind: string; code: string; name: string; product_id: string | null }>(sql`
      select id, kind, code, name, product_id from tools where status = 1 order by kind, code limit 500`)).rows;
    const itemRows = (await ctx.tx.execute<{ id: string; name: string; uom: string; item_type: string }>(sql`
      select id, name, stock_uom as uom, item_type from items where status = 1 and item_type <> 'finished' order by item_type, name limit 600`)).rows;
    return {
      products: products.map((p) => ({ productName: p.product, clientName: p.client, sobNumber: p.sob })),
      step: { seq: card.seq, label: card.label, unitIn: card.unitIn, plannedIn: card.plannedIn, taken: card.totals.taken, available: card.totals.available },
      before: before
        ? { number: before.number, label: before.label, unit: before.unitIn, taken: before.totals.taken, good: before.totals.good, waste: q3(before.totals.waste + before.totals.notAccounted), gave: q3(Number(src.given ?? before.totals.given)), unitOut: before.unitOut, complete: before.status === 'completed' }
        : { number: null, label: src?.label ?? 'Paper issued to the job', unit: card.unitIn, taken: null, good: null, waste: null, gave: q3(Number(src?.given ?? 0)), unitOut: card.unitIn, complete: true },
      goesWith: (o.goesWith ?? []),
      toolsOut: (await this.toolsOut(ctx, id)).map((t) => ({ id: t.id, code: t.code, name: t.name, since: t.since })),
      goesWithOptions: { tools: toolRows.map((t) => ({ id: t.id, kind: t.kind, code: t.code, name: t.name })), items: itemRows.map((i) => ({ id: i.id, name: i.name, uom: i.uom, itemType: i.item_type })) },
      id, number: doc.label, status: doc.status, statusLabel: SCO_WORDS[doc.status] ?? doc.status, companyId: o.companyId, plantId: o.plantId,
      opcId: o.opcId, opcNumber: h.opcNumber, cardId: o.cardId, jobNumber: h.jobNumber, supplierId: o.supplierId, supplierName: h.supplierName, gstin: h.gstin,
      transactionDate: o.transactionDate, scheduleDate: o.scheduleDate, note: o.note,
      // ERPNext's Service Items row: the step's process for the qty at the rate; its Items row: the step's pieces done
      service: kinds.label(h.operation), qty, uom: h.unitIn, rate, amount: Math.round(qty * rate * 100) / 100,
      onChallans: f.onChallans, sent: f.sent, out: f.out, accepted: f.accepted, rejected: f.rejected, wasted: f.wasted, received: f.received, waitingQc: f.waitingQc, waitingDecision: f.waitingDecision,
      perReceived: qty ? Math.min(100, Math.round((f.received / qty) * 10000) / 100) : 0,
      suppliedItems: supplied.map((s) => ({ itemId: s.item_id, itemName: s.item_name, uom: s.uom, fromStore: s.source === 'store', suppliedQty: Number(s.supplied), consumedQty: Number(s.used), returnedQty: Number(s.back), atJobWorker: q3(Number(s.supplied) - Number(s.used) - Number(s.back)) })),
      challans: challans.map((c) => ({ ...c, pieces: c.pieces === null ? null : Number(c.pieces), waitingQc: waitingOf.get(c.id) ?? 0 })), receipts,
      // Rejected at QC, waiting for a Rejection Note's decision (owner 2026-12-04), with its draft note if any
      heldRejections: (await ctx.tx.execute<{ challan_id: string; number: string; inward_no: number; rejected: string; note_id: string | null; note: string | null }>(sql`
        select c.id as challan_id, d.number, w.inward_no, w.rejected,
          (select n.id from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'draft' limit 1) as note_id,
          (select nd.number from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'draft' limit 1) as note
        from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents d on d.id = c.id
        where c.subcontracting_order_id = ${id} and w.cancelled_at is null and w.rejected_as = 'hold'
          and not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'submitted')
        order by w.qc_at`)).rows.map((r) => ({ challanId: r.challan_id, challanNumber: r.number, inwardNo: r.inward_no, rejected: Number(r.rejected), noteId: r.note_id, noteNumber: r.note })),
      rejectionNotes: (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`
        select n.id, d.number, d.status from rejection_notes n join documents d on d.id = n.id where n.sco_id = ${id} order by d.created_at`)).rows,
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
    const data = (await Promise.all(ids.map((r) => this.get(ctx, r.id)))).map(({ suppliedItems: _s, challans: _c, receipts: _r, heldRejections: _h, rejectionNotes: _n, ...o }) => o);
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
      // The receipt only counts (owner 2026-12-04: "the QC does all of that, not the receipt"): what came back and what
      // is short. Passed and rejected are decided at its Quality check, after Submit
      const accepted = 0;
      const rejected = 0;
      if (q3(received - stillOut) > 0) throw new DomainError(`Row ${row}: only ${qtyText(stillOut)} ${o.uom} of ${ch.number} are still at ${o.supplierName}`, 422);
      const short = it.shortQty === undefined || it.shortQty === null || (it.shortQty as unknown) === '' ? 0 : numOf(it.shortQty, `Row ${row}: Short Qty`);
      if (short < 0) throw new DomainError(`Row ${row}: Short Qty is 0 or more`, 422);
      if (q3(received + short - stillOut) > 0) throw new DomainError(`Row ${row}: Received ${qtyText(received)} and Short ${qtyText(short)} are more than the ${qtyText(stillOut)} ${o.uom} still at ${o.supplierName}`, 422);
      if (!(received > 0) && !(short > 0)) throw new DomainError(`Row ${row}: enter the Received Qty (or what is short)`, 422);
      const rejectedAs: 'rework' | 'waste' | null = null;
      const reason: string | null = null;
      out.push({ challanId: ch.id, shortQty: short, receivedQty: received, acceptedQty: accepted, rejectedQty: rejected, rejectedAs, rejectionReason: reason, wasteReasonId: rejectedAs === 'waste' ? it.wasteReasonId ?? null : null, lines: it.lines?.length ? it.lines.map((l) => ({ lineNo: Number(l.lineNo), back: Number(l.back ?? 0), used: Number(l.used ?? 0) })) : null });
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
      tenantId: ctx.tenantId, receiptId, lineNo: i + 1, challanId: r.challanId, shortQty: String(r.shortQty), receivedQty: String(r.receivedQty), acceptedQty: String(r.acceptedQty), rejectedQty: String(r.rejectedQty),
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
      // What came back waits for its Quality check (owner 2026-12-04): the receipt decides nothing
      let inwardNo: number | null = null;
      if (row.receivedQty > 0) {
        const done = await this.work.inward(ctx, row.challanId, { inwardDate: r.postingDate, supplierDocNo: r.supplierDocNo, received: row.receivedQty, lines: row.lines ?? undefined });
        inwardNo = Math.max(...done.inwards.filter((w) => !w.cancelledAt).map((w) => w.inwardNo));
      }
      // Short (owner 2026-12-04): what the job worker did not send back and will not: its own inward, all of it the
      // step's waste (800 sent, 700 back: the 700 are its good, the 100 its waste at the job worker)
      let shortInwardNo: number | null = null;
      if (row.shortQty > 0) {
        const lost = await this.work.inward(ctx, row.challanId, { inwardDate: r.postingDate, supplierDocNo: r.supplierDocNo, received: row.shortQty }, { lost: true });
        shortInwardNo = Math.max(...lost.inwards.filter((w) => !w.cancelledAt).map((w) => w.inwardNo));
        await this.work.qc(ctx, row.challanId, shortInwardNo, { accepted: 0, rejected: row.shortQty, rejectedAs: 'waste', reason: `Short from ${o.supplierName}: not sent back (their waste)`, final: false, entryDate: r.postingDate });
      }
      await ctx.tx.update(subcontractingReceiptItems).set({ inwardNo, shortInwardNo }).where(and(eq(subcontractingReceiptItems.receiptId, id), eq(subcontractingReceiptItems.challanId, row.challanId)));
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
    // What it found short is claimed from the job worker (owner 2026-12-13): that claim goes first
    const [claim] = (await ctx.tx.execute<{ number: string }>(sql`select d.number from loss_claims l join documents d on d.id = l.id where l.receipt_id = ${id} and d.status <> 'cancelled' limit 1`)).rows;
    if (claim) throw new DomainError(`${r.number} can't be cancelled: what it found short is claimed on ${claim.number}. Cancel that first`, 409);
    if (r.status === 'completed') {
      for (const row of [...r.items].reverse()) {
        // The received first: its QC came after the short's entry (made at Submit)
        if (row.inwardNo) await this.work.cancelInward(ctx, row.challanId, row.inwardNo, `${r.number} cancelled: ${why}`);
        if (row.shortInwardNo) await this.work.cancelInward(ctx, row.challanId, row.shortInwardNo, `${r.number} cancelled: ${why}`);
      }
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
      before: sql<string>`(select coalesce(sum(coalesce(w.received, 0)), 0) from job_work_inwards w where w.challan_id = ${qualified(subcontractingReceiptItems.challanId)} and w.cancelled_at is null and (${qualified(subcontractingReceiptItems.inwardNo)} is null or w.inward_no <> ${qualified(subcontractingReceiptItems.inwardNo)})
        and (${qualified(subcontractingReceiptItems.shortInwardNo)} is null or w.inward_no <> ${qualified(subcontractingReceiptItems.shortInwardNo)}))`,
      reworkNumber: sql<string | null>`(select d2.number from job_work_inwards w join documents d2 on d2.id = w.rework_id where w.challan_id = ${qualified(subcontractingReceiptItems.challanId)} and w.inward_no = ${qualified(subcontractingReceiptItems.inwardNo)})` })
      .from(subcontractingReceiptItems).innerJoin(jobWorkChallans, eq(jobWorkChallans.id, subcontractingReceiptItems.challanId)).innerJoin(documents, eq(documents.id, jobWorkChallans.id))
      .where(eq(subcontractingReceiptItems.receiptId, id)).orderBy(asc(subcontractingReceiptItems.lineNo));
    const o = await this.get(ctx, h.r.scoId);
    const r = h.r;
    // Each row's Quality check (owner 2026-12-04: decided after the receipt, on its inward): waiting, or what it passed
    const qcOf = new Map((await ctx.tx.execute<{ challan_id: string; inward_no: number; qc_status: string; accepted: string | null; rejected: string | null; rejected_as: string | null; qc_reason: string | null }>(sql`
      select w.challan_id, w.inward_no, w.qc_status, w.accepted, w.rejected, w.rejected_as, w.qc_reason from job_work_inwards w
      join subcontracting_receipt_items i on i.challan_id = w.challan_id and i.inward_no = w.inward_no where i.receipt_id = ${id} and w.cancelled_at is null`)).rows.map((w) => [`${w.challan_id}|${w.inward_no}`, w]));
    const qc = (i: { challanId: string; inwardNo: number | null }) => (i.inwardNo ? qcOf.get(`${i.challanId}|${i.inwardNo}`) ?? null : null);
    return {
      id, number: doc.label, status: doc.status, statusLabel: SCR_WORDS[doc.status] ?? doc.status, companyId: r.companyId, plantId: r.plantId,
      scoId: r.scoId, scoNumber: h.scoNumber, supplierId: r.supplierId, supplierName: h.supplierName, service: o.service, uom: o.uom, rate: o.rate, opcId: o.opcId, opcNumber: o.opcNumber, jobNumber: o.jobNumber,
      postingDate: r.postingDate, supplierDocNo: r.supplierDocNo, vehicleNo: r.vehicleNo, remarks: r.remarks, isFinal: r.isFinal,
      items: rows.map(({ i, challanNumber, kind, reworkNumber, challanDate, sent, before }) => ({
        lineNo: i.lineNo, challanId: i.challanId, challanNumber, rework: kind === 'rework', challanDate,
        // Against the Transfer Material: what went, what came back before, what was still there (before this receipt)
        sentQty: sent === null ? null : Number(sent), receivedBefore: Number(before), stillOut: sent === null ? null : q3(Number(sent) - Number(before)), receivedQty: Number(i.receivedQty), acceptedQty: Number(qc(i)?.accepted ?? 0), rejectedQty: Number(qc(i)?.rejected ?? 0),
        shortQty: Number(i.shortQty), shortInwardNo: i.shortInwardNo,
        // none: nothing to check (all short, or a draft); pending: waits for its Quality check; else decided
        qcStatus: !i.inwardNo ? 'none' : qc(i)?.qc_status ?? 'none',
        rejectedAs: (qc(i)?.rejected_as ?? null) as 'rework' | 'waste' | null, rejectionReason: qc(i)?.qc_reason ?? null, wasteReasonId: i.wasteReasonId, lines: i.lines, inwardNo: i.inwardNo, reworkNumber,
        amount: Math.round(Number(qc(i)?.accepted ?? 0) * o.rate * 100) / 100,
      })),
      totalReceived: q3(rows.reduce((t, x) => t + Number(x.i.receivedQty), 0)), waitingQc: rows.filter((x) => qc(x.i)?.qc_status === 'pending').length,
      totalAccepted: q3(rows.reduce((t, x) => t + Number(qc(x.i)?.accepted ?? 0), 0)), totalRejected: q3(rows.reduce((t, x) => t + Number(qc(x.i)?.rejected ?? 0), 0)), totalShort: q3(rows.reduce((t, x) => t + Number(x.i.shortQty), 0)),
      submittedAt: r.submittedAt, cancelledAt: r.cancelledAt, cancelReason: r.cancelReason, createdAt: r.createdAt,
    };
  }

  /**
   * Job work waiting for its Quality check (owner 2026-12-04: one list for the QC person): each inward received and not
   * decided yet, with its receipt, order, job worker, job and step
   */
  async waitingQc(ctx: Ctx, plantIds: string[]) {
    if (!plantIds.length) return [];
    const kinds = await this.opTypes.catalogue(ctx);
    const rows = (await ctx.tx.execute<{ challan_id: string; challan: string; inward_no: number; received: string; inward_date: string; supplier: string; job: string; opc_id: string; opc: string; operation: string; unit_in: string; sco_id: string | null; sco: string | null; scr_id: string | null; scr: string | null }>(sql`
      select c.id as challan_id, cd.number as challan, w.inward_no, w.received, w.inward_date, s.name as supplier, jd.number as job, o.id as opc_id, od.number as opc, o.operation, o.unit_in,
        c.subcontracting_order_id as sco_id, (select number from documents x where x.id = c.subcontracting_order_id) as sco,
        ri.receipt_id as scr_id, (select number from documents x where x.id = ri.receipt_id) as scr
      from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents cd on cd.id = c.id join suppliers s on s.id = c.supplier_id
      join operation_cards o on o.id = c.opc_id join documents od on od.id = o.id join documents jd on jd.id = c.card_id
      left join subcontracting_receipt_items ri on ri.challan_id = w.challan_id and ri.inward_no = w.inward_no
      where w.cancelled_at is null and w.qc_status = 'pending' and c.plant_id in ${plantIds} order by w.created_at`)).rows;
    return rows.map((r) => ({
      challanId: r.challan_id, challanNumber: r.challan, inwardNo: r.inward_no, received: Number(r.received), inwardDate: r.inward_date, supplierName: r.supplier, jobNumber: r.job,
      opcId: r.opc_id, opcNumber: r.opc, operation: kinds.label(r.operation), unitIn: r.unit_in, scoId: r.sco_id, scoNumber: r.sco, receiptId: r.scr_id, receiptNumber: r.scr,
    }));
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

