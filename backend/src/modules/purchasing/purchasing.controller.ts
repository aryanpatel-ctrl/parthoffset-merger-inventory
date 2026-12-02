import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { EXPORT_PAGING, pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { sendListExport } from '../../integration/excel/list-export';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { scopeOfAny } from '../../core/authz/data-scope';
import { PurchasingListsService, PoListQuery, ReviewListQuery } from './purchasing-lists.service';
import { DirectPoInput, DirectPoService } from './direct-po.service';
import { PoProposalInput, PoProposalService } from './po-proposal.service';
import { EarlierQuotePoInput, EarlierQuotePoService } from './earlier-quote-po.service';
import { PoService, PoUpdate } from './po.service';
import { QR, QR_READERS, QuotationReviewService } from './quotation-review.service';

/**
 * Who reads quotation reviews, and so their list: the review type's readers (DocumentType.readRights: its readers and
 * the reviewers, as the current app's list and page), any one of them, each for its companies and plants
 */

/** Quotation reviews (the reviewer chooses the supplier, sends for PO or back) */
@Controller('admin/quotation-reviews')
export class QuotationReviewController {
  constructor(
    private readonly db: DbService,
    private readonly reviews: QuotationReviewService,
    private readonly docs: DocumentService,
    private readonly lists: PurchasingListsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /**
   * The Quotation Review list: ?q (CS, RFQ or MR number), status (its buttons' words: pending_review, selected,
   * sent_for_po, returned, cancelled), fromDate / toDate (sent on), rfqId, supplierId (chosen), mrId, plantId,
   * companyId, page, limit
   */
  @Get()
  @RequirePermission(QR_READERS)
  async list(@Auth() who: Principal, @Query() query: ReviewListQuery) {
    return ok('Quotation reviews', await readFor(this.db, who, (ctx) => this.lists.reviews(ctx, query, scopeOfAny(who, QR_READERS), pagingOf(query))));
  }

  /** The list as an Excel file (the same query, every row) */
  @Get('export')
  @RequirePermission(QR_READERS)
  async export(@Auth() who: Principal, @Query() query: ReviewListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.lists.reviews(ctx, query, scopeOfAny(who, QR_READERS), EXPORT_PAGING));
    await sendListExport(res, 'quotationReview', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission(QR_READERS)
  async counts(@Auth() who: Principal, @Query() query: ReviewListQuery) {
    return ok('Quotation review counts', await readFor(this.db, who, (ctx) => this.lists.reviewCounts(ctx, query || {}, scopeOfAny(who, QR_READERS))));
  }

  /** Its readers and its reviewers (QR_READERS: the type's read rights) for its company and plant */
  @Get(':id')
  @RequirePermission(QR_READERS)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Quotation review', await this.run(who, async (ctx) => {
      const review = await this.reviews.get(ctx, id);
      await this.docs.assertRead(ctx, who, { id: review.id, docType: QR, number: review.number, companyId: review.companyId, plantId: review.plantId }, 'see this review');
      // With what this caller may do on it (the current app's actions and canSelect)
      return this.reviews.withActions(review, who);
    }));
  }

  /** The reviewer's choice for one line; their remark (or the current screens' selectionReason) kept with it */
  @Post(':id/lines/:rfqLineId/award')
  @RequirePermission('quotationReview_approve')
  async award(
    @Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('rfqLineId', ParseUUIDPipe) rfqLineId: string,
    @Body() body: { choices: { supplierId: string; quantity?: number }[]; remark?: string; selectionReason?: string },
  ) {
    return ok('Supplier chosen', await this.run(who, async (ctx) => this.reviews.withActions(await this.reviews.award(ctx, who, id, rfqLineId, body?.choices || [], body?.remark ?? body?.selectionReason), who)));
  }

  @Post(':id/lines/:rfqLineId/undo')
  @RequirePermission('quotationReview_approve')
  async undo(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('rfqLineId', ParseUUIDPipe) rfqLineId: string) {
    return ok('Choice undone', await this.run(who, async (ctx) => this.reviews.withActions(await this.reviews.undo(ctx, who, id, rfqLineId), who)));
  }

  @Post(':id/send-for-po')
  @RequirePermission('quotationReview_approve')
  async sendForPo(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Sent for PO', await this.run(who, async (ctx) => {
      const sent = await this.reviews.sendForPo(ctx, who, id);
      return { ...sent, review: this.reviews.withActions(sent.review, who) };
    }));
  }

  /**
   * Back to the buyer with the remark; notifySuppliers (default true): the suppliers still asked are told it is open
   * again (false: nobody). The answer says who was told
   */
  @Post(':id/send-back')
  @RequirePermission('quotationReview_approve')
  async sendBack(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { remark?: string; notifySuppliers?: boolean }) {
    const back = await this.run(who, async (ctx) => this.reviews.withActions(await this.reviews.sendBack(ctx, who, id, body?.remark || '', { notifySuppliers: body?.notifySuppliers }), who));
    const n = back.suppliersTold.length;
    return ok(n ? `Sent back to the buyer; ${n} supplier${n === 1 ? '' : 's'} to be told it is open again` : 'Sent back to the buyer; no supplier told', back);
  }

  /** Cancelled with a reason while pending: the RFQ is the buyer's again (the current app's cancel of a review) */
  /**
   * S5c, after a PO from the review was cancelled: the quotes its open quantity can go to (?purchaseOrderId, or
   * ?fromQuoteId: a quote document's awards still open), cheapest first
   */
  @Get(':id/fallback-options')
  @RequirePermission(QR_READERS)
  async fallbackOptions(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: { purchaseOrderId?: string; fromQuoteId?: string }) {
    return ok('Fallback options', await readFor(this.db, who, (ctx) => this.reviews.fallbackOptions(ctx, who, id, { purchaseOrderId: query?.purchaseOrderId ?? null, fromQuoteId: query?.fromQuoteId ?? null })));
  }

  /** That open quantity to another supplier's quote: { purchaseOrderId | fromQuoteId, quoteId, reason } */
  @Post(':id/reaward')
  @RequirePermission('quotationReview_approve')
  async reaward(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { purchaseOrderId?: string; fromQuoteId?: string; quoteId?: string; reason?: string }) {
    return ok('Re-awarded: Send for PO makes its draft PO', await this.run(who, async (ctx) => this.reviews.withActions(await this.reviews.reaward(ctx, who, id, body || {}), who)));
  }

  /** That open quantity released back to its MR (to buy again on a new RFQ): { purchaseOrderId | fromQuoteId, reason } */
  @Post(':id/drop-award')
  @RequirePermission('quotationReview_approve')
  async dropAward(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { purchaseOrderId?: string; fromQuoteId?: string; reason?: string }) {
    return ok('Released to a new RFQ', await this.run(who, async (ctx) => this.reviews.withActions(await this.reviews.dropAward(ctx, who, id, body || {}), who)));
  }

  @Post(':id/cancel')
  @RequirePermission('quotationReview_approve')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Quotation review cancelled', await this.run(who, async (ctx) => this.reviews.withActions(await this.reviews.cancel(ctx, who, id, body?.reason || ''), who)));
  }
}

/** Purchase orders: a draft from an earlier quote, complete a draft, send, hold / resume, cancel, remind the supplier of an overdue delivery */
@Controller('admin/purchase-orders')
export class PoController {
  constructor(
    private readonly db: DbService,
    private readonly pos: PoService,
    private readonly lists: PurchasingListsService,
    private readonly earlier: EarlierQuotePoService,
    private readonly direct: DirectPoService,
    private readonly proposals: PoProposalService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  private async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const po = await this.pos.get(ctx, id);
    assertCan(who, permission, { companyId: po.companyId, plantId: po.plantId }, `work on ${po.number}`);
    return po;
  }

  /**
   * The PO list: ?q (number, supplier, remarks, MR, RFQ, item), status (its buttons' words: draft, sent,
   * partly_received, on_hold, overdue, received, cancelled; a PO on hold only under on_hold), fromDate / toDate (made
   * on), supplierId, itemId, mrId, rfqId, reviewId, source, overdue, onHold, plantId, companyId, page, limit
   */
  @Get()
  @RequirePermission('purchaseOrder_read')
  async list(@Auth() who: Principal, @Query() query: PoListQuery) {
    return ok('Purchase orders', await readFor(this.db, who, (ctx) => this.lists.pos(ctx, query, scopeOfAny(who, ['purchaseOrder_read']), pagingOf(query))));
  }

  /** The list as an Excel file (the same query, every row) */
  @Get('export')
  @RequirePermission('purchaseOrder_read')
  async export(@Auth() who: Principal, @Query() query: PoListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.lists.pos(ctx, query, scopeOfAny(who, ['purchaseOrder_read']), EXPORT_PAGING));
    await sendListExport(res, 'purchaseOrder', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission('purchaseOrder_read')
  async counts(@Auth() who: Principal, @Query() query: PoListQuery) {
    return ok('Purchase order counts', await readFor(this.db, who, (ctx) => this.lists.poCounts(ctx, query || {}, scopeOfAny(who, ['purchaseOrder_read']))));
  }

  /**
   * A draft PO for what MR lines still need, straight from one of their earlier quotes (GET /admin/rfqs/earlier-quotes/
   * :mrLineId), without a new RFQ: { mrLineId, quoteId, quantity? (in the quote's unit; default all the line needs) },
   * or ONE PO for several lines the same supplier's quote covers: { mrId, quoteId } (the MR's lines that still need
   * buying) or { mrLineIds, quoteId }, each line for all it needs
   */
  /**
   * A direct PO (no RFQ, owner rule 2026-10-15): the buyer's supplier, lines and rates; against an MR only its lines,
   * approved and sent for RFQ, up to what the RFQ plan leaves to buy; without one (plantId) anything. A draft, numbered
   * when sent
   */
  @Post()
  @RequirePermission('purchaseOrder_create')
  async create(@Auth() who: Principal, @Body() body: DirectPoInput) {
    return ok('Draft PO created. It gets its PO number when it is sent.', await this.run(who, (ctx) => this.direct.create(ctx, who, body || {})));
  }

  /**
   * Create PO from the RFQ list, its preview (owner decision 2026-10-25): { mrId, itemType? } → the draft PO as it
   * would be made now (the supplier proposed and why, its lines and rates) and its fingerprint; nothing is saved
   */
  @Post('from-mr/preview')
  @RequirePermission('purchaseOrder_create')
  async previewFromMr(@Auth() who: Principal, @Body() body: PoProposalInput) {
    const got = await this.run(who, (ctx) => this.proposals.preview(ctx, who, body || {}, async (_c, po) => po));
    return ok(`Draft PO for ${got.supplierName} (${got.supplierReason}), not saved yet`, got);
  }

  /** Confirm: { mrId, itemType?, expected: the preview's fingerprint } → the draft PO; 409 when it would now be different */
  @Post('from-mr')
  @RequirePermission('purchaseOrder_create')
  async createFromMr(@Auth() who: Principal, @Body() body: PoProposalInput) {
    const got = await this.run(who, (ctx) => this.proposals.create(ctx, who, body || {}));
    return ok(`Draft PO created for ${got.supplierName} (${got.supplierReason}). It gets its PO number when it is sent.`, got);
  }

  @Post('from-earlier-quote')
  @RequirePermission('purchaseOrder_create')
  async fromEarlierQuote(@Auth() who: Principal, @Body() body: EarlierQuotePoInput) {
    const po = await this.run(who, (ctx) => this.earlier.create(ctx, who, body || {}));
    const n = po.lines.length;
    return ok(`Draft PO created from the earlier quote${n > 1 ? ` (${n} lines)` : ''}. It gets its PO number when it is sent.`, po);
  }

  @Get(':id')
  @RequirePermission('purchaseOrder_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('PO', await this.run(who, (ctx) => this.owned(ctx, who, id, 'purchaseOrder_read')));
  }

  @Patch(':id')
  @RequirePermission('purchaseOrder_update')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: PoUpdate) {
    return ok('PO saved', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.update(ctx, id, body || {}); }));
  }

  @Post(':id/send')
  @RequirePermission('purchaseOrder_send')
  async send(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { via?: string; cc?: string[] }) {
    return ok('PO sent', await this.run(who, (ctx) => this.pos.send(ctx, id, body?.via || 'manual', who, { cc: body?.cc })));
  }

  /**
   * Overdue: remind the supplier of what is still due, the way the PO was sent (a PO handed over by hand: noted in its
   * history, the buyer phones the supplier); not again within 10 minutes
   */
  @Post(':id/remind-delivery')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_send')
  async remindDelivery(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { note?: string }) {
    const out = await this.run(who, (ctx) => this.pos.remindDelivery(ctx, who, id, body || {}));
    return ok(out.noted ? 'Noted in the PO history: remind the supplier by phone (this PO was not sent by email or WhatsApp)' : `Delivery reminder queued for ${out.supplierName}: it goes the way the PO was sent`, out);
  }

  @Post(':id/hold')
  @RequirePermission('purchaseOrder_update')
  async hold(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('PO on hold', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.hold(ctx, id, body?.reason || ''); }));
  }

  @Post(':id/resume')
  @RequirePermission('purchaseOrder_update')
  async resume(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { note?: string }) {
    return ok('PO resumed', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.resume(ctx, id, body?.note); }));
  }

  @Post(':id/cancel')
  @RequirePermission('purchaseOrder_update')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('PO cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.cancel(ctx, id, body?.reason || ''); }));
  }

  /** A cancelled PO amended: its copy as a new draft (within the RFQ plan of its MR lines) */
  @Post(':id/amend')
  @RequirePermission('purchaseOrder_create')
  async amend(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Amended: a new draft PO', await this.run(who, (ctx) => this.direct.amend(ctx, who, id)));
  }

  /** Revise a PO the supplier has: { reason } → a revision prepared on it (sent with send) */
  @Post(':id/revise')
  @RequirePermission('purchaseOrder_send')
  async revise(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Revision prepared', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_send'); return this.pos.revise(ctx, id, body?.reason || ''); }));
  }

  /** The revision being prepared discarded: back to the version last sent */
  @Post(':id/discard-revision')
  @RequirePermission('purchaseOrder_update')
  async discardRevision(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Revision discarded', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.discardRevision(ctx, id); }));
  }

  /** The versions sent to the supplier, oldest first (point in time) */
  @Get(':id/versions')
  @RequirePermission('purchaseOrder_read')
  async versions(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('PO versions', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_read'); return this.pos.versions(ctx, id); }));
  }

  /** Close short by hand (SAP delivery completed): { lines: [{ lineId, quantity (the line's unit) }], reason } */
  @Post(':id/short-close')
  @RequirePermission('purchaseOrder_update')
  async shortClose(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lines?: { lineId: string; quantity: number }[]; reason?: string }) {
    return ok('PO closed short', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.shortClose(ctx, id, body || {}); }));
  }

  /** Close (ERPNext: Status › Close): { reason } → a sent or partly received PO stops expecting the rest */
  @Post(':id/close')
  @RequirePermission('purchaseOrder_update')
  async close(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('PO closed', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.close(ctx, id, body?.reason || ''); }));
  }

  /** Re-open (ERPNext: Status › Re-open): a closed PO back to the status its figures give; { note } optional */
  @Post(':id/reopen')
  @RequirePermission('purchaseOrder_update')
  async reopen(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { note?: string }) {
    return ok('PO re-opened', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.reopen(ctx, id, typeof body?.note === 'string' ? body.note : undefined); }));
  }

  /** A draft deleted: kept with its deletion flag, cancelled "Deleted while a draft" */
  @Delete(':id')
  @RequirePermission('purchaseOrder_update')
  async remove(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Draft PO deleted', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'purchaseOrder_update'); return this.pos.deleteDraft(ctx, id, body?.reason); }));
  }
}
