import { randomUUID } from 'node:crypto';
import { activeReasonsOf, platformReason, reasonCodeSql, reasonIdOf, reasonLabelSql } from '../masters/reason-views';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { assertNotGroup } from '../../core/org/location-tree';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { Ctx } from '../../db/db.service';
import { approvalRequests, companies, items, plants, stockAdjustmentLines, stockAdjustments, stockBalances, storageLocations } from '../../db/schema';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { BatchService } from './batch.service';
import { adjustmentReasonOf, adjustmentTypeOf, checkSigns, lineValue, otherCorrections, purposeOfType, RECONCILIATION_PURPOSES, typeOfPurpose } from './domain/adjustment-rules';
import { stockTypeOf } from './domain/movement-types';
import { roundTo } from '../../common/numbers';
import { endOfLocalDay, localToday } from '../../common/local-dates';
import { PostingLine, StockLedgerService } from './stock-ledger.service';
import { ReturnHoldHooks } from './return-hold-hooks';
import { StoragePolicyService } from './storage-policy.service';

export const ADJ = 'ADJ';
const CREATE = 'stockAdjustment_create';
const UPDATE = 'stockAdjustment_update';
const APPROVE = 'stockAdjustment_approve';
const POST = 'stockAdjustment_post';
const label = (s: string) => s.replace(/_/g, ' ');

/**
 * A line (ERPNext: Stock Reconciliation Item): what the lot holds after, `qty` (ERPNext's qty, in `uom`), or a signed
 * difference, `quantity` (+ found / more, − less; a stock count's, the old form's), and its rate after, `valuationRate`
 * per stock unit (ERPNext's valuation_rate; the same qty with a new rate changes the value only). `rate` per `uom`: what
 * stock found in an empty lot is worth when no valuation rate is given
 */
export interface AdjustmentLineInput {
  itemId: string; storageLocationId: string; batch?: string | null; stockType?: string; quantity?: number | null; qty?: number | null; uom?: string; rate?: number | null;
  valuationRate?: number | null; remarks?: string | null;
}
export interface AdjustmentInput {
  plantId?: string;
  /** ERPNext's purpose: opening_stock / stock_reconciliation (or the old kinds: opening, correction) */
  purpose?: string;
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
 * Stock Reconciliation (ERPNext: Stock Reconciliation, purposes Opening Stock and Stock Reconciliation; it was the stock
 * adjustment, 0232: the same document, rights and approval rules). A line sets what a lot holds (qty) and, when given,
 * its rate (valuation_rate): the difference posts as a reconciliation movement (Opening Stock: as opening stock at its
 * rate) and a new rate as a value-only movement, so the same qty with a new rate corrects the value alone. A stock
 * count's line and one given as a difference keep that difference. As before, on the platform's approval workflow and ledger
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
    private readonly storage: StoragePolicyService,
  ) {}

  private async plant(ctx: Ctx, plantId: string | undefined): Promise<Plant> {
    if (!plantId) throw new DomainError('Which plant\'s stock is adjusted? (plantId)', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, status: plants.status, timeZone: companies.timeZone })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p || p.status !== 1) throw new DomainError('Plant not found', 404);
    return p;
  }

  /** The posting date: today when none; never in the future, nor in frozen stock (Stock Settings) without its right */
  private async postingDateOf(ctx: Ctx, plant: Plant, value: string | null | undefined, actor?: Principal): Promise<string> {
    return this.ledger.checkPostingDate(ctx, { companyId: plant.companyId, plantIds: [plant.id] }, value, actor);
  }

  /**
   * A line valued at its lot now: a lot with stock at its moving average, stock found in an empty lot at the rate
   * given (refused without one); with the lot's stock and its batch's expiry date then
   */
  private async price(ctx: Ctx, companyId: string, l: { at: string; itemId: string; itemName: string; storageLocationId: string; where: string; batch: string; stockType: string; quantity: number; givenRate: number | null; valuationRate?: number | null }) {
    const lot = await this.lotNow(ctx, l);
    const systemQty = lot.quantity;
    if (l.quantity > 0 && systemQty <= 0 && l.givenRate === null) throw new DomainError(`${l.at}: ${l.where} has no ${l.itemName} to take a rate from: give the valuation rate of the stock found`, 422);
    const rate = systemQty > 0 ? roundTo(lot.value / systemQty, 6) : (l.givenRate ?? 0);
    const record = l.batch ? await this.batches.record(ctx, companyId, l.itemId, l.batch) : null;
    // ERPNext's amount_difference: the lot's value after (its qty × the valuation rate, else its own rate) less now
    const after = roundTo(systemQty + l.quantity, 3);
    const rateAfter = l.valuationRate ?? (systemQty > 0 ? rate : (l.givenRate ?? 0));
    const amountDifference = roundTo(after * rateAfter - (systemQty > 0 ? lot.value : 0), 2);
    return { systemQty, rate, value: l.valuationRate === null || l.valuationRate === undefined ? lineValue(l.quantity, rate) : Math.abs(amountDifference), amountDifference, expiryDate: record?.state.expiryDate ?? null };
  }

  /** The lines as stored: checked (the purpose's signs first), in stock units, valued at the lots now */
  private async lineValues(ctx: Ctx, plant: Plant, type: string, input: AdjustmentLineInput[] | undefined) {
    if (!Array.isArray(input) || !input.length) throw new DomainError('A Stock Reconciliation needs at least one line', 422);
    if (input.length > 500) throw new DomainError('A Stock Reconciliation has at most 500 lines', 422);
    const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
    const seen = new Map<string, number>();
    const out = [];
    const signs = [];
    for (const [i, l] of input.entries()) {
      const at = `Line ${i + 1}`;
      const target = num(l?.qty);
      const diffIn = num(l?.quantity);
      const valuationRate = num(l?.valuationRate);
      if (target !== null && !(Number.isFinite(target) && target >= 0)) throw new DomainError(`${at}: the qty (what the lot holds after) is 0 or more`, 422);
      if (valuationRate !== null && !(Number.isFinite(valuationRate) && valuationRate >= 0)) throw new DomainError(`${at}: the valuation rate is 0 or more`, 422);
      if (target === null && !(diffIn !== null && Number.isFinite(diffIn) && (diffIn !== 0 || valuationRate !== null))) {
        throw new DomainError(`${at}: give the qty the lot holds (or the quantity found more, above 0, or less, below 0)`, 422);
      }
      const item = await this.items.get(ctx, l.itemId);
      const units = await unitsOf(ctx);
      const uom = units.of(l.uom || item.stockUom);
      const [loc] = await ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, l.storageLocationId ?? '')).limit(1);
      if (!loc) throw new DomainError(`${at}: storage location not found`, 404);
      if (loc.plantId !== plant.id) throw new DomainError(`${at}: ${loc.name} is not at the reconciliation's plant`, 422);
      if (loc.status !== 1) throw new DomainError(`${at}: storage location ${loc.name} is not active`, 422);
      assertNotGroup(loc, at);
      const stockType = stockTypeOf(l.stockType);
      const batch = (l.batch || '').trim();
      if (batch.length > 60) throw new DomainError(`${at}: the batch is at most 60 characters`, 422);
      const key = `${loc.id}|${item.id}|${batch}|${stockType}`;
      if (seen.has(key)) throw new DomainError(`${at} repeats line ${seen.get(key)} (the same stock): change the quantity there instead`, 422);
      seen.set(key, i + 1);
      const now = await this.lotNow(ctx, { storageLocationId: loc.id, itemId: item.id, batch, stockType });
      // In the stock unit: the target, or the difference given
      const qty = target === null ? null : units.round(await this.items.toStockUnits(ctx, item.id, target, uom), item.stockUom);
      const quantity = qty === null ? units.round(await this.items.toStockUnits(ctx, item.id, diffIn as number, uom), item.stockUom) : roundTo(qty - now.quantity, 3);
      if (qty === null && quantity === 0 && valuationRate === null) throw new DomainError(`${at}: ${Math.abs(diffIn as number)} ${uom} is less than one ${item.stockUom}`, 422);
      if (quantity === 0 && valuationRate === null) throw new DomainError(`${at}: ${item.name} in ${loc.name} already holds ${now.quantity} ${item.stockUom}: give another qty or a new valuation rate`, 422);
      if (valuationRate !== null && roundTo(now.quantity + quantity, 3) <= 0) throw new DomainError(`${at}: a valuation rate needs stock left in the lot (the qty is 0)`, 422);
      // Stock found goes only where the item may be kept (its Storage Policy's allowed places, when it lists any)
      if (quantity > 0) await this.storage.assertMayKeep(ctx, { plantId: plant.id, item, location: loc }, at);
      const rate = l.rate === undefined || l.rate === null ? null : Number(l.rate);
      if (rate !== null && !(Number.isFinite(rate) && rate >= 0)) throw new DomainError(`${at}: the rate must be 0 or more`, 422);
      const entryQuantity = qty === null ? (diffIn as number) : target as number;
      const givenRate = rate === null || quantity === 0 ? null : roundTo((rate * Math.abs(entryQuantity)) / Math.abs(qty ?? quantity), 6);
      const where = `${loc.name}${batch ? `, batch ${batch}` : ''}${stockType !== 'unrestricted' ? ` (${stockType})` : ''}`;
      const priced = await this.price(ctx, plant.companyId, { at, itemId: item.id, itemName: item.name, storageLocationId: loc.id, where, batch, stockType, quantity, givenRate: givenRate ?? valuationRate, valuationRate });
      signs.push({ itemName: item.name, quantity });
      out.push({
        lineNo: i + 1, itemId: item.id, itemName: item.name, storageLocationId: loc.id, batch, stockType, quantity, entryQuantity, entryUom: uom, qty, valuationRate,
        givenRate, remarks: l.remarks?.trim() || null, countLineId: null as string | null, ...priced,
      });
    }
    checkSigns(type, signs.filter((x) => x.quantity !== 0));
    return out;
  }

  /** A free lot's stock and value now */
  private async lotNow(ctx: Ctx, l: { storageLocationId: string; itemId: string; batch: string; stockType: string }) {
    const [lot] = await ctx.tx.select({ quantity: stockBalances.quantity, value: stockBalances.value }).from(stockBalances).where(and(
      eq(stockBalances.storageLocationId, l.storageLocationId), eq(stockBalances.itemId, l.itemId), eq(stockBalances.batch, l.batch), eq(stockBalances.stockType, l.stockType), eq(stockBalances.specialStock, ''),
    )).limit(1);
    return { quantity: lot ? Number(lot.quantity) : 0, value: lot ? Number(lot.value) : 0 };
  }

  private async insertLines(ctx: Ctx, adjustmentId: string, lines: Awaited<ReturnType<StockAdjustmentService['lineValues']>>) {
    await ctx.tx.insert(stockAdjustmentLines).values(lines.map((l) => ({
      tenantId: ctx.tenantId, adjustmentId, lineNo: l.lineNo, itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType,
      quantity: String(l.quantity), entryQuantity: String(l.entryQuantity), entryUom: l.entryUom, givenRate: l.givenRate === null ? null : String(l.givenRate),
      qty: l.qty === null || l.qty === undefined ? null : String(l.qty), valuationRate: l.valuationRate === null || l.valuationRate === undefined ? null : String(l.valuationRate),
      amountDifference: String(l.amountDifference),
      remarks: l.remarks, countLineId: l.countLineId, systemQty: String(l.systemQty), rate: String(l.rate), value: String(l.value), expiryDate: l.expiryDate,
    })));
  }

  async create(ctx: Ctx, input: AdjustmentInput, actor?: Principal) {
    const plant = await this.plant(ctx, input.plantId);
    if (actor) assertCan(actor, CREATE, { companyId: plant.companyId, plantId: plant.id }, 'adjust stock');
    const type = adjustmentTypeOf(this.typeOfInput(input));
    const reasonCode = adjustmentReasonOf(input.reasonCode, (await activeReasonsOf(ctx, 'stock_adjustment')).map((r) => r.code));
    const postingDate = await this.postingDateOf(ctx, plant, input.postingDate, actor);
    const lines = await this.lineValues(ctx, plant, type, input.lines);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: ADJ, companyId: plant.companyId, plantId: plant.id });
    await ctx.tx.insert(stockAdjustments).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, purpose: purposeOfType(type), reasonId: await reasonIdOf(ctx, 'stock_adjustment', reasonCode), reasonText: input.reasonText?.trim() || null,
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
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, purpose: 'stock_reconciliation', reasonId: (await platformReason(ctx, 'stock_adjustment', 'audit')).id, reasonText: `Generated from stock count ${count.number}`,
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
    const askedType = this.typeOfInput(input);
    if (adj.countId && (input.lines || (askedType && askedType !== adj.adjustmentType) || (input.reasonCode && input.reasonCode !== adj.reasonCode))) {
      throw new DomainError(`${adj.number} holds the differences of stock count ${adj.countNumber}: only its posting date and remarks can change`, 422);
    }
    const plant = await this.plant(ctx, adj.plantId);
    const head = {
      adjustmentType: adj.countId ? adj.adjustmentType : adjustmentTypeOf(askedType ?? adj.adjustmentType),
      reasonCode: adj.countId ? adj.reasonCode : input.reasonCode === undefined || input.reasonCode === adj.reasonCode ? adj.reasonCode
        : adjustmentReasonOf(input.reasonCode, (await activeReasonsOf(ctx, 'stock_adjustment')).map((r) => r.code)),
      reasonText: input.reasonText === undefined ? adj.reasonText : input.reasonText?.trim() || null,
      remarks: input.remarks === undefined ? adj.remarks : input.remarks?.trim() || null,
      postingDate: await this.postingDateOf(ctx, plant, input.postingDate === undefined ? adj.postingDate : input.postingDate, actor),
    };
    const changes: { field: string; from: unknown; to: unknown }[] = (Object.keys(head) as (keyof typeof head)[])
      .filter((f) => adj[f] !== head[f]).map((f) => ({ field: f, from: adj[f], to: head[f] }));
    const lines = input.lines ? await this.lineValues(ctx, plant, head.adjustmentType, input.lines) : null;
    if (!lines) checkSigns(head.adjustmentType, adj.lines.filter((l) => l.quantity !== 0).map((l) => ({ itemName: l.itemName, quantity: l.quantity })));
    const { reasonCode, adjustmentType, ...own } = head;
    await ctx.tx.update(stockAdjustments).set({ ...own, purpose: purposeOfType(adjustmentType), ...(reasonCode !== adj.reasonCode ? { reasonId: await reasonIdOf(ctx, 'stock_adjustment', reasonCode) } : {}), updatedAt: new Date() }).where(eq(stockAdjustments.id, id));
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
    await this.postingDateOf(ctx, plant, adj.postingDate, actor);
    let value = 0;
    for (const l of adj.lines) {
      const where = `${l.storageLocation}${l.batch ? `, batch ${l.batch}` : ''}${l.stockType !== 'unrestricted' ? ` (${l.stockType})` : ''}`;
      // A line with its qty: the difference from the lot now (a count's and a difference keep theirs)
      const quantity = l.qty === null ? l.quantity : roundTo(l.qty - (await this.lotNow(ctx, l)).quantity, 3);
      if (quantity === 0 && l.valuationRate === null) throw new DomainError(`Line ${l.lineNo}: ${l.itemName} in ${l.storageLocation} already holds ${l.qty} ${l.uom}: nothing to reconcile (change the qty or take the line out)`, 422);
      const priced = await this.price(ctx, adj.companyId, { ...l, quantity, at: `Line ${l.lineNo}`, where, givenRate: l.givenRate ?? l.valuationRate });
      await ctx.tx.update(stockAdjustmentLines).set({ quantity: String(quantity), systemQty: String(priced.systemQty), rate: String(priced.rate), value: String(priced.value), amountDifference: String(priced.amountDifference), expiryDate: priced.expiryDate }).where(eq(stockAdjustmentLines.id, l.id));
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
    if (adj.status !== 'approved') throw new DomainError(`${adj.number} is ${label(adj.status)}: only an approved Stock Reconciliation is posted`, 409);
    if (adj.countId) await this.assertNotCorrectedByOtherCount(ctx, adj);
    await this.assertNotHeldByReturns(ctx, adj);
    const posted = await this.ledger.post(ctx, {
      postingDate: adj.postingDate, reference: { docId: id }, idempotencyKey: `ADJ:${id}:post`,
      reason: `${adj.number}: ${adj.reasonLabel}${adj.reasonText ? `: ${adj.reasonText}` : ''}`,
      lines: await this.postingLines(ctx, adj),
      // Stock really gone (owner 2026-11-26: water damage in the store) leaves even when a job held it: the job shows short
    }, { fromDocument: true, physicalLoss: true });
    for (const l of adj.lines) {
      const mine = posted.movements.filter((m) => m.sourceLineId === l.id);
      if (!mine.length) continue;
      const last = mine[mine.length - 1];
      // The lot as it stood at the posting's moment (a back-dated one: before the later movements), the ledger's order
      const [lot] = (await ctx.tx.execute<{ q: string }>(sql`
        select coalesce(sum(s.quantity), 0) as q from stock_movements s, stock_movements me
        where me.id = ${last.id} and s.storage_location_id = me.storage_location_id and s.item_id = me.item_id and s.batch = me.batch and s.stock_type = me.stock_type
          and s.special_stock = me.special_stock and s.special_ref = me.special_ref
          and (s.moment, s.created_at, s.material_doc_id, s.line_no) <= (me.moment, me.created_at, me.material_doc_id, me.line_no)`)).rows;
      const after = Number(lot.q);
      const moved = roundTo(mine.reduce((t, m) => t + m.quantity, 0), 3);
      const value = roundTo(mine.reduce((t, m) => t + m.value, 0), 4);
      await ctx.tx.update(stockAdjustmentLines).set({ quantity: String(moved || l.quantity), postedValue: String(value), lotAfter: String(after), lotBefore: String(roundTo(after - moved, 3)) }).where(eq(stockAdjustmentLines.id, l.id));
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
    if (adj.status !== 'cancelled') throw new DomainError(`Only a cancelled Stock Reconciliation is amended: ${adj.number} is ${label(adj.status)}`, 409);
    const made = await this.create(ctx, {
      plantId: adj.plantId, purpose: adj.purpose, reasonCode: adj.reasonCode, reasonText: adj.reasonText,
      remarks: (adj.remarks ?? '').split('\n').filter((l) => !/^Cancelled: /.test(l)).join('\n') || null,
      lines: adj.lines.map((l) => ({
        itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, valuationRate: l.valuationRate, remarks: l.remarks,
        ...(l.qty === null ? { quantity: l.entryQuantity, uom: l.entryUom, rate: l.givenRate } : { qty: l.qty, uom: l.uom, rate: l.givenRate }),
      })),
    }, actor);
    await this.docs.link(ctx, { fromId: id, toId: made.id, relation: 'amended_as' });
    return made;
  }

  /** The kind asked: ERPNext's purpose, or the current screens' type */
  private typeOfInput(input: AdjustmentInput): string | undefined {
    if (input.purpose) {
      if (!RECONCILIATION_PURPOSES[input.purpose]) throw new DomainError(`The purpose is ${Object.values(RECONCILIATION_PURPOSES).join(' or ')}`, 422);
      return input.purpose === 'opening_stock' ? 'opening' : 'correction';
    }
    return input.adjustmentType;
  }

  /**
   * The ledger lines of a reconciliation, at its posting moment (ERPNext: the Stock Reconciliation's SLEs): per line, the
   * difference from what the lot holds then (a count's line and a difference: the difference kept) as a reconciliation
   * movement in or out (Opening Stock: opening stock at its valuation rate, never less), then a new valuation rate as a
   * value-only movement when the lot had stock (stock found in an empty lot comes in at that rate already)
   */
  private async postingLines(ctx: Ctx, adj: Awaited<ReturnType<StockAdjustmentService['get']>>): Promise<PostingLine[]> {
    const plant = await this.plant(ctx, adj.plantId);
    const today = localToday(plant.timeZone);
    const moment = adj.postingDate === today ? new Date() : endOfLocalDay(adj.postingDate, plant.timeZone);
    const opening = adj.purpose === 'opening_stock';
    const out: PostingLine[] = [];
    for (const l of adj.lines) {
      const at = `Line ${l.lineNo}`;
      const lot = { itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType };
      const res = await ctx.tx.execute<{ q: string; v: string }>(sql`
        select coalesce(sum(quantity), 0) as q, coalesce(sum(value), 0) as v from stock_movements
        where storage_location_id = ${l.storageLocationId} and item_id = ${l.itemId} and batch = ${l.batch} and stock_type = ${l.stockType} and special_stock = '' and moment <= ${moment}`);
      const curQ = Number(res.rows[0].q);
      const curRate = curQ > 0 ? Number(res.rows[0].v) / curQ : null;
      const diff = l.qty === null ? l.quantity : roundTo(l.qty - curQ, 3);
      const fixed = l.qty === null;
      const base = { ...lot, source: { docType: ADJ, lineId: l.id } };
      // As entered for a fixed difference (5 Ream), in the stock unit for a qty
      const asEntered = (q: number) => (fixed ? { quantity: Math.abs(l.entryQuantity), uom: l.entryUom, per: Math.abs(q) / Math.abs(l.entryQuantity) } : { quantity: Math.abs(q), uom: l.uom, per: 1 });
      if (diff > 0) {
        const e = asEntered(diff);
        const rate = l.valuationRate ?? l.givenRate ?? (opening ? curRate : null);
        if (opening && rate === null) throw new DomainError(`${at}: Opening Stock of ${l.itemName} needs its valuation rate`, 422);
        out.push({ ...base, movementType: opening ? 'opening' : 'adjustment_in', quantity: e.quantity, uom: e.uom, ...(rate === null ? {} : { rate: rate * e.per }) });
      } else if (diff < 0) {
        if (opening) throw new DomainError(`${at}: Opening Stock only adds stock: ${l.itemName} in ${l.storageLocation} holds ${curQ} ${l.uom} on ${adj.postingDate} (use the purpose Stock Reconciliation to lower it)`, 422);
        const e = asEntered(diff);
        out.push({ ...base, movementType: 'adjustment_out', quantity: e.quantity, uom: e.uom });
      }
      if (l.valuationRate !== null && curQ > 0) out.push({ ...base, movementType: 'revaluation', quantity: 0, targetRate: l.valuationRate });
    }
    if (!out.length) throw new DomainError(`${adj.number} changes nothing on ${adj.postingDate}: every lot already holds its qty at its rate`, 422);
    return out;
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [head] = await ctx.tx.select({ h: stockAdjustments, reasonCode: reasonCodeSql(stockAdjustments.reasonId), reasonLabel: reasonLabelSql(stockAdjustments.reasonId) })
      .from(stockAdjustments).where(eq(stockAdjustments.id, id)).limit(1);
    if (!head) throw new DomainError('Stock Reconciliation not found', 404);
    const { h } = head;
    const countDoc = h.countId ? await this.docs.get(ctx, h.countId) : null;
    const rows = await ctx.tx.select({ l: stockAdjustmentLines, itemName: items.name, uom: items.stockUom, storageLocation: storageLocations.name }).from(stockAdjustmentLines)
      .innerJoin(items, eq(items.id, stockAdjustmentLines.itemId)).innerJoin(storageLocations, eq(storageLocations.id, stockAdjustmentLines.storageLocationId))
      .where(eq(stockAdjustmentLines.adjustmentId, id)).orderBy(asc(stockAdjustmentLines.lineNo));
    const n = (v: string | null) => (v === null ? null : Number(v));
    return {
      id: h.id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, purpose: h.purpose, purposeLabel: RECONCILIATION_PURPOSES[h.purpose] ?? h.purpose,
      // The kind the current screens name: opening, a stock count's (audit), or a reconciliation by hand (correction)
      adjustmentType: typeOfPurpose(h.purpose, !!h.countId), reasonCode: head.reasonCode as string, reasonLabel: head.reasonLabel as string,
      reasonText: h.reasonText, remarks: h.remarks, postingDate: h.postingDate, countId: h.countId, countNumber: countDoc?.label ?? null,
      submittedValue: n(h.submittedValue), postedValue: n(h.postedValue), createdBy: h.createdBy, submittedBy: h.submittedBy, submittedAt: h.submittedAt,
      postedBy: h.postedBy, postedAt: h.postedAt, postingDocId: h.postingDocId, reversalDocId: h.reversalDocId,
      lines: rows.map(({ l, itemName, uom, storageLocation }) => ({
        id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName, uom, storageLocationId: l.storageLocationId, storageLocation, batch: l.batch, stockType: l.stockType,
        quantity: Number(l.quantity), entryQuantity: Number(l.entryQuantity), entryUom: l.entryUom, givenRate: n(l.givenRate), remarks: l.remarks, countLineId: l.countLineId,
        // ERPNext's qty and valuation_rate (what the lot holds after, its rate after; null: a fixed difference, its own rate) and amount_difference
        qty: n(l.qty), valuationRate: n(l.valuationRate), amountDifference: n(l.amountDifference),
        // When submitted (the draft's estimate before): the lot's stock, the rate, the value, the batch's expiry date
        systemQty: Number(l.systemQty), rate: Number(l.rate), value: Number(l.value), expiryDate: l.expiryDate,
        // As the ledger posted it
        posted: l.postedValue === null ? null : { value: Number(l.postedValue), lotBefore: n(l.lotBefore), lotAfter: n(l.lotAfter) },
      })),
    };
  }
}

export { APPROVE as STOCK_ADJUSTMENT_APPROVE };
