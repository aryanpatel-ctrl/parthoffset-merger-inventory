import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DocumentService } from '../../src/core/documents/documents.service';
import type { Ctx } from '../../src/db/db.service';
import { jobCardProducts, jobCards } from '../../src/db/schema';
import { JobDemandService } from '../../src/modules/production/job-demand.service';

/**
 * A Job Card finished, for a test that needs what comes after it (a report, a step's tool check): completed, as its
 * final Production Receipt leaves it (backend/docs/manufacturing-erp-flow.md F5) or as the move brings a finished job,
 * with its demand closed and its product Job Cards complete. Its pieces are not put into stock (a dispatch test posts
 * them: dispatch.test's `finished`, production.test's F7)
 */
export const jobComplete = async (app: INestApplication, ctx: Ctx, id: string) => {
  const docs = app.get(DocumentService);
  await ctx.tx.execute(sql`update documents set status = 'completed', updated_at = now() where id = ${id}`);
  await app.get(JobDemandService).move(ctx, id, 'complete');
  for (const p of await ctx.tx.select({ id: jobCardProducts.id }).from(jobCardProducts).where(eq(jobCardProducts.cardId, id))) {
    await docs.transition(ctx, { id: p.id, action: 'complete' });
  }
  await ctx.tx.update(jobCards).set({ completedAt: new Date(), updatedAt: new Date() }).where(eq(jobCards.id, id));
  return docs.get(ctx, id);
};
