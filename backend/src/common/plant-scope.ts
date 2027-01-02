import { sql, SQL, SQLWrapper } from 'drizzle-orm';
import type { Ctx } from '../db/db.service';

/**
 * The plants a read is limited to (ctx.plantIds: the plants where the signed-in user holds the list's right). None set:
 * every plant (the platform's own work, and a user who holds the right at every plant). A list's query adds
 * inPlants(ctx, <its plant column>), so a user of one plant never sees another plant's work orders
 */
export const inPlants = (ctx: Ctx, column: SQLWrapper): SQL =>
  !ctx.plantIds ? sql`true` : ctx.plantIds.length ? sql`${column} in ${[...ctx.plantIds]}` : sql`false`;

/** The same for one row already read (a row with no plant is everyone's) */
export const seesPlant = (ctx: Ctx, plantId: string | null | undefined): boolean => !ctx.plantIds || !plantId || ctx.plantIds.includes(plantId);
