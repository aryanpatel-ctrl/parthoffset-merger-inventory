import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ok } from '../../common/http';
import { assertCan, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { PoService, PoUpdate } from './po.service';
import { QuotationReviewService } from './quotation-review.service';

/** Quotation reviews (the reviewer chooses the supplier, sends for PO or back) */
@Controller('admin/quotation-reviews')
export class QuotationReviewController {
  constructor(
    private readonly db: DbService,
    private readonly reviews: QuotationReviewService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get(':id')
  @RequirePermission('quotationReview_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Quotation review', await this.run(who, async (ctx) => {
      const review = await this.reviews.get(ctx, id);
      assertCan(who, 'quotationReview_read', { companyId: review.companyId, plantId: review.plantId }, 'see this review');
      return review;
    }));
  }

  @Post(':id/lines/:rfqLineId/award')
  @RequirePermission('quotationReview_approve')
  async award(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('rfqLineId', ParseUUIDPipe) rfqLineId: string, @Body() body: { choices: { supplierId: string; quantity?: number }[] }) {
    return ok('Supplier chosen', await this.run(who, (ctx) => this.reviews.award(ctx, who, id, rfqLineId, body?.choices || [])));
  }

  @Post(':id/lines/:rfqLineId/undo')
  @RequirePermission('quotationReview_approve')
  async undo(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('rfqLineId', ParseUUIDPipe) rfqLineId: string) {
    return ok('Choice undone', await this.run(who, (ctx) => this.reviews.undo(ctx, who, id, rfqLineId)));
  }

  @Post(':id/send-for-po')
  @RequirePermission('quotationReview_approve')
  async sendForPo(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Sent for PO', await this.run(who, (ctx) => this.reviews.sendForPo(ctx, who, id)));
  }

  @Post(':id/send-back')
  @RequirePermission('quotationReview_approve')
  async sendBack(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { remark?: string; notifySuppliers?: boolean }) {
    return ok('Sent back to the buyer', await this.run(who, (ctx) => this.reviews.sendBack(ctx, who, id, body?.remark || '', { notifySuppliers: body?.notifySuppliers })));
  }
}

/** Purchase orders: complete a draft, send, hold / resume, cancel, remind the supplier of an overdue delivery */
@Controller('admin/purchase-orders')
export class PoController {
  constructor(
    private readonly db: DbService,
    private readonly pos: PoService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  private async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const po = await this.pos.get(ctx, id);
    assertCan(who, permission, { companyId: po.companyId, plantId: po.plantId }, `work on ${po.number}`);
    return po;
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
}
