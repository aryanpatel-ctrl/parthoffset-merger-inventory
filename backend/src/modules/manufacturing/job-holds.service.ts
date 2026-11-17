import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { jobHoldReleases } from '../../db/schema';
import { MrService } from '../stock/mr.service';

export type HoldCause = 'stopped' | 'completed' | 'closed';

/**
 * What a job holds of the stock, freed and held again (backend/docs/erpnext-gap-review.md W5; ERPNext: a Work Order's
 * reservation is released when it is Stopped, Completed or Closed, and made again when it goes on). The job's approved
 * MRs are what hold its stock: freeing closes them with the reason, holding again opens the ones it closed (each line
 * back in its old place in the queue). An MR still buying for the job (an open RFQ or purchase order) can't close: said,
 * not refused. Either way a stopped, completed or closed job holds only its own goods, bought and received for it, and a
 * stopped job keeps those through its closed MRs (owner 2026-11-17; ReservationService)
 */
@Injectable()
export class JobHoldsService {
  constructor(private readonly docs: DocumentService, private readonly mrs: MrService) {}

  async release(ctx: Ctx, cardId: string, cause: HoldCause, why: string) {
    const freed: string[] = [];
    const stillHolding: string[] = [];
    for (const m of (await this.mrs.ofJob(ctx, cardId)).filter((x) => x.status === 'approved')) {
      await this.mrs.lock(ctx, m.id);
      try {
        await this.docs.transition(ctx, { id: m.id, action: 'close', reason: why });
        freed.push(m.id);
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        stillHolding.push(`${m.number}: ${e.message}`);
      }
    }
    if (freed.length) await ctx.tx.insert(jobHoldReleases).values({ tenantId: ctx.tenantId, cardId, cause, mrIds: freed, releasedBy: ctx.userId });
    return { freed, stillHolding };
  }

  /** What the job's `cause` freed held again: its MRs still closed opened again */
  async restore(ctx: Ctx, cardId: string, cause: HoldCause, why: string) {
    const rows = await ctx.tx.select().from(jobHoldReleases).where(and(eq(jobHoldReleases.cardId, cardId), eq(jobHoldReleases.cause, cause), isNull(jobHoldReleases.restoredAt)));
    for (const r of rows) {
      for (const mrId of r.mrIds) {
        await this.mrs.lock(ctx, mrId);
        if ((await this.docs.get(ctx, mrId)).status === 'closed') await this.docs.transition(ctx, { id: mrId, action: 'reopen', reason: why });
      }
      await ctx.tx.update(jobHoldReleases).set({ restoredBy: ctx.userId, restoredAt: new Date() }).where(eq(jobHoldReleases.id, r.id));
    }
    return rows.flatMap((r) => r.mrIds);
  }
}
