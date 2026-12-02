import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { batchInspections, companies, items, plants, stockBatches } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { BATCH, BatchRecord, BatchService } from './batch.service';
import { BatchStatus, checkExtension, checkRetest, ExtensionInput, isExpired, RetestInput } from './domain/batch-rules';
import { localToday } from '../../common/local-dates';
import { ReturnHoldHooks } from './return-hold-hooks';
import { StockLedgerService } from './stock-ledger.service';
import { dayWords, HoldCause, HoldHistoryService } from './hold-history.service';

const QC = 'grn_qc';

/** Which batch: the plant (its company's batch; the QC's plant), the item and the batch's name */
export interface BatchRef { plantId?: string; itemId?: string; batch?: string }

/**
 * Retests and expiry extensions of a batch by QC (the owner's list: "Retest / Extend expiry with a QC result"; SAP:
 * recurring inspection and its usage decision, the batch's shelf-life date changed with its change documents). A retest
 * that passes gives the batch a new expiry date (and releases a batch a failed retest blocked); one that fails blocks
 * the batch and moves its usable stock to blocked stock, where it waits to be scrapped or to pass a later retest. An
 * extension gives a later expiry date with its reason and the QC result it rests on. Each is kept as recorded
 * (batch_inspections, append-only) besides the batch's change documents. Rights: grn_qc for the plant, and for every
 * plant whose stock a failed retest blocks.
 */
@Injectable()
export class BatchQualityService {
  constructor(
    private readonly batches: BatchService,
    private readonly ledger: StockLedgerService,
    private readonly items: ItemsService,
    private readonly audit: AuditService,
    private readonly returns: ReturnHoldHooks,
    private readonly holds: HoldHistoryService,
  ) {}

  /**
   * The item's holds at every plant of the company, before its batch is locked and changed (the hold history, owner
   * 2026-11-17; the hold locks first, as every posting takes them): a failed retest takes what jobs held of the batch (a
   * loss, named on the job), a pass or a later expiry gives it back. The cause is said once the retest is checked
   */
  private async touchHolds(ctx: Ctx, ref: BatchRef): Promise<HoldCause> {
    const cause: HoldCause = { kind: 'batch', act: 'Changed a batch' };
    const [plant] = ref.plantId && ref.itemId ? await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, ref.plantId)).limit(1) : [];
    if (!plant) return cause;
    const at = await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.companyId, plant.companyId)).orderBy(asc(plants.id));
    await this.holds.touch(ctx, at.map((p) => ({ itemId: ref.itemId as string, plantId: p.id })), cause);
    return cause;
  }

  /** The batch named, locked (two QC decisions on one batch wait for each other), with its plant's company and today there */
  private async locked(ctx: Ctx, ref: BatchRef) {
    if (!ref.plantId) throw new DomainError('Which plant\'s stock? (plantId)', 422);
    if (!ref.itemId) throw new DomainError('Which item? (itemId)', 422);
    const batch = (ref.batch || '').trim();
    if (!batch) throw new DomainError('Which batch?', 422);
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, timeZone: companies.timeZone }).from(plants)
      .innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, ref.plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    const item = await this.items.get(ctx, ref.itemId);
    const made = await this.batches.ensure(ctx, plant.companyId, item.id, batch);
    if (made.parentId) {
      const [parent] = await ctx.tx.select({ batch: stockBatches.batch }).from(stockBatches).where(eq(stockBatches.id, made.rootId));
      throw new DomainError(`Batch ${batch} of ${item.name} was made from batch ${parent.batch} and follows it: retest or extend batch ${parent.batch}`, 409);
    }
    await ctx.tx.execute(sql`select id from stock_batches where id = ${made.id} for update`);
    const rec = await this.batches.record(ctx, plant.companyId, item.id, batch) as BatchRecord;
    return { plant, item, rec, today: localToday(plant.timeZone) };
  }

  /**
   * A retest's result: pass → the new expiry date, the batch usable again and what failed retests since its last pass
   * moved to blocked stock back to usable stock, as far as it is still there and no open purchase return holds it (SAP:
   * the usage decision posts the inspection lot to unrestricted); fail → the batch blocked and its usable stock (its own
   * and that of the batches made from it) moved to blocked stock now, MRs that held it short
   */
  async retest(ctx: Ctx, actor: Principal, input: BatchRef & RetestInput) {
    const cause = await this.touchHolds(ctx, input);
    const { plant, item, rec, today } = await this.locked(ctx, input);
    assertCan(actor, QC, { companyId: plant.companyId, plantId: plant.id }, `retest batch ${rec.batch}`);
    const r = checkRetest(rec.state, input, today);
    const to: { expiryDate: string | null; status: BatchStatus } = r.result === 'pass' ? { expiryDate: r.newExpiryDate, status: 'usable' } : { expiryDate: rec.state.expiryDate, status: 'blocked' };
    const why = `Retest ${r.result === 'pass' ? 'passed' : 'failed'} on ${r.inspectedOn}${r.notes ? `: ${r.notes}` : ''}`;
    Object.assign(cause, r.result === 'pass'
      ? { kind: 'batch', act: `Released batch ${rec.batch} (passed its retest)`, what: `batch ${rec.batch} passed its retest on ${dayWords(r.inspectedOn)}`, reason: r.notes || null }
      : { kind: 'lost', act: `Blocked batch ${rec.batch} (failed its retest)`, what: `batch ${rec.batch} failed its retest on ${dayWords(r.inspectedOn)}`, reason: r.notes || null });
    await this.batches.change(ctx, rec, to, why);
    let materialDocument = null;
    // The retest's record is the source line of what it moves (the ledger's source_line_id)
    const inspectionId = randomUUID();
    const source = { docType: BATCH, lineId: inspectionId };
    if (r.result === 'pass' && rec.state.status === 'blocked') {
      const blocked = await ctx.tx.execute<{ storage_location_id: string; plant_id: string; batch: string; quantity: string; now: string | null }>(sql`
        with since as (select coalesce(max(seq), 0) as seq from batch_inspections where batch_id = ${rec.id} and kind = 'retest' and result = 'pass'),
        by_retest as (
          select m.storage_location_id, m.plant_id, m.batch, sum(m.quantity) as quantity from stock_movements m
          join batch_inspections i on i.material_doc_id = m.material_doc_id
          where i.batch_id = ${rec.id} and i.kind = 'retest' and i.result = 'fail' and i.seq > (select seq from since)
            and m.item_id = ${item.id} and m.stock_type = 'blocked' and m.special_stock = '' and m.quantity > 0
          group by m.storage_location_id, m.plant_id, m.batch)
        select r.storage_location_id, r.plant_id, r.batch, r.quantity, b.quantity as now from by_retest r
        left join stock_balances b on b.company_id = ${plant.companyId} and b.item_id = ${item.id} and b.storage_location_id = r.storage_location_id
          and b.batch = r.batch and b.stock_type = 'blocked' and b.special_stock = ''
        order by r.plant_id, r.storage_location_id, r.batch`);
      const lines = [];
      const holds = await this.returns.heldInLots(ctx, blocked.rows.map((l) => ({ itemId: item.id, storageLocationId: l.storage_location_id, batch: l.batch })));
      for (const [i, l] of blocked.rows.entries()) {
        const held = holds[i];
        const quantity = Math.min(Number(l.quantity), Number(l.now ?? 0) - held.quantity);
        if (quantity > 0) lines.push({ plantId: l.plant_id, line: { movementType: 'transfer', itemId: item.id, storageLocationId: l.storage_location_id, batch: l.batch, stockType: 'blocked', quantity, toStockType: 'unrestricted', source } });
      }
      for (const plantId of new Set(lines.map((l) => l.plantId))) assertCan(actor, QC, { companyId: plant.companyId, plantId }, `release the stock of batch ${rec.batch} at every plant that has it`);
      if (lines.length) {
        materialDocument = await this.ledger.post(ctx, {
          reason: `Batch ${rec.batch} of ${item.name} passed its retest on ${r.inspectedOn}${r.notes ? `: ${r.notes}` : ''}`,
          lines: lines.map((l) => l.line),
        }, { fromDocument: true });
      }
    }
    if (r.result === 'fail') {
      const lots = await ctx.tx.execute<{ storage_location_id: string; plant_id: string; batch: string; quantity: string }>(sql`
        select b.storage_location_id, b.plant_id, b.batch, b.quantity from stock_balances b
        join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
        where b.company_id = ${plant.companyId} and b.item_id = ${item.id} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 and coalesce(sb.parent_id, sb.id) = ${rec.id}
        order by b.plant_id, b.storage_location_id, b.batch`);
      for (const plantId of new Set(lots.rows.map((l) => l.plant_id))) assertCan(actor, QC, { companyId: plant.companyId, plantId }, `block the stock of batch ${rec.batch} at every plant that has it`);
      if (lots.rows.length) {
        materialDocument = await this.ledger.post(ctx, {
          reason: `Batch ${rec.batch} of ${item.name} failed its retest on ${r.inspectedOn}: ${r.notes}`,
          lines: lots.rows.map((l) => ({ movementType: 'transfer', itemId: item.id, storageLocationId: l.storage_location_id, batch: l.batch, quantity: Number(l.quantity), toStockType: 'blocked', source })),
        }, { fromDocument: true });
      }
    }
    await ctx.tx.insert(batchInspections).values({
      id: inspectionId, tenantId: ctx.tenantId, batchId: rec.id, kind: 'retest', result: r.result, inspectedOn: r.inspectedOn, notes: r.notes, expiryBefore: rec.state.expiryDate, expiryAfter: to.expiryDate,
      statusBefore: rec.state.status, statusAfter: to.status, materialDocId: materialDocument?.id ?? null, inspectedBy: actor.userId,
    });
    return { batch: await this.get(ctx, rec.id), materialDocument };
  }

  /** A later expiry date, with its reason and the QC result it rests on */
  async extendExpiry(ctx: Ctx, actor: Principal, input: BatchRef & ExtensionInput) {
    const cause = await this.touchHolds(ctx, input);
    const { plant, rec, today } = await this.locked(ctx, input);
    assertCan(actor, QC, { companyId: plant.companyId, plantId: plant.id }, `extend the expiry of batch ${rec.batch}`);
    const e = checkExtension(rec.state, input, today);
    Object.assign(cause, { act: `Extended the expiry of batch ${rec.batch} to ${dayWords(e.newExpiryDate)}`, reason: e.reason });
    await this.batches.change(ctx, rec, { expiryDate: e.newExpiryDate, status: rec.state.status }, `${e.reason} (QC ${e.inspectedOn}: ${e.qcResult})`);
    await ctx.tx.insert(batchInspections).values({
      tenantId: ctx.tenantId, batchId: rec.id, kind: 'extension', result: 'pass', inspectedOn: e.inspectedOn, notes: e.qcResult, reason: e.reason, expiryBefore: rec.state.expiryDate,
      expiryAfter: e.newExpiryDate, statusBefore: rec.state.status, statusAfter: rec.state.status, inspectedBy: actor.userId,
    });
    return { batch: await this.get(ctx, rec.id) };
  }

  /** A batch: what it follows, its expiry date and status, its stock, its retests and extensions, its change documents */
  async get(ctx: Ctx, batchId: string) {
    const rec = await this.batches.byId(ctx, batchId);
    const [[item], [company], [follows], lots, inspections, changes] = await Promise.all([
      ctx.tx.select({ name: items.name, uom: items.stockUom }).from(items).where(eq(items.id, rec.itemId)),
      ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, rec.companyId)),
      rec.parentId ? ctx.tx.select({ batch: stockBatches.batch }).from(stockBatches).where(eq(stockBatches.id, rec.rootId)) : Promise.resolve([undefined]),
      ctx.tx.execute<{ storage_location_id: string; location: string; plant_id: string; stock_type: string; quantity: string }>(sql`
        select b.storage_location_id, l.name as location, b.plant_id, b.stock_type, b.quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id
        where b.company_id = ${rec.companyId} and b.item_id = ${rec.itemId} and b.batch = ${rec.batch} and b.quantity > 0 order by l.name, b.stock_type`),
      ctx.tx.select().from(batchInspections).where(eq(batchInspections.batchId, rec.rootId)).orderBy(asc(batchInspections.seq)),
      this.audit.history(ctx, rec.id),
    ]);
    return {
      id: rec.id, companyId: rec.companyId, itemId: rec.itemId, itemName: item.name, uom: item.uom, batch: rec.batch, follows: follows?.batch ?? null,
      expiryDate: rec.state.expiryDate, status: rec.state.status, expired: isExpired(rec.state, localToday(company.timeZone)),
      lots: lots.rows.map((l) => ({ storageLocationId: l.storage_location_id, location: l.location, plantId: l.plant_id, stockType: l.stock_type, quantity: Number(l.quantity) })),
      inspections: inspections.map((i) => ({
        kind: i.kind, result: i.result, inspectedOn: i.inspectedOn, notes: i.notes, reason: i.reason, expiryBefore: i.expiryBefore, expiryAfter: i.expiryAfter,
        statusBefore: i.statusBefore, statusAfter: i.statusAfter, materialDocId: i.materialDocId, inspectedBy: i.inspectedBy, at: i.createdAt,
      })),
      changes,
    };
  }

  /**
   * Batches in stock (an item's, a plant's, the expired ones …), each with its expiry date, status and stock per lot;
   * only the plants the caller may see
   */
  async list(ctx: Ctx, filter: { itemId?: string; plantId?: string; batch?: string; expired?: boolean; scopes?: 'all' | { companyIds: string[]; plantIds: string[] } }) {
    const scope = filter.scopes && filter.scopes !== 'all' ? filter.scopes : null;
    if (scope && !scope.companyIds.length && !scope.plantIds.length) return [];
    const rows = (await this.ledger.balances(ctx, { itemId: filter.itemId, plantId: filter.plantId, scopes: filter.scopes }))
      .filter((r) => r.batch && (!filter.batch || r.batch === filter.batch.trim()) && (filter.expired === undefined || r.expired === filter.expired));
    const records = new Map<string, BatchRecord | null>();
    const out = new Map<string, { id: string | null; companyId: string; itemId: string; itemName: string; uom: string; batch: string; expiryDate: string | null; status: string; expired: boolean; lots: { storageLocationId: string; location: string; plantId: string; stockType: string; quantity: number }[] }>();
    for (const r of rows) {
      const key = `${r.companyId}|${r.itemId}|${r.batch}`;
      if (!records.has(key)) records.set(key, await this.batches.record(ctx, r.companyId, r.itemId, r.batch));
      const rec = records.get(key);
      const entry = out.get(key) ?? { id: rec?.id ?? null, companyId: r.companyId, itemId: r.itemId, itemName: r.itemName, uom: r.uom, batch: r.batch, expiryDate: r.expiryDate, status: r.batchStatus ?? 'usable', expired: r.expired, lots: [] };
      entry.lots.push({ storageLocationId: r.storageLocationId, location: r.location, plantId: r.plantId, stockType: r.stockType, quantity: r.quantity });
      out.set(key, entry);
    }
    return [...out.values()].sort((a, b) => (a.expiryDate ?? '9999').localeCompare(b.expiryDate ?? '9999') || a.itemName.localeCompare(b.itemName) || a.batch.localeCompare(b.batch));
  }
}

