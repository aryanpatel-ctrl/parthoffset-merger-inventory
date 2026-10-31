import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { EXPORT_PAGING, pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { sendListExport } from '../../integration/excel/list-export';
import { Auth, Public, RequirePermission } from '../auth/auth.guard';
import { scopeOfAny } from '../reports/report-scope';
import { InventoryListsService, RfqListQuery } from './inventory-lists.service';
import { LinkQuoteInput } from './domain/quote-rules';
import { QuotationReviewService } from './quotation-review.service';
import { QuoteInput, RfqInput, RfqService } from './rfq.service';
import { SupplierQuotePageService } from './supplier-quote-page.service';

/**
 * Who sees an MR line's earlier quotes: any of these, as the current app's GET /material-requisition/:id/shortfall-
 * sourcing (vendorRFQ_read, vendorRFQ_create, purchaseOrder_create): the buyers, not every MR reader
 */
export const EARLIER_QUOTE_READERS = ['rfq_read', 'rfq_create', 'purchaseOrder_create'];

/** RFQs: make from MR lines, send (a quote link per supplier), suppliers, quotes, the comparison, send for quotation review, cancel */
@Controller('admin/rfqs')
export class RfqController {
  constructor(
    private readonly db: DbService,
    private readonly rfqs: RfqService,
    private readonly reviews: QuotationReviewService,
    private readonly lists: InventoryListsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The RFQ's plant must be one the caller may do `permission` for */
  private async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const rfq = await this.rfqs.get(ctx, id);
    assertCan(who, permission, { companyId: rfq.companyId, plantId: rfq.plantId }, `work on ${rfq.number}`);
    return rfq;
  }

  @Post()
  @RequirePermission('rfq_create')
  async create(@Auth() who: Principal, @Body() body: RfqInput) {
    return ok('RFQ saved as draft', await this.run(who, (ctx) => this.rfqs.create(ctx, body || {}, who)));
  }

  /**
   * The RFQ list: ?q (number, remarks, MR, supplier, item), status (its buttons' words: draft, awaiting, quotes_in,
   * sent_for_review, closed, cancelled), fromDate / toDate (made on), supplierId (asked), itemId, itemType, mrId,
   * plantId, companyId, page, limit
   */
  @Get()
  @RequirePermission('rfq_read')
  async list(@Auth() who: Principal, @Query() query: RfqListQuery) {
    return ok('RFQs', await readFor(this.db, who, (ctx) => this.lists.rfqs(ctx, query, scopeOfAny(who, ['rfq_read']), pagingOf(query))));
  }

  /** The list as an Excel file (the same query, every row) */
  @Get('export')
  @RequirePermission('rfq_read')
  async export(@Auth() who: Principal, @Query() query: RfqListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.lists.rfqs(ctx, query, scopeOfAny(who, ['rfq_read']), EXPORT_PAGING));
    await sendListExport(res, 'rfq', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission('rfq_read')
  async counts(@Auth() who: Principal, @Query() query: RfqListQuery) {
    return ok('RFQ counts', await readFor(this.db, who, (ctx) => this.lists.rfqCounts(ctx, query || {}, scopeOfAny(who, ['rfq_read']))));
  }

  /**
   * An MR line's earlier quotes that still hold, for buying it again without a new RFQ (after its PO was cancelled, a
   * re-order after a debit note, an order increase): POST /admin/purchase-orders/from-earlier-quote makes the PO
   */
  @Get('earlier-quotes/:mrLineId')
  @RequirePermission(EARLIER_QUOTE_READERS)
  async earlierQuotes(@Auth() who: Principal, @Param('mrLineId', ParseUUIDPipe) mrLineId: string) {
    return ok('Earlier quotes', await this.run(who, (ctx) => this.rfqs.earlierQuotes(ctx, mrLineId, who)));
  }

  @Get(':id')
  @RequirePermission('rfq_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('RFQ', await this.run(who, (ctx) => this.owned(ctx, who, id, 'rfq_read')));
  }

  @Get(':id/comparison')
  @RequirePermission('rfq_read')
  async comparison(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Quote comparison', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'rfq_read'); return this.rfqs.comparison(ctx, id); }));
  }

  @Patch(':id')
  @RequirePermission('rfq_create')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: RfqInput) {
    return ok('RFQ saved', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'rfq_create'); return this.rfqs.update(ctx, id, body || {}); }));
  }

  @Post(':id/send')
  @RequirePermission('rfq_send')
  async send(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('RFQ sent', await this.run(who, (ctx) => this.rfqs.send(ctx, id, who)));
  }

  /**
   * A supplier added (or added back) with its own quote link; newDeadline: a new deadline (needed once the old one has
   * passed), told to the suppliers already asked unless notifyExisting is false (deadlineReason with it)
   */
  @Post(':id/suppliers')
  @RequirePermission('rfq_send')
  async addSupplier(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { supplierId: string; newDeadline?: string; deadlineReason?: string; notifyExisting?: boolean }) {
    return ok('Supplier added', await this.run(who, async (ctx) => {
      await this.owned(ctx, who, id, 'rfq_send');
      return this.rfqs.addSupplier(ctx, id, body?.supplierId, body?.newDeadline, { deadlineReason: body?.deadlineReason, notifyExisting: body?.notifyExisting });
    }));
  }

  /**
   * The quote deadline changed or extended (a draft, or while it waits for quotes): the suppliers still asked are told
   * where each was reached, with their live quote link (notifySuppliers: false tells nobody)
   */
  @Patch(':id/deadline')
  @RequirePermission('rfq_send')
  async changeDeadline(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { quoteDeadline?: string; reason?: string; notifySuppliers?: boolean }) {
    const out = await this.run(who, (ctx) => this.rfqs.changeDeadline(ctx, id, body || {}, who));
    const n = out.notified.length;
    return ok(n ? `Deadline updated; ${n} supplier${n === 1 ? '' : 's'} to be informed` : 'Deadline updated.', out);
  }

  /** The supplier's quote link sent again: a new one, the earlier one stopped */
  @Post(':id/suppliers/:supplierId/resend-link')
  @RequirePermission('rfq_send')
  async resendLink(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('supplierId', ParseUUIDPipe) supplierId: string) {
    return ok('Quote link sent again', await this.run(who, (ctx) => this.rfqs.resendLink(ctx, id, supplierId, who)));
  }

  @Post(':id/suppliers/:supplierId/withdraw')
  @RequirePermission('rfq_send')
  async withdraw(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('supplierId', ParseUUIDPipe) supplierId: string, @Body() body: { reason?: string }) {
    return ok('Supplier withdrawn', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'rfq_send'); return this.rfqs.withdrawSupplier(ctx, id, supplierId, body?.reason || ''); }));
  }

  @Post(':id/quotes')
  @RequirePermission('rfq_quote')
  async recordQuote(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: QuoteInput) {
    return ok('Quote recorded', await this.run(who, (ctx) => this.rfqs.recordQuote(ctx, id, body, who)));
  }

  @Post(':id/suppliers/:supplierId/decline')
  @RequirePermission('rfq_quote')
  async decline(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('supplierId', ParseUUIDPipe) supplierId: string, @Body() body: { reason?: string }) {
    return ok('Decline recorded', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'rfq_quote'); return this.rfqs.declineQuote(ctx, id, supplierId, body?.reason || ''); }));
  }

  @Post(':id/suppliers/:supplierId/remove-quote')
  @RequirePermission('rfq_quote')
  async removeQuote(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('supplierId', ParseUUIDPipe) supplierId: string, @Body() body: { reason?: string }) {
    return ok('Quote removed', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'rfq_quote'); return this.rfqs.removeQuote(ctx, id, supplierId, body?.reason || ''); }));
  }

  /** The RFQ's last step and the review it opens, together; the buyer's remark (or the current screens' remarks) kept */
  @Post(':id/send-for-review')
  @RequirePermission('rfq_send')
  async sendForReview(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { remark?: string; remarks?: string }) {
    return ok('Sent for quotation review', await this.run(who, async (ctx) => this.reviews.withActions(await this.reviews.sendRfqForReview(ctx, id, who, body?.remark ?? body?.remarks), who)));
  }

  @Post(':id/cancel')
  @RequirePermission('rfq_create')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('RFQ cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, 'rfq_create'); return this.rfqs.cancel(ctx, id, body?.reason || ''); }));
  }
}

/** A supplier's quote page (no sign-in: the link is the key; the company's code in the path) */
@Controller('api/public/supplier-quote')
export class PublicSupplierQuoteController {
  constructor(private readonly pages: SupplierQuotePageService) {}

  @Public()
  @Get(':company/:token')
  async view(@Param('company') company: string, @Param('token') token: string) {
    return ok('Request for quotation', await this.pages.view(company, token));
  }

  @Public()
  @Post(':company/:token/quote')
  @HttpCode(200)
  async quote(@Param('company') company: string, @Param('token') token: string, @Body() body: LinkQuoteInput) {
    return ok('Thank you: your quote has been sent', await this.pages.quote(company, token, body || {}));
  }

  @Public()
  @Post(':company/:token/decline')
  @HttpCode(200)
  async decline(@Param('company') company: string, @Param('token') token: string, @Body() body: { reason?: unknown; contactName?: unknown }) {
    return ok('Thank you for letting us know', await this.pages.decline(company, token, body || {}));
  }
}
