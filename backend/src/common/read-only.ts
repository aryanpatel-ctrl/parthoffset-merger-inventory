import { sql } from 'drizzle-orm';
import type { Ctx, DbService } from '../db/db.service';

/**
 * The transaction may only read from here on (PostgreSQL refuses any write in it): read models that must never write
 * (the dashboard, the notification inbox) start with it
 */
export const readOnly = async (ctx: Ctx): Promise<Ctx> => {
  await ctx.tx.execute(sql`set transaction read only`);
  return ctx;
};

/** A read model's work for the signed-in user, in a read-only transaction (the lists and their Excel exports) */
export const readFor = <T>(db: { inContext: DbService['inContext'] }, who: { tenantId: string; userId: string }, work: (ctx: Ctx) => Promise<T>): Promise<T> =>
  db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(await readOnly(ctx)));
