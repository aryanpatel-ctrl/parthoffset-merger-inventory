import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DataScope, inScope } from '../../core/authz/data-scope';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { assertNotGroup } from '../../core/org/location-tree';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { Ctx } from '../../db/db.service';
import { approvalRequests, companies, documents, items, plants, stockBalances, stockEntries, stockEntryDetails, stockEntryTypes, storageLocations } from '../../db/schema';
import { roundTo } from '../../common/numbers';
import { paged, Paging } from '../../common/paging';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { activeReasonsOf, reasonCodeSql, reasonIdOf, reasonLabelSql } from '../masters/reason-views';
import { BatchService } from './batch.service';
import { checkDate } from './domain/batch-rules';
import { stockTypeOf } from './domain/movement-types';
import { OWN_ENTRY_PURPOSES, PURPOSE_WORDS, StockEntryPurpose, StockEntryTypesService } from './stock-entry-types.service';
import { PostingLine, StockLedgerService } from './stock-ledger.service';
import { StoragePolicyService } from './storage-policy.service';

export const STE = 'STE';
const CREATE = 'stockEntry_create';
const UPDATE = 'stockEntry_update';
const APPROVE = 'stockEntry_approve';
const POST = 'stockEntry_post';
const words = (s: string) => s.replace(/_/g, ' ');

/** A row (ERPNext: Stock Entry Detail): out of a source place, into a target place; qty in `uom` (the item's stock unit when none) */
export interface StockEntryRowInput {
  itemId: string; sourceStorageLocationId?: string | null; targetStorageLocationId?: string | null; batch?: string | null; stockType?: string;
  qty: number; uom?: string | null; basicRate?: number | null; setBasicRateManually?: boolean; isFinishedItem?: boolean; expiryDate?: string | null; remarks?: string | null;
}
export interface StockEntryInput {
  plantId?: string; stockEntryTypeId?: string | null; purpose?: string; postingDate?: string | null;
  fromStorageLocationId?: string | null; toStorageLocationId?: string | null; reasonCode?: string | null; reasonText?: string | null; remarks?: string | null;
  items?: StockEntryRowInput[];
}
export interface StockEntryListQuery { status?: string; purpose?: string; stockEntryTypeId?: string; plantId?: string; q?: string; fromDate?: string; toDate?: string }

type Plant = { id: string; companyId: string; timeZone: string };
/** A row checked and valued (rowValues) */
interface EntryRowValue {
  itemId: string; itemName: string; stockUom: string; sourceStorageLocationId: string | null; sourceName: string | null; targetStorageLocationId: string | null; targetName: string | null;
  batch: string; stockType: string; qty: number; uom: string; transferQty: number; basicRate: number | null; setBasicRateManually: boolean; isFinishedItem: boolean;
  expiryDate: string | null; remarks: string | null; amount: number; valuationRate: number;
}
type Row = Awaited<ReturnType<StockEntryService['rowsOf']>>[number];

/**
 * Stock Entry (ERPNext: Stock Entry) for the purposes made on their own: Material Receipt (stock found or brought in,
 * at its basic rate, else the lot's own rate), Material Issue (stock taken out: damaged, lost, used outside a job) and
 * Repack (ERPNext's Repack: source rows consumed, target rows made; reel → sheets, a sheet cut to size and its
 * leftovers). A Repack's finished items take the value its source rows took out, less the other target rows' (valued
 * at their own rate) and the finished rows rated by hand, shared by their stock quantity (ERPNext: set_basic_rate), so
 * the value carries over whole. Made as a draft, submitted to the approval workflow at its value (approval rules of
 * type STE; the step stockEntry_approve, stockEntry_approve_own for your own), posted once approved (stockEntry_post)
 * on its posting date, every row through the ledger with its source line; cancelled with a reason, a submitted one by
 * reversing its posting (refused when what it made was used since).
 */
@Injectable()
export class StockEntryService {
  constructor(
    private readonly docs: DocumentService,
    private readonly workflow: WorkflowService,
    private readonly items: ItemsService,
    private readonly ledger: StockLedgerService,
    private readonly batches: BatchService,
    private readonly audit: AuditService,
    private readonly storage: StoragePolicyService,
    private readonly types: StockEntryTypesService,
  ) {}

  private async plant(ctx: Ctx, plantId: string | undefined | null): Promise<Plant> {
    if (!plantId) throw new DomainError('Which plant\'s stock? (plantId)', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, status: plants.status, timeZone: companies.timeZone })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p || p.status !== 1) throw new DomainError('Plant not found', 404);
    return p;
  }

  /** A place of the entry's plant, active, the lowest level */
  private async place(ctx: Ctx, plant: Plant, id: string | null | undefined, at: string, what: string) {
    if (!id) return null;
    const [loc] = await ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, id)).limit(1);
    if (!loc) throw new DomainError(`${at}: the ${what} was not found`, 404);
    if (loc.plantId !== plant.id) throw new DomainError(`${at}: ${loc.name} is not at the entry's plant`, 422);
    if (loc.status !== 1) throw new DomainError(`${at}: ${loc.name} is not active`, 422);
    assertNotGroup(loc, at);
    return loc;
  }

  /** A free lot's stock and value now */
  private async lotNow(ctx: Ctx, l: { storageLocationId: string; itemId: string; batch: string; stockType: string }) {
    const [lot] = await ctx.tx.select({ quantity: stockBalances.quantity, value: stockBalances.value }).from(stockBalances).where(and(
      eq(stockBalances.storageLocationId, l.storageLocationId), eq(stockBalances.itemId, l.itemId), eq(stockBalances.batch, l.batch), eq(stockBalances.stockType, l.stockType), eq(stockBalances.specialStock, ''),
    )).limit(1);
    return { quantity: lot ? Number(lot.quantity) : 0, value: lot ? Number(lot.value) : 0 };
  }

  /**
   * The rows, checked for the purpose (a receipt's rows go into a place, an issue's come out of one, a repack has both:
   * at least one consumed and one finished item), in the stock unit, valued as the ledger will value them now (ERPNext's
   * basic_amount): out at the lot's rate, in at the basic rate given or the lot's, a repack's finished items by
   * set_basic_rate. The order is the posting's: consumed rows, other items made, finished items
   */
  private async rowValues(ctx: Ctx, plant: Plant, purpose: StockEntryPurpose, head: { from: string | null; to: string | null }, input: StockEntryRowInput[] | undefined) {
    if (!Array.isArray(input) || !input.length) throw new DomainError('A Stock Entry needs at least one item row', 422);
    if (input.length > 500) throw new DomainError('A Stock Entry has at most 500 item rows', 422);
    const units = await unitsOf(ctx);
    const out: EntryRowValue[] = [];
    for (const [i, r] of input.entries()) {
      const at = `Row ${i + 1}`;
      if (!(typeof r?.qty === 'number' && Number.isFinite(r.qty) && r.qty > 0)) throw new DomainError(`${at}: the qty must be more than 0`, 422);
      const item = await this.items.get(ctx, r.itemId);
      let sourceId = r.sourceStorageLocationId ?? null;
      let targetId = r.targetStorageLocationId ?? null;
      if (purpose === 'material_receipt') { sourceId = null; targetId = targetId ?? head.to; }
      if (purpose === 'material_issue') { targetId = null; sourceId = sourceId ?? head.from; }
      if (purpose === 'repack') {
        if (sourceId && targetId) throw new DomainError(`${at}: a Repack row is either consumed (a source place) or made (a target place), not both`, 422);
        if (!sourceId && !targetId) {
          // ERPNext's default warehouses: a row said to be made (finished or not, or rated) goes to the default target, any
          // other row comes from the default source
          if (r.isFinishedItem !== undefined || r.setBasicRateManually || (r.basicRate !== undefined && r.basicRate !== null)) targetId = head.to; else sourceId = head.from;
        }
      }
      if (purpose === 'material_receipt' && !targetId) throw new DomainError(`${at}: a Material Receipt row needs its target place`, 422);
      if (purpose === 'material_issue' && !sourceId) throw new DomainError(`${at}: a Material Issue row needs its source place`, 422);
      if (!sourceId && !targetId) throw new DomainError(`${at}: give the source place (consumed) or the target place (made)`, 422);
      const source = await this.place(ctx, plant, sourceId, at, 'source place');
      const target = await this.place(ctx, plant, targetId, at, 'target place');
      if (target && item.status !== 1) throw new DomainError(`${at}: ${item.name} is inactive and can't be received`, 422);
      if (target) await this.storage.assertMayKeep(ctx, { plantId: plant.id, item, location: target }, at);
      const uom = units.of(r.uom || item.stockUom);
      const transferQty = units.round(await this.items.toStockUnits(ctx, item.id, r.qty, uom), item.stockUom);
      if (transferQty <= 0) throw new DomainError(`${at}: ${r.qty} ${uom} is less than one ${item.stockUom}`, 422);
      const basicRate = r.basicRate === undefined || r.basicRate === null ? null : Number(r.basicRate);
      if (basicRate !== null && !(Number.isFinite(basicRate) && basicRate >= 0)) throw new DomainError(`${at}: the basic rate is 0 or more`, 422);
      const isFinishedItem = purpose === 'repack' && !!target && r.isFinishedItem !== false;
      const setBasicRateManually = isFinishedItem && !!r.setBasicRateManually;
      if (setBasicRateManually && basicRate === null) throw new DomainError(`${at}: a finished item rated by hand needs its basic rate`, 422);
      if (source && basicRate !== null) throw new DomainError(`${at}: a row taken out goes at its lot's own rate: leave the basic rate empty`, 422);
      const batch = (r.batch || '').trim();
      if (batch.length > 60) throw new DomainError(`${at}: the batch is at most 60 characters`, 422);
      const expiryDate = r.expiryDate ? checkDate(r.expiryDate, `${at}: the expiry date`) : null;
      if (expiryDate && (!target || !batch)) throw new DomainError(`${at}: an expiry date comes with a batch made or received`, 422);
      out.push({
        itemId: item.id, itemName: item.name, stockUom: item.stockUom, sourceStorageLocationId: source?.id ?? null, sourceName: source?.name ?? null,
        targetStorageLocationId: target?.id ?? null, targetName: target?.name ?? null, batch, stockType: stockTypeOf(r.stockType), qty: r.qty, uom, transferQty,
        basicRate, setBasicRateManually, isFinishedItem, expiryDate, remarks: r.remarks?.trim() || null, amount: 0, valuationRate: 0,
      });
    }
    if (purpose === 'repack') {
      if (!out.some((r) => r.sourceStorageLocationId)) throw new DomainError('A Repack consumes at least one item (a row with a source place)', 422);
      if (!out.some((r) => r.isFinishedItem)) throw new DomainError('A Repack makes at least one finished item (a row with a target place)', 422);
    }
    // The posting's order: consumed, other items made, finished items rated by hand, then the finished items that share
    const rank = (r: EntryRowValue) => (r.sourceStorageLocationId ? 0 : !r.isFinishedItem ? 1 : r.setBasicRateManually ? 2 : 3);
    const ordered = [...out].sort((a, b) => rank(a) - rank(b));
    await this.estimate(ctx, purpose, ordered);
    return ordered;
  }

  /** Each row's amount as the ledger will value it now (ERPNext: basic_amount), and its rate per stock unit */
  private async estimate(ctx: Ctx, purpose: StockEntryPurpose, rows: EntryRowValue[]) {
    let consumed = 0;
    let others = 0;
    const sharing = rows.filter((r) => r.isFinishedItem && !r.setBasicRateManually);
    const sharingQty = sharing.reduce((t, r) => t + r.transferQty, 0);
    for (const [i, r] of rows.entries()) {
      const at = `Row ${i + 1} (${r.itemName})`;
      const lot = await this.lotNow(ctx, { storageLocationId: (r.sourceStorageLocationId ?? r.targetStorageLocationId) as string, itemId: r.itemId, batch: r.batch, stockType: r.stockType });
      const lotRate = lot.quantity > 0 ? lot.value / lot.quantity : null;
      if (r.sourceStorageLocationId) {
        r.amount = roundTo((lotRate ?? 0) * r.transferQty, 4);
        consumed += r.amount;
      } else if (purpose === 'repack' && r.isFinishedItem && !r.setBasicRateManually) {
        continue;
      } else {
        const given = r.basicRate === null ? null : (r.basicRate * r.qty) / r.transferQty;
        const rate = given ?? lotRate;
        if (rate === null) throw new DomainError(`${at}: ${r.targetName} has no ${r.itemName} to take a rate from: give its basic rate`, 422);
        r.amount = roundTo(rate * r.transferQty, 4);
        others += r.amount;
      }
      r.valuationRate = roundTo(r.amount / r.transferQty, 6);
    }
    if (purpose === 'repack') {
      const pool = roundTo(consumed - others, 4);
      if (pool < 0) throw new DomainError(`The other items made and the rows rated by hand are worth more (${roundTo(others, 2)}) than what the repack consumes (${roundTo(consumed, 2)}): lower their rates`, 422);
      let given = 0;
      sharing.forEach((r, k) => {
        r.amount = k === sharing.length - 1 ? roundTo(pool - given, 4) : roundTo((pool * r.transferQty) / sharingQty, 4);
        given = roundTo(given + r.amount, 4);
        r.valuationRate = roundTo(r.amount / r.transferQty, 6);
      });
    }
  }

  /** ERPNext's totals: what goes out, what comes in, and the difference (a repack's is 0 but for other items' own rates) */
  private totalsOf(rows: { sourceStorageLocationId: string | null; amount: number }[]) {
    const outgoing = roundTo(rows.filter((r) => r.sourceStorageLocationId).reduce((t, r) => t + r.amount, 0), 2);
    const incoming = roundTo(rows.filter((r) => !r.sourceStorageLocationId).reduce((t, r) => t + r.amount, 0), 2);
    return { totalOutgoingValue: String(outgoing), totalIncomingValue: String(incoming), valueDifference: String(roundTo(incoming - outgoing, 2)), approvalValue: Math.max(outgoing, incoming) };
  }

  private async insertRows(ctx: Ctx, entryId: string, rows: Awaited<ReturnType<StockEntryService['rowValues']>>) {
    await ctx.tx.insert(stockEntryDetails).values(rows.map((r, i) => ({
      tenantId: ctx.tenantId, entryId, lineNo: i + 1, itemId: r.itemId, sourceStorageLocationId: r.sourceStorageLocationId, targetStorageLocationId: r.targetStorageLocationId,
      batch: r.batch, stockType: r.stockType, qty: String(r.qty), uom: r.uom, transferQty: String(r.transferQty), basicRate: r.basicRate === null ? null : String(r.basicRate),
      setBasicRateManually: r.setBasicRateManually, isFinishedItem: r.isFinishedItem, expiryDate: r.expiryDate, remarks: r.remarks, amount: String(r.amount), valuationRate: String(r.valuationRate),
    })));
  }

  /** The head as stored: its type (and purpose), date, default places and reason, checked */
  private async headOf(ctx: Ctx, plant: Plant, input: StockEntryInput, before?: { stockEntryTypeId: string; purpose: string; postingDate: string; fromStorageLocationId: string | null; toStorageLocationId: string | null; reasonCode: string | null; reasonText: string | null; remarks: string | null }, actor?: Principal) {
    const purposeAsked = input.purpose ? (input.purpose as StockEntryPurpose) : undefined;
    if (purposeAsked && !OWN_ENTRY_PURPOSES.includes(purposeAsked)) throw new DomainError(`A Stock Entry is made here for ${OWN_ENTRY_PURPOSES.map((p) => PURPOSE_WORDS[p]).join(', ')}`, 422);
    const type = await this.types.resolve(ctx, input.stockEntryTypeId === undefined ? before?.stockEntryTypeId : input.stockEntryTypeId,
      purposeAsked ? [purposeAsked] : OWN_ENTRY_PURPOSES, before?.stockEntryTypeId);
    if (before && type.purpose !== before.purpose) throw new DomainError(`A ${PURPOSE_WORDS[before.purpose as StockEntryPurpose]} entry keeps its purpose: make a new entry for ${type.purposeLabel}`, 422);
    const from = input.fromStorageLocationId === undefined ? before?.fromStorageLocationId ?? null : input.fromStorageLocationId;
    const to = input.toStorageLocationId === undefined ? before?.toStorageLocationId ?? null : input.toStorageLocationId;
    await this.place(ctx, plant, from, 'Default Source Warehouse', 'place');
    await this.place(ctx, plant, to, 'Default Target Warehouse', 'place');
    const reasonCode = input.reasonCode === undefined ? before?.reasonCode ?? null : (input.reasonCode?.trim().toLowerCase() || null);
    if (reasonCode && !(await activeReasonsOf(ctx, 'stock_adjustment')).some((r) => r.code === reasonCode)) throw new DomainError(`The reason is one of Master › Reasons' stock adjustment reasons (${reasonCode} is not)`, 422);
    const postingDate = await this.ledger.checkPostingDate(ctx, { companyId: plant.companyId, plantIds: [plant.id] }, input.postingDate === undefined ? before?.postingDate : input.postingDate, actor);
    return {
      stockEntryTypeId: type.id, purpose: type.purpose as StockEntryPurpose, postingDate, fromStorageLocationId: from, toStorageLocationId: to,
      reasonCode, reasonText: input.reasonText === undefined ? before?.reasonText ?? null : input.reasonText?.trim() || null,
      remarks: input.remarks === undefined ? before?.remarks ?? null : input.remarks?.trim() || null,
    };
  }

  async create(ctx: Ctx, input: StockEntryInput, actor?: Principal) {
    const plant = await this.plant(ctx, input.plantId);
    if (actor) assertCan(actor, CREATE, { companyId: plant.companyId, plantId: plant.id }, 'make a Stock Entry');
    const head = await this.headOf(ctx, plant, input, undefined, actor);
    const rows = await this.rowValues(ctx, plant, head.purpose, { from: head.fromStorageLocationId, to: head.toStorageLocationId }, input.items);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: STE, companyId: plant.companyId, plantId: plant.id });
    const { reasonCode, approvalValue: _v, ...t } = { ...head, ...this.totalsOf(rows) };
    await ctx.tx.insert(stockEntries).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, ...t, reasonId: reasonCode ? await reasonIdOf(ctx, 'stock_adjustment', reasonCode) : null, createdBy: ctx.userId,
    });
    await this.insertRows(ctx, id, rows);
    return this.get(ctx, id);
  }

  /** A draft or rejected one: its head and rows (rows sent: all of them, anew) */
  async update(ctx: Ctx, id: string, input: StockEntryInput, actor?: Principal) {
    const se = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: se.companyId, plantId: se.plantId }, `edit ${se.number}`);
    if (se.status === 'pending_approval') throw new DomainError(`${se.number} is waiting for approval: to change it, the approver rejects it`, 409);
    if (se.status !== 'draft' && se.status !== 'rejected') throw new DomainError(`${se.number} is ${words(se.status)}: it can't be edited`, 409);
    if (input.plantId && input.plantId !== se.plantId) throw new DomainError('A Stock Entry\'s plant can\'t change', 422);
    const plant = await this.plant(ctx, se.plantId);
    const head = await this.headOf(ctx, plant, input, se, actor);
    const rows = input.items ? await this.rowValues(ctx, plant, head.purpose, { from: head.fromStorageLocationId, to: head.toStorageLocationId }, input.items) : null;
    const changes: { field: string; from: unknown; to: unknown }[] = (['stockEntryTypeId', 'postingDate', 'fromStorageLocationId', 'toStorageLocationId', 'reasonCode', 'reasonText', 'remarks'] as const)
      .filter((f) => (se[f] ?? null) !== (head[f] ?? null)).map((f) => ({ field: f, from: se[f] ?? null, to: head[f] ?? null }));
    const { reasonCode, purpose: _p, ...own } = head;
    await ctx.tx.update(stockEntries).set({ ...own, reasonId: reasonCode ? await reasonIdOf(ctx, 'stock_adjustment', reasonCode) : null, ...(rows ? (({ approvalValue: _a, ...x }) => x)(this.totalsOf(rows)) : {}), updatedAt: new Date() }).where(eq(stockEntries.id, id));
    if (rows) {
      const before = se.items.map((r) => ({ itemId: r.itemId, source: r.sourceStorageLocationId, target: r.targetStorageLocationId, batch: r.batch, qty: r.qty, uom: r.uom }));
      const after = rows.map((r) => ({ itemId: r.itemId, source: r.sourceStorageLocationId, target: r.targetStorageLocationId, batch: r.batch, qty: r.qty, uom: r.uom }));
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field: 'items', from: before, to: after });
      await ctx.tx.delete(stockEntryDetails).where(eq(stockEntryDetails.entryId, id));
      await this.insertRows(ctx, id, rows);
    }
    if (changes.length) await this.audit.record(ctx, { docType: STE, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** The rows as the posting will take them now (re-valued at the lots), stored: for the submit and the post */
  private async revalue(ctx: Ctx, se: Awaited<ReturnType<StockEntryService['get']>>) {
    const plant = await this.plant(ctx, se.plantId);
    const rows = await this.rowValues(ctx, plant, se.purpose as StockEntryPurpose, { from: se.fromStorageLocationId, to: se.toStorageLocationId }, se.items.map((r) => ({
      itemId: r.itemId, sourceStorageLocationId: r.sourceStorageLocationId, targetStorageLocationId: r.targetStorageLocationId, batch: r.batch, stockType: r.stockType, qty: r.qty, uom: r.uom,
      basicRate: r.basicRate, setBasicRateManually: r.setBasicRateManually, isFinishedItem: r.isFinishedItem, expiryDate: r.expiryDate, remarks: r.remarks,
    })));
    return rows;
  }

  /** Submitted for approval at its value then (the larger of what goes out and comes in); the rule is picked by it */
  async submit(ctx: Ctx, id: string, actor?: Principal) {
    const se = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: se.companyId, plantId: se.plantId }, `submit ${se.number}`);
    if (se.status !== 'draft' && se.status !== 'rejected') throw new DomainError(`Can't submit ${se.number}: it is ${words(se.status)}`, 409);
    const plant = await this.plant(ctx, se.plantId);
    await this.ledger.checkPostingDate(ctx, { companyId: plant.companyId, plantIds: [plant.id] }, se.postingDate, actor);
    const rows = await this.revalue(ctx, se);
    const totals = this.totalsOf(rows);
    await ctx.tx.delete(stockEntryDetails).where(eq(stockEntryDetails.entryId, id));
    await this.insertRows(ctx, id, rows);
    const { approvalValue, ...t } = totals;
    await ctx.tx.update(stockEntries).set({ ...t, submittedValue: String(approvalValue), submittedBy: ctx.userId, submittedAt: new Date(), updatedAt: new Date() }).where(eq(stockEntries.id, id));
    await this.workflow.submit(ctx, { docId: id, amount: approvalValue });
    return this.get(ctx, id);
  }

  /** The approver's decision on the step waiting (its right, own-work right, four eyes) */
  async decide(ctx: Ctx, actor: Principal, id: string, decision: 'approve' | 'reject', comment?: string) {
    const se = await this.get(ctx, id);
    const [request] = await ctx.tx.select({ id: approvalRequests.id }).from(approvalRequests).where(and(eq(approvalRequests.docId, id), eq(approvalRequests.status, 'pending'))).limit(1);
    if (!request) throw new DomainError(`${se.number} is ${words(se.status)}: it is not waiting for approval`, 409);
    await this.workflow.decide(ctx, actor, { requestId: request.id, decision, comment });
    return this.get(ctx, id);
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** The ledger lines, in the rows' order: each with its source line (ERPNext: voucher_detail_no) */
  private postingLines(se: Awaited<ReturnType<StockEntryService['get']>>): PostingLine[] {
    return se.items.map((r) => {
      const base = { itemId: r.itemId, batch: r.batch, stockType: r.stockType, quantity: r.qty, uom: r.uom, source: { docType: STE, lineId: r.id } };
      if (r.sourceStorageLocationId) return { ...base, storageLocationId: r.sourceStorageLocationId, movementType: se.purpose === 'repack' ? 'repack_out' : 'material_issue' };
      const rate = r.basicRate === null ? {} : { rate: r.basicRate };
      const expiry = r.expiryDate ? { expiryDate: r.expiryDate } : {};
      if (se.purpose === 'material_receipt') return { ...base, ...rate, ...expiry, storageLocationId: r.targetStorageLocationId as string, movementType: 'material_receipt' };
      return { ...base, ...expiry, ...(r.isFinishedItem && !r.setBasicRateManually ? {} : rate), storageLocationId: r.targetStorageLocationId as string, movementType: r.isFinishedItem ? 'repack_finished' : 'repack_in' };
    });
  }

  /** Posted once approved, on its posting date: every row through the ledger; each keeps what the ledger valued it at */
  async post(ctx: Ctx, id: string, actor?: Principal) {
    const se = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: se.companyId, plantId: se.plantId }, `post ${se.number}`);
    if (se.status !== 'approved') throw new DomainError(`${se.number} is ${words(se.status)}: only an approved Stock Entry is posted`, 409);
    const posted = await this.ledger.post(ctx, {
      postingDate: se.postingDate, reference: { docId: id }, idempotencyKey: `STE:${id}:post`,
      reason: `${se.number}: ${se.stockEntryTypeName}${se.reasonLabel ? ` (${se.reasonLabel}${se.reasonText ? `: ${se.reasonText}` : ''})` : se.reasonText ? ` (${se.reasonText})` : ''}`,
      lines: this.postingLines(se),
      // Stock taken out by a Material Issue is really gone (damaged, lost): it leaves even when a job held it (the job shows short)
    }, { fromDocument: true, physicalLoss: se.purpose === 'material_issue' });
    for (const r of se.items) {
      const m = posted.movements.find((x) => x.sourceLineId === r.id);
      if (!m) continue;
      const amount = Math.abs(m.value);
      await ctx.tx.update(stockEntryDetails).set({ amount: String(amount), valuationRate: String(roundTo(amount / Math.abs(m.quantity), 6)) }).where(eq(stockEntryDetails.id, r.id));
    }
    const after = await this.get(ctx, id);
    const { approvalValue, ...t } = this.totalsOf(after.items.map((r) => ({ sourceStorageLocationId: r.sourceStorageLocationId, amount: r.amount ?? 0 })));
    await ctx.tx.update(stockEntries).set({ ...t, postedValue: String(approvalValue), postedBy: ctx.userId, postedAt: new Date(), postingDocId: posted.id, updatedAt: new Date() }).where(eq(stockEntries.id, id));
    await this.docs.transition(ctx, { id, action: 'post' });
    return { entry: await this.get(ctx, id), materialDocument: posted };
  }

  /** Cancelled with a reason: a draft, rejected or approved one as it is; a submitted one by reversing its posting (stockEntry_post too) */
  async cancel(ctx: Ctx, id: string, reason: string, actor?: Principal) {
    const se = await this.locked(ctx, id);
    const org = { companyId: se.companyId, plantId: se.plantId };
    if (actor) assertCan(actor, UPDATE, org, `cancel ${se.number}`);
    if (se.status === 'pending_approval') throw new DomainError(`${se.number} is waiting for approval: the approver rejects it first`, 409);
    const text = reason?.trim() || '';
    if (text.length < MIN_REASON) throw new DomainError(`Give the reason for cancelling ${se.number} (at least ${MIN_REASON} characters)`, 422);
    let reversalDocId: string | null = null;
    if (se.status === 'submitted') {
      if (actor) assertCan(actor, POST, org, `cancel ${se.number}: it is submitted, and cancelling reverses its stock movements`);
      try {
        reversalDocId = (await this.ledger.reverse(ctx, se.postingDocId as string, `${se.number} cancelled: ${text}`, { fromDocument: true })).id;
      } catch (e) {
        if (e instanceof DomainError) throw new DomainError(`${se.number} can't be cancelled: ${e.message}${/^Not enough stock/.test(e.message) ? '. What it brought in or made was already issued or used' : ''}`, e.httpStatus);
        throw e;
      }
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason: text });
    if (reversalDocId) await ctx.tx.update(stockEntries).set({ reversalDocId, updatedAt: new Date() }).where(eq(stockEntries.id, id));
    return this.get(ctx, id);
  }

  /** A cancelled one amended (ERPNext: Amend): a new draft with the same type, places and rows, linked from it */
  async amend(ctx: Ctx, id: string, actor?: Principal) {
    const se = await this.get(ctx, id);
    if (actor) assertCan(actor, CREATE, { companyId: se.companyId, plantId: se.plantId }, `amend ${se.number}`);
    if (se.status !== 'cancelled') throw new DomainError(`Only a cancelled Stock Entry is amended: ${se.number} is ${words(se.status)}`, 409);
    const made = await this.create(ctx, {
      plantId: se.plantId, stockEntryTypeId: se.stockEntryTypeId, fromStorageLocationId: se.fromStorageLocationId, toStorageLocationId: se.toStorageLocationId,
      reasonCode: se.reasonCode, reasonText: se.reasonText, remarks: se.remarks,
      items: se.items.map((r) => ({
        itemId: r.itemId, sourceStorageLocationId: r.sourceStorageLocationId, targetStorageLocationId: r.targetStorageLocationId, batch: r.batch, stockType: r.stockType, qty: r.qty, uom: r.uom,
        basicRate: r.basicRate, setBasicRateManually: r.setBasicRateManually, isFinishedItem: r.isFinishedItem, expiryDate: r.expiryDate, remarks: r.remarks,
      })),
    }, actor);
    await this.docs.link(ctx, { fromId: id, toId: made.id, relation: 'amended_as' });
    return made;
  }

  async rowsOf(ctx: Ctx, entryId: string) {
    const src = sql`(select name from storage_locations x where x.id = ${qualified(stockEntryDetails.sourceStorageLocationId)})`;
    const tgt = sql`(select name from storage_locations x where x.id = ${qualified(stockEntryDetails.targetStorageLocationId)})`;
    const rows = await ctx.tx.select({ r: stockEntryDetails, itemName: items.name, itemCode: items.code, stockUom: items.stockUom, sourceName: sql<string | null>`${src}`, targetName: sql<string | null>`${tgt}` })
      .from(stockEntryDetails).innerJoin(items, eq(items.id, stockEntryDetails.itemId)).where(eq(stockEntryDetails.entryId, entryId)).orderBy(asc(stockEntryDetails.lineNo));
    const n = (v: string | null) => (v === null ? null : Number(v));
    return rows.map(({ r, itemName, itemCode, stockUom, sourceName, targetName }) => ({
      id: r.id, lineNo: r.lineNo, itemId: r.itemId, itemName, itemCode, stockUom, sourceStorageLocationId: r.sourceStorageLocationId, sourceName, targetStorageLocationId: r.targetStorageLocationId, targetName,
      batch: r.batch, stockType: r.stockType, qty: Number(r.qty), uom: r.uom, transferQty: Number(r.transferQty), basicRate: n(r.basicRate), setBasicRateManually: r.setBasicRateManually,
      isFinishedItem: r.isFinishedItem, expiryDate: r.expiryDate, remarks: r.remarks, amount: n(r.amount), valuationRate: n(r.valuationRate),
    }));
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [head] = await ctx.tx.select({ h: stockEntries, typeName: stockEntryTypes.name, plantName: plants.name, reasonCode: reasonCodeSql(stockEntries.reasonId), reasonLabel: reasonLabelSql(stockEntries.reasonId) })
      .from(stockEntries).innerJoin(stockEntryTypes, eq(stockEntryTypes.id, stockEntries.stockEntryTypeId)).innerJoin(plants, eq(plants.id, stockEntries.plantId))
      .where(eq(stockEntries.id, id)).limit(1);
    if (!head) throw new DomainError('Stock Entry not found', 404);
    const { h } = head;
    const n = (v: string | null) => (v === null ? null : Number(v));
    const placeName = async (pid: string | null) => (pid ? (await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, pid)))[0]?.name ?? null : null);
    return {
      id: h.id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, plantName: head.plantName, stockEntryTypeId: h.stockEntryTypeId, stockEntryTypeName: head.typeName,
      purpose: h.purpose, purposeLabel: PURPOSE_WORDS[h.purpose as StockEntryPurpose] ?? h.purpose, postingDate: h.postingDate,
      fromStorageLocationId: h.fromStorageLocationId, fromName: await placeName(h.fromStorageLocationId), toStorageLocationId: h.toStorageLocationId, toName: await placeName(h.toStorageLocationId),
      reasonCode: (head.reasonCode as string | null) ?? null, reasonLabel: (head.reasonLabel as string | null) ?? null, reasonText: h.reasonText, remarks: h.remarks,
      totalOutgoingValue: n(h.totalOutgoingValue), totalIncomingValue: n(h.totalIncomingValue), valueDifference: n(h.valueDifference), submittedValue: n(h.submittedValue), postedValue: n(h.postedValue),
      createdBy: h.createdBy, submittedBy: h.submittedBy, submittedAt: h.submittedAt, postedBy: h.postedBy, postedAt: h.postedAt, postingDocId: h.postingDocId, reversalDocId: h.reversalDocId,
      createdAt: h.createdAt, updatedAt: h.updatedAt,
      items: await this.rowsOf(ctx, id),
    };
  }

  /** The list (ERPNext: Stock Entry list): newest posting date first; status, purpose, type, plant, dates, words */
  async list(ctx: Ctx, query: StockEntryListQuery, scope: DataScope, paging: Paging) {
    const e = stockEntries;
    const q = (query.q ?? '').trim();
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const where = and(
      inScope(scope, e.companyId, e.plantId),
      query.status ? sql`${documents.status} in ${query.status.split(',').map((s) => s.trim()).filter(Boolean)}` : undefined,
      query.purpose ? sql`${e.purpose} in ${query.purpose.split(',').map((s) => s.trim()).filter(Boolean)}` : undefined,
      query.stockEntryTypeId ? eq(e.stockEntryTypeId, query.stockEntryTypeId) : undefined,
      query.plantId ? eq(e.plantId, query.plantId) : undefined,
      query.fromDate ? sql`${e.postingDate} >= ${query.fromDate}` : undefined,
      query.toDate ? sql`${e.postingDate} <= ${query.toDate}` : undefined,
      q ? or(ilike(documents.number, like), ilike(e.remarks, like), ilike(stockEntryTypes.name, like),
        sql`exists (select 1 from stock_entry_details d join items i on i.id = d.item_id where d.entry_id = ${qualified(e.id)} and (i.name ilike ${like} or i.code ilike ${like}))`) : undefined,
    );
    const rows = await ctx.tx.select({
      id: e.id, number: documents.number, status: documents.status, plantId: e.plantId, plantName: plants.name, stockEntryTypeId: e.stockEntryTypeId, stockEntryTypeName: stockEntryTypes.name,
      purpose: e.purpose, postingDate: e.postingDate, totalOutgoingValue: e.totalOutgoingValue, totalIncomingValue: e.totalIncomingValue, valueDifference: e.valueDifference, createdAt: e.createdAt,
      items: sql<number>`(select count(*)::int from stock_entry_details d where d.entry_id = ${qualified(e.id)})`,
    }).from(e).innerJoin(documents, eq(documents.id, e.id)).innerJoin(stockEntryTypes, eq(stockEntryTypes.id, e.stockEntryTypeId)).innerJoin(plants, eq(plants.id, e.plantId))
      .where(where).orderBy(desc(e.postingDate), desc(e.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(e).innerJoin(documents, eq(documents.id, e.id)).innerJoin(stockEntryTypes, eq(stockEntryTypes.id, e.stockEntryTypeId)).where(where);
    const num = (v: string | null) => (v === null ? null : Number(v));
    return paged(rows.map((r) => ({ ...r, purposeLabel: PURPOSE_WORDS[r.purpose as StockEntryPurpose] ?? r.purpose, totalOutgoingValue: num(r.totalOutgoingValue), totalIncomingValue: num(r.totalIncomingValue), valueDifference: num(r.valueDifference) })), total, paging);
  }
}

export { APPROVE as STOCK_ENTRY_APPROVE };
export type { Row as StockEntryRow };
