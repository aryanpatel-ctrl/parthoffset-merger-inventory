import { randomUUID } from 'node:crypto';
import { activeReasonsOf, reasonsOf } from '../masters/reason-views';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { Ctx } from '../../db/db.service';
import { approvalRequests, companies, items, plants, stockAdjustmentLines, stockAdjustments, stockBalances, storageLocations } from '../../db/schema';
import { UNITS, unitOf } from '../masters/domain/units';
import { ItemsService } from '../masters/items.service';
import { BatchService } from './batch.service';
import { adjustmentReasonOf, adjustmentTypeOf, checkSigns, lineValue, otherCorrections } from './domain/adjustment-rules';
import { stockTypeOf } from './domain/movement-types';
import { roundTo } from '../../common/numbers';
import { postingMoment } from './domain/posting-date';
import { localToday } from '../../common/local-dates';
import { StockLedgerService } from './stock-ledger.service';
import { ReturnHoldHooks } from './return-hold-hooks';

export const ADJ = 'ADJ';
const CREATE = 'stockAdjustment_create';
const UPDATE = 'stockAdjustment_update';
const APPROVE = 'stockAdjustment_approve';
const POST = 'stockAdjustment_post';
const label = (s: string) => s.replace(/_/g, ' ');

/** A line: a signed quantity (+ found / more, − less) in `uom` (the item's stock unit when none); `rate` per `uom` for stock found in an empty lot */
export interface AdjustmentLineInput { itemId: string; storageLocationId: string; batch?: string | null; stockType?: string; quantity: number; uom?: string; rate?: number | null; remarks?: string | null }
export interface AdjustmentInput {
  plantId?: string;
  adjustmentType?: string;
  reasonCode?: string;
  reasonText?: string | null;
  remarks?: string | null;
  /** The day the stock changes on (today when none) */
  postingDate?: string | null;
  lines?: AdjustmentLineInput[];
}
/** A line a stock count makes: its difference on one counted lot */
export interface CountAdjustmentLine { countLineId: string; itemId: string; storageLocationId: string; batch: string; stockType: string; quantity: number; remarks: string }

type Plant = { id: string; companyId: string; timeZone: string };

/**
 * Stock adjustments, as the current app (stockAdjustment.service.js) on the platform's approval workflow and ledger
 * (SAP: inventory differences posted with 701 / 702; Dynamics 365: inventory adjustment journal with approval):
 * made and edited as a draft (or after a rejection), the type giving the lines' signs; valued at the lots' moving
 * average (stock found in an empty lot at the rate given); submitted for approval at that value (frozen with it:
 * rules by amount, the step stockAdjustment_approve, and stockAdjustment_approve_own to decide your own: a role right);
 * posted once approved (stockAdjustment_post) on its posting date, in an open period: the count differences (more /
 * less), never below zero, a decrease only from free stock (the refusal names the MRs holding it) and never of goods a
 * purchase return holds; a stock count's adjustment never corrects a lot twice. Cancelled: a draft, rejected or
 * approved one as it is; a posted one by reversing its posting (needs stockAdjustment_post; refused when what it
 * added was used since).
 */
@Injectable()
export class StockAdjustmentService {
  constructor(
    private readonly docs: DocumentService,
    private readonly workflow: WorkflowService,
    private readonly items: ItemsService,
    private readonly ledger: StockLedgerService,
    private readonly batches: BatchService,
    private readonly returns: ReturnHoldHooks,
    private readonly audit: AuditService,
  ) {}

  private async plant(ctx: Ctx, plantId: string | undefined): Promise<Plant> {
    if (!plantId) throw new DomainError('Which plant\'s stock is adjusted? (plantId)', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, status: plants.status, timeZone: companies.timeZone })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p || p.status !== 1) throw new DomainError('Plant not found', 404);
    return p;
  }

  /** The posting date: today when none; never in the future or in a closed stock period */
  private async postingDateOf(ctx: Ctx, plant: Plant, value: string | null | undefined): Promise<string> {
    return postingMoment(value || undefined, plant.timeZone, new Date(), await this.ledger.openFrom(ctx, plant.companyId)).postingDate;
  }

  /**
   * A line valued at its lot now: a lot with stock at its moving average, stock found in an empty lot at the rate
   * given (refused without one); with the lot's stock and its batch's expiry date then
   */
  private async price(ctx: Ctx, companyId: string, l: { at: string; itemId: string; itemName: string; storageLocationId: string; where: string; batch: string; stockType: string; quantity: number; givenRate: number | null }) {
    const [lot] = await ctx.tx.select({ quantity: stockBalances.quantity, value: stockBalances.value }).from(stockBalances).where(and(
      eq(stockBalances.storageLocationId, l.storageLocationId), eq(stockBalances.itemId, l.itemId), eq(stockBalances.batch, l.batch), eq(stockBalances.stockType, l.stockType), eq(stockBalances.specialStock, ''),
    )).limit(1);
    const systemQty = lot ? Number(lot.quantity) : 0;
    if (l.quantity > 0 && systemQty <= 0 && l.givenRate === null) throw new DomainError(`${l.at}: ${l.where} has no ${l.itemName} to take a rate from: give the rate of the stock found`, 422);
    const rate = systemQty > 0 ? roundTo(Number(lot.value) / systemQty, 6) : (l.givenRate ?? 0);
    const record = l.batch ? await this.batches.record(ctx, companyId, l.itemId, l.batch) : null;
    return { systemQty, rate, value: lineValue(l.quantity, rate), expiryDate: record?.state.expiryDate ?? null };
  }

  /** The lines as stored: checked (the type's signs first), in stock units, valued at the lots now */
  private async lineValues(ctx: Ctx, plant: Plant, type: string, input: AdjustmentLineInput[] | undefined) {
    if (!Array.isArray(input) || !input.length) throw new DomainError('An adjustment needs at least one line', 422);
    if (input.length > 500) throw new DomainError('An adjustment has at most 500 lines', 422);
    const named = [];
    for (const [i, l] of input.entries()) {
      if (!(typeof l?.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity !== 0)) throw new DomainError(`Line ${i + 1}: the quantity is a number above 0 (more) or below 0 (less)`, 422);
      named.push({ itemName: (await this.items.get(ctx, l.itemId)).name, quantity: l.quantity });
    }
    checkSigns(type, named);
    const seen = new Map<string, number>();
    const out = [];
    for (const [i, l] of input.entries()) {
      const at = `Line ${i + 1}`;
      const item = await this.items.get(ctx, l.itemId);
      const uom = unitOf(l.uom || item.stockUom);
      const quantity = roundTo(await this.items.toStockUnits(ctx, item.id, l.quantity, uom), UNITS[item.stockUom].decimals);
      if (quantity === 0) throw new DomainError(`${at}: ${Math.abs(l.quantity)} ${uom} is less than one ${item.stockUom}`, 422);
      const [loc] = await ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, l.storageLocationId ?? '')).limit(1);
      if (!loc) throw new DomainError(`${at}: storage location not found`, 404);
      if (loc.plantId !== plant.id) throw new DomainError(`${at}: ${loc.name} is not at the adjustment's plant`, 422);
      if (loc.status !== 1) throw new DomainError(`${at}: storage location ${loc.name} is not active`, 422);
      const stockType = stockTypeOf(l.stockType);
      const batch = (l.batch || '').trim();
      if (batch.length > 60) throw new DomainError(`${at}: the batch is at most 60 characters`, 422);
      const key = `${loc.id}|${item.id}|${batch}|${stockType}`;
      if (seen.has(key)) throw new DomainError(`${at} repeats line ${seen.get(key)} (the same stock): change the quantity there instead`, 422);
      seen.set(key, i + 1);
      const rate = l.rate === undefined || l.rate === null ? null : Number(l.rate);
      if (rate !== null && !(Number.isFinite(rate) && rate >= 0)) throw new DomainError(`${at}: the rate must be 0 or more`, 422);
      const givenRate = rate === null ? null : roundTo((rate * Math.abs(l.quantity)) / Math.abs(quantity), 6);
      const where = `${loc.name}${batch ? `, batch ${batch}` : ''}${stockType !== 'unrestricted' ? ` (${stockType})` : ''}`;
      const priced = await this.price(ctx, plant.companyId, { at, itemId: item.id, itemName: item.name, storageLocationId: loc.id, where, batch, stockType, quantity, givenRate });
      out.push({
        lineNo: i + 1, itemId: item.id, itemName: item.name, storageLocationId: loc.id, batch, stockType, quantity, entryQuantity: l.quantity, entryUom: uom,
        givenRate, remarks: l.remarks?.trim() || null, countLineId: null as string | null, ...priced,
      });
    }
    return out;
  }

  private async insertLines(ctx: Ctx, adjustmentId: string, lines: Awaited<ReturnType<StockAdjustmentService['lineValues']>>) {
    await ctx.tx.insert(stockAdjustmentLines).values(lines.map((l) => ({
      tenantId: ctx.tenantId, adjustmentId, lineNo: l.lineNo, itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType,
      quantity: String(l.quantity), entryQuantity: String(l.entryQuantity), entryUom: l.entryUom, givenRate: l.givenRate === null ? null : String(l.givenRate),
      remarks: l.remarks, countLineId: l.countLineId, systemQty: String(l.systemQty), rate: String(l.rate), value: String(l.value), expiryDate: l.expiryDate,
    })));
  }

  async create(ctx: Ctx, input: AdjustmentInput, actor?: Principal) {
    const plant = await this.plant(ctx, input.plantId);
    if (actor) assertCan(actor, CREATE, { companyId: plant.companyId, plantId: plant.id }, 'adjust stock');
    const type = adjustmentTypeOf(input.adjustmentType);
    const reasonCode = adjustmentReasonOf(input.reasonCode, (await activeReasonsOf(ctx, 'stock_adjustment')).map((r) => r.code));
    const postingDate = await this.postingDateOf(ctx, plant, input.postingDate);
    const lines = await this.lineValues(ctx, plant, type, input.lines);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: ADJ, companyId: plant.companyId, plantId: plant.id });
    await ctx.tx.insert(stockAdjustments).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, adjustmentType: type, reasonCode, reasonText: input.reasonText?.trim() || null,
      remarks: input.remarks?.trim() || null, postingDate, createdBy: ctx.userId,
    });
    await this.insertLines(ctx, id, lines);
    return this.get(ctx, id);
  }

  /** A stock count's adjustment (a draft, made from the count, in its transaction): its differences, valued like any */
  async createFromCount(ctx: Ctx, count: { id: string; number: string; plantId: string }, lines: CountAdjustmentLine[]) {
    const plant = await this.plant(ctx, count.plantId);
    const values = await this.lineValues(ctx, plant, 'audit', lines.map((l) => ({ ...l, rate: null })));
    values.forEach((v, i) => { v.countLineId = lines[i].countLineId; v.remarks = lines[i].remarks; });
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: ADJ, companyId: plant.companyId, plantId: plant.id, from: { id: count.id, relation: 'adjusted_by' } });
    await ctx.tx.insert(stockAdjustments).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, adjustmentType: 'audit', reasonCode: 'audit', reasonText: `Generated from stock count ${count.number}`,
      postingDate: localToday(plant.timeZone), countId: count.id, createdBy: ctx.userId,
    });
    await this.insertLines(ctx, id, values);
    return this.get(ctx, id);
  }

  /**
   * A draft or rejected adjustment only (one waiting for approval is the approver's: rejecting it sends it back). A
   * stock count's adjustment keeps its lines (they are the count's differences): only its date and remarks change
   */
  async update(ctx: Ctx, id: string, input: AdjustmentInput, actor?: Principal) {
    const adj = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: adj.companyId, plantId: adj.plantId }, `edit ${adj.number}`);
    if (adj.status === 'pending_approval') throw new DomainError(`${adj.number} is waiting for approval: to change it, the approver rejects it`, 409);
    if (adj.status !== 'draft' && adj.status !== 'rejected') throw new DomainError(`${adj.number} is ${label(adj.status)}: it can't be edited`, 409);
    if (input.plantId && input.plantId !== adj.plantId) throw new DomainError('An adjustment\'s plant can\'t change', 422);
    if (adj.countId && (input.lines || (input.adjustmentType && input.adjustmentType !== adj.adjustmentType) || (input.reasonCode && input.reasonCode !== adj.reasonCode))) {
      throw new DomainError(`${adj.number} holds the differences of stock count ${adj.countNumber}: only its posting date and remarks can change`, 422);
    }
    const plant = await this.plant(ctx, adj.plantId);
    const head = {
      adjustmentType: adj.countId ? adj.adjustmentType : adjustmentTypeOf(input.adjustmentType ?? adj.adjustmentType),
      reasonCode: adj.countId ? adj.reasonCode : input.reasonCode === undefined || input.reasonCode === adj.reasonCode ? adj.reasonCode
        : adjustmentReasonOf(input.reasonCode, (await activeReasonsOf(ctx, 'stock_adjustment')).map((r) => r.code)),
      reasonText: input.reasonText === undefined ? adj.reasonText : input.reasonText?.trim() || null,
      remarks: input.remarks === undefined ? adj.remarks : input.remarks?.trim() || null,
      postingDate: await this.postingDateOf(ctx, plant, input.postingDate === undefined ? adj.postingDate : input.postingDate),
    };
    const changes: { field: string; from: unknown; to: unknown }[] = (Object.keys(head) as (keyof typeof head)[])
      .filter((f) => adj[f] !== head[f]).map((f) => ({ field: f, from: adj[f], to: head[f] }));
    const lines = input.lines ? await this.lineValues(ctx, plant, head.adjustmentType, input.lines) : null;
    if (!lines) checkSigns(head.adjustmentType, adj.lines.map((l) => ({ itemName: l.itemName, quantity: l.entryQuantity })));
    await ctx.tx.update(stockAdjustments).set({ ...head, updatedAt: new Date() }).where(eq(stockAdjustments.id, id));
    if (lines) {
      const before = adj.lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity }));
      const after = lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity }));
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field: 'lines', from: before, to: after });
      await ctx.tx.delete(stockAdjustmentLines).where(eq(stockAdjustmentLines.adjustmentId, id));
      await this.insertLines(ctx, id, lines);
    }
    if (changes.length) await this.audit.record(ctx, { docType: ADJ, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /**
   * Submitted for approval: its lines valued again at the lots now and frozen with the submission (the approval decides
   * on that value); the approval rule is picked by its value
   */
  async submit(ctx: Ctx, id: string, actor?: Principal) {
    const adj = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: adj.companyId, plantId: adj.plantId }, `submit ${adj.number}`);
    if (adj.status !== 'draft' && adj.status !== 'rejected') throw new DomainError(`Can't submit ${adj.number}: it is ${label(adj.status)}`, 409);
    const plant = await this.plant(ctx, adj.plantId);
    await this.postingDateOf(ctx, plant, adj.postingDate);
    let value = 0;
    for (const l of adj.lines) {
      const where = `${l.storageLocation}${l.batch ? `, batch ${l.batch}` : ''}${l.stockType !== 'unrestricted' ? ` (${l.stockType})` : ''}`;
      const priced = await this.price(ctx, adj.companyId, { ...l, at: `Line ${l.lineNo}`, where });
      await ctx.tx.update(stockAdjustmentLines).set({ systemQty: String(priced.systemQty), rate: String(priced.rate), value: String(priced.value), expiryDate: priced.expiryDate }).where(eq(stockAdjustmentLines.id, l.id));
      value += priced.value;
    }
    value = roundTo(value, 2);
    await ctx.tx.update(stockAdjustments).set({ submittedValue: String(value), submittedBy: ctx.userId, submittedAt: new Date(), updatedAt: new Date() }).where(eq(stockAdjustments.id, id));
    await this.workflow.submit(ctx, { docId: id, amount: value });
    return this.get(ctx, id);
  }

  /** The approver's decision on the step waiting (the approval workflow: its right, own-work right, four eyes) */
  async decide(ctx: Ctx, actor: Principal, id: string, decision: 'approve' | 'reject', comment?: string) {
    const adj = await this.get(ctx, id);
    const [request] = await ctx.tx.select({ id: approvalRequests.id }).from(approvalRequests).where(and(eq(approvalRequests.docId, id), eq(approvalRequests.status, 'pending'))).limit(1);
    if (!request) throw new DomainError(`${adj.number} is ${label(adj.status)}: it is not waiting for approval`, 409);
    await this.workflow.decide(ctx, actor, { requestId: request.id, decision, comment });
    return this.get(ctx, id);
  }

  /** The document row locked: two posts or cancels of one adjustment run one after the other */
  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /**
   * A stock count's adjustment corrects the shelf as it was at the count: refused when another count's adjustment
   * corrected the same lot after this line was counted (it would correct it twice). Taken under a lock per lot
   */
  private async assertNotCorrectedByOtherCount(ctx: Ctx, adj: Awaited<ReturnType<StockAdjustmentService['get']>>) {
    const lines = adj.lines.filter((l) => l.countLineId);
    for (const key of lines.map((l) => `${l.storageLocationId}|${l.itemId}|${l.batch}|${l.stockType}`).sort()) {
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`count-lot:${ctx.tenantId}:${key}`}, 0))`);
    }
    const conflicts = [];
    for (const l of lines) {
      const counted = await ctx.tx.execute<{ counted: string | null; book_at_count: string | null; counted_at: string | null; recounted: string | null; book_at_recount: string | null; recounted_at: string | null }>(sql`
        select counted, book_at_count, counted_at, recounted, book_at_recount, recounted_at from stock_count_lines where id = ${l.countLineId}`);
      const c = counted.rows[0];
      const others = await this.otherCountCorrections(ctx, { ...l, countId: adj.countId as string, exceptAdjustmentId: adj.id });
      const found = otherCorrections({
        counted: c.counted === null ? null : Number(c.counted), bookAtCount: c.book_at_count === null ? null : Number(c.book_at_count), countedAt: c.counted_at ? new Date(c.counted_at) : null,
        recounted: c.recounted === null ? null : Number(c.recounted), bookAtRecount: c.book_at_recount === null ? null : Number(c.book_at_recount), recountedAt: c.recounted_at ? new Date(c.recounted_at) : null,
      }, others);
      if (found.postedAfter.length) conflicts.push(`line ${l.lineNo} (${l.itemName} in ${l.storageLocation}) was corrected after this count by ${found.postedAfter.join(', ')}`);
    }
    if (conflicts.length) {
      throw new DomainError(`${adj.number} (from ${adj.countNumber}) would correct stock a second time: ${conflicts.join('; ')}. Cancel this adjustment (count again if the shelf is still off). Nothing was posted.`, 409);
    }
  }

  /** The other stock counts' adjustments of a lot (for the no-double-correction rule) */
  async otherCountCorrections(ctx: Ctx, lot: { itemId: string; storageLocationId: string; batch: string; stockType: string; countId: string; exceptAdjustmentId?: string }) {
    const res = await ctx.tx.execute<{ number: string; count_number: string; status: string; posted_at: string | null }>(sql`
      select d.number, cd.number as count_number, d.status, a.posted_at
      from stock_adjustment_lines l join stock_adjustments a on a.id = l.adjustment_id join documents d on d.id = a.id join documents cd on cd.id = a.count_id
      where a.count_id is not null and a.count_id <> ${lot.countId} ${lot.exceptAdjustmentId ? sql`and a.id <> ${lot.exceptAdjustmentId}` : sql``}
        and l.item_id = ${lot.itemId} and l.storage_location_id = ${lot.storageLocationId} and l.batch = ${lot.batch} and l.stock_type = ${lot.stockType}
      order by d.number`);
    return res.rows.map((r) => ({ number: r.number, countNumber: r.count_number, status: r.status, postedAt: r.posted_at ? new Date(r.posted_at) : null }));
  }

  /** Goods a purchase return still holds in a blocked lot are dealt with on the return, never adjusted away */
  private async assertNotHeldByReturns(ctx: Ctx, adj: Awaited<ReturnType<StockAdjustmentService['get']>>) {
    for (const l of adj.lines.filter((x) => x.quantity < 0 && x.stockType === 'blocked')) {
      const held = await this.returns.heldIn(ctx, l);
      if (!held.quantity) continue;
      const [lot] = await ctx.tx.select({ quantity: stockBalances.quantity }).from(stockBalances).where(and(
        eq(stockBalances.storageLocationId, l.storageLocationId), eq(stockBalances.itemId, l.itemId), eq(stockBalances.batch, l.batch), eq(stockBalances.stockType, l.stockType), eq(stockBalances.specialStock, ''),
      )).limit(1);
      const free = Math.max(0, roundTo(Number(lot?.quantity ?? 0) - held.quantity, 3));
      if (roundTo(-l.quantity - free, 3) > 0) {
        throw new DomainError(`Line ${l.lineNo}: ${held.quantity} ${l.uom} of ${l.itemName} in ${l.storageLocation}, batch ${l.batch} are held by ${held.numbers.join(', ')} (returned to the supplier, kept, retested or scrapped there): only ${free} ${l.uom} can be adjusted`, 409);
      }
    }
  }

  /**
   * Posted once approved, on its posting date: more → count difference (more) at the lot's moving average (stock
   * found in an empty lot at the rate given), less → count difference (less); never below zero, a decrease only from
   * free stock. Each line keeps what the ledger posted (value, the lot's stock before and after)
   */
  async post(ctx: Ctx, id: string, actor?: Principal) {
    const adj = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: adj.companyId, plantId: adj.plantId }, `post ${adj.number}`);
    if (adj.status !== 'approved') throw new DomainError(`${adj.number} is ${label(adj.status)}: only an approved adjustment is posted`, 409);
    if (adj.countId) await this.assertNotCorrectedByOtherCount(ctx, adj);
    await this.assertNotHeldByReturns(ctx, adj);
    const posted = await this.ledger.post(ctx, {
      postingDate: adj.postingDate, reference: { docId: id }, idempotencyKey: `ADJ:${id}:post`,
      reason: `${adj.number}: ${(await reasonsOf(ctx, 'stock_adjustment')).find((r) => r.code === adj.reasonCode)?.label ?? adj.reasonCode}${adj.reasonText ? `: ${adj.reasonText}` : ''}`,
      lines: adj.lines.map((l) => ({
        movementType: l.quantity > 0 ? 'adjustment_in' : 'adjustment_out', itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType,
        // As entered (5 Ream), the rate given per that unit
        quantity: Math.abs(l.entryQuantity), uom: l.entryUom, ...(l.quantity > 0 && l.givenRate !== null ? { rate: (l.givenRate * Math.abs(l.quantity)) / Math.abs(l.entryQuantity) } : {}),
      })),
      // Stock really gone (owner 2026-11-26: water damage in the store) leaves even when a job held it: the job shows short
    }, { fromDocument: true, physicalLoss: ['write_off', 'decrease', 'audit', 'correction'].includes(adj.adjustmentType) });
    for (const [i, m] of posted.movements.entries()) {
      const l = adj.lines[i];
      const [lot] = await ctx.tx.select({ quantity: stockBalances.quantity }).from(stockBalances).where(and(
        eq(stockBalances.storageLocationId, l.storageLocationId), eq(stockBalances.itemId, l.itemId), eq(stockBalances.batch, l.batch), eq(stockBalances.stockType, l.stockType), eq(stockBalances.specialStock, ''),
      )).limit(1);
      const after = Number(lot.quantity);
      await ctx.tx.update(stockAdjustmentLines).set({ postedValue: String(m.value), lotAfter: String(after), lotBefore: String(roundTo(after - m.quantity, 3)) }).where(eq(stockAdjustmentLines.id, l.id));
    }
    const value = roundTo(posted.movements.reduce((t, m) => t + Math.abs(m.value), 0), 2);
    await ctx.tx.update(stockAdjustments).set({ postedValue: String(value), postedBy: ctx.userId, postedAt: new Date(), postingDocId: posted.id, updatedAt: new Date() }).where(eq(stockAdjustments.id, id));
    await this.docs.transition(ctx, { id, action: 'post' });
    return { adjustment: await this.get(ctx, id), materialDocument: posted };
  }

  /**
   * Cancelled with a reason: a draft, rejected or approved one as it is; a posted one by reversing its posting (needs
   * stockAdjustment_post too), refused when what it added was issued or used since, or is now reserved for MRs
   */
  async cancel(ctx: Ctx, id: string, reason: string, actor?: Principal) {
    const adj = await this.locked(ctx, id);
    const org = { companyId: adj.companyId, plantId: adj.plantId };
    if (actor) assertCan(actor, UPDATE, org, `cancel ${adj.number}`);
    if (adj.status === 'pending_approval') throw new DomainError(`${adj.number} is waiting for approval: the approver rejects it first`, 409);
    const text = reason?.trim() || '';
    if (text.length < MIN_REASON) throw new DomainError(`Give the reason for cancelling ${adj.number} (at least ${MIN_REASON} characters)`, 422);
    let reversalDocId: string | null = null;
    if (adj.status === 'posted') {
      if (actor) assertCan(actor, POST, org, `cancel ${adj.number}: it is posted, and cancelling reverses its stock movements`);
      try {
        reversalDocId = (await this.ledger.reverse(ctx, adj.postingDocId as string, `${adj.number} cancelled: ${text}`, { fromDocument: true })).id;
      } catch (e) {
        if (e instanceof DomainError) throw new DomainError(`${adj.number} can't be cancelled: ${e.message}${/^Not enough stock/.test(e.message) ? '. The stock it added was already issued or used' : ''}`, e.httpStatus);
        throw e;
      }
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason: text });
    if (reversalDocId) await ctx.tx.update(stockAdjustments).set({ reversalDocId, updatedAt: new Date() }).where(eq(stockAdjustments.id, id));
    return this.get(ctx, id);
  }

  /**
   * A cancelled adjustment amended (the current app's Amend): a new draft with the same lots, quantities as entered and
   * rates given, priced again when submitted; linked from the cancelled one in the document flow (a count's adjustment
   * amended is a manual one: the count made its own once)
   */
  async amend(ctx: Ctx, id: string, actor?: Principal) {
    const adj = await this.get(ctx, id);
    if (actor) assertCan(actor, CREATE, { companyId: adj.companyId, plantId: adj.plantId }, `amend ${adj.number}`);
    if (adj.status !== 'cancelled') throw new DomainError(`Only a cancelled adjustment is amended: ${adj.number} is ${label(adj.status)}`, 409);
    const made = await this.create(ctx, {
      plantId: adj.plantId, adjustmentType: adj.adjustmentType, reasonCode: adj.reasonCode, reasonText: adj.reasonText,
      remarks: (adj.remarks ?? '').split('\n').filter((l) => !/^Cancelled: /.test(l)).join('\n') || null,
      lines: adj.lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.entryQuantity, uom: l.entryUom, rate: l.givenRate, remarks: l.remarks })),
    }, actor);
    await this.docs.link(ctx, { fromId: id, toId: made.id, relation: 'amended_as' });
    return made;
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select().from(stockAdjustments).where(eq(stockAdjustments.id, id)).limit(1);
    if (!h) throw new DomainError('Stock adjustment not found', 404);
    const countDoc = h.countId ? await this.docs.get(ctx, h.countId) : null;
    const rows = await ctx.tx.select({ l: stockAdjustmentLines, itemName: items.name, uom: items.stockUom, storageLocation: storageLocations.name }).from(stockAdjustmentLines)
      .innerJoin(items, eq(items.id, stockAdjustmentLines.itemId)).innerJoin(storageLocations, eq(storageLocations.id, stockAdjustmentLines.storageLocationId))
      .where(eq(stockAdjustmentLines.adjustmentId, id)).orderBy(asc(stockAdjustmentLines.lineNo));
    const n = (v: string | null) => (v === null ? null : Number(v));
    return {
      id: h.id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, adjustmentType: h.adjustmentType, reasonCode: h.reasonCode,
      reasonText: h.reasonText, remarks: h.remarks, postingDate: h.postingDate, countId: h.countId, countNumber: countDoc?.label ?? null,
      submittedValue: n(h.submittedValue), postedValue: n(h.postedValue), createdBy: h.createdBy, submittedBy: h.submittedBy, submittedAt: h.submittedAt,
      postedBy: h.postedBy, postedAt: h.postedAt, postingDocId: h.postingDocId, reversalDocId: h.reversalDocId,
      lines: rows.map(({ l, itemName, uom, storageLocation }) => ({
        id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName, uom, storageLocationId: l.storageLocationId, storageLocation, batch: l.batch, stockType: l.stockType,
        quantity: Number(l.quantity), entryQuantity: Number(l.entryQuantity), entryUom: l.entryUom, givenRate: n(l.givenRate), remarks: l.remarks, countLineId: l.countLineId,
        // When submitted (the draft's estimate before): the lot's stock, the rate, the value, the batch's expiry date
        systemQty: Number(l.systemQty), rate: Number(l.rate), value: Number(l.value), expiryDate: l.expiryDate,
        // As the ledger posted it
        posted: l.postedValue === null ? null : { value: Number(l.postedValue), lotBefore: n(l.lotBefore), lotAfter: n(l.lotAfter) },
      })),
    };
  }
}

export { APPROVE as STOCK_ADJUSTMENT_APPROVE };
