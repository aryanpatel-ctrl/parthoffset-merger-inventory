import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { lotQualityHolds, plants, stockBatches } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { BatchService } from './batch.service';
import { HoldCause, HoldHistoryService } from './hold-history.service';
import { ReturnHoldHooks } from './return-hold-hooks';
import { StockLedgerService } from './stock-ledger.service';

/** The Quality Hold's document type */
export const QH = 'QH';
/** Placing a hold is QC's (grn_qc); its disposition, release or reject, is its own right */
export const HOLD_PLACE = 'grn_qc';
export const HOLD_DECIDE = 'qualityHold_decide';
export const QH_WORDS: Record<string, string> = { draft: 'Draft', on_hold: 'On hold', released: 'Released', rejected: 'Rejected', cancelled: 'Cancelled' };
export const DISPOSITIONS = { return_supplier: 'Return to the supplier', scrap: 'Scrap' } as const;
export type Disposition = keyof typeof DISPOSITIONS;

export interface LotHoldInput { plantId?: string; itemId?: string; batch?: string; reason?: string | null; foundAt?: string | null; investigation?: string | null; supplierComplaint?: string | null }

const q3 = (n: number) => Math.round(n * 1000) / 1000;
const text = (v: unknown, what: string, max: number): string | null => {
  const t = String(v ?? '').trim();
  if (t.length > max) throw new DomainError(`${what} is at most ${max.toLocaleString('en-IN')} characters`, 422);
  return t || null;
};

/**
 * Quality Hold of a material lot (owner 2026-12-21, plan.txt step 25: "paper containing an unexpected foreign object is
 * discovered"; SAP: the batch's restricted status and its usage decision). One document per batch at a time:
 *   Draft      what was found and where; Place hold sends it on
 *   On hold    the batch (and every batch made from it) is held wherever it is: its free stock (store, floor) moved to
 *              blocked stock; its stock at jobs and job workers stays where it is but is never issued, sent or worked
 *              again (the job's first step takes no more of it, a return of it goes to blocked stock); MRs that held it
 *              are short. The investigation and the supplier complaint are written on it while it waits
 *   Released   (qualityHold_decide) usable again: what the hold put in blocked stock goes back, as far as it is still
 *              there and no purchase return holds it
 *   Rejected   (qualityHold_decide) out for good: returned to the supplier (Purchase Return) or scrapped
 *   Cancelled  a draft only
 * Where it went (jobs, their finished goods and dispatches) is the Batch Trace's.
 */
@Injectable()
export class LotHoldService {
  constructor(
    private readonly docs: DocumentService,
    private readonly batches: BatchService,
    private readonly ledger: StockLedgerService,
    private readonly items: ItemsService,
    private readonly returns: ReturnHoldHooks,
    private readonly holds: HoldHistoryService,
  ) {}

  /** The plant and its company */
  private async plantOf(ctx: Ctx, plantId: string | undefined) {
    if (!plantId) throw new DomainError('Which plant found it? (plantId)', 422);
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    return plant;
  }

  /** A hold in progress (draft or on hold) of the batch, if any */
  private async liveOf(ctx: Ctx, batchId: string, but: string | null = null) {
    const [live] = (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`
      select h.id, d.number, d.status from lot_quality_holds h join documents d on d.id = h.id
      where h.batch_id = ${batchId} and d.status in ('draft', 'on_hold') ${but ? sql`and h.id <> ${but}` : sql``} limit 1`)).rows;
    return live ?? null;
  }

  /** Create Quality Hold: a draft of the batch found bad (its own batch: those made from it follow it) */
  async create(ctx: Ctx, actor: Principal, input: LotHoldInput) {
    const plant = await this.plantOf(ctx, input.plantId);
    assertCan(actor, HOLD_PLACE, { companyId: plant.companyId, plantId: plant.id }, 'put a lot on a Quality Hold');
    if (!input.itemId) throw new DomainError('Which item?', 422);
    const item = await this.items.get(ctx, input.itemId);
    const named = String(input.batch ?? '').trim();
    if (!named) throw new DomainError('Which batch? (only stock kept in batches is held)', 422);
    // A batch with no expiry date has no record until something is kept on it (as a retest): made now
    let rec = await this.batches.record(ctx, plant.companyId, item.id, named);
    if (!rec) {
      const [moved] = (await ctx.tx.execute(sql`select 1 from stock_movements where company_id = ${plant.companyId} and item_id = ${item.id} and batch = ${named} limit 1`)).rows;
      if (!moved) throw new DomainError(`There is no batch ${named} of ${item.name}`, 404);
      rec = await this.batches.ensure(ctx, plant.companyId, item.id, named);
    }
    const [root] = await ctx.tx.select({ batch: stockBatches.batch }).from(stockBatches).where(eq(stockBatches.id, rec.rootId));
    const reason = text(input.reason, 'What was found', 1000);
    if (!reason || reason.length < MIN_REASON) throw new DomainError(`Say what was found (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.execute(sql`select id from stock_batches where id = ${rec.rootId} for update`);
    const live = await this.liveOf(ctx, rec.rootId);
    if (live) throw new DomainError(`Batch ${root.batch} of ${item.name} is on ${live.number} already (${QH_WORDS[live.status]})`, 409);
    if (rec.state.status !== 'usable') throw new DomainError(`Batch ${root.batch} of ${item.name} is ${rec.state.status === 'blocked' ? 'blocked by a failed retest' : 'rejected on an earlier Quality Hold'} already: it is not used`, 409);
    // The supplier it came from: the last GRN of the batch
    const supplierId = await this.returns.supplierOf(ctx, { companyId: plant.companyId, itemId: item.id, batch: root.batch });
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: QH, companyId: plant.companyId, plantId: plant.id });
    await ctx.tx.insert(lotQualityHolds).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, itemId: item.id, batchId: rec.rootId, batch: root.batch, reason,
      foundAt: text(input.foundAt, 'Where it was found', 200), investigation: text(input.investigation, 'The investigation', 4000),
      supplierId, supplierComplaint: text(input.supplierComplaint, 'The supplier complaint', 2000), createdBy: ctx.userId,
    });
    return this.get(ctx, id);
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from lot_quality_holds where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** What was found (a draft), where, the investigation and the supplier complaint (a draft, or while on hold) */
  async update(ctx: Ctx, actor: Principal, id: string, input: LotHoldInput) {
    const h = await this.locked(ctx, id);
    if (h.status !== 'draft' && h.status !== 'on_hold') throw new DomainError(`${h.number} is ${h.statusLabel}: it is not changed`, 409);
    assertCan(actor, HOLD_PLACE, { companyId: h.companyId, plantId: h.plantId }, `change ${h.number}`);
    const set: Partial<typeof lotQualityHolds.$inferInsert> = { updatedAt: new Date() };
    if (input.reason !== undefined) {
      if (h.status !== 'draft') throw new DomainError(`${h.number} is on hold: what was found stays as placed (write what the investigation found)`, 409);
      const reason = text(input.reason, 'What was found', 1000);
      if (!reason || reason.length < MIN_REASON) throw new DomainError(`Say what was found (at least ${MIN_REASON} characters)`, 422);
      set.reason = reason;
    }
    if (input.foundAt !== undefined) set.foundAt = text(input.foundAt, 'Where it was found', 200);
    if (input.investigation !== undefined) set.investigation = text(input.investigation, 'The investigation', 4000);
    if (input.supplierComplaint !== undefined) set.supplierComplaint = text(input.supplierComplaint, 'The supplier complaint', 2000);
    await ctx.tx.update(lotQualityHolds).set(set).where(eq(lotQualityHolds.id, id));
    return this.get(ctx, id);
  }

  /** The item's holds at every plant of the company, before the batch changes (as a retest: the hold history) */
  private async touchHolds(ctx: Ctx, h: { companyId: string; itemId: string }, cause: HoldCause) {
    const at = await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.companyId, h.companyId)).orderBy(asc(plants.id));
    await this.holds.touch(ctx, at.map((p) => ({ itemId: h.itemId, plantId: p.id })), cause);
  }

  /**
   * Place hold: the batch held wherever it is, and its free stock (its own and that of the batches made from it, at
   * every plant) moved to blocked stock now
   */
  async place(ctx: Ctx, actor: Principal, id: string) {
    const first = await this.get(ctx, id);
    await this.touchHolds(ctx, first, { kind: 'lost', act: `Put batch ${first.batch} on ${first.number}`, what: `batch ${first.batch} was put on a Quality Hold`, reason: first.reason, by: { id, label: first.number } });
    const h = await this.locked(ctx, id);
    if (h.status !== 'draft') throw new DomainError(`Can't place ${h.number}: it is ${h.statusLabel}`, 409);
    assertCan(actor, HOLD_PLACE, { companyId: h.companyId, plantId: h.plantId }, `place ${h.number}`);
    await ctx.tx.execute(sql`select id from stock_batches where id = ${h.batchId} for update`);
    const rec = await this.batches.byId(ctx, h.batchId);
    if (rec.state.status !== 'usable') throw new DomainError(`Batch ${h.batch} of ${h.itemName} is ${rec.state.status === 'blocked' ? 'blocked by a failed retest' : rec.state.status === 'held' ? 'on another Quality Hold' : 'rejected on a Quality Hold'} already: cancel ${h.number}`, 409);
    await this.batches.change(ctx, rec, { expiryDate: rec.state.expiryDate, status: 'held' }, `${h.number}: ${h.reason}`);
    const lots = (await ctx.tx.execute<{ storage_location_id: string; plant_id: string; batch: string; quantity: string }>(sql`
      select b.storage_location_id, b.plant_id, b.batch, b.quantity from stock_balances b
      join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
      where b.company_id = ${h.companyId} and b.item_id = ${h.itemId} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 and coalesce(sb.parent_id, sb.id) = ${h.batchId}
      order by b.plant_id, b.storage_location_id, b.batch`)).rows;
    for (const plantId of new Set(lots.map((l) => l.plant_id))) assertCan(actor, HOLD_PLACE, { companyId: h.companyId, plantId }, `block the stock of batch ${h.batch} at every plant that has it`);
    let blockDocId: string | null = null;
    if (lots.length) {
      const posted = await this.ledger.post(ctx, {
        reference: { docId: id }, idempotencyKey: `QH:${id}:place`, reason: `${h.number}: batch ${h.batch} of ${h.itemName} on hold: ${h.reason}`,
        lines: lots.map((l) => ({ movementType: 'transfer', itemId: h.itemId, storageLocationId: l.storage_location_id, batch: l.batch, quantity: Number(l.quantity), toStockType: 'blocked', source: { docType: QH, lineId: id } })),
      }, { fromDocument: true });
      blockDocId = posted.id;
    }
    await ctx.tx.update(lotQualityHolds).set({ statusBefore: rec.state.status, placedAt: new Date(), placedBy: ctx.userId, blockDocId, updatedAt: new Date() }).where(eq(lotQualityHolds.id, id));
    await this.docs.transition(ctx, { id, action: 'place' });
    return this.get(ctx, id);
  }

  /** The decision's note, and the hold on hold and the decider's right */
  private async deciding(ctx: Ctx, actor: Principal, id: string, note: unknown, what: string) {
    const h = await this.locked(ctx, id);
    if (h.status !== 'on_hold') throw new DomainError(`Can't ${what} ${h.number}: it is ${h.statusLabel}`, 409);
    assertCan(actor, HOLD_DECIDE, { companyId: h.companyId, plantId: h.plantId }, `${what} ${h.number}`);
    const said = text(note, 'The decision\'s note', 1000);
    if (!said || said.length < MIN_REASON) throw new DomainError(`Say why (what the investigation decided; at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.execute(sql`select id from stock_batches where id = ${h.batchId} for update`);
    return { h, note: said, rec: await this.batches.byId(ctx, h.batchId) };
  }

  /**
   * Release: the batch usable again, and what went into blocked stock while it was held (the hold's own move, returns
   * from jobs) back to usable stock, as far as it is still there and no open purchase return holds it
   */
  async release(ctx: Ctx, actor: Principal, id: string, note: unknown) {
    const first = await this.get(ctx, id);
    await this.touchHolds(ctx, first, { kind: 'batch', act: `Released batch ${first.batch} (${first.number})`, by: { id, label: first.number } });
    const { h, note: said, rec } = await this.deciding(ctx, actor, id, note, 'release');
    await this.batches.change(ctx, rec, { expiryDate: rec.state.expiryDate, status: 'usable' }, `${h.number} released: ${said}`);
    const blocked = (await ctx.tx.execute<{ storage_location_id: string; plant_id: string; batch: string; quantity: string; now: string | null }>(sql`
      with went as (
        select m.storage_location_id, m.plant_id, m.batch, sum(m.quantity) as quantity from stock_movements m
        join stock_batches sb on sb.company_id = m.company_id and sb.item_id = m.item_id and sb.batch = m.batch
        where m.company_id = ${h.companyId} and m.item_id = ${h.itemId} and coalesce(sb.parent_id, sb.id) = ${h.batchId} and m.stock_type = 'blocked' and m.special_stock = ''
          and m.quantity > 0 and (m.material_doc_id = ${h.blockDocId} or (m.movement_type in ('return_from_job', 'issue_return') and m.created_at >= ${h.placedAt}))
        group by m.storage_location_id, m.plant_id, m.batch)
      select w.storage_location_id, w.plant_id, w.batch, w.quantity, b.quantity as now from went w
      left join stock_balances b on b.company_id = ${h.companyId} and b.item_id = ${h.itemId} and b.storage_location_id = w.storage_location_id
        and b.batch = w.batch and b.stock_type = 'blocked' and b.special_stock = ''
      order by w.plant_id, w.storage_location_id, w.batch`)).rows;
    const held = await this.returns.heldInLots(ctx, blocked.map((l) => ({ itemId: h.itemId, storageLocationId: l.storage_location_id, batch: l.batch })));
    const lines = blocked.map((l, i) => ({ plantId: l.plant_id, line: {
      movementType: 'transfer', itemId: h.itemId, storageLocationId: l.storage_location_id, batch: l.batch, stockType: 'blocked' as const,
      quantity: q3(Math.min(Number(l.quantity), Number(l.now ?? 0) - held[i].quantity)), toStockType: 'unrestricted' as const, source: { docType: QH, lineId: id },
    } })).filter((l) => l.line.quantity > 0);
    for (const plantId of new Set(lines.map((l) => l.plantId))) assertCan(actor, HOLD_DECIDE, { companyId: h.companyId, plantId }, `release the stock of batch ${h.batch} at every plant that has it`);
    let releaseDocId: string | null = null;
    if (lines.length) {
      const posted = await this.ledger.post(ctx, { reference: { docId: id }, idempotencyKey: `QH:${id}:release`, reason: `${h.number} released: ${said}`, lines: lines.map((l) => l.line) }, { fromDocument: true });
      releaseDocId = posted.id;
    }
    await ctx.tx.update(lotQualityHolds).set({ decision: 'release', decisionNote: said, decidedBy: ctx.userId, decidedAt: new Date(), releaseDocId, updatedAt: new Date() }).where(eq(lotQualityHolds.id, id));
    await this.docs.transition(ctx, { id, action: 'release' });
    return this.get(ctx, id);
  }

  /** Reject: out for good (its stock stays blocked until it is returned to the supplier or scrapped) */
  async reject(ctx: Ctx, actor: Principal, id: string, input: { disposition?: string; note?: unknown }) {
    if (!input.disposition || !(input.disposition in DISPOSITIONS)) throw new DomainError('How does it go: return it to the supplier, or scrap it?', 422);
    const { h, note, rec } = await this.deciding(ctx, actor, id, input.note, 'reject');
    await this.batches.change(ctx, rec, { expiryDate: rec.state.expiryDate, status: 'rejected' }, `${h.number} rejected (${DISPOSITIONS[input.disposition as Disposition].toLowerCase()}): ${note}`);
    await ctx.tx.update(lotQualityHolds).set({ decision: 'reject', disposition: input.disposition, decisionNote: note, decidedBy: ctx.userId, decidedAt: new Date(), updatedAt: new Date() }).where(eq(lotQualityHolds.id, id));
    await this.docs.transition(ctx, { id, action: 'reject' });
    return this.get(ctx, id);
  }

  /** Cancel: a draft only (a hold placed is released or rejected) */
  async cancel(ctx: Ctx, actor: Principal, id: string, reason: unknown) {
    const h = await this.locked(ctx, id);
    if (h.status !== 'draft') throw new DomainError(`${h.number} is ${h.statusLabel}: a hold placed is released or rejected, not cancelled`, 409);
    assertCan(actor, HOLD_PLACE, { companyId: h.companyId, plantId: h.plantId }, `cancel ${h.number}`);
    const why = text(reason, 'The reason', 500);
    if (!why || why.length < MIN_REASON) throw new DomainError(`Give the reason for cancelling (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.update(lotQualityHolds).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(lotQualityHolds.id, id));
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select().from(lotQualityHolds).where(eq(lotQualityHolds.id, id)).limit(1);
    if (!h || doc.docType !== QH) throw new DomainError('Quality Hold not found', 404);
    const [x] = (await ctx.tx.execute<{ item: string; item_type: string; uom: string; plant: string; supplier: string | null; placed_by: string | null; decided_by: string | null; block_no: string | null; release_no: string | null; batch_status: string; expiry: string | null }>(sql`
      select i.name as item, i.item_type, i.stock_uom as uom, p.name as plant, s.name as supplier, pu.name as placed_by, du.name as decided_by,
        bd.number as block_no, rd.number as release_no, b.status as batch_status, b.expiry_date::text as expiry
      from lot_quality_holds h join items i on i.id = h.item_id join plants p on p.id = h.plant_id join stock_batches b on b.id = h.batch_id
      left join suppliers s on s.id = h.supplier_id left join users pu on pu.id = h.placed_by left join users du on du.id = h.decided_by
      left join documents bd on bd.id = h.block_doc_id left join documents rd on rd.id = h.release_doc_id
      where h.id = ${id}`)).rows;
    // Where the lot is now, wherever it is (store, floor, a job's work in process, a job worker, blocked)
    const where = (await ctx.tx.execute<{ batch: string; location: string; kind: string; plant: string; stock_type: string; special_stock: string; job_id: string | null; job: string | null; job_status: string | null; quantity: string }>(sql`
      select b.batch, l.name as location, l.kind, p.name as plant, b.stock_type, b.special_stock, jd.id as job_id, jd.number as job, jd.status as job_status, b.quantity
      from stock_balances b join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
      join storage_locations l on l.id = b.storage_location_id join plants p on p.id = b.plant_id
      left join documents jd on b.special_stock = 'job' and jd.id = b.special_ref
      where b.company_id = ${h.companyId} and b.item_id = ${h.itemId} and coalesce(sb.parent_id, sb.id) = ${h.batchId} and b.quantity > 0
      order by (b.special_stock = 'job') desc, p.name, l.name, b.batch, b.stock_type`)).rows;
    // The jobs it was issued to (the job may have printed it: the Batch Trace follows what they made and where it went)
    const jobs = (await ctx.tx.execute<{ id: string; number: string; status: string; issued: string; returned: string; at_job: string }>(sql`
      select jd.id, jd.number, jd.status,
        coalesce(sum(m.quantity) filter (where m.movement_type = 'issue_to_job' and l.kind = 'wip'), 0) as issued,
        coalesce(-sum(m.quantity) filter (where m.movement_type = 'return_from_job' and l.kind = 'wip'), 0) as returned,
        coalesce(sum(m.quantity) filter (where l.kind in ('wip', 'vendor')), 0) as at_job
      from stock_movements m join stock_batches sb on sb.company_id = m.company_id and sb.item_id = m.item_id and sb.batch = m.batch
      join storage_locations l on l.id = m.storage_location_id join documents jd on jd.id = m.special_ref
      where m.company_id = ${h.companyId} and m.item_id = ${h.itemId} and coalesce(sb.parent_id, sb.id) = ${h.batchId} and m.special_stock = 'job'
      group by jd.id, jd.number, jd.status order by jd.number`)).rows;
    return {
      id, number: doc.label, status: doc.status, statusLabel: QH_WORDS[doc.status] ?? doc.status, companyId: h.companyId, plantId: h.plantId, plantName: x.plant,
      itemId: h.itemId, itemName: x.item, itemType: x.item_type, uom: x.uom, batchId: h.batchId, batch: h.batch, batchStatus: x.batch_status, expiryDate: x.expiry,
      reason: h.reason, foundAt: h.foundAt, investigation: h.investigation, supplierId: h.supplierId, supplierName: x.supplier, supplierComplaint: h.supplierComplaint,
      placedAt: h.placedAt, placedBy: x.placed_by, blockDocId: h.blockDocId, blockDocNumber: x.block_no, releaseDocId: h.releaseDocId, releaseDocNumber: x.release_no,
      decision: h.decision, disposition: h.disposition, dispositionLabel: h.disposition ? DISPOSITIONS[h.disposition as Disposition] : null, decisionNote: h.decisionNote,
      decidedAt: h.decidedAt, decidedBy: x.decided_by, cancelledAt: h.cancelledAt, cancelReason: h.cancelReason, createdAt: h.createdAt,
      where: where.map((w) => ({
        batch: w.batch, location: w.location, locationKind: w.kind, plant: w.plant, stockType: w.stock_type, specialStock: w.special_stock,
        jobId: w.job_id, jobNumber: w.job, jobStatus: w.job_status, quantity: Number(w.quantity),
      })),
      jobs: jobs.map((j) => ({ id: j.id, number: j.number, status: j.status, issued: q3(Number(j.issued)), returned: q3(Number(j.returned)), atJob: q3(Number(j.at_job)) })),
      totals: {
        blocked: q3(where.filter((w) => w.stock_type === 'blocked' && w.special_stock === '').reduce((t, w) => t + Number(w.quantity), 0)),
        atJobs: q3(where.filter((w) => w.special_stock === 'job').reduce((t, w) => t + Number(w.quantity), 0)),
        all: q3(where.reduce((t, w) => t + Number(w.quantity), 0)),
      },
    };
  }

  /** The list (newest first; by status) */
  async list(ctx: Ctx, input: { plantIds: string[]; statuses?: string[]; q?: string | null; page?: number; limit?: number }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.max(1, Math.floor(input.limit ?? 25));
    if (!input.plantIds.length) return { data: [], pagination: { total: 0, page, limit, totalPages: 0, hasNextPage: false, hasPrevPage: false } };
    const like = input.q?.trim() ? likeText(input.q.trim()) : null;
    const where = sql`h.plant_id in ${input.plantIds} ${input.statuses?.length ? sql`and d.status in ${input.statuses}` : sql``}
      ${like ? sql`and (d.number ilike ${like} or h.batch ilike ${like} or i.name ilike ${like} or h.reason ilike ${like})` : sql``}`;
    const from = sql`from lot_quality_holds h join documents d on d.id = h.id join items i on i.id = h.item_id`;
    const [{ total }] = (await ctx.tx.execute<{ total: number }>(sql`select count(*)::int as total ${from} where ${where}`)).rows;
    const ids = (await ctx.tx.execute<{ id: string }>(sql`select h.id ${from} where ${where} order by d.created_at desc limit ${limit} offset ${(page - 1) * limit}`)).rows;
    const data = await Promise.all(ids.map((r) => this.get(ctx, r.id)));
    const totalPages = Math.ceil(total / limit);
    return { data, pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 } };
  }
}
