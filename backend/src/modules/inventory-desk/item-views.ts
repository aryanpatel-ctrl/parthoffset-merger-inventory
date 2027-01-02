import { sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { roundTo } from '../../common/numbers';
import { paperSheetsPerKg } from '../masters/domain/item-types';

/** What the inventory pages say of an item: a paper by its sheets, size and GSM, with the weight of one sheet */
export interface ItemFacts {
  id: string; code: string; name: string; itemType: string; uom: string; paper: boolean;
  /** One sheet's weight (Kg): w × l (inches) × GSM; null for anything but a paper of a known size */
  kgPerSheet: number | null;
  quality: string | null; gsm: number | null; size: string | null; widthIn: number | null; lengthIn: number | null;
  /** Kept on the production floor for many jobs: topped up, never issued */
  floor: boolean;
  /** A customer's own paper, and whose its scrap is */
  ownerId: string | null; owner: string | null; scrapOwner: string | null;
}

export const sheetKg = (gsm: number | null, widthIn: number | null, lengthIn: number | null): number | null =>
  (gsm && widthIn && lengthIn ? 1 / paperSheetsPerKg(gsm, widthIn, lengthIn) : null);

export const itemFacts = async (ctx: Ctx, ids: string[]): Promise<Map<string, ItemFacts>> => {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return new Map();
  const res = await ctx.tx.execute<{ id: string; code: string; name: string; item_type: string; stock_uom: string; stock_section: string; attributes: Record<string, unknown> | null; owner_client_id: string | null; owner: string | null; scrap_owner: string | null }>(sql`
    select i.id, i.code, i.name, i.item_type, i.stock_uom, i.stock_section, i.attributes, i.owner_client_id, c.name as owner, i.scrap_owner
    from items i left join clients c on c.id = i.owner_client_id where i.id in ${wanted}`);
  const num = (v: unknown) => (Number(v) > 0 ? Number(v) : null);
  return new Map(res.rows.map((r) => {
    const a = r.attributes ?? {};
    const paper = r.item_type === 'paper';
    const [gsm, widthIn, lengthIn] = paper ? [num(a.gsm), num(a.widthIn), num(a.lengthIn)] : [null, null, null];
    return [r.id, {
      id: r.id, code: r.code, name: r.name, itemType: r.item_type, uom: r.stock_uom, paper, kgPerSheet: paper && r.stock_uom === 'Sheets' ? sheetKg(gsm, widthIn, lengthIn) : null,
      quality: paper && typeof a.quality === 'string' ? a.quality : null, gsm, size: widthIn && lengthIn ? `${widthIn} × ${lengthIn} in` : null, widthIn, lengthIn,
      floor: r.stock_section === 'floor', ownerId: r.owner_client_id, owner: r.owner, scrapOwner: r.scrap_owner,
    }];
  }));
};

export const q3 = (n: number) => roundTo(n, 3);

/** A job by its work order: its number, product and customer */
export interface JobFacts { id: string; number: string; status: string; product: string | null; client: string | null; clientId: string | null; needBy: string | null }
export const jobFacts = async (ctx: Ctx, docIds: (string | null)[]): Promise<Map<string, JobFacts>> => {
  const wanted = [...new Set(docIds.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map();
  const res = await ctx.tx.execute<{ id: string; number: string; status: string; product: string | null; client: string | null; client_id: string | null; need_by: string | null }>(sql`
    select d.id, d.number, d.status, p.name as product, c.name as client, c.id as client_id, w.need_by::text from documents d
    left join work_orders w on w.id = d.id left join orders_received o on o.id = w.order_id left join products p on p.id = o.product_id left join clients c on c.id = o.client_id
    where d.id in ${wanted}`);
  return new Map(res.rows.map((r) => [r.id, { id: r.id, number: r.number, status: r.status, product: r.product, client: r.client, clientId: r.client_id, needBy: r.need_by }]));
};

/** What each paper of these items is, in words: its quality, GSM and size (a paper's name alone does not say its size) */
export const paperSpecs = async (ctx: Ctx, itemIds: string[]): Promise<Map<string, string>> => new Map([...await itemFacts(ctx, itemIds)].filter(([, p]) => p.paper)
  .map(([id, p]) => [id, [p.quality, p.gsm ? `${p.gsm} GSM` : null, p.size].filter(Boolean).join(', ')]));

/** Rows of a list or a report with each paper's size beside its name (two sizes of one paper have the same name) */
export const withSpecs = async <T>(ctx: Ctx, rows: T[], itemId: (r: T) => string | null | undefined): Promise<(T & { specification: string | null })[]> => {
  const specs = await paperSpecs(ctx, rows.map(itemId).filter((x): x is string => !!x));
  return rows.map((r) => ({ ...r, specification: specs.get(itemId(r) ?? '') || null }));
};
