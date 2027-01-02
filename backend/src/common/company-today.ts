import { eq } from 'drizzle-orm';
import type { Ctx } from '../db/db.service';
import { companies } from '../db/schema';
import { DEFAULT_TIME_ZONE, localToday } from './local-dates';

/** Today in the company's own time zone */
export async function companyToday(ctx: Ctx, companyId: string): Promise<string> {
  const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
  return localToday(c?.timeZone || DEFAULT_TIME_ZONE);
}
