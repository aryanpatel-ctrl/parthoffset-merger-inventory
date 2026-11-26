import { DEFAULT_PAYMENT_TERMS, DEFAULT_PAYMENT_TERMS_VALUE, QUOTE_VALIDITY_DAYS } from '../../../modules/purchasing/domain/payment-terms';
import { SettingsService } from '../../../core/settings/settings.service';
import { DEFAULT_GST } from '../../../modules/purchasing/domain/direct-po-rules';
import { Body, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { assertCan, Principal } from '../../../core/authz/authz';
import { hashOf } from '../../../core/links/secrets';
import { Env, ENV } from '../../../config/env';
import { Ctx, DbService } from '../../../db/db.service';
import { localToday, DEFAULT_TIME_ZONE } from '../../../common/local-dates';
import { companies, documents, items, materialRequisitions, mrLines, outboxEvents, quotes, rfqs, rfqSupplierLinks, suppliers } from '../../../db/schema';
import { MAIL_TRANSPORT, MailTransport } from '../../../integration/mail/mail-transport';
import { OutboundService } from '../../../integration/messaging/outbound.service';
import { RfqReminderService } from '../../../integration/messaging/rfq-reminders.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { PurchasingListsService } from '../../../modules/purchasing/purchasing-lists.service';
import { QuotationReviewService } from '../../../modules/purchasing/quotation-review.service';
import { QuoteExtensionService } from '../../../modules/purchasing/quote-extension.service';
import { QuoteInput, RfqInput, RfqService } from '../../../modules/purchasing/rfq.service';
import { assertUnitDecimals, unitOf } from '../../../modules/masters/domain/units';
import { ItemsService } from '../../../modules/masters/items.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, OldStatus, oldOk } from '../../compat-http';
import { platformId, platformIds } from '../../compat-ids';
import { dayOf, idIn, L, read, refId, run, sameCountUnit } from '../shared';
import { inr, quoteLineMessage, readyMrs, rfqLineMessage, rfqStatusQuery, WaitingLine, waitingRows } from './old-rfq';
import { EarlierQuotesView } from './earlier-quotes-view';
import { CompatRfqReader } from './rfq-reader';
import { inOldWords, notOnPlatform, num, text } from './util';

type Body = Record<string, unknown>;
type QuoteBodyLine = { rfqItemIndex?: unknown; rfqItemId?: unknown; quotedQty?: unknown; quantity?: unknown; unit?: unknown; rate?: unknown; gstPercent?: unknown; gstRate?: unknown; taxPercent?: unknown; discountPercent?: unknown; deliveryDays?: unknown; isAvailable?: unknown; itemName?: unknown };

const plural = (n: number, word = 'supplier') => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * A quote line's GST %: the screens send gstPercent; gstRate (the item master's name) and taxPercent (the PO form's)
 * are taken as the same. Given but not a number, or given twice as different figures, it is refused: a GST given is
 * never replaced by the default, which is only for a line that gives none
 */
export const quoteGstOf = (item: { gstPercent?: unknown; gstRate?: unknown; taxPercent?: unknown }, at: string, whenNone: number): number => {
  const given = (['gstPercent', 'gstRate', 'taxPercent'] as const).filter((k) => num(item[k]) !== undefined).map((k) => ({ k, v: num(item[k]) as number }));
  const bad = given.find((g) => !Number.isFinite(g.v));
  if (bad) throw new CompatError(400, `${at}: the GST % is to be a number (given ${bad.k} ${JSON.stringify(item[bad.k])})`);
  if (new Set(given.map((g) => g.v)).size > 1) throw new CompatError(400, `${at}: two different GST % given (${given.map((g) => `${g.k} ${g.v}`).join(', ')}): give one`);
  // None given: the item's own GST rate, else the company's setting (owner 2026-11-22: was a typed 18)
  return given[0]?.v ?? whenNone;
};
const WAITING_PAGE = 200;

/**
 * Vendor RFQs, as the current app's /admin/inventory/rfq routes (main:backend/modules/inventory/routes/vendorRFQ.routes.js),
 * on the platform's RfqService, QuotationReviewService and lists. Ids: an RFQ's, a supplier entry's (the supplier's:
 * the platform keeps one row per RFQ and supplier) and a quote's (its quote document's, kept by every revision) are the
 * legacy ids. Not on the platform: the RFQ's own select / undo / Send for PO (the quotation review chooses), releasing
 * or re-awarding an award, the buyer asking a supplier to extend a quote.
 */
@CompatController('inventory/rfq')
export class CompatRfqController {
  constructor(
    private readonly db: DbService,
    private readonly rfqs: RfqService,
    private readonly reviews: QuotationReviewService,
    private readonly lists: PurchasingListsService,
    private readonly items: ItemsService,
    private readonly reader: CompatRfqReader,
    private readonly earlier: EarlierQuotesView,
    private readonly reminders: RfqReminderService,
    private readonly extensions: QuoteExtensionService,
    private readonly outbound: OutboundService,
    @Inject(MAIL_TRANSPORT) private readonly mail: MailTransport,
    @Inject(ENV) private readonly env: Env,
    private readonly settings: SettingsService,
  ) {}

  private async owned(ctx: Ctx, who: Principal, id: unknown, permission: string) {
    const rfqId = await idIn(ctx.tx, rfqs, id, 'Vendor RFQ not found');
    const rfq = await this.rfqs.get(ctx, rfqId);
    // A draft deleted (its deletion flag) is not found, as in the current app
    if (rfq.deletedAt) throw new CompatError(404, 'Vendor RFQ not found');
    assertCan(who, permission, { companyId: rfq.companyId, plantId: rfq.plantId }, `work on ${rfq.number}`);
    return rfq;
  }

  /** Every waiting line (the platform's "Waiting to buy", one per MR line), read in pages of 200 */
  private async waitingLines(ctx: Ctx, who: Principal, query: Body): Promise<WaitingLine[]> {
    const out: WaitingLine[] = [];
    const q = text(query.search);
    for (let page = 1; page <= 50; page += 1) {
      const got = await this.lists.waitingToBuy(ctx, { q } as never, scopeOfAny(who, ['rfq_read']), { page, limit: WAITING_PAGE, offset: (page - 1) * WAITING_PAGE });
      out.push(...(got.data as unknown as WaitingLine[]));
      if (got.data.length < WAITING_PAGE) break;
    }
    return out;
  }

  /** An MR's lines per item type (the waiting rows' "N of M to buy") */
  private async lineTotals(ctx: Ctx, mrIds: string[]) {
    if (!mrIds.length) return new Map<string, number>();
    const rows = await ctx.tx.select({ mrId: mrLines.mrId, itemType: items.itemType, n: sql<number>`count(*)::int` }).from(mrLines).innerJoin(items, eq(items.id, mrLines.itemId))
      .where(inArray(mrLines.mrId, mrIds)).groupBy(mrLines.mrId, items.itemType);
    return new Map(rows.map((r) => [`${r.mrId}:${r.itemType}`, r.n]));
  }

  // ------------------------------------------------------------------ static routes first

  /** The MRs with lines to ask for (the Create RFQ form's MR picker): { data, pagination } */
  @Get('ready-for-rfq')
  @RequirePermission('rfq_read')
  async readyForRfq(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('MRs ready for RFQ retrieved successfully', await read(this.db, who, async (ctx) => {
      const lines = await this.waitingLines(ctx, who, query);
      const all = readyMrs(lines, await this.lineTotals(ctx, [...new Set(lines.map((l) => l.mrId))]));
      const page = Math.max(1, Number(query.page) || 1);
      const limit = Math.max(1, Math.min(1000, Number(query.limit) || 10));
      return { data: all.slice((page - 1) * limit, page * limit), pagination: { total: all.length, page, limit, pages: Math.ceil(all.length / limit), totalPages: Math.ceil(all.length / limit), hasNextPage: page * limit < all.length, hasPrevPage: page > 1 } };
    }));
  }

  /** Can the server email / WhatsApp suppliers now (the send dialogs and the Responses panel) */
  @Get('email-status')
  @RequirePermission('rfq_read')
  async emailStatus(@Auth() who: Principal) {
    return oldOk('Email status', await read(this.db, who, async (ctx) => {
      const emailOff = this.outbound.emailOff();
      const waOff = await this.outbound.whatsappOff(ctx);
      const publicUrl = this.env.PUBLIC_APP_URL ?? null;
      return {
        emailConfigured: !emailOff, fromEmail: emailOff ? null : this.mail.fromAddress, publicUrlConfigured: !!publicUrl, publicUrl, canEmail: !emailOff && !!publicUrl,
        whatsapp: { configured: !waOff, blocker: waOff, limitReached: !!waOff && /limit/i.test(waOff) }, canWhatsApp: !waOff,
      };
    }));
  }

  /** The RFQ page's KPI cards (vendorRFQ.service getStats), from the list's tab counts */
  @Get('stats')
  @RequirePermission('rfq_read')
  async stats(@Auth() who: Principal) {
    return oldOk('RFQ statistics retrieved successfully', await read(this.db, who, async (ctx) => {
      const { total, byStatus } = await this.lists.rfqCounts(ctx, { deleted: 'exclude' }, scopeOfAny(who, ['rfq_read']));
      const n = (k: string) => byStatus[k] ?? 0;
      const awaiting = n('awaiting');
      return {
        total, open: n('draft') + awaiting + n('quotes_in') + n('sent_for_review'), draft: n('draft'), awaitingQuotes: awaiting, quotesReceived: n('quotes_in'),
        // Chosen on the review, not on the RFQ (vendorRFQ_approve is not a platform right)
        vendorSelected: 0, poCreated: n('closed'), cancelled: n('cancelled'), sentForReview: n('sent_for_review') + n('closed'),
        awaitingQuotesOwn: awaiting, quotesReceivedOwn: n('quotes_in'), sent: awaiting, awaitingResponse: awaiting, pending: awaiting,
      };
    }));
  }

  /** One quotation (its current revision), as the current app's VendorQuote */
  @Get('quote/:quoteId')
  @RequirePermission('rfq_read')
  async quote(@Auth() who: Principal, @Param('quoteId') quoteId: string) {
    return oldOk('Supplier quote retrieved successfully', await read(this.db, who, async (ctx) => {
      const { rfq, supplierId } = await this.quoteOf(ctx, who, quoteId, 'rfq_read');
      const doc = await this.reader.rfqDoc(ctx, rfq.id, rfq);
      const entry = (doc.suppliers as Body[]).find((s) => s._id === L(supplierId));
      if (!entry?.quoteId) throw new CompatError(404, 'Supplier quote not found');
      return { ...(entry.quoteId as Body), vendorRFQ: { _id: doc._id, rfqNumber: doc.rfqNumber } };
    }));
  }

  /** The quote document (QT) a quote id stands for, its RFQ and supplier (any revision's id is taken too) */
  private async quoteOf(ctx: Ctx, who: Principal, quoteId: unknown, permission: string) {
    const raw = refId(quoteId) ?? '';
    let docId: string;
    try { docId = await platformId(ctx.tx, documents, raw, 'Supplier quote not found'); } catch {
      const revision = await platformId(ctx.tx, quotes, raw, 'Supplier quote not found');
      docId = (await ctx.tx.select({ docId: quotes.docId }).from(quotes).where(eq(quotes.id, revision)))[0].docId;
    }
    const [q] = await ctx.tx.select({ rfqId: quotes.rfqId, supplierId: quotes.supplierId, status: quotes.status }).from(quotes).where(eq(quotes.docId, docId)).orderBy(desc(quotes.revision)).limit(1);
    if (!q) throw new CompatError(404, 'Supplier quote not found');
    const rfq = await this.rfqs.get(ctx, q.rfqId);
    assertCan(who, permission, { companyId: rfq.companyId, plantId: rfq.plantId }, `work on ${rfq.number}`);
    return { rfq, supplierId: q.supplierId, docId, removed: q.status === 'removed' };
  }

  /** The current quote lines ({ rfqItemIndex, quotedQty, unit, rate, gstPercent … }) as the platform's (by RFQ line id) */
  private async quoteLines(ctx: Ctx, rfq: Awaited<ReturnType<RfqService['get']>>, list: unknown) {
    if (!Array.isArray(list) || !list.length) throw new CompatError(400, 'At least one item is required');
    const lines: QuoteInput['lines'] = [];
    const named: { itemName: string; quantity: number; unit: string }[] = [];
    // A line with no GST: its item's GST rate, else the purchasing setting (purchasing.default_gst_percent)
    const fallbackGst = (await this.settings.get<number>(ctx, DEFAULT_GST, { companyId: rfq.companyId, plantId: rfq.plantId })).value;
    const itemGst = new Map((await ctx.tx.select({ id: items.id, gstRate: items.gstRate }).from(items).where(inArray(items.id, [...new Set(rfq.lines.map((l) => l.itemId))])))
      .map((r) => [r.id, r.gstRate === null ? null : Number(r.gstRate)]));
    (list as QuoteBodyLine[]).forEach((item, position) => {
      // By the RFQ line's id (the quote form sends it), else its index, else the position
      const byId = refId(item.rfqItemId) ? rfq.lines.findIndex((l) => L(l.id) === String(refId(item.rfqItemId)).toLowerCase() || l.id === refId(item.rfqItemId)) : -1;
      const index = byId >= 0 ? byId : Number.isInteger(Number(item.rfqItemIndex)) && item.rfqItemIndex !== null && item.rfqItemIndex !== undefined ? Number(item.rfqItemIndex) : position;
      const line = rfq.lines[index];
      if (!line) throw new CompatError(400, `The quotation has an item (line ${index + 1}) that is not on ${rfq.number}.`);
      const quantity = num(item.quotedQty ?? item.quantity);
      if (item.isAvailable === false || !(Number(quantity) > 0)) return;
      lines.push({
        rfqLineId: line.id, quantity, uom: sameCountUnit(text(item.unit), line.askedUom) ?? line.askedUom, rate: Number(item.rate), gstPercent: quoteGstOf(item, line.itemName, itemGst.get(line.itemId) ?? fallbackGst),
        ...(num(item.discountPercent) !== undefined ? { discountPercent: num(item.discountPercent) } : {}), ...(num(item.deliveryDays) !== undefined ? { deliveryDays: num(item.deliveryDays) } : {}),
      });
      named.push({ itemName: line.itemName, quantity: line.askedQuantity, unit: line.askedUom });
    });
    if (!lines.length) throw new CompatError(400, 'The quotation offers none of the RFQ\'s items: enter a quantity and rate for at least one line');
    return { lines, named };
  }

  /** A quote refusal in the current app's words (more than asked, another unit) */
  private quoteWords(rfqNumber: string, named: { itemName: string; quantity: number; unit: string }[]) {
    return (message: string) => {
      const said = quoteLineMessage(message, rfqNumber, named);
      if (said !== message) return said;
      const unit = /^Quote line (\d+): \S+ asks in (\S+): quote in \S+ too \(given (\S+)\)$/.exec(message);
      if (unit) { const l = named[Number(unit[1]) - 1]; return l ? `${l.itemName}: ${rfqNumber} asks in ${unit[2]}; enter the quotation in ${unit[2]} too (it was entered in ${unit[3]}).` : null; }
      return null;
    };
  }

  /** A staff correction of a quotation: the platform records it as the supplier's next revision (its number kept) */
  @Put('quote/:quoteId')
  @RequirePermission('rfq_quote')
  @OldStatus({ 409: 400 })
  async updateQuote(@Auth() who: Principal, @Param('quoteId') quoteId: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const { rfq, supplierId, removed } = await this.quoteOf(ctx, who, quoteId, 'rfq_quote');
      if (removed) throw new CompatError(400, 'This quotation was removed: enter a new one for the supplier');
      const current = rfq.quotes.find((q) => q.supplierId === supplierId && q.status === 'current');
      if (!current) throw new CompatError(404, 'Supplier quote not found');
      const given = body.items !== undefined ? await this.quoteLines(ctx, rfq, body.items) : null;
      const lines = given?.lines ?? current.lines.map((l) => ({ rfqLineId: l.rfqLineId, quantity: l.quantity, uom: l.uom, rate: l.rate, gstPercent: l.gstPercent, discountPercent: l.discountPercent ?? 0, deliveryDays: l.deliveryDays ?? undefined }));
      const named = given?.named ?? current.lines.map((l) => { const rl = rfq.lines.find((x) => x.id === l.rfqLineId); return { itemName: rl?.itemName ?? '', quantity: rl?.askedQuantity ?? 0, unit: rl?.askedUom ?? '' }; });
      const input: QuoteInput = {
        supplierId, validUntil: dayOf(body.validUntil) ?? (current.validUntil as string), lines: lines as QuoteInput['lines'], discountPercent: current.discountPercent,
        freightCharges: num(body.freightCharges) ?? current.freightCharges, packingCharges: num(body.packingCharges) ?? current.packingCharges, otherCharges: num(body.otherCharges) ?? current.otherCharges,
      };
      await inOldWords(() => this.rfqs.recordQuote(ctx, rfq.id, input, who), this.quoteWords(rfq.number, named));
      const doc = await this.reader.rfqDoc(ctx, rfq.id);
      return (doc.suppliers as Body[]).find((s) => s._id === L(supplierId))?.quoteId as Body;
    });
    return oldOk('Supplier quote updated successfully', out);
  }

  // ------------------------------------------------------------------ the list and making an RFQ

  /** Make an RFQ for an MR's lines (by their index on the MR), sent to the suppliers chosen; Net 30 days unless chosen */
  @Post()
  @RequirePermission('rfq_create')
  @OldStatus({ 409: 400 })
  async create(@Auth() who: Principal, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const { input, named } = await this.rfqInput(ctx, body, true);
      const made = await inOldWords(() => this.rfqs.create(ctx, input as RfqInput, who), (m) => { const said = rfqLineMessage(m, named); return said !== m ? said : null; });
      return this.reader.rfqDoc(ctx, made.id);
    });
    return oldOk('Vendor RFQ created successfully', out);
  }

  /** The current app's RFQ body as the platform's RfqInput: lines by their MR line, the deadline as a day */
  private async rfqInput(ctx: Ctx, body: Body, creating: boolean, fallbackMrId?: string) {
    const input: RfqInput = {};
    const named: { itemName: string; unit: string; askedQuantity: number; askedUnit: string }[] = [];
    if (creating || body.items !== undefined) {
      const same = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
      // Each MR the lines are for (the RFQ's own MR; a line of another MR names it in its one source): its number and lines
      const mrs = new Map<string, { plantId: string; number: string; lines: { id: string; lineNo: number; itemId: string; itemName: string; itemType: string; stockUom: string }[] }>();
      const mrOf = async (value: unknown) => {
        const mrId = value === undefined && fallbackMrId ? fallbackMrId : await idIn(ctx.tx, materialRequisitions, value, 'Material Requisition not found');
        if (!mrs.has(mrId)) {
          const [mr] = await ctx.tx.select({ plantId: materialRequisitions.plantId, number: documents.number }).from(materialRequisitions).innerJoin(documents, eq(documents.id, materialRequisitions.id)).where(eq(materialRequisitions.id, mrId));
          const lines = await ctx.tx.select({ id: mrLines.id, lineNo: mrLines.lineNo, itemId: mrLines.itemId, itemName: items.name, itemType: items.itemType, stockUom: items.stockUom })
            .from(mrLines).innerJoin(items, eq(items.id, mrLines.itemId)).where(eq(mrLines.mrId, mrId)).orderBy(asc(mrLines.lineNo));
          mrs.set(mrId, { plantId: mr.plantId, number: mr.number ?? 'the MR', lines });
        }
        return mrs.get(mrId) as NonNullable<ReturnType<typeof mrs.get>>;
      };
      const header = await mrOf(body.materialRequisition);
      input.plantId = header.plantId;
      input.lines = [];
      for (const item of (Array.isArray(body.items) ? (body.items as Body[]) : [])) {
        // One RFQ line for several MRs' lines (the current form's "Combine with…", S5c): asked as one RFQ line per MR
        // line, each with its own quantity (SAP: an RFQ item references one requisition item), so every quote, award
        // and PO line counts against the MR line it is for
        const sources = Array.isArray(item.sources) ? (item.sources as Body[]) : [];
        for (const src of (sources.length ? sources : [undefined]) as (Body | undefined)[]) {
        const mr = src ? await mrOf(src.materialRequisition) : header;
        const name = String(item.itemName ?? '');
        const givenItem = refId(item.item);
        const rawIndex = src ? src.mrItemIndex : item.mrItemIndex;
        const index = rawIndex === null || rawIndex === undefined || rawIndex === '' ? null : Number(rawIndex);
        const lineId = refId(src ? src.mrItemId : item.mrItemId);
        const byId = lineId ? mr.lines.find((l) => L(l.id) === lineId.toLowerCase() || l.id === lineId) : undefined;
        let line = byId ?? (index !== null ? mr.lines[index] : mr.lines.find((l) => same(l.itemName, name) && (!item.itemType || l.itemType === item.itemType)));
        if (line && (index !== null || byId) && !same(line.itemName, name) && !(givenItem && (L(line.itemId) === givenItem.toLowerCase() || line.itemId === givenItem))) line = undefined;
        if (!line) {
          if (index !== null || lineId) throw new CompatError(400, `"${name}" is not the item on line ${(index ?? 0) + 1} of Material Requisition ${mr.number} (or that line does not exist). Load the items from the MR again.`);
          throw new CompatError(400, `"${name}" is not on Material Requisition ${mr.number}. An RFQ for an MR asks only for that MR's approved lines sent for RFQ; for another item, raise an advance purchase MR and send it for RFQ first.`);
        }
        const asked = Number(src ? src.quantity ?? item.quantity : item.quantity) || 0;
        const unitAsked = sameCountUnit(text(item.unit), line.stockUom) ?? line.stockUom;
        // Asked in another unit (by the Kg): no more decimals than that unit keeps (the stock figure is the platform's)
        if (!same(unitAsked, line.stockUom)) {
          try { assertUnitDecimals(asked, unitOf(unitAsked), `"${line.itemName}"`); } catch (e) { throw new CompatError(400, (e as Error).message); }
        }
        const inStock = same(unitAsked, line.stockUom) ? asked : await this.items.toStockUnits(ctx, line.itemId, asked, unitAsked);
        input.lines.push({ mrLineId: line.id, quantity: inStock, ...(same(unitAsked, line.stockUom) ? {} : { uom: unitAsked }) });
        named.push({ itemName: line.itemName, unit: line.stockUom, askedQuantity: asked, askedUnit: same(unitAsked, line.stockUom) ? line.stockUom : unitAsked });
        }
      }
    }
    if (creating || body.suppliers !== undefined) {
      const ids = (Array.isArray(body.suppliers) ? body.suppliers : []).map((s) => refId((s as Body)?.supplier ?? s));
      input.suppliers = await platformIds(ctx.tx, suppliers, ids, 'Supplier not found');
    }
    // A new RFQ with no terms or validity given: the plant's settings (owner 2026-11-22: were a typed net_30 and 30 days)
    const at = input.plantId ? { plantId: input.plantId } : {};
    if (creating || body.paymentTerms !== undefined) input.paymentTerms = (text(body.paymentTerms) ?? (creating ? (await this.settings.get<string>(ctx, DEFAULT_PAYMENT_TERMS, at)).value || DEFAULT_PAYMENT_TERMS_VALUE : null));
    if (body.deliveryTerms !== undefined) input.deliveryTerms = text(body.deliveryTerms) ?? null;
    if (body.validUntil !== undefined) input.quoteDeadline = dayOf(body.validUntil);
    if (body.quotationValidity !== undefined) input.validityDays = num(body.quotationValidity) ?? null;
    else if (creating) input.validityDays = (await this.settings.get<number>(ctx, QUOTE_VALIDITY_DAYS, at)).value ?? null;
    if (body.remarks !== undefined || body.specialInstructions !== undefined) input.remarks = [text(body.remarks), text(body.specialInstructions)].filter(Boolean).join('\n') || null;
    return { input, named };
  }

  /**
   * The RFQ list (VendorRFQPage, CancelledRecords): ?rfqStatus=<csv of the current codes>&inReview=exclude&search&
   * supplierId&fromDate&toDate&page&limit. "waiting_for_rfq" (and the list without rfqStatus) also gives the "Waiting to
   * buy" rows (one per MR and item type), first, as the current app with a column chosen
   */
  @Get()
  @RequirePermission('rfq_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('Vendor RFQs retrieved successfully', await read(this.db, who, async (ctx) => {
      // Cancelled Records (?status=deleted): the platform keeps every RFQ; deleting one cancels it, so these are the cancelled ones
      const deleted = ['deleted', '2', '0'].includes(String(query.status ?? ''));
      const { statuses, waiting } = deleted ? { statuses: ['cancelled'], waiting: false } : rfqStatusQuery(query.rfqStatus);
      const page = Math.max(1, Math.floor(Number(query.page) || 1));
      const limit = Math.max(1, Math.min(100000, Math.floor(Number(query.limit) || 10)));
      const skip = (page - 1) * limit;
      const filtered = !!(query.supplierId || query.fromDate || query.toDate);
      const lines = waiting && !filtered ? await this.waitingLines(ctx, who, query) : [];
      const wRows = waitingRows(lines, await this.lineTotals(ctx, [...new Set(lines.map((l) => l.mrId))]));
      // An order-increase MR's row: "Order increase · from <the main MR's RFQ>", as the current app
      await this.earlier.waitingRows(ctx, wRows, new Map(lines.filter((l) => l.mrType === 'supplementary').map((l) => [`${L(l.mrId)}:${l.itemType}`, l.mrId])));
      const rfqQuery = {
        // Drafts deleted (their deletion flag) are not in the current app's lists
        deleted: 'exclude',
        ...(text(query.search) ? { q: text(query.search) } : {}),
        ...(query.supplierId ? { supplierId: await idIn(ctx.tx, suppliers, query.supplierId, 'Supplier not found') } : {}),
        ...(query.fromDate ? { fromDate: dayOf(query.fromDate) } : {}), ...(query.toDate ? { toDate: dayOf(query.toDate) } : {}),
        ...(statuses ? { status: statuses.join(',') } : {}),
      } as never;
      const wantRfqs = statuses === null || statuses.length > 0;
      const scope = scopeOfAny(who, ['rfq_read']);
      const pageW = wRows.slice(skip, skip + limit);
      let rfqRows: Body[] = [];
      let rfqTotal = 0;
      if (wantRfqs) {
        const offset = Math.max(0, skip - wRows.length);
        let left = limit - pageW.length;
        let at = offset;
        const got = [];
        do {
          const chunk = await this.lists.rfqs(ctx, rfqQuery, scope, { page: 1, limit: Math.max(1, Math.min(200, left || 1)), offset: at });
          rfqTotal = chunk.pagination.total;
          if (left > 0) got.push(...chunk.data);
          at += chunk.data.length;
          left -= chunk.data.length;
          if (!chunk.data.length) break;
        } while (left > 0);
        rfqRows = (await this.reader.listRows(ctx, got as never)).map((r) => (deleted ? { ...r, status: 2 } : r));
      }
      const total = wRows.length + rfqTotal;
      return { data: [...pageW, ...rfqRows], pagination: { page, limit, total, waiting: wRows.length, pages: Math.ceil(total / limit), totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 } };
    }));
  }

  // ------------------------------------------------------------------ one RFQ

  @Get(':id')
  @RequirePermission('rfq_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Vendor RFQ retrieved successfully', await read(this.db, who, async (ctx) => this.reader.rfqDoc(ctx, (await this.owned(ctx, who, id, 'rfq_read')).id)));
  }

  /** A draft edited (lines, suppliers, terms); the CancelledRecords "revoke" (status back to 1) is not on the platform */
  @Put(':id')
  @RequirePermission('rfq_create')
  @OldStatus({ 409: 400 })
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const keys = Object.keys(body || {});
    if (keys.length && keys.every((k) => k === 'status')) notOnPlatform('Restoring a cancelled RFQ', 'make a new RFQ from the MR');
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_create');
      const { input, named } = await this.rfqInput(ctx, body || {}, false, (await this.reader.lines(ctx, rfq))[0]?.mrId);
      delete input.plantId;
      await inOldWords(() => this.rfqs.update(ctx, rfq.id, input), (m) => { const said = rfqLineMessage(m, named); return said !== m ? said : null; });
      return this.reader.rfqDoc(ctx, rfq.id);
    });
    return oldOk('Vendor RFQ updated successfully', out);
  }

  /** Delete (the list's and a draft's): the platform keeps every RFQ, so it is cancelled with the reason */
  @Delete(':id')
  @RequirePermission('rfq_create')
  @OldStatus({ 409: 400 })
  async remove(@Auth() who: Principal, @Param('id') id: string, @Query('reason') reason: string, @Body() body: Body) {
    const why = text(reason) ?? text(body?.reason) ?? 'Deleted by the buyer';
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_create');
      // A draft: deleted (kept with its deletion flag, S5c); a sent RFQ: cancelled with the reason, as before
      if (rfq.status === 'draft') {
        await this.rfqs.deleteDraft(ctx, rfq.id, why);
        return { _id: L(rfq.id), rfqNumber: rfq.number, status: 2 };
      }
      await this.rfqs.cancel(ctx, rfq.id, why.length >= 5 ? why : `Deleted: ${why}`);
      return this.reader.rfqDoc(ctx, rfq.id);
    });
    return oldOk('Vendor RFQ deleted successfully', out);
  }

  /** Cancel with the reason (the need goes back to the MR); refused once a PO was made from it */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('rfq_create')
  @OldStatus({ 409: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_create');
      await inOldWords(() => this.rfqs.cancel(ctx, rfq.id, String(body?.reason ?? '')), (m) => {
        if (rfq.status === 'closed') return `${rfq.number} already has a purchase order. Cancel the purchase order instead.`;
        if (rfq.status === 'sent_for_review') return `${rfq.number} is in Quotation Review: the reviewer cancels the review or sends it back first.`;
        return /^A reason is required|needs at least/.test(m) ? 'Give the reason for cancelling the RFQ (at least 5 characters).' : null;
      });
      return this.reader.rfqDoc(ctx, rfq.id);
    });
    return oldOk('Vendor RFQ cancelled', out);
  }

  /** Sent to the suppliers: each gets its own quote link (the platform emails / WhatsApps it wherever the supplier can be reached) */
  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400 })
  async send(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const via = text(body?.sendVia) ?? 'manual';
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_send');
      const sent = await this.rfqs.send(ctx, rfq.id, who);
      return { ...(await this.reader.rfqDoc(ctx, rfq.id)), sending: via === 'manual' ? 0 : sent.links.length };
    });
    const n = Number(out.sending);
    return oldOk(n ? `RFQ sent. Sending it to ${plural(n)} now; each one's status shows below.` : 'RFQ marked as sent. Share the quotation links with the suppliers.', out);
  }

  /** Reminders to the suppliers who have not answered (entryIds: some of them), where each was reached */
  @Post(':id/remind')
  @HttpCode(200)
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400 })
  async remind(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_send');
      const supplierIds = Array.isArray(body?.entryIds) && body.entryIds.length ? await platformIds(ctx.tx, suppliers, body.entryIds, 'Supplier not found') : undefined;
      const r = await this.reminders.remind(ctx, who, rfq.id, { supplierIds });
      return { sent: r.queued, failed: r.refused, results: r.results.map((x) => ({ entryId: L(x.supplierId), supplierName: x.supplierName, success: x.queued, ...(x.error ? { error: x.error } : {}) })) };
    });
    return oldOk(out.failed ? `Reminder sent to ${plural(out.sent)}; ${out.failed} not sent.` : `Reminder sent to ${plural(out.sent)}.`, out);
  }

  /** The quote deadline changed (validUntil: a date and time; the platform keeps the day); the suppliers told unless notifySuppliers is false */
  @Patch(':id/deadline')
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400 })
  async deadline(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_send');
      if (!body?.validUntil) throw new CompatError(400, 'New deadline is required');
      const changed = await this.rfqs.changeDeadline(ctx, rfq.id, { quoteDeadline: dayOf(body.validUntil), reason: body.reason ?? null, notifySuppliers: body.notifySuppliers }, who);
      return { ...(await this.reader.rfqDoc(ctx, rfq.id)), notified: changed.notified.length ? { sent: changed.notified.length, failed: 0, suppliers: changed.notified } : null };
    });
    const n = out.notified as { sent: number } | null;
    return oldOk(n ? `Deadline updated and ${plural(n.sent)} informed.` : 'Deadline updated.', out);
  }

  /** Suppliers added after sending (each with its own quote link); validUntil: a new deadline (needed once it passed) */
  @Post(':id/suppliers')
  @HttpCode(200)
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400 })
  async addSuppliers(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_send');
      const list = Array.isArray(body?.supplierIds) ? body.supplierIds : [];
      if (!list.length) throw new CompatError(400, 'Choose at least one supplier');
      const ids = await platformIds(ctx.tx, suppliers, list, 'Supplier not found');
      const added: string[] = [];
      for (const [i, supplierId] of ids.entries()) {
        const r = await this.rfqs.addSupplier(ctx, rfq.id, supplierId, i === 0 && body.validUntil ? (dayOf(body.validUntil) as string) : undefined, { deadlineReason: body.deadlineReason ?? null, notifyExisting: body.notifyExisting });
        added.push(r.links[0]?.supplierName ?? '');
      }
      const via = text(body.sendVia) ?? 'email';
      return { added, sending: via === 'manual' ? 0 : added.length, email: null, rfq: await this.reader.rfqDoc(ctx, rfq.id) };
    });
    return oldOk(out.sending ? `${out.added.join(', ')} added. Sending the RFQ to ${plural(out.sending)} now; the status shows below.` : `${out.added.join(', ')} added to the RFQ.`, out);
  }

  /** A supplier no longer asked (its link stops at once); the reason is required on the platform */
  @Post(':id/suppliers/:entryId/withdraw')
  @HttpCode(200)
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400, 404: 400 })
  async withdraw(@Auth() who: Principal, @Param('id') id: string, @Param('entryId') entryId: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_send');
      const supplierId = await idIn(ctx.tx, suppliers, entryId, 'Supplier not found on this RFQ');
      const name = rfq.suppliers.find((s) => s.supplierId === supplierId)?.name ?? 'The supplier';
      await inOldWords(() => this.rfqs.withdrawSupplier(ctx, rfq.id, supplierId, String(body?.reason ?? '')), (m) => (/reason is required/.test(m) ? 'Give the reason for withdrawing the supplier.' : null));
      return { supplierName: name, email: null, rfq: await this.reader.rfqDoc(ctx, rfq.id) };
    });
    return oldOk(`${out.supplierName} was withdrawn from the RFQ.`, out);
  }

  /** The supplier's quote link sent again: on the platform always a new link (the earlier one stops), by email and WhatsApp where it can be reached */
  private resendLink(who: Principal, id: string, entryId: string) {
    return run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_send');
      const supplierId = await idIn(ctx.tx, suppliers, entryId, 'Supplier not found on this RFQ');
      const r = await this.rfqs.resendLink(ctx, rfq.id, supplierId, who);
      const link = r.links[0];
      return { supplierName: link.supplierName, email: link.email, url: this.urlOf(link.linkPath), expiresAt: link.expiresAt, rfq: await this.reader.rfqDoc(ctx, rfq.id) };
    });
  }

  private urlOf(linkPath: string) {
    return this.env.PUBLIC_APP_URL ? `${this.env.PUBLIC_APP_URL.replace(/\/+$/, '')}${linkPath}` : linkPath;
  }

  @Post(':id/suppliers/:entryId/resend')
  @HttpCode(200)
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400 })
  async resend(@Auth() who: Principal, @Param('id') id: string, @Param('entryId') entryId: string) {
    const out = await this.resendLink(who, id, entryId);
    return oldOk(out.email ? `RFQ emailed to ${out.supplierName} (${out.email})` : `A new quotation link was created for ${out.supplierName}. Share it with the supplier.`, out);
  }

  @Post(':id/suppliers/:entryId/regenerate-link')
  @HttpCode(200)
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400 })
  async regenerate(@Auth() who: Principal, @Param('id') id: string, @Param('entryId') entryId: string) {
    const out = await this.resendLink(who, id, entryId);
    return oldOk('A new quotation link was created. The previous link no longer works.', { ...out, email: out.email ? { success: true, email: out.email } : null });
  }

  /** On WhatsApp: the platform sends the supplier's (new) quote link on every channel it can reach it on; refused while WhatsApp is off */
  @Post(':id/suppliers/:entryId/whatsapp')
  @HttpCode(200)
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400 })
  async whatsapp(@Auth() who: Principal, @Param('id') id: string, @Param('entryId') entryId: string) {
    const off = await read(this.db, who, (ctx) => this.outbound.whatsappOff(ctx));
    if (off) throw new CompatError(400, off);
    const out = await this.resendLink(who, id, entryId);
    return oldOk(`RFQ sent on WhatsApp to ${out.supplierName}`, out);
  }

  /**
   * The supplier's quote link as it was last sent, while it still works: the platform keeps only its hash, the raw link
   * is in the event that announced it (RFQ.quote_link); a link that no longer works is not shown (Replace link)
   */
  @Get(':id/suppliers/:entryId/link')
  @RequirePermission('rfq_send')
  async link(@Auth() who: Principal, @Param('id') id: string, @Param('entryId') entryId: string) {
    return oldOk('Quotation link', await read(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_send');
      const supplierId = await idIn(ctx.tx, suppliers, entryId, 'Supplier not found on this RFQ');
      const name = rfq.suppliers.find((s) => s.supplierId === supplierId)?.name ?? 'the supplier';
      const events = await ctx.tx.select({ payload: outboxEvents.payload }).from(outboxEvents)
        .where(and(eq(outboxEvents.docId, rfq.id), eq(outboxEvents.type, 'RFQ.quote_link'), sql`${outboxEvents.payload}->>'supplierId' = ${supplierId}`)).orderBy(desc(outboxEvents.seq)).limit(1);
      const linkPath = (events[0]?.payload as { linkPath?: string } | undefined)?.linkPath;
      const token = linkPath?.split('/').filter(Boolean).pop();
      const [live] = token ? await ctx.tx.select({ expiresAt: rfqSupplierLinks.expiresAt }).from(rfqSupplierLinks)
        .where(and(eq(rfqSupplierLinks.rfqId, rfq.id), eq(rfqSupplierLinks.supplierId, supplierId), eq(rfqSupplierLinks.tokenHash, hashOf(token)), isNull(rfqSupplierLinks.revokedAt))).limit(1) : [];
      if (!linkPath || !live || live.expiresAt.getTime() <= Date.now()) throw new CompatError(400, `The quotation link of ${name} no longer works: create a new one (Replace link).`);
      return { supplierName: name, url: this.urlOf(linkPath), expiresAt: live.expiresAt, publicUrlConfigured: !!this.env.PUBLIC_APP_URL };
    }));
  }

  /** A quote recorded by the buyer (by phone / letter): { supplier, validUntil, items: [{ rfqItemIndex, quotedQty, unit, rate, gstPercent }], charges } */
  @Post(':id/quote')
  @HttpCode(200)
  @RequirePermission('rfq_quote')
  @OldStatus({ 409: 400 })
  async recordQuote(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_quote');
      if (!body?.supplier) throw new CompatError(400, 'Supplier ID is required');
      const supplierId = await idIn(ctx.tx, suppliers, body.supplier, 'Supplier is not in the RFQ supplier list');
      if (!rfq.suppliers.some((s) => s.supplierId === supplierId)) throw new CompatError(400, 'Supplier is not in the RFQ supplier list');
      if (!body.validUntil) throw new CompatError(400, 'Quote valid until date is required');
      const { lines, named } = await this.quoteLines(ctx, rfq, body.items);
      const input: QuoteInput = {
        supplierId, validUntil: dayOf(body.validUntil) as string, lines,
        ...(num(body.freightCharges) !== undefined ? { freightCharges: num(body.freightCharges) } : {}), ...(num(body.packingCharges) !== undefined ? { packingCharges: num(body.packingCharges) } : {}),
        ...(num(body.otherCharges) !== undefined ? { otherCharges: num(body.otherCharges) } : {}), ...(num(body.discountPercent) !== undefined ? { discountPercent: num(body.discountPercent) } : {}),
      };
      await inOldWords(() => this.rfqs.recordQuote(ctx, rfq.id, input, who), this.quoteWords(rfq.number, named));
      const doc = await this.reader.rfqDoc(ctx, rfq.id);
      const quote = (doc.suppliers as Body[]).find((s) => s._id === L(supplierId))?.quoteId as { quoteNumber?: string } | undefined;
      // Already past its validity when entered: recorded (the supplier's real offer) with the current app's warning
      const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, rfq.companyId));
      const day = input.validUntil;
      const warning = day < localToday(c?.timeZone ?? DEFAULT_TIME_ZONE)
        ? `${quote?.quoteNumber ?? 'The quotation'} is already past its validity (valid until ${new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC' })}): it cannot be awarded until the supplier extends it.`
        : undefined;
      return { rfq: doc, quote, ...(warning ? { warning } : {}) };
    });
    const total = (out.quote as { grandTotal?: number } | undefined)?.grandTotal;
    return oldOk(out.warning ? `Supplier quote recorded. ${out.warning}` : `Supplier quote recorded successfully${total !== undefined ? ` (${inr(total)})` : ''}`, out);
  }

  /** A recorded quotation removed (wrong figures), with the reason: the supplier waits for a quote again */
  @Post(':id/quotes/:quoteId/remove')
  @HttpCode(200)
  @RequirePermission('rfq_quote')
  @OldStatus({ 409: 400, 404: 400 })
  async removeQuote(@Auth() who: Principal, @Param('id') id: string, @Param('quoteId') quoteId: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_quote');
      const q = await this.quoteOf(ctx, who, quoteId, 'rfq_quote');
      if (q.rfq.id !== rfq.id) throw new CompatError(404, 'Supplier quote not found on this RFQ');
      await inOldWords(() => this.rfqs.removeQuote(ctx, rfq.id, q.supplierId, String(body?.reason ?? '')), (m) => {
        if (/reason/i.test(m)) return 'Give the reason for removing the quotation (at least 5 characters).';
        if (rfq.status === 'closed') return `A supplier is already selected on ${rfq.number}: undo the selection first, then remove the quotation.`;
        if (rfq.status === 'sent_for_review') return `${rfq.number} is in Quotation Review: quotes and suppliers cannot change until the reviewer sends it back.`;
        return null;
      });
      return this.reader.rfqDoc(ctx, rfq.id);
    });
    return oldOk('Quotation removed: the supplier is waiting for a quote again', out);
  }

  /**
   * A validity extension the supplier confirmed: on the platform an extension is the supplier's request (from its quote
   * link) that the buyer accepts; with one open for this quote it is accepted (validUntil, note), else not on the platform
   */
  @Post(':id/quotes/:quoteId/extend')
  @HttpCode(200)
  @RequirePermission('rfq_quote')
  @OldStatus({ 409: 400, 404: 400 })
  async extend(@Auth() who: Principal, @Param('id') id: string, @Param('quoteId') quoteId: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_quote');
      const q = await this.quoteOf(ctx, who, quoteId, 'rfq_quote');
      const [open] = (await ctx.tx.execute<{ id: string }>(sql`select id from quote_extension_requests where quote_doc_id = ${q.docId} and status = 'pending' limit 1`)).rows;
      // A request waiting: accepted; none: the buyer records the extension the supplier gave (with what he noted)
      if (open) await this.extensions.accept(ctx, who, rfq.id, open.id, { validUntil: dayOf(body?.validUntil) ?? undefined, note: body?.note ?? undefined });
      else await this.extensions.extendByBuyer(ctx, who, rfq.id, q.docId, { validUntil: dayOf(body?.validUntil) ?? undefined, note: body?.note ?? body?.reason ?? undefined });
      return this.reader.rfqDoc(ctx, rfq.id);
    });
    return oldOk('Quotation validity extended', out);
  }

  /**
   * The buyer asking the supplier to extend its quotation (S5c, the current app's "Ask to extend validity (email)"):
   * an email with its quote link, where the supplier asks for the new date; { reason }. Email off: the current app's
   * "Could not email …" refusal (confirm another way and record the extension here)
   */
  @Post(':id/quotes/:quoteId/request-extension')
  @HttpCode(200)
  @RequirePermission('rfq_quote')
  @OldStatus({ 409: 400, 404: 400, 422: 400 })
  async requestExtension(@Auth() who: Principal, @Param('id') id: string, @Param('quoteId') quoteId: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_quote');
      const q = await this.quoteOf(ctx, who, quoteId, 'rfq_quote');
      const off = this.outbound.emailOff();
      if (off) {
        const name = rfq.suppliers.find((x) => x.supplierId === q.supplierId)?.name ?? 'the supplier';
        throw new CompatError(400, `Could not email ${name}: ${off}. Confirm with the supplier another way and record the extension here.`);
      }
      const asked = await inOldWords(() => this.extensions.askSupplier(ctx, who, rfq.id, q.docId, { reason: body?.reason }), () => null);
      return { emailed: asked.email, supplierName: asked.supplierName };
    });
    return oldOk(`Extension request emailed to ${out.supplierName}`, out);
  }

  /** The RFQ's last step: its quotes to the quotation review, where the reviewer chooses ({ remarks }) */
  @Post(':id/send-for-review')
  @RequirePermission('rfq_send')
  @OldStatus({ 409: 400 })
  async sendForReview(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const cs = await run(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_send');
      const review = await inOldWords(() => this.reviews.sendRfqForReview(ctx, rfq.id, who, body?.remarks ?? body?.remark), (m) => {
        if (/has no quote to review yet/.test(m)) return `No quotation is recorded on ${rfq.number} yet: record at least one before sending it for Quotation Review.`;
        if (rfq.status === 'draft') return `It cannot be sent for Quotation Review: ${rfq.number} has not been sent to suppliers yet.`;
        if (rfq.status === 'cancelled') return `It cannot be sent for Quotation Review: ${rfq.number} is cancelled.`;
        if (rfq.status === 'closed') return `It cannot be sent for Quotation Review: ${rfq.number} already has its purchase orders.`;
        if (rfq.status === 'sent_for_review') return `${rfq.number} is already in Quotation Review.`;
        return null;
      });
      return (await this.reader.csAnswer(ctx, review.id, who)).cs as Body;
    });
    return oldOk(`Sent for Quotation Review ${cs.csNumber}${Number(cs.version) > 1 ? ` (version ${cs.version})` : ''}: the reviewer selects the supplier`, cs);
  }

  // ------------------------------------------------------------------ the RFQ's own award: the quotation review's on the platform

  private async reviewOnly(who: Principal, id: string): Promise<never> {
    const words = await read(this.db, who, async (ctx) => {
      const rfq = await this.owned(ctx, who, id, 'rfq_read');
      const review = await this.reader.liveReview(ctx, rfq.id);
      return `On ${rfq.number} the supplier is selected in Quotation Review: send it for review${review ? ` (${review.number})` : ''}.`;
    });
    throw new CompatError(400, words);
  }

  @Post(':id/select-quote')
  @HttpCode(200)
  @RequirePermission('rfq_read')
  async selectQuote(@Auth() who: Principal, @Param('id') id: string) { return this.reviewOnly(who, id); }

  @Post(':id/undo-selection')
  @HttpCode(200)
  @RequirePermission('rfq_read')
  async undoSelection(@Auth() who: Principal, @Param('id') id: string) { return this.reviewOnly(who, id); }

  @Post(':id/generate-po')
  @HttpCode(200)
  @RequirePermission('rfq_read')
  async generatePo(@Auth() who: Principal, @Param('id') id: string) { return this.reviewOnly(who, id); }

  /**
   * Releasing / re-awarding an open award after its PO failed: on the RFQ page only without a quotation review; with
   * one (always on the platform) the reviewer decides on the review (S5c: /quotation-review/:id/reaward, drop-award)
   */
  @Get(':id/fallback-options')
  @RequirePermission('rfq_read')
  async fallbackOptions(@Auth() who: Principal, @Param('id') id: string) { return this.reviewOnly(who, id); }

  @Post(':id/reaward')
  @HttpCode(200)
  @RequirePermission('rfq_read')
  async reaward(@Auth() who: Principal, @Param('id') id: string) { return this.reviewOnly(who, id); }

  @Post(':id/drop-award')
  @HttpCode(200)
  @RequirePermission('rfq_read')
  async dropAward(@Auth() who: Principal, @Param('id') id: string) { return this.reviewOnly(who, id); }
}
