import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DocumentService } from '../../src/core/documents/documents.service';
import type { Ctx } from '../../src/db/db.service';
import { jobCardProducts, jobCards } from '../../src/db/schema';
import { JobDemandService } from '../../src/modules/production/job-demand.service';

/**
 * A Job Card finished, for a test that needs what comes after it (a dispatch, a report): complete as the moved data's
 * finished jobs are, with its demand and product Job Cards, until manufacturing is rebuilt (backend/docs/
 * manufacturing-erp-flow.md: F5's Production Receipt and F7's dispatch from finished goods replace it)
 */
export const jobComplete = async (app: INestApplication, ctx: Ctx, id: string) => {
  const docs = app.get(DocumentService);
  await docs.transition(ctx, { id, action: 'complete' });
  await app.get(JobDemandService).move(ctx, id, 'complete');
  for (const p of await ctx.tx.select({ id: jobCardProducts.id }).from(jobCardProducts).where(eq(jobCardProducts.cardId, id))) {
    await docs.transition(ctx, { id: p.id, action: 'complete' });
  }
  await ctx.tx.update(jobCards).set({ completedAt: new Date(), updatedAt: new Date() }).where(eq(jobCards.id, id));
  return docs.get(ctx, id);
};
