import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql, SQL } from 'drizzle-orm';
import { paged } from '../../common/paging';
import { isDate } from '../../common/fields';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { qualified } from '../../db/sql-helpers';
import { categories, certificatesOfAnalysis, documents, items, paperTypes, processOptions, products, shippingLabels } from '../../db/schema';
import { SOB } from '../sales/order-flow-hooks';
import { SobService } from '../sales/sob.service';
import { DISPATCH_ORDERS_FROM, DispatchService, Scope } from './dispatch.service';
import { LooseLabel, looseLabelsFor, packingTextOf } from './domain/coa-packing';

/** The Certificate of Analysis's document type */
export const COA = 'COA';
/** dispatch (or SOB) → certificate in the document flow */
export const CERTIFIED_AS = 'certified_as';
/** The certificate's Printing Method when the SOB names none (its label type): the factory's own words */
export const COA_PRINTING_METHOD = 'dispatch.coa_printing_method';
/** Who may do what with a certificate (rights, never role names) */
export const COA_READ = 'coa_read';
export const COA_CREATE = 'coa_create';
export const COA_UPDATE = 'coa_update';
export const COA_DELETE = 'coa_delete';

/** The specification rows the certificate prints, in its order (the old team's COA_SPEC_ROWS) */
export const COA_SPEC_KEYS = ['dimension', 'paper', 'printingMethod', 'colour', 'pantone', 'coating', 'lamination', 'spotUv', 'foils', 'dieCut', 'dieCutEmboss', 'cutting', 'folding', 'emboss', 'pesting', 'backToBackPesting', 'windowPesting', 'binding'] as const;
export type CoaSpecs = Record<(typeof COA_SPEC_KEYS)[number], string>;

export interface CoaInput {
  sobId: string;
  dispatchId?: string | null;
  productName?: string | null;
  batchNo?: string | null;
  challanNo?: string | null;
  coaDate?: string | null;
  quantity?: string | null;
  coaData?: unknown;
}
export interface CoaChange { challanNo?: string | null; coaDate?: string | null; quantity?: string | null; coaData?: unknown }
export interface CoaListQuery { q?: string; client?: string; status?: string; sort?: string; page: number; limit: number }
export interface DispatchedProductsQuery { q?: string; client?: string; status?: string; fromDate?: string; page: number; limit: number }
/** May the caller do this at the certificate's company and plant (the controller's right check) */
export type CoaAuthorize = (org: { companyId: string; plantId: string }, right: string) => void;

/** A value as printed: none for empty, '-', 'no' (the old team's norm) */
const clean = (v: unknown) => {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
  return s === '-' ? '' : s;
};
const optional = (v: unknown, what: string, max: number) => {
  const s = clean(v);
  if (!s) return null;
  if (s.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return s;
};
/** A date as the screens send it ('2026-12-21', an ISO time, '' or '-'): its day, or none */
const dayOf = (v: unknown, what: string) => {
  const s = clean(v);
  if (!s) return null;
  const day = s.slice(0, 10);
  if (!isDate(day)) throw new DomainError(`${what} is a date like 2026-12-21`, 422);
  return day;
};
const batchOf = (v: unknown) => clean(v).split(',').map((b) => b.trim()).filter((b) => b && b !== '-').join(', ');
const MAX_DATA = 200_000;
/** What the certificate prints, as the screen keeps it (an object; its ids are the record's, not kept twice) */
const coaDataOf = (v: unknown): Record<string, unknown> => {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new DomainError('The certificate\'s data is an object', 422);
  const { _id: _a, id: _b, ...rest } = v as Record<string, unknown>;
  if (JSON.stringify(rest).length > MAX_DATA) throw new DomainError('The certificate\'s data is too large', 422);
  return rest;
};
const yes = (b: unknown) => (b ? 'Yes' : '');
const frontBack = (front: string, back: string, none: string) => {
  const parts = [front ? `Front: ${front}` : '', back ? `Back: ${back}` : ''].filter(Boolean);
  return parts.length ? parts.join(' | ') : none;
};
const NO_WORDS = ['no', 'none', 'false', '0'];

const scopeSql = (scope: Scope, company: SQL, plant: SQL) => (scope === 'all' ? sql`true`
  : sql`(${scope.companyIds.length ? sql`${company} in ${scope.companyIds}` : sql`false`} or ${scope.plantIds.length ? sql`${plant} in ${scope.plantIds}` : sql`false`})`);

/** The dispatch line statuses the list's Status filter asks for (the old team's words) */
const LINE_STATUS: Record<string, string> = { open: 'Open', partial: 'Partial', complete: 'Completed', completed: 'Completed', overrun: 'Completed (Extra)' };

/**
 * Certificates of Analysis (the old team's screen, 2026-12-21): a dispatched product line's (or an SOB's) client, PO,
 * invoice, product, batch and quantity, and per specification row what the SOB asked (its size, paper, colours,
 * coatings, laminations, foils, emboss, pasting, binding), the finding and a remark. Made by a person (a button), never
 * on a dispatch by itself. One live certificate per dispatch, SOB, product and batch (0355; made before it goes: per
 * SOB, product and batch): saving one of these again changes it (the old team's "repeated downloads never duplicate"). Completed (saved) → cancelled with a reason
 */
@Injectable()
export class CertificateOfAnalysisService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly dispatches: DispatchService,
    private readonly sobs: SobService,
  ) {}

  /** The names of these Process Options (coatings, laminations, emboss types, pasting, binding) */
  private async optionNames(ctx: Ctx, ids: string[]) {
    const wanted = [...new Set(ids.filter(Boolean))];
    if (!wanted.length) return new Map<string, string>();
    const rows = await ctx.tx.select({ id: processOptions.id, name: processOptions.name }).from(processOptions).where(inArray(processOptions.id, wanted));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async inkNames(ctx: Ctx, ids: string[]) {
    const wanted = [...new Set(ids.filter(Boolean))];
    if (!wanted.length) return new Map<string, string>();
    const rows = await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, wanted));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /**
   * What the certificate says, read only (the old team's certificate-of-analysis-details): from a dispatch (its lines
   * of this SOB and product: their batches and quantity, its invoice or challan and date) or from the SOB alone; the
   * header from the order, the specification from the SOB and the masters, the packing and shippers from the shipping
   * labels of those lines
   */
  async details(ctx: Ctx, ask: { dispatchId?: string | null; sobId?: string | null; productName?: string | null; batchNo?: string | null }) {
    const productAsked = clean(ask.productName).toLowerCase();
    const batchesAsked = batchOf(ask.batchNo).split(', ').filter(Boolean);
    const d = ask.dispatchId ? await this.dispatches.get(ctx, ask.dispatchId) : null;
    const sobId = ask.sobId ?? d?.lines.find((l) => !productAsked || l.productName.toLowerCase() === productAsked)?.sobId ?? null;
    if (!sobId) throw new DomainError('Say which SOB the certificate is for', 422);
    const sob = await this.sobs.get(ctx, sobId);
    const o = sob.order;
    const productLines = (d?.lines ?? []).filter((l) => l.sobId === sobId && (!productAsked || l.productName.toLowerCase() === productAsked));
    if (d && !productLines.length) throw new DomainError(`${d.number} carries nothing of ${sob.number}`, 422);
    const matched = productLines.find((l) => !batchesAsked.length || batchesAsked.some((b) => b.toLowerCase() === (l.batchNo ?? '').toLowerCase())) ?? productLines[0] ?? null;

    // Masters: the product's size, the category's measures, the paper type
    const [product] = await ctx.tx.select({ size: products.size }).from(products).where(eq(products.id, o.productId)).limit(1);
    const [category] = await ctx.tx.select({ dims: categories.sizeDimensions }).from(categories).where(eq(categories.id, o.categoryId)).limit(1);
    const [paper] = o.paperTypeId ? await ctx.tx.select({ name: paperTypes.name }).from(paperTypes).where(eq(paperTypes.id, o.paperTypeId)).limit(1) : [];
    const sides = [sob.front, sob.back];
    const names = await this.optionNames(ctx, [
      ...sides.flatMap((s) => [...(s?.coatingIds ?? []), ...(s?.laminationIds ?? [])]), ...(sob.embossTypeIds ?? []), sob.pestingId ?? '',
      ...(sob.bindingIds?.length ? sob.bindingIds : sob.bindingId ? [sob.bindingId] : []),
    ]);
    const inks = await this.inkNames(ctx, sides.flatMap((s) => s?.pantoneInkIds ?? []));
    const named = (ids: string[] | undefined, map: Map<string, string>) => (ids ?? []).map((id) => map.get(id) ?? '').filter(Boolean).join(', ');

    // Dimension: a flat product's L x B (a 3-measure category: boxes, catch covers, its L x B x H), in mm
    let size = clean(sob.sizeInMm) || clean(product?.size);
    if (size && (category?.dims ?? 2) !== 3) {
      const parts = size.split(/x/i).map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) size = `${parts[0]} x ${parts[1]}`;
    }
    const dimension = size ? (/\bmm\b/i.test(size) ? size : `${size} mm`) : '-';
    const paperText = [o.gsm ? `${o.gsm} GSM` : '', paper?.name ?? ''].filter(Boolean).join(' ') || '-';
    const colourOf = (s: typeof sob.front | undefined) => {
      if (!s) return '';
      const cmyk = (['c', 'm', 'y', 'k'] as const).filter((k) => s.colors?.[k]).map((k) => k.toUpperCase());
      const pantones = named(s.pantoneInkIds, inks);
      return [cmyk.length ? cmyk.join(', ') : '', pantones ? `Pantone: ${pantones}` : ''].filter(Boolean).join(' | ');
    };
    const foilOf = (s: typeof sob.front | undefined) => {
      const details = (s?.foilsDetails ?? []).map((x) => String(x ?? '').trim()).filter((x) => x && !NO_WORDS.includes(x.toLowerCase()));
      return details.length ? details.join(', ') : yes(s?.foils);
    };
    const printingMethod = clean(sob.labelType)
      || clean((await this.settings.get<string | null>(ctx, COA_PRINTING_METHOD, { companyId: sob.companyId, plantId: sob.plantId })).value) || '-';
    const specs: CoaSpecs = {
      dimension,
      paper: paperText,
      printingMethod,
      colour: frontBack(colourOf(sob.front), colourOf(sob.back), '-'),
      // The SOB keeps one list of Pantone inks a side: they print in Colour (no second list here)
      pantone: '-',
      coating: frontBack(named(sob.front?.coatingIds, names), named(sob.back?.coatingIds, names), 'NO'),
      lamination: frontBack(named(sob.front?.laminationIds, names), named(sob.back?.laminationIds, names), '-'),
      spotUv: frontBack(yes(sob.front?.spotUv), yes(sob.back?.spotUv), '-'),
      foils: frontBack(foilOf(sob.front), foilOf(sob.back), 'NO'),
      dieCut: sob.dieCut ? 'Yes' : '-',
      dieCutEmboss: sob.dieCutEmboss ? 'Yes' : '-',
      cutting: sob.cutting ? 'Yes' : '-',
      folding: sob.folding ? 'Yes' : '-',
      emboss: sob.emboss ? (named(sob.embossTypeIds ?? [], names) || 'Yes') : 'NO',
      pesting: (sob.pestingId && names.get(sob.pestingId)) || 'NO',
      backToBackPesting: sob.backToBackPesting ? 'Yes' : '-',
      windowPesting: sob.windowPesting ? 'Yes' : '-',
      binding: named(sob.bindingIds?.length ? sob.bindingIds : sob.bindingId ? [sob.bindingId] : [], names) || '-',
    };

    // The shipping labels of these lines (else, without a dispatch, of the product and batch): packing and shippers
    const labels = productLines.length ? await this.labelsOf(ctx, productLines)
      : await this.looseLabels(ctx, { companyId: sob.companyId, orderId: o.id, productId: o.productId, productName: o.productName ?? '' }, batchesAsked);
    const packing = packingTextOf(labels);
    const dispatchedQty = productLines.reduce((t, l) => t + l.dispatchQty, 0);
    // What went on the challan; before it goes, what its labels say
    const labelQty = labels.reduce((t, l) => t + (l.quantity ?? 0), 0);
    const quantity = productLines.length ? `${dispatchedQty} PCS` : labelQty > 0 ? String(labelQty) : '-';
    const lineBatches = [...new Set(productLines.map((l) => clean(l.batchNo)).filter(Boolean))];

    // The invoice made for the dispatch in the accounts software (0306), else its delivery challan, as the old team's
    const invoiceNo = d ? (d.invoiceNo || d.challanNo || '-') : '-';
    const date = d ? (d.invoiceNo ? d.invoiceDate : d.challanDate) ?? null : null;
    return {
      sobId: sob.id, sobNo: sob.number, dispatchId: d?.id ?? null, dispatchNo: d?.number ?? null, orderId: o.id, companyId: sob.companyId, plantId: sob.plantId,
      clientName: o.clientName || '-', poNo: o.poNo || d?.poNo || '-', poDate: o.poDate ?? null, invoiceNo, date,
      productName: matched?.productName || o.productName || '-',
      batchNo: lineBatches.length ? lineBatches.join(', ') : clean(matched?.batchNo) || batchesAsked.join(', '),
      quantity, packing: packing || '-', totalShipper: labels.length ? String(labels.reduce((t, l) => t + l.boxes, 0)) : '-',
      specs,
    };
  }

  /** Live labels of a product and batch made without a challan, since its order came in (an older order's are not its) */
  private async looseLabels(ctx: Ctx, of: { companyId: string; orderId: string; productId: string; productName: string }, batches: string[]): Promise<LooseLabel[]> {
    return ctx.tx.select({ packing: shippingLabels.packing, nos: shippingLabels.nos, bundle: shippingLabels.bundle, quantity: shippingLabels.quantity, boxes: shippingLabels.totalBoxes })
      .from(shippingLabels).where(and(eq(shippingLabels.status, 1), eq(shippingLabels.companyId, of.companyId), sql`${shippingLabels.dispatchLineId} is null`,
        sql`(${shippingLabels.productId} = ${of.productId} or (${shippingLabels.productId} is null and lower(trim(${shippingLabels.productName})) = ${of.productName.trim().toLowerCase()}))`,
        batches.length ? sql`lower(trim(coalesce(${shippingLabels.contact}, ''))) in ${batches.map((b) => b.trim().toLowerCase())}` : sql`trim(coalesce(${shippingLabels.contact}, '')) in ('', '-')`,
        sql`${shippingLabels.createdAt} >= (select x.created_at from documents x where x.id = ${of.orderId})`))
      .orderBy(sql`${shippingLabels.createdAt} desc`);
  }

  /**
   * The labels of these dispatched lines: those made for the line itself; for a line with none, those made without a
   * challan when it is certain they are its (looseLabelsFor). A line left without: none at all, so the certificate never
   * says the packing of a part as the whole's
   */
  private async labelsOf(ctx: Ctx, lines: { id: string; batchNo: string | null; dispatchQty: number }[]): Promise<LooseLabel[]> {
    const own = await ctx.tx.select({ lineId: shippingLabels.dispatchLineId, packing: shippingLabels.packing, nos: shippingLabels.nos, bundle: shippingLabels.bundle, quantity: shippingLabels.quantity, boxes: shippingLabels.totalBoxes })
      .from(shippingLabels).where(and(eq(shippingLabels.status, 1), inArray(shippingLabels.dispatchLineId, lines.map((l) => l.id)))).orderBy(sql`${shippingLabels.createdAt} desc`);
    const out: LooseLabel[] = [];
    for (const line of lines) {
      const mine = own.filter((l) => l.lineId === line.id);
      if (mine.length) { out.push(...mine); continue; }
      const [of] = (await ctx.tx.execute<{ company_id: string; order_id: string; product_id: string; product_name: string }>(sql`
        select d.company_id, o.id as order_id, o.product_id, p.name as product_name from dispatch_lines l join dispatches d on d.id = l.dispatch_id
          join orders_received o on o.id = l.order_id join products p on p.id = o.product_id where l.id = ${line.id}`)).rows;
      const loose = await this.looseLabels(ctx, { companyId: of.company_id, orderId: of.order_id, productId: of.product_id, productName: of.product_name }, line.batchNo ? [line.batchNo] : []);
      const others = loose.length ? (await ctx.tx.execute<{ quantity: number }>(sql`
        select l.quantity from dispatch_lines l join dispatches d on d.id = l.dispatch_id join documents x on x.id = d.id join orders_received o on o.id = l.order_id
        where l.id <> ${line.id} and d.company_id = ${of.company_id} and x.status = 'dispatched' and o.product_id = ${of.product_id}
          and lower(trim(coalesce(l.batch_name, ''))) = ${(line.batchNo ?? '').trim().toLowerCase()}
          and x.created_at >= (select y.created_at from documents y where y.id = ${of.order_id})
          and not exists (select 1 from shipping_labels s where s.dispatch_line_id = l.id and s.status = 1)`)).rows.map((r) => Number(r.quantity)) : [];
      const found = looseLabelsFor(loose, line.dispatchQty, others);
      if (!found) return [];
      out.push(...found);
    }
    return out;
  }

  /**
   * The dispatched product lines (the old team's dispatched-products): each dispatched dispatch's lines of one SOB and
   * product together, with their batches and quantity, newest first, leaving out those with a live certificate; the
   * clients for its filter. Searched by challan, PO, client, SOB, product, batch
   */
  async dispatchedProducts(ctx: Ctx, query: DispatchedProductsQuery, scope: Scope) {
    const empty = { ...paged([], 0, query), clients: [] as string[] };
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return empty;
    const inScope = scopeSql(scope, sql`d.company_id`, sql`d.plant_id`);
    const q = clean(query.q);
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const lineStatus = query.status && query.status !== 'all' ? LINE_STATUS[query.status.toLowerCase()] ?? query.status : null;
    const fromDate = query.fromDate && isDate(query.fromDate.slice(0, 10)) ? query.fromDate.slice(0, 10) : null;
    const where = sql.join([
      sql`dd.status = 'dispatched'`, sql`dl.sob_id is not null`, inScope,
      query.client && query.client !== 'all' ? sql`lower(cl.name) = lower(${query.client.trim()})` : sql`true`,
      lineStatus ? sql`dl.line_status = ${lineStatus}` : sql`true`,
      fromDate ? sql`d.challan_date >= ${fromDate}` : sql`true`,
      q ? sql`(d.challan_no ilike ${like} or coalesce(nullif(o.po_no, ''), d.po_no) ilike ${like} or cl.name ilike ${like} or sd.number ilike ${like} or dl.product_name ilike ${like} or dl.batch_name ilike ${like})` : sql`true`,
    ], sql` and `);
    const rows = (await ctx.tx.execute<Record<string, unknown>>(sql`
      with g as (
        select d.id as dispatch_id, dd.number as dispatch_no, (array_agg(dl.id order by dl.line_no))[1] as row_id, d.challan_no, d.invoice_no, d.challan_date, cl.name as client,
          coalesce(nullif(max(o.po_no), ''), d.po_no) as po_no, dl.sob_id, max(sd.number) as sob_no, min(dl.product_name) as product_name,
          coalesce(string_agg(distinct nullif(trim(dl.batch_name), ''), ', '), '') as batch_no,
          sum(dl.ordered)::int as ordered, max(dl.produced)::int as produced, sum(dl.already_dispatched)::int as already_disp, sum(dl.quantity)::int as dispatch_qty,
          sum(dl.balance)::int as balance, (array_agg(dl.line_status order by dl.line_no))[1] as status, d.created_at
        from dispatch_lines dl join dispatches d on d.id = dl.dispatch_id join documents dd on dd.id = d.id join clients cl on cl.id = d.client_id
          join orders_received o on o.id = dl.order_id join documents sd on sd.id = dl.sob_id
        where ${where}
        group by d.id, dd.number, cl.name, dl.sob_id, lower(dl.product_name)
      ), open as (
        select g.* from g where not exists (select 1 from certificates_of_analysis c where c.cancelled_at is null and c.sob_id = g.sob_id
          and lower(c.product_name) = lower(g.product_name) and lower(c.batch_no) = lower(g.batch_no)
          -- This dispatch's own, or one made before it went whose invoice number is this dispatch's
          and (c.dispatch_id = g.dispatch_id or (c.dispatch_id is null and lower(c.challan_no) in (lower(g.challan_no), lower(g.invoice_no)))))
      )
      select open.*, count(*) over ()::int as total from open order by created_at desc, challan_date desc, row_id limit ${query.limit} offset ${(query.page - 1) * query.limit}`)).rows;
    const total = rows.length ? Number(rows[0].total) : (query.page > 1 ? Number((await ctx.tx.execute<{ n: number }>(sql`
      select count(*)::int as n from (select 1 from dispatch_lines dl join dispatches d on d.id = dl.dispatch_id join documents dd on dd.id = d.id join clients cl on cl.id = d.client_id
        join orders_received o on o.id = dl.order_id join documents sd on sd.id = dl.sob_id where ${where} group by d.id, dl.sob_id, lower(dl.product_name)) x`)).rows[0]?.n ?? 0) : 0);
    const clients = (await ctx.tx.execute<{ name: string }>(sql`
      select distinct cl.name from dispatches d join documents dd on dd.id = d.id join clients cl on cl.id = d.client_id where dd.status = 'dispatched' and ${inScope} order by cl.name`)).rows.map((r) => r.name);
    return {
      ...paged(rows.map((r) => ({
        id: r.row_id as string, dispatchId: r.dispatch_id as string, dispatchNo: r.dispatch_no as string, challanNo: r.challan_no as string | null, challanDate: r.challan_date as string,
        client: r.client as string, poNo: (r.po_no as string | null) ?? '', sobId: r.sob_id as string, sobNo: r.sob_no as string, productName: r.product_name as string, batchNo: r.batch_no as string,
        ordered: Number(r.ordered), produced: Number(r.produced), alreadyDisp: Number(r.already_disp), dispatchQty: Number(r.dispatch_qty), uom: 'PCS', balance: Number(r.balance),
        status: r.status as string, createdAt: r.created_at,
      })), total, query),
      clients,
    };
  }

  /**
   * The SOBs a certificate may be made from before it goes (the old team's Create): not cancelled, with a completed
   * Job Sheet; their client, product, PO, the order's batches and what the completed sheets produce. Those booked from
   * the company's go-live day (setting dispatch.orders_from_date, as the Dispatch form's); none set: every one
   */
  async sobOptions(ctx: Ctx, query: { q?: string }, scope: Scope) {
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return [];
    const q = clean(query.q);
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const from = (await this.settings.get<string | null>(ctx, DISPATCH_ORDERS_FROM)).value;
    const rows = (await ctx.tx.execute<Record<string, unknown>>(sql`
      select s.id, sd.number as sob_no, cl.name as client, p.name as product, o.po_no, o.po_date, s.created_at,
        coalesce((select string_agg(b.name, ', ' order by b.line_no) from order_batches b where b.order_id = o.id), '') as batch_no,
        (select coalesce(sum(r.production_qty), 0)::int from job_sheet_rows r join job_sheets js on js.id = r.sheet_id join documents jd on jd.id = js.id
          where r.sob_id = s.id and js.completed_at is not null and jd.status <> 'cancelled') as qty
      from sales_order_bookings s join documents sd on sd.id = s.id join orders_received o on o.id = s.order_id
        join clients cl on cl.id = o.client_id join products p on p.id = o.product_id
      where sd.status <> 'cancelled' and ${scopeSql(scope, sql`s.company_id`, sql`s.plant_id`)}
        and exists (select 1 from job_sheet_rows r join job_sheets js on js.id = r.sheet_id join documents jd on jd.id = js.id
          where r.sob_id = s.id and js.completed_at is not null and jd.status <> 'cancelled')
        ${from && isDate(from) ? sql`and o.order_date >= ${from}` : sql``}
        ${q ? sql`and (sd.number ilike ${like} or cl.name ilike ${like} or p.name ilike ${like})` : sql``}
      order by s.created_at desc limit 1000`)).rows;
    return rows.map((r) => ({
      id: r.id as string, sobNo: r.sob_no as string, clientName: r.client as string, productName: r.product as string, poNo: (r.po_no as string | null) ?? '', poDate: r.po_date as string | null,
      batchNo: r.batch_no as string, qty: Number(r.qty), createdAt: r.created_at,
    }));
  }

  /** An SOB by its number, as the screens send it (none: not found) */
  async sobByNumber(ctx: Ctx, number: string) {
    const [row] = await ctx.tx.select({ id: documents.id }).from(documents)
      .where(and(eq(documents.docType, SOB), sql`lower(${documents.number}) = lower(${number.trim()})`)).limit(1);
    return row?.id ?? null;
  }

  /** The live certificate of this SOB, product and batch on this dispatch (none: made before it went), if any */
  private async liveOf(ctx: Ctx, sobId: string, productName: string, batchNo: string, dispatchId: string | null) {
    const [row] = await ctx.tx.select({ id: certificatesOfAnalysis.id }).from(certificatesOfAnalysis)
      .where(and(eq(certificatesOfAnalysis.sobId, sobId), sql`lower(${certificatesOfAnalysis.productName}) = lower(${productName})`, sql`lower(${certificatesOfAnalysis.batchNo}) = lower(${batchNo})`,
        sql`${certificatesOfAnalysis.dispatchId} is not distinct from ${dispatchId}::uuid`, sql`${certificatesOfAnalysis.cancelledAt} is null`)).limit(1);
    return row?.id ?? null;
  }

  /**
   * A certificate saved: a new one, or (one of this dispatch, SOB, product and batch is live) that one changed, as the old team's
   * save does. Its SOB not cancelled; from a dispatch, one that went with this SOB on it. `authorize` checks the right
   * (coa_create for a new one, coa_update for a change) at the SOB's company and plant
   */
  async save(ctx: Ctx, input: CoaInput, authorize: CoaAuthorize) {
    const sob = await this.sobs.get(ctx, input.sobId);
    const org = { companyId: sob.companyId, plantId: sob.plantId };
    if (sob.status === 'cancelled') throw new DomainError(`${sob.number} is cancelled: a certificate is made for a live SOB`, 409);
    const productName = sob.order.productName;
    const asked = clean(input.productName);
    if (asked && asked.toLowerCase() !== productName.toLowerCase()) throw new DomainError(`${sob.number} is for ${productName}, not ${asked}`, 422);
    let dispatchId: string | null = null;
    if (input.dispatchId) {
      const d = await this.dispatches.get(ctx, input.dispatchId);
      if (d.status !== 'dispatched') throw new DomainError(`${d.number} is ${d.status}: a certificate is made for a dispatched Dispatch`, 409);
      if (!d.lines.some((l) => l.sobId === sob.id)) throw new DomainError(`${d.number} carries nothing of ${sob.number}`, 422);
      dispatchId = d.id;
    }
    const batchNo = batchOf(input.batchNo);
    if (batchNo.length > 500) throw new DomainError('The batch numbers are at most 500 characters', 422);
    const values = {
      challanNo: optional(input.challanNo, 'The invoice number', 60), coaDate: dayOf(input.coaDate, 'The date'), quantity: optional(input.quantity, 'The quantity', 60), coaData: coaDataOf(input.coaData),
    };
    // One at a time per dispatch, SOB, product and batch: two saves of one never make two certificates
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`coa:${ctx.tenantId}:${sob.id}:${productName.toLowerCase()}:${batchNo.toLowerCase()}:${dispatchId ?? ''}`}, 0))`);
    const live = await this.liveOf(ctx, sob.id, productName, batchNo, dispatchId);
    if (live) {
      authorize(org, COA_UPDATE);
      return { ...(await this.update(ctx, live, values)), saved: 'updated' as const };
    }
    authorize(org, COA_CREATE);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: COA, companyId: sob.companyId, plantId: sob.plantId, from: { id: dispatchId ?? sob.id, relation: CERTIFIED_AS } });
    await ctx.tx.insert(certificatesOfAnalysis).values({
      id, tenantId: ctx.tenantId, companyId: sob.companyId, plantId: sob.plantId, dispatchId, orderId: sob.order.id, sobId: sob.id, clientId: sob.order.clientId,
      productName, batchNo, ...values, createdBy: ctx.userId,
    });
    return { ...(await this.get(ctx, id)), saved: 'created' as const };
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from certificates_of_analysis where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** A live certificate changed: its invoice number, date, quantity and what it prints (its SOB, product and batch stay) */
  async update(ctx: Ctx, id: string, change: CoaChange) {
    const before = await this.locked(ctx, id);
    if (before.status === 'cancelled') throw new DomainError(`${before.number} is cancelled: it is no longer changed`, 409);
    const next = {
      challanNo: change.challanNo !== undefined ? optional(change.challanNo, 'The invoice number', 60) : before.challanNo,
      coaDate: change.coaDate !== undefined ? dayOf(change.coaDate, 'The date') : before.coaDate,
      quantity: change.quantity !== undefined ? optional(change.quantity, 'The quantity', 60) : before.quantity,
      coaData: change.coaData !== undefined ? coaDataOf(change.coaData) : before.coaData,
    };
    const changes = diff(before as unknown as Record<string, unknown>, next, ['challanNo', 'coaDate', 'quantity', 'coaData']);
    if (!changes.length) return before;
    await ctx.tx.update(certificatesOfAnalysis).set({ ...next, updatedAt: new Date() }).where(eq(certificatesOfAnalysis.id, id));
    await this.audit.record(ctx, { docType: COA, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** Cancelled with a reason (never deleted): its SOB, product and batch may have a new one */
  async cancel(ctx: Ctx, id: string, reason: unknown) {
    const why = clean(reason);
    if (why.length < MIN_REASON) throw new DomainError(`Say why the certificate is cancelled (at least ${MIN_REASON} characters)`, 422);
    const c = await this.locked(ctx, id);
    if (c.status === 'cancelled') throw new DomainError(`${c.number} is already cancelled`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(certificatesOfAnalysis).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(certificatesOfAnalysis.id, id));
    return this.get(ctx, id);
  }

  private select(ctx: Ctx) {
    return ctx.tx.select({
      c: certificatesOfAnalysis,
      number: sql<string>`(select number from documents x where x.id = ${qualified(certificatesOfAnalysis.id)})`,
      status: sql<string>`(select status from documents x where x.id = ${qualified(certificatesOfAnalysis.id)})`,
      sobNo: sql<string>`(select number from documents x where x.id = ${qualified(certificatesOfAnalysis.sobId)})`,
      dispatchNo: sql<string | null>`(select number from documents x where x.id = ${qualified(certificatesOfAnalysis.dispatchId)})`,
      clientName: sql<string>`(select name from clients x where x.id = ${qualified(certificatesOfAnalysis.clientId)})`,
      poNo: sql<string | null>`(select po_no from orders_received x where x.id = ${qualified(certificatesOfAnalysis.orderId)})`,
      poDate: sql<string | null>`(select po_date::text from orders_received x where x.id = ${qualified(certificatesOfAnalysis.orderId)})`,
    }).from(certificatesOfAnalysis);
  }

  private shape(r: Awaited<ReturnType<CertificateOfAnalysisService['select']>>[number]) {
    const { c } = r;
    return {
      id: c.id, number: r.number, status: r.status, companyId: c.companyId, plantId: c.plantId, dispatchId: c.dispatchId, dispatchNo: r.dispatchNo, orderId: c.orderId,
      sobId: c.sobId, sobNo: r.sobNo, clientId: c.clientId, clientName: r.clientName, poNo: r.poNo, poDate: r.poDate, productName: c.productName, batchNo: c.batchNo,
      challanNo: c.challanNo, coaDate: c.coaDate, quantity: c.quantity, coaData: c.coaData, cancelledAt: c.cancelledAt, cancelReason: c.cancelReason,
      createdBy: c.createdBy, createdAt: c.createdAt, updatedAt: c.updatedAt,
    };
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await this.select(ctx).where(eq(certificatesOfAnalysis.id, id)).limit(1);
    if (!r) throw new DomainError('Certificate of Analysis not found', 404);
    return this.shape(r);
  }

  /**
   * The certificates of the caller's plants, newest first (or by ?sort=); live ones (status cancelled: the cancelled,
   * all: both); searched by number, SOB, client, PO, product, invoice, batch; one client's
   */
  async list(ctx: Ctx, query: CoaListQuery, scope: Scope) {
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return paged([], 0, query);
    const t = certificatesOfAnalysis;
    const q = clean(query.q);
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const status = clean(query.status).toLowerCase();
    const clientName = sql`(select name from clients x where x.id = ${qualified(t.clientId)})`;
    const sobNo = sql`(select number from documents x where x.id = ${qualified(t.sobId)})`;
    const number = sql`(select number from documents x where x.id = ${qualified(t.id)})`;
    const poNo = sql`(select po_no from orders_received x where x.id = ${qualified(t.orderId)})`;
    const where = and(
      scopeSql(scope, sql`${t.companyId}`, sql`${t.plantId}`),
      status === 'cancelled' ? sql`${t.cancelledAt} is not null` : status === 'all' ? undefined : sql`${t.cancelledAt} is null`,
      query.client && query.client !== 'all' ? sql`lower(${clientName}) = lower(${query.client.trim()})` : undefined,
      q ? sql`(${number} ilike ${like} or ${sobNo} ilike ${like} or ${clientName} ilike ${like} or ${poNo} ilike ${like} or ${t.productName} ilike ${like} or ${t.challanNo} ilike ${like} or ${t.batchNo} ilike ${like})` : undefined,
    );
    const SORTS: Record<string, SQL> = {
      createdAt: sql`${t.createdAt}`, updatedAt: sql`${t.updatedAt}`, number, sobNo, client: clientName, poNo, productName: sql`${t.productName}`,
      batchNo: sql`${t.batchNo}`, challanNo: sql`${t.challanNo}`, date: sql`${t.coaDate}`, challanDate: sql`${t.coaDate}`,
    };
    const asked = clean(query.sort).split(',')[0] ?? '';
    const column = SORTS[asked.replace(/^-/, '')];
    const order = column ? sql`${column} ${sql.raw(asked.startsWith('-') ? 'desc' : 'asc')} nulls last, ${t.createdAt} desc` : sql`${t.createdAt} desc`;
    const rows = await this.select(ctx).where(where).orderBy(order).limit(query.limit).offset((query.page - 1) * query.limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(t).where(where);
    return paged(rows.map((r) => this.shape(r)), Number(total), query);
  }
}
