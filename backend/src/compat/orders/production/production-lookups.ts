import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { Ctx } from '../../../db/db.service';
import { categories, documents, items, ordersReceived, paperTypes, processOptions, salesOrderBookings, workOrders } from '../../../db/schema';
import { CompatError } from '../../compat-http';

/**
 * Read-only lookups for the Job Sheet and Job Card compat routes: names the current app's documents carry (an order's
 * category and paper type, a production option's name, a paper item's quality / GSM / mill / size) and the paper item
 * the current Job Sheet form names by its words. No rule: what the platform keeps, read for the old shapes.
 */

export interface PaperFacts { id: string; code: string; name: string; quality: string | null; gsm: number | null; mill: string | null; widthIn: number | null; lengthIn: number | null }

/** A paper item's details (quality, GSM, mill, sheet size in inches) */
export const paperFacts = async (ctx: Ctx, itemIds: string[]): Promise<Map<string, PaperFacts>> => {
  const out = new Map<string, PaperFacts>();
  const ids = [...new Set(itemIds.filter(Boolean))];
  if (!ids.length) return out;
  const rows = await ctx.tx.select({ id: items.id, code: items.code, name: items.name, attributes: items.attributes }).from(items).where(inArray(items.id, ids));
  for (const r of rows) {
    const a = (r.attributes ?? {}) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    out.set(r.id, {
      id: r.id, code: r.code, name: r.name, quality: typeof a.quality === 'string' ? a.quality : null, gsm: num(a.gsm),
      mill: typeof a.mill === 'string' ? a.mill : null, widthIn: num(a.widthIn), lengthIn: num(a.lengthIn),
    });
  }
  return out;
};

/** "23x36" as the current app writes a paper size (inches) */
export const sizeText = (p: Pick<PaperFacts, 'widthIn' | 'lengthIn'> | undefined | null): string | null => (p && p.widthIn && p.lengthIn ? `${p.widthIn}x${p.lengthIn}` : null);

/** "23x36", "23 x 36", "23X36 inch" → [23, 36] */
const parseSize = (value: unknown): [number, number] | null => {
  if (typeof value !== 'string') return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i.exec(value);
  return m ? [Number(m[1]), Number(m[2])] : null;
};

/**
 * The paper item the current Job Sheet form names in words: quality, GSM, mill and its sheet size (jobPaperSize), as
 * its paper master keeps them (the platform's item master, type paper). The current form has no paper id: it picks
 * the quality and mill from the paper master. Exactly one active paper must match (the size in either order), else
 * the current app's 400 with what was looked for.
 */
export const paperByWords = async (ctx: Ctx, words: { quality?: unknown; paperTypeId?: string; gsm?: unknown; mill?: unknown; size?: unknown }): Promise<string> => {
  const quality = typeof words.quality === 'string' ? words.quality.trim() : '';
  const gsm = Number(words.gsm);
  const mill = typeof words.mill === 'string' ? words.mill.trim() : '';
  const size = parseSize(words.size);
  const label = [quality || '?', Number.isFinite(gsm) && gsm > 0 ? `${gsm} GSM` : null, mill || null, size ? `${size[0]}x${size[1]}` : null].filter(Boolean).join(' - ');
  if (!quality || !(Number.isInteger(gsm) && gsm > 0)) throw new CompatError(400, `Which paper is it printed on? Give its quality and GSM (${label})`);
  const rows = await ctx.tx.select({ id: items.id, attributes: items.attributes }).from(items).where(and(
    eq(items.itemType, 'paper'), eq(items.status, 1), eq(items.hasVariants, false),
    // By its Paper Type when the form names one (a paper of no type yet: by a quality of the type's name)
    words.paperTypeId
      ? sql`(${items.paperTypeId} = ${words.paperTypeId} or (${items.paperTypeId} is null and lower(${items.attributes}->>'quality') = lower(${quality})))`
      : sql`lower(${items.attributes}->>'quality') = lower(${quality})`,
    sql`(${items.attributes}->>'gsm')::numeric = ${gsm}`,
    mill ? sql`lower(coalesce(${items.attributes}->>'mill', '')) = lower(${mill})` : undefined,
  ));
  const sized = size
    ? rows.filter((r) => {
      const a = r.attributes as Record<string, unknown>;
      const w = Number(a.widthIn); const l = Number(a.lengthIn);
      return (w === size[0] && l === size[1]) || (w === size[1] && l === size[0]);
    })
    : rows;
  if (!sized.length) throw new CompatError(400, `No paper ${label} in the paper master`);
  if (sized.length > 1) throw new CompatError(400, `Several papers match ${label}: give the paper's mill and size`);
  return sized[0].id;
};

export interface OrderNames { categoryId: string | null; categoryName: string | null; paperTypeId: string | null; paperTypeName: string | null; poNo: string | null; gsm: number | null; artworkKind: string | null; artworkNumber?: string | null }

/** Each order's category and paper type (names), PO number, GSM and artwork kind (new / repeat) */
export const orderNames = async (ctx: Ctx, orderIds: string[]): Promise<Map<string, OrderNames>> => {
  const out = new Map<string, OrderNames>();
  const ids = [...new Set(orderIds.filter(Boolean))];
  if (!ids.length) return out;
  const rows = await ctx.tx.select({
    id: ordersReceived.id, categoryId: ordersReceived.categoryId, categoryName: categories.name, paperTypeId: ordersReceived.paperTypeId, paperTypeName: paperTypes.name,
    poNo: ordersReceived.poNo, gsm: ordersReceived.gsm, artworkKind: ordersReceived.artworkKind, artworkNumber: ordersReceived.artworkNumber,
  }).from(ordersReceived).leftJoin(categories, eq(categories.id, ordersReceived.categoryId)).leftJoin(paperTypes, eq(paperTypes.id, ordersReceived.paperTypeId))
    .where(inArray(ordersReceived.id, ids));
  for (const r of rows) out.set(r.id, { ...r, gsm: r.gsm ?? null });
  return out;
};

/** Production options' names (coatings, laminations, bindings, pestings) by id */
export const optionNames = async (ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, string>> => {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map();
  const rows = await ctx.tx.select({ id: processOptions.id, name: processOptions.name }).from(processOptions).where(inArray(processOptions.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
};

/** The orders of these SOB numbers (the current screens filter Job Sheets by their artworks' SOB numbers) */
export const orderIdsOfSobNumbers = async (ctx: Ctx, numbers: unknown[]): Promise<string[]> => {
  const wanted = [...new Set(numbers.filter((n): n is string => typeof n === 'string' && !!n.trim()).map((n) => n.trim()))];
  if (!wanted.length) return [];
  const rows = await ctx.tx.select({ orderId: salesOrderBookings.orderId }).from(salesOrderBookings).innerJoin(documents, eq(documents.id, salesOrderBookings.id))
    .where(and(eq(documents.docType, 'SOB'), inArray(documents.number, wanted)));
  return [...new Set(rows.map((r) => r.orderId))];
};

/** Of these Job Sheets, the ones a Work Order is made for (not cancelled) */
export const sheetsWithWorkOrder = async (ctx: Ctx, sheetIds: string[]): Promise<Set<string>> => {
  if (!sheetIds.length) return new Set();
  const rows = await ctx.tx.select({ id: workOrders.jobSheetId }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id))
    .where(and(inArray(workOrders.jobSheetId, sheetIds), ne(documents.status, 'cancelled')));
  return new Set(rows.map((r) => r.id));
};
