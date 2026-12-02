import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { eq } from 'drizzle-orm';
import { companies, documents, purchaseOrders, quotationReviews, quotes } from '../../../db/schema';
import { localToday, DEFAULT_TIME_ZONE } from '../../../common/local-dates';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { unitsOf } from '../../../modules/masters/unit-views';
import { PurchasingListsService } from '../../../modules/purchasing/purchasing-lists.service';
import { QR, QR_READERS, QuotationReviewService } from '../../../modules/purchasing/quotation-review.service';
import { RfqService } from '../../../modules/purchasing/rfq.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, OldStatus, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { idIn, L, pageOf, read, refId, run, supplierRefs } from '../shared';
import { CS_LABELS, csStageCode, csStatusOf, csStatusQuery, selfReviewMessage } from './old-rfq';
import { CompatRfqReader } from './rfq-reader';
import { inOldWords, num, text } from './util';

type Body = Record<string, unknown>;

/** "pending review", "supplier selected", "sent for PO" … (the current app's inText) */
const inText = (code: string) => { const l = CS_LABELS[code] ?? code.replace(/_/g, ' '); return l.charAt(0).toLowerCase() + l.slice(1); };

/**
 * Quotation reviews (comparative statements, CS), as the current app's /admin/inventory/quotation-review routes
 * (routes/quotationReview.routes.js), on the platform's QuotationReviewService: the reviewer chooses per RFQ line (one
 * quote for everything, or a split by quantity), undoes, sends for PO (one draft PO per chosen supplier), sends back
 * or cancels. Releasing / re-awarding an award after a PO failed is not on the platform.
 */
@CompatController('inventory/quotation-review')
export class CompatQuotationReviewController {
  constructor(
    private readonly db: DbService,
    private readonly reviews: QuotationReviewService,
    private readonly rfqs: RfqService,
    private readonly lists: PurchasingListsService,
    private readonly docs: DocumentService,
    private readonly reader: CompatRfqReader,
  ) {}

  /** The review (its readers for its company and plant, as the platform's GET /admin/quotation-reviews/:id) */
  private async reviewOf(ctx: Ctx, who: Principal, id: unknown) {
    const reviewId = await idIn(ctx.tx, quotationReviews, id, 'Quotation Review not found');
    const review = await this.reviews.get(ctx, reviewId);
    await this.docs.assertRead(ctx, who, { id: review.id, docType: QR, number: review.number, companyId: review.companyId, plantId: review.plantId }, 'see this review');
    return review;
  }

  /**
   * A reviewer's refusal in the current app's words: the review not in the state the step needs ("CS-… is sent for PO:
   * only a selected supplier can be undone."), the sender without the own right
   */
  private words(review: { number: string; status: string; awards: unknown[] }, need: string) {
    return (message: string, status: number) => {
      if (status === 409 && message.startsWith(`${review.number} is `)) return `${review.number} is ${inText(csStatusOf(review.status, review.awards.length > 0))}: ${need}.`;
      return null;
    };
  }

  /** The step, its own-review refusal (403) in the current app's words */
  private async step<T>(who: Principal, id: string, need: string, action: string, work: (ctx: Ctx, review: Awaited<ReturnType<QuotationReviewService['get']>>) => Promise<T>) {
    try {
      return await run(this.db, who, async (ctx) => {
        const review = await this.reviewOf(ctx, who, id);
        await inOldWords(() => work(ctx, review), this.words(review, need));
        return this.reader.csAnswer(ctx, review.id, who);
      });
    } catch (error) {
      if (error instanceof Error && 'httpStatus' in error && (error as { httpStatus: number }).httpStatus === 403) {
        const said = selfReviewMessage(error.message, action);
        if (said !== error.message) throw new CompatError(403, said);
      }
      throw error;
    }
  }

  /** The Quotation Review list: ?status=<a CS status> (none: all) &search &page &limit */
  @Get()
  @RequirePermission(QR_READERS)
  async list(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('Quotation reviews retrieved successfully', await read(this.db, who, async (ctx) => {
      const q = { ...(text(query.search) ? { q: text(query.search) } : {}), ...(csStatusQuery(query.status) ? { status: csStatusQuery(query.status) } : {}) } as never;
      const page = await pageOf(query, (p, limit) => this.lists.reviews(ctx, q, scopeOfAny(who, QR_READERS), { page: p, limit, offset: (p - 1) * limit }));
      return {
        data: page.data.map((r) => ({
          _id: L(r.id), id: L(r.id), csNumber: r.number, status: csStageCode(r.stage), vendorRFQ: { _id: L(r.rfqId), rfqNumber: r.rfqNumber },
          materialRequisitions: (r.mrNumbers ?? []).map((n) => ({ _id: null, requisitionNo: n })), sentBy: r.sentByName ? { _id: null, name: r.sentByName } : null, sentAt: r.sentAt,
          suppliersCount: r.suppliers, lowestTotal: r.lowestTotal, selectedSuppliers: r.selectedSuppliers ?? [],
          purchaseOrders: (r.poNumbers ?? []).map((n) => ({ _id: null, poNumber: n === 'Draft PO' ? null : n })), version: r.version,
        })),
        pagination: { ...page.pagination, pages: page.pagination.totalPages },
      };
    }));
  }

  /** The list's buttons: { pending_review, selected, sent_for_po, returned, cancelled } */
  @Get('counts')
  @RequirePermission(QR_READERS)
  async counts(@Auth() who: Principal) {
    return oldOk('Quotation review counts', await read(this.db, who, async (ctx) => (await this.lists.reviewCounts(ctx, {}, scopeOfAny(who, QR_READERS))).byStatus));
  }

  /** { cs, rfq, quotes, canSelect, reasonCannotSelect, actions } */
  @Get(':id')
  @RequirePermission(QR_READERS)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Quotation review retrieved successfully', await read(this.db, who, async (ctx) => this.reader.csAnswer(ctx, (await this.reviewOf(ctx, who, id)).id, who)));
  }

  /**
   * The reviewer's choice ({ quoteId }: every line that quote prices, for all it quoted; { awards: [{ rfqItemIndex,
   * quoteId, quantity }] }: per line, split by quantity in the RFQ's unit), with the reason (selectionReason)
   */
  @Post(':id/select')
  @HttpCode(200)
  @RequirePermission('quotationReview_approve')
  @OldStatus({ 409: 400 })
  async select(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await this.step(who, id, 'a supplier is selected only while it is pending review (undo the selection to choose again)', 'select the supplier on it', async (ctx, review) => {
      const rfq = await this.rfqs.get(ctx, review.rfqId);
      const lines = await this.reader.lines(ctx, rfq);
      const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, rfq.companyId));
      const today = localToday(c?.timeZone ?? DEFAULT_TIME_ZONE);
      const quoteOf = async (value: unknown) => {
        const docId = await platformId(ctx.tx, documents, refId(value) ?? '', 'Quotation not found on this RFQ');
        const q = rfq.quotes.find((x) => (x.docId === docId || x.id === docId) && x.status === 'current');
        if (!q) throw new CompatError(400, 'That quotation is not one of this RFQ\'s current quotations.');
        // Past its validity: the current app's refusal (the supplier extends or revises it first)
        if (q.validUntil && (q.validUntil as string) < today) throw new CompatError(400, `${q.number} has expired. Ask the supplier to revise it, or award another quotation.`);
        return q;
      };
      const reason = body?.selectionReason ?? body?.remark;
      const choices = new Map<string, { supplierId: string; quantity?: number; entryQuantity?: number }[]>();
      if (Array.isArray(body?.awards) && body.awards.length) {
        for (const a of body.awards as Body[]) {
          const line = lines[Number(a.rfqItemIndex)];
          if (!line) throw new CompatError(400, `Line ${Number(a.rfqItemIndex) + 1} is not on ${rfq.number}.`);
          const q = await quoteOf(a.quoteId);
          const quantity = num(a.quantity);
          if (!(Number(quantity) > 0)) throw new CompatError(400, 'Award quantity must be more than 0');
          const units = await unitsOf(ctx);
          try { units.assertQuantity(quantity as number, units.of(line.unit), `"${line.itemName}"`); } catch (e) { throw new CompatError(400, (e as Error).message); }
          // Whole stock units for the plan (300 Kg of a paper: 1872 sheets); the quantity as chosen, in the RFQ's unit,
          // is what its PO orders
          const award = { supplierId: q.supplierId, quantity: units.round((quantity as number) * line.factor, line.stockUom), ...(line.factor === 1 ? {} : { entryQuantity: quantity as number }) };
          choices.set(line.id, [...(choices.get(line.id) ?? []), award]);
        }
      } else if (body?.quoteId) {
        const q = await quoteOf(body.quoteId);
        for (const l of q.lines) choices.set(l.rfqLineId, [{ supplierId: q.supplierId }]);
      } else throw new CompatError(400, 'Choose a quotation, or give the award per line');
      // As the current app: a supplier is selected only while nothing is chosen (undo the selection to choose again), so
      // a stale tab never overwrites a selection made in another one
      if (review.awards.some((a) => Number(a.quantity) > 0)) throw new CompatError(400, `A supplier is already selected on ${review.number}.`);
      for (const [lineId, list] of choices) await this.reviews.award(ctx, who, review.id, lineId, list, reason);
    });
    const names = (out.cs as { selectedSuppliers: string[] }).selectedSuppliers;
    return oldOk(names.length > 1 ? `Award split over ${names.length} suppliers: send for PO next` : `${names[0] || 'Supplier'} selected: send for PO next`, out);
  }

  /** Every choice undone ({ reason }): pending review again */
  @Post(':id/undo-selection')
  @HttpCode(200)
  @RequirePermission('quotationReview_approve')
  @OldStatus({ 409: 400 })
  async undo(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await this.step(who, id, 'only a selected supplier can be undone', 'undo its selection', async (ctx, review) => {
      if (review.status === 'pending' && !review.awards.length) throw new CompatError(400, `${review.number} is pending review: only a selected supplier can be undone.`);
      const reason = text(body?.reason) ?? `Undone in Quotation Review ${review.number}`;
      for (const lineId of [...new Set(review.awards.map((a) => a.rfqLineId))]) await this.reviews.undo(ctx, who, review.id, lineId, reason);
    });
    return oldOk('Selection undone: compare the quotations and select again', out);
  }

  /** One draft PO per chosen supplier (no number until the buyer sends it): { purchaseOrders, skipped, cs, rfq … } */
  @Post(':id/send-for-po')
  @HttpCode(200)
  @RequirePermission('quotationReview_approve')
  @OldStatus({ 409: 400 })
  async sendForPo(@Auth() who: Principal, @Param('id') id: string) {
    const out = await this.step(who, id, 'Send for PO needs a selected supplier', 'send it for PO', async (ctx, review) => {
      if (review.status === 'pending' && !review.awards.length) throw new CompatError(400, `${review.number} is pending review: Send for PO needs a selected supplier.`);
      await this.reviews.sendForPo(ctx, who, review.id);
    });
    const purchaseOrders = ((out.cs as Body).purchaseOrders as Body[]).map((p) => ({ ...p, supplier: { _id: p.supplier, supplierName: ((out.rfq as Body).suppliers as Body[]).find((s) => s._id === p.supplier)?.supplierName } }));
    const n = purchaseOrders.length;
    return oldOk(n > 1 ? `Sent for PO: ${n} draft purchase orders wait in Purchase Orders for the buyer` : 'Sent for PO: the draft purchase order waits in Purchase Orders for the buyer', { ...out, purchaseOrders, skipped: [] });
  }

  /** Back to the buyer with the remark (the RFQ takes quotes again; its suppliers told unless notifySuppliers is false) */
  @Post(':id/send-back')
  @HttpCode(200)
  @RequirePermission('quotationReview_approve')
  @OldStatus({ 409: 400 })
  async sendBack(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const remark = String(body?.remark ?? '').trim();
    if (remark.length < 5) throw new CompatError(400, 'Say why it is sent back (at least 5 characters).');
    const out = await this.step(who, id, 'only a review still pending can be sent back (undo the selection first)', 'send it back', async (ctx, review) => {
      await this.reviews.sendBack(ctx, who, review.id, remark, { notifySuppliers: body?.notifySuppliers });
    });
    return oldOk('Sent back to the buyer: the RFQ can be changed and sent for review again', out);
  }

  /** Cancelled with the reason while pending: the RFQ is the buyer's again (a new review when it is sent again) */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('quotationReview_approve')
  @OldStatus({ 409: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 5) throw new CompatError(400, 'Give the reason for cancelling the review (at least 5 characters).');
    const out = await this.step(who, id, 'it can be cancelled only before it is sent for PO (cancel its POs and release their quantity first)', 'cancel it', async (ctx, review) => {
      await this.reviews.cancel(ctx, who, review.id, reason);
    });
    return oldOk('Quotation review cancelled', out);
  }

  /**
   * After a PO from the review was cancelled (S5c): the quotes its open quantity can go to, as the current app's
   * fallbackOptions: ?purchaseOrderId (the cancelled PO) or ?fromQuoteId; { open: [{ rfqItemIndex, itemName, quantity,
   * unit }], options: [{ quoteId, quoteNumber, supplier, validUntil, expired, complete, enough, lines, total }] } in the
   * RFQ line's unit
   */
  @Get(':id/fallback-options')
  @RequirePermission(QR_READERS)
  async fallbackOptions(@Auth() who: Principal, @Param('id') id: string, @Query() query: Body) {
    return oldOk('Fallback options', await read(this.db, who, async (ctx) => {
      const review = await this.reviewOf(ctx, who, id);
      const source = await this.sourceOf(ctx, query);
      const got = await this.reviews.fallbackOptions(ctx, who, review.id, source);
      const rfq = await this.rfqs.get(ctx, review.rfqId);
      const lines = await this.reader.lines(ctx, rfq);
      const lineOf = (rfqLineId: string) => lines.find((l) => l.id === rfqLineId);
      const inLine = (rfqLineId: string, v: number) => Math.round((v / (lineOf(rfqLineId)?.factor || 1)) * 1e6) / 1e6;
      const refs = await supplierRefs(ctx, got.options.map((o) => o.supplierId));
      return {
        open: got.open.map((o) => ({ rfqItemIndex: lineOf(o.rfqLineId)?.index ?? 0, itemName: lineOf(o.rfqLineId)?.itemName, quantity: inLine(o.rfqLineId, o.quantity), unit: lineOf(o.rfqLineId)?.unit })),
        options: got.options.map((o) => ({
          quoteId: L(o.quoteDocId), quoteNumber: o.quoteNumber, supplier: refs.get(o.supplierId) ?? { _id: L(o.supplierId), supplierName: o.supplierName }, validUntil: o.validUntil, expired: o.expired,
          complete: o.complete, enough: o.enough, total: o.total,
          lines: o.lines.map((l) => (l ? { rfqItemIndex: lineOf(l.rfqLineId)?.index ?? 0, rate: Math.round(l.rate * (lineOf(l.rfqLineId)?.factor || 1) * 1e4) / 1e4, quotedQty: inLine(l.rfqLineId, l.quotedQty), held: inLine(l.rfqLineId, l.held), enough: l.enough } : null)),
        })),
      };
    }));
  }

  /** { purchaseOrderId | fromQuoteId, quoteId, reason }: that open quantity to another supplier's quote (Send for PO next) */
  @Post(':id/reaward')
  @HttpCode(200)
  @RequirePermission('quotationReview_approve')
  @OldStatus({ 409: 400, 422: 400 })
  async reaward(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await this.step(who, id, 'it has no open award to give to another supplier', 're-award it', async (ctx, review) => {
      const source = await this.sourceOf(ctx, body);
      const quoteId = await this.quoteDocOf(ctx, body?.quoteId);
      await this.reviews.reaward(ctx, who, review.id, { ...source, quoteId, reason: body?.reason });
    });
    return oldOk('Re-awarded: Send for PO makes its draft purchase order', out);
  }

  /** { purchaseOrderId | quoteId, reason }: that open quantity released back to its MR (Release to new RFQ) */
  @Post(':id/drop-award')
  @HttpCode(200)
  @RequirePermission('quotationReview_approve')
  @OldStatus({ 409: 400, 422: 400 })
  async dropAward(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await this.step(who, id, 'it has no award to release', 'release its award', async (ctx, review) => {
      const source = await this.sourceOf(ctx, { purchaseOrderId: body?.purchaseOrderId, fromQuoteId: body?.fromQuoteId ?? body?.quoteId });
      await this.reviews.dropAward(ctx, who, review.id, { ...source, reason: body?.reason });
    });
    return oldOk('Open quantity released: the MR can be bought again on a new RFQ', out);
  }

  /** The source of an open award as the screens send it: a PO's legacy id, or a quote's (the quote document's) */
  private async sourceOf(ctx: Ctx, body: Body) {
    const po = typeof body?.purchaseOrderId === 'string' && body.purchaseOrderId ? await idIn(ctx.tx, purchaseOrders, body.purchaseOrderId, 'Purchase Order not found') : null;
    const quote = !po && typeof body?.fromQuoteId === 'string' && body.fromQuoteId ? await this.quoteDocOf(ctx, body.fromQuoteId) : null;
    if (!po && !quote) throw new CompatError(400, 'Choose the cancelled purchase order (or the quotation) the open quantity comes from');
    return { purchaseOrderId: po, fromQuoteId: quote };
  }

  /** A quote's document id from what the screens hold (its legacy id: the quote document, or one of its revisions) */
  private async quoteDocOf(ctx: Ctx, id: unknown) {
    if (typeof id !== 'string' || !id) throw new CompatError(400, 'Choose the quotation');
    const docId = await idIn(ctx.tx, documents, id, 'Quote not found for this RFQ').catch(() => null);
    if (docId) return docId;
    const row = await idIn(ctx.tx, quotes, id, 'Quote not found for this RFQ');
    const [q] = await ctx.tx.select({ docId: quotes.docId }).from(quotes).where(eq(quotes.id, row));
    return q.docId;
  }
}
