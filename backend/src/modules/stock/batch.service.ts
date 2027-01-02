import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { stockBatches } from '../../db/schema';
import { BatchState, BatchStatus } from './domain/batch-rules';

export const BATCH = 'BATCH';

/** A batch as stored, with the state it follows: its own, or its parent's (a batch made from another one) */
export interface BatchRecord { id: string; itemId: string; batch: string; parentId: string | null; rootId: string; state: BatchState }

/** One lot a posting touches, as the batch master sees it */
export interface PostingBatchLeg {
  at: string;
  itemId: string;
  itemName: string;
  batch: string;
  /** The expiry date a receipt or opening stock brings for its batch */
  expiryDate?: string | null;
  /** A transfer's target: the batch the stock comes from */
  fromBatch?: string;
}

const keyOf = (itemId: string, batch: string) => `${itemId}|${batch}`;
const root = alias(stockBatches, 'root');

/**
 * The batch master (SAP: batch, with its shelf-life expiration date and status; batch derivation), per company and
 * item. The stock ledger asks it, in the posting's transaction, for the batches a posting touches: a receipt's expiry
 * date is kept on its batch (made then, or one that had none), and stock moving out of a known batch into a new one
 * makes that new batch follow it (its expiry date and status stay the original's, also after a retest). Items not
 * kept in batches ('') have none.
 */
@Injectable()
export class BatchService {
  constructor(private readonly audit: AuditService) {}

  /** The records of these items' batches in the company, by item|batch, each with the state it follows */
  async records(ctx: Ctx, companyId: string, keys: { itemId: string; batch: string }[]): Promise<Map<string, BatchRecord>> {
    const wanted = keys.filter((k) => k.batch);
    if (!wanted.length) return new Map();
    const names = new Set(wanted.map((k) => keyOf(k.itemId, k.batch)));
    const rows = await ctx.tx.select({ b: stockBatches, root })
      .from(stockBatches).innerJoin(root, eq(root.id, sql`coalesce(${stockBatches.parentId}, ${stockBatches.id})`))
      .where(and(eq(stockBatches.companyId, companyId), inArray(stockBatches.itemId, [...new Set(wanted.map((k) => k.itemId))]), inArray(stockBatches.batch, [...new Set(wanted.map((k) => k.batch))])));
    return new Map(rows.filter((r) => names.has(keyOf(r.b.itemId, r.b.batch))).map((r) => [keyOf(r.b.itemId, r.b.batch), {
      id: r.b.id, itemId: r.b.itemId, batch: r.b.batch, parentId: r.b.parentId, rootId: r.root.id,
      state: { batch: r.b.batch, expiryDate: r.root.expiryDate, status: r.root.status as BatchStatus },
    }]));
  }

  async record(ctx: Ctx, companyId: string, itemId: string, batch: string): Promise<BatchRecord | null> {
    return (await this.records(ctx, companyId, [{ itemId, batch }])).get(keyOf(itemId, batch)) ?? null;
  }

  async byId(ctx: Ctx, id: string): Promise<BatchRecord & { companyId: string }> {
    const [row] = await ctx.tx.select({ companyId: stockBatches.companyId, itemId: stockBatches.itemId, batch: stockBatches.batch }).from(stockBatches).where(eq(stockBatches.id, id)).limit(1);
    if (!row) throw new DomainError('Batch not found', 404);
    return { ...(await this.record(ctx, row.companyId, row.itemId, row.batch) as BatchRecord), companyId: row.companyId };
  }

  /** The record of a batch, made (with no expiry date) when it has none yet */
  async ensure(ctx: Ctx, companyId: string, itemId: string, batch: string, why = 'batch first retested, extended or put on a Quality Hold'): Promise<BatchRecord> {
    if (!batch) throw new DomainError('This stock is not kept in batches', 422);
    const found = await this.record(ctx, companyId, itemId, batch);
    if (found) return found;
    await this.create(ctx, { companyId, itemId, batch, expiryDate: null, parentId: null, why });
    return this.record(ctx, companyId, itemId, batch) as Promise<BatchRecord>;
  }

  private async create(ctx: Ctx, b: { companyId: string; itemId: string; batch: string; expiryDate: string | null; parentId: string | null; why: string }) {
    const [row] = await ctx.tx.insert(stockBatches).values({ tenantId: ctx.tenantId, companyId: b.companyId, itemId: b.itemId, batch: b.batch, expiryDate: b.expiryDate, parentId: b.parentId })
      .onConflictDoNothing().returning({ id: stockBatches.id });
    if (row) await this.audit.record(ctx, { docType: BATCH, docId: row.id, action: 'create', changes: [{ field: 'batch', from: null, to: b.batch }, { field: 'expiryDate', from: null, to: b.expiryDate }, ...(b.parentId ? [{ field: 'follows', from: null, to: b.parentId }] : [])], reason: b.why });
  }

  /**
   * The batches of a posting's lots, after keeping what the posting brings: a receipt's expiry date on its batch (a
   * new batch, or one that had none; another date is refused: one batch, one expiry date) and, for stock moving out of
   * a known batch into a new one, that new batch following the known one. Answers each lot's record by item|batch
   */
  async forPosting(ctx: Ctx, companyId: string, legs: PostingBatchLeg[]): Promise<Map<string, BatchRecord>> {
    const keys = legs.flatMap((l) => [{ itemId: l.itemId, batch: l.batch }, ...(l.fromBatch ? [{ itemId: l.itemId, batch: l.fromBatch }] : [])]);
    let records = await this.records(ctx, companyId, keys);
    let changed = false;
    for (const leg of legs.filter((l) => l.expiryDate && l.batch)) {
      const rec = records.get(keyOf(leg.itemId, leg.batch));
      if (!rec) {
        await this.create(ctx, { companyId, itemId: leg.itemId, batch: leg.batch, expiryDate: leg.expiryDate as string, parentId: null, why: `${leg.at}: received with its expiry date` });
      } else if (rec.state.expiryDate !== leg.expiryDate) {
        if (rec.state.expiryDate || rec.parentId) throw new DomainError(`${leg.at}: batch ${leg.batch} of ${leg.itemName} already has ${rec.state.expiryDate ? `the expiry date ${rec.state.expiryDate}` : 'no expiry date (it follows the batch it was made from)'} (one batch, one expiry date)`, 422);
        await ctx.tx.update(stockBatches).set({ expiryDate: leg.expiryDate as string, updatedAt: new Date() }).where(eq(stockBatches.id, rec.id));
        await this.audit.record(ctx, { docType: BATCH, docId: rec.id, action: 'update', changes: [{ field: 'expiryDate', from: null, to: leg.expiryDate }], reason: `${leg.at}: received with its expiry date` });
      }
      changed = true;
      records = await this.records(ctx, companyId, keys);
    }
    for (const leg of legs.filter((l) => l.fromBatch && l.batch && l.batch !== l.fromBatch)) {
      const from = records.get(keyOf(leg.itemId, leg.fromBatch as string));
      if (!from || records.has(keyOf(leg.itemId, leg.batch))) continue;
      await this.create(ctx, { companyId, itemId: leg.itemId, batch: leg.batch, expiryDate: null, parentId: from.rootId, why: `${leg.at}: made from batch ${from.batch}` });
      changed = true;
      records = await this.records(ctx, companyId, keys);
    }
    const out = changed ? await this.records(ctx, companyId, keys) : records;
    // The batches' state holds until the posting is saved: a retest deciding one of them waits for it (or the posting
    // waits for the retest and sees its decision)
    const roots = [...new Set([...out.values()].map((r) => r.rootId))].sort();
    if (roots.length) await ctx.tx.execute(sql`select id from stock_batches where id in ${roots} order by id for share`);
    return roots.length ? this.records(ctx, companyId, keys) : out;
  }

  /** A batch's own expiry date and status changed (a retest or an extension), with its change document */
  async change(ctx: Ctx, rec: BatchRecord, to: { expiryDate: string | null; status: BatchStatus }, reason: string) {
    if (rec.parentId) throw new DomainError(`Batch ${rec.batch} follows the batch it was made from: retest or extend that one`, 409);
    await ctx.tx.update(stockBatches).set({ expiryDate: to.expiryDate, status: to.status, updatedAt: new Date() }).where(eq(stockBatches.id, rec.id));
    const changes = [];
    if (rec.state.expiryDate !== to.expiryDate) changes.push({ field: 'expiryDate', from: rec.state.expiryDate, to: to.expiryDate });
    if (rec.state.status !== to.status) changes.push({ field: 'status', from: rec.state.status, to: to.status });
    await this.audit.record(ctx, { docType: BATCH, docId: rec.id, action: 'update', changes, reason });
  }
}
