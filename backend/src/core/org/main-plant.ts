import { and, asc, eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { companies, plants } from '../../db/schema';

/**
 * The tenant's main plant: the first active plant of the first active company, by code. What a record made without
 * a plant belongs to (the current screens send none; the machines moved from the current app, owner 2026-11-02);
 * null when no plant is active
 */
export const mainPlant = async (ctx: Ctx): Promise<{ companyId: string; plantId: string } | null> => {
  const [p] = await ctx.tx.select({ plantId: plants.id, companyId: plants.companyId }).from(plants)
    .innerJoin(companies, eq(companies.id, plants.companyId))
    .where(and(eq(plants.status, 1), eq(companies.status, 1)))
    .orderBy(asc(companies.code), asc(plants.code)).limit(1);
  return p ?? null;
};
