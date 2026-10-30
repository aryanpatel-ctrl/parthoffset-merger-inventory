import { sql } from 'drizzle-orm';
import type { Ctx } from '../db/db.service';

/**
 * The transaction may only read from here on (PostgreSQL refuses any write in it): read models that must never write
 * (the dashboard, the notification inbox) start with it
 */
export const readOnly = async (ctx: Ctx): Promise<Ctx> => {
  await ctx.tx.execute(sql`set transaction read only`);
  return ctx;
};
