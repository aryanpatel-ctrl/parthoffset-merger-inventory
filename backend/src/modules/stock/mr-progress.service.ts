import { Injectable } from '@nestjs/common';
import { asc, eq, inArray } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { ProgressDifference, ProgressProvider } from '../../core/progress/progress-queue.service';
import { Ctx } from '../../db/db.service';
import { documents, materialRequisitions, mrLines } from '../../db/schema';
import { ProcurementHooks } from './procurement-hooks';

export interface MrProgress { perOrdered: number; perReceived: number; perIssued: number }

/** An MR line as its progress reads it: what it asks (approved, less what re-order MRs ask again), received, on order, issued */
export interface ProgressLine { decision: string; asked: number; received: number; onOrder: number; issued: number }

/** % as ERPNext's per_* (status_updater): at most 100, 3 decimals; nothing to ask: 100 */
const pct = (part: number, whole: number) => (whole > 0 ? Math.min(100, roundTo((100 * part) / whole, 3)) : 100);

/**
 * An MR's progress from its lines (domain: no database), as ERPNext's Material Request per_ordered / per_received
 * (status_updater: each line up to what it asks), and per_issued for our issue step; over its approved lines (none
 * approved: 0). Its status word is worked out from these (domain/mr-status-word.ts)
 */
export const mrProgressOf = (lines: ProgressLine[]): MrProgress => {
  const approved = lines.filter((l) => l.decision === 'approved');
  if (!approved.length) return { perOrdered: 0, perReceived: 0, perIssued: 0 };
  const asked = approved.reduce((t, l) => t + l.asked, 0);
  const sum = (f: (l: ProgressLine) => number) => approved.reduce((t, l) => t + Math.min(f(l), l.asked), 0);
  return { perOrdered: pct(sum((l) => l.received + l.onOrder), asked), perReceived: pct(sum((l) => l.received), asked), perIssued: pct(sum((l) => l.issued), asked) };
};

const BATCH = 500;

/**
 * MRs' stored progress (report 2026-12-01 item 19; ERPNext Material Request per_ordered / per_received): worked out from
 * their lines, POs (purchasing's figures, moved incoming included) and re-order MRs, kept on material_requisitions by
 * the progress queue at the end of every transaction that moves them; the daily check compares
 */
@Injectable()
export class MrProgressService implements ProgressProvider {
  constructor(private readonly procurement: ProcurementHooks) {}

  /** What the rows give now, per MR */
  async compute(ctx: Ctx, mrIds: string[]): Promise<Map<string, MrProgress>> {
    const out = new Map<string, MrProgress>();
    if (!mrIds.length) return out;
    const heads = await ctx.tx.select({ id: materialRequisitions.id, jobDocId: materialRequisitions.jobDocId, status: documents.status })
      .from(materialRequisitions).innerJoin(documents, eq(documents.id, materialRequisitions.id)).where(inArray(materialRequisitions.id, mrIds));
    const lines = await ctx.tx.select({ id: mrLines.id, mrId: mrLines.mrId, decision: mrLines.decision, quantity: mrLines.quantity, approvedQty: mrLines.approvedQty, issuedQty: mrLines.issuedQty })
      .from(mrLines).where(inArray(mrLines.mrId, mrIds)).orderBy(asc(mrLines.lineNo));
    const ids = lines.map((l) => l.id);
    const approvedIds = lines.filter((l) => l.decision === 'approved').map((l) => l.id);
    const [cover, onOrder, received] = await Promise.all([this.procurement.reorderCover(ctx, ids), this.procurement.onOrder(ctx, approvedIds), this.procurement.received(ctx, approvedIds)]);
    for (const h of heads) {
      const mine = lines.filter((l) => l.mrId === h.id).map((l) => ({
        decision: l.decision,
        asked: Math.max(0, roundTo(Number(l.approvedQty ?? l.quantity) - (cover.get(l.id) ?? 0), 3)),
        received: received.get(l.id) ?? 0, onOrder: onOrder.get(l.id) ?? 0, issued: Number(l.issuedQty),
      }));
      out.set(h.id, mrProgressOf(mine));
    }
    return out;
  }

  async refresh(ctx: Ctx, mrIds: string[]): Promise<void> {
    for (let i = 0; i < mrIds.length; i += BATCH) {
      const part = mrIds.slice(i, i + BATCH);
      const worked = await this.compute(ctx, part);
      const stored = await this.stored(ctx, part);
      for (const [id, p] of worked) {
        if (same(stored.get(id), p)) continue;
        await ctx.tx.update(materialRequisitions).set({
          perOrdered: String(p.perOrdered), perReceived: String(p.perReceived), perIssued: String(p.perIssued),
        }).where(eq(materialRequisitions.id, id));
      }
    }
  }

  private async stored(ctx: Ctx, mrIds: string[]): Promise<Map<string, MrProgress>> {
    const rows = await ctx.tx.select({ id: materialRequisitions.id, perOrdered: materialRequisitions.perOrdered, perReceived: materialRequisitions.perReceived, perIssued: materialRequisitions.perIssued })
      .from(materialRequisitions).where(inArray(materialRequisitions.id, mrIds));
    return new Map(rows.map((r) => [r.id, { perOrdered: Number(r.perOrdered), perReceived: Number(r.perReceived), perIssued: Number(r.perIssued) }]));
  }

  async differences(ctx: Ctx): Promise<ProgressDifference[]> {
    const all = (await ctx.tx.select({ id: materialRequisitions.id, number: documents.number }).from(materialRequisitions).innerJoin(documents, eq(documents.id, materialRequisitions.id))
      .orderBy(asc(materialRequisitions.createdAt)));
    const out: ProgressDifference[] = [];
    for (let i = 0; i < all.length; i += BATCH) {
      const part = all.slice(i, i + BATCH);
      const ids = part.map((r) => r.id);
      const worked = await this.compute(ctx, ids);
      const stored = await this.stored(ctx, ids);
      for (const r of part) {
        const w = worked.get(r.id) as MrProgress;
        const s = stored.get(r.id) as MrProgress;
        for (const field of Object.keys(w) as (keyof MrProgress)[]) {
          if (w[field] !== s[field]) out.push({ kind: 'mr', id: r.id, label: r.number ?? 'Draft MR', field, stored: s[field], worked: w[field] });
        }
      }
    }
    return out;
  }
}

const same = (a: MrProgress | undefined, b: MrProgress) => !!a && a.perOrdered === b.perOrdered && a.perReceived === b.perReceived && a.perIssued === b.perIssued;

