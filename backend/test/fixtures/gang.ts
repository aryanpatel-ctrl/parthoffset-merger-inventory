import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { DocumentService } from '../../src/core/documents/documents.service';
import { Ctx } from '../../src/db/db.service';

/**
 * A ganged sheet's Gang Job standing approved, for tests of what comes after it (Job Cards, reports, dispatch). The Gang
 * Job's own checks and approval have their tests in production.test.ts
 */
export const gangApproved = async (ctx: Ctx, docs: DocumentService, sheet: { id: string; companyId: string; plantId: string }) => {
  const id = randomUUID();
  await docs.register(ctx, { id, docType: 'GJ', companyId: sheet.companyId, plantId: sheet.plantId });
  await ctx.tx.execute(sql`insert into gang_jobs (id, tenant_id, company_id, plant_id, sheet_id) values (${id}, ${ctx.tenantId}, ${sheet.companyId}, ${sheet.plantId}, ${sheet.id})`);
  await ctx.tx.execute(sql`update documents set status = 'approved' where id = ${id}`);
  return id;
};
