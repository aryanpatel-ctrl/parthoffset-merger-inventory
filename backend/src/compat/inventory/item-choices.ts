import { and, asc, eq, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { items } from '../../db/schema';

/** An item as an item box names it: papers of one name differ in size and mill, so those are said with it */
export const ITEM_SAID = sql<string>`concat_ws(' - ', ${items.name},
  case when ${items.itemType} = 'paper' and ${items.ownerClientId} is null and ${items.attributes}->>'widthIn' is not null and ${items.attributes}->>'lengthIn' is not null
    then (${items.attributes}->>'widthIn') || ' × ' || (${items.attributes}->>'lengthIn') || ' in' end,
  case when ${items.itemType} = 'paper' and ${items.ownerClientId} is null and strpos(lower(${items.name}), lower(coalesce(${items.attributes}->>'mill', ''))) = 0 then nullif(${items.attributes}->>'mill', '') end)`;

/**
 * The items of an item box: every active item of the master, in stock or never yet, found by words in any order of its
 * name, code, size ("350 23x15") and mill
 */
export const itemChoices = async (ctx: Ctx, ask: { q?: string; itemType?: string; limit?: number }) => {
  const words = (ask.q ?? '').toLowerCase().replace(/×/g, 'x').replace(/(\d)\s*x\s*(\d)/g, '$1x$2').split(/\s+/).filter(Boolean).slice(0, 8);
  const all = sql`lower(concat_ws(' ', ${items.name}, ${items.code}, (${items.attributes}->>'widthIn') || 'x' || (${items.attributes}->>'lengthIn'), ${items.attributes}->>'mill'))`;
  return ctx.tx.select({ id: items.id, code: items.code, name: items.name, said: ITEM_SAID, itemType: items.itemType, stockUom: items.stockUom, uom: items.stockUom,
    uoms: sql<string[]>`array(select u.uom from item_uoms u where u.item_id = "items"."id" order by u.uom)` })
    .from(items)
    .where(and(eq(items.status, 1), eq(items.hasVariants, false), ask.itemType ? eq(items.itemType, ask.itemType as 'paper') : undefined, ...words.map((w) => sql`strpos(${all}, ${w}) > 0`)))
    .orderBy(asc(items.name), asc(items.code)).limit(Math.min(50, Math.max(1, ask.limit || 30)));
};
