import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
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
import { BatchInput } from './domain/order-rules';
import { OrderFlowService } from './order-flow.service';
import { OrderInput, OrderListQuery, OrdersService } from './orders.service';
import { SobInput, SobListQuery, SobService } from './sob.service';

/** The current app's rights: orderreceivedreport_* for orders, salesOrderBooking_* for SOBs; cancel is the _delete right */
const ORDER = 'orderreceivedreport';
const BOOKING = 'salesOrderBooking';

class Base {
  constructor(protected readonly db: DbService, protected readonly docs: DocumentService) {}

  protected run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The document's company / plant must be one the caller may do `permission` for */
  protected async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const doc = await this.docs.get(ctx, id);
    assertCan(who, permission, { companyId: doc.companyId, plantId: doc.plantId }, `work on ${doc.label}`);
  }
}

/** Orders received: take in (one or several products), edit, complete (its SOB is made), back to pending, reopen for dispatch, cancel */
@Controller('admin/orders-received')
export class OrdersController extends Base {
  constructor(db: DbService, docs: DocumentService, private readonly orders: OrdersService, private readonly flow: OrderFlowService) {
    super(db, docs);
  }

  @Post()
  @RequirePermission(`${ORDER}_create`)
  async create(@Auth() who: Principal, @Body() body: OrderInput) {
    return ok('Order saved', await this.run(who, async (ctx) => {
      const made = await this.orders.create(ctx, body || {});
      for (const o of made) assertCan(who, `${ORDER}_create`, { companyId: o.companyId, plantId: o.plantId }, 'take orders here');
      return made;
    }));
  }

  /**
   * ?q, status (one or several; cancelled: the current app's Cancelled Records), fromDate / toDate (order date),
   * clientId, productId, categoryId, paperTypeId, plantId; the plants where the caller may read orders
   */
  @Get()
  @RequirePermission(`${ORDER}_read`)
  async list(@Auth() who: Principal, @Query() query: OrderListQuery) {
    return ok('Orders received', await readFor(this.db, who, (ctx) => this.orders.list(ctx, query, scopeOfAny(who, [`${ORDER}_read`]), pagingOf(query))));
  }

  /** The list as the current app's Order Received download (OrderReceivedReport.xlsx): the same query, every row */
  @Get('export')
  @RequirePermission(`${ORDER}_read`)
  async export(@Auth() who: Principal, @Query() query: OrderListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.orders.list(ctx, query, scopeOfAny(who, [`${ORDER}_read`]), EXPORT_PAGING));
    await sendListExport(res, 'orderReceived', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission(`${ORDER}_read`)
  async counts(@Auth() who: Principal, @Query() query: OrderListQuery) {
    return ok('Order counts', await readFor(this.db, who, (ctx) => this.orders.counts(ctx, query || {}, scopeOfAny(who, [`${ORDER}_read`]))));
  }

  @Get(':id')
  @RequirePermission(`${ORDER}_read`)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Order received', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${ORDER}_read`); return this.orders.get(ctx, id); }));
  }

  /** What it came from and what was made from it (SOB, ArtWork, Job Sheet, Job Card, MR …) */
  @Get(':id/flow')
  @RequirePermission(`${ORDER}_read`)
  async flowOf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Document flow', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${ORDER}_read`); return this.docs.flow(ctx, id); }));
  }

  @Patch(':id')
  @RequirePermission(`${ORDER}_update`)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: OrderInput & { creditReleaseReason?: string }) {
    const { creditReleaseReason, ...input } = body || {};
    return ok('Order updated', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${ORDER}_update`); return this.flow.updateOrder(ctx, id, input, { actor: who, creditReleaseReason }); }));
  }

  @Post(':id/complete')
  @RequirePermission(`${ORDER}_update`)
  async complete(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Order completed: its SOB is made', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${ORDER}_update`); return this.flow.completeOrder(ctx, id, { actor: who }); }));
  }

  @Post(':id/reopen')
  @RequirePermission(`${ORDER}_update`)
  async reopen(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Order back to pending', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${ORDER}_update`); return this.orders.reopen(ctx, id, body?.reason); }));
  }

  /**
   * "Reopen for dispatch" (owner decision 2026-10-31): a closed (fully dispatched) order back to complete, with a reason
   * of at least 5 characters, so it may go on a new Job Sheet or a new dispatch; its right is the close right, as on the
   * order's own page
   */
  @Post(':id/reopen-for-dispatch')
  @RequirePermission(`${ORDER}_close`)
  async reopenForDispatch(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Order reopened for dispatch', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${ORDER}_close`); return this.orders.reopenForDispatch(ctx, id, typeof body?.reason === 'string' ? body.reason : ''); }));
  }

  /** A cancelled order restored (Cancelled Records), its own right as cancel's */
  @Post(':id/restore')
  @RequirePermission(`${ORDER}_delete`)
  async restore(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Order restored', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${ORDER}_delete`); return this.orders.restore(ctx, id, body?.reason); }));
  }

  @Post(':id/cancel')
  @RequirePermission(`${ORDER}_delete`)
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Order cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${ORDER}_delete`); return this.flow.cancelOrder(ctx, id, body?.reason || ''); }));
  }
}

/** Sales order bookings: the process, complete (its ArtWork is made), back to pending, cancel, Update Quantity */
@Controller('admin/sales-order-bookings')
export class SobController extends Base {
  constructor(db: DbService, docs: DocumentService, private readonly sobs: SobService, private readonly flow: OrderFlowService) {
    super(db, docs);
  }

  /**
   * ?q, status (cancelled: the current app's Cancelled Records), fromDate / toDate (made on), clientId, productId,
   * categoryId, orderId, plantId; the plants where the caller may read SOBs
   */
  @Get()
  @RequirePermission(`${BOOKING}_read`)
  async list(@Auth() who: Principal, @Query() query: SobListQuery) {
    return ok('Sales order bookings', await readFor(this.db, who, (ctx) => this.sobs.list(ctx, query, scopeOfAny(who, [`${BOOKING}_read`]), pagingOf(query))));
  }

  /** The list as the current app's Sales Order Booking download (SalesOrderBookingReport.xlsx): the same query, every row */
  @Get('export')
  @RequirePermission(`${BOOKING}_read`)
  async export(@Auth() who: Principal, @Query() query: SobListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.sobs.list(ctx, query, scopeOfAny(who, [`${BOOKING}_read`]), EXPORT_PAGING));
    await sendListExport(res, 'salesOrderBooking', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission(`${BOOKING}_read`)
  async counts(@Auth() who: Principal, @Query() query: SobListQuery) {
    return ok('Sales order booking counts', await readFor(this.db, who, (ctx) => this.sobs.counts(ctx, query || {}, scopeOfAny(who, [`${BOOKING}_read`]))));
  }

  @Get(':id')
  @RequirePermission(`${BOOKING}_read`)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Sales order booking', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${BOOKING}_read`); return this.sobs.get(ctx, id); }));
  }

  @Patch(':id')
  @RequirePermission(`${BOOKING}_update`)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: SobInput) {
    return ok('SOB updated', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${BOOKING}_update`); return this.sobs.update(ctx, id, body || {}, who); }));
  }

  @Post(':id/complete')
  @RequirePermission(`${BOOKING}_update`)
  async complete(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('SOB completed', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${BOOKING}_update`); return this.flow.completeSob(ctx, id); }));
  }

  @Post(':id/reopen')
  @RequirePermission(`${BOOKING}_update`)
  async reopen(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('SOB back to pending', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${BOOKING}_update`); return this.sobs.reopen(ctx, id, body?.reason); }));
  }

  /** A cancelled SOB restored (Cancelled Records): its order not cancelled, no other open SOB of it */
  @Post(':id/restore')
  @RequirePermission(`${BOOKING}_delete`)
  async restore(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('SOB restored', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${BOOKING}_delete`); return this.sobs.restore(ctx, id, body?.reason); }));
  }

  @Post(':id/cancel')
  @RequirePermission(`${BOOKING}_delete`)
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('SOB cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${BOOKING}_delete`); return this.sobs.cancel(ctx, id, body?.reason || ''); }));
  }

  @Post(':id/update-quantity')
  @RequirePermission(`${BOOKING}_update`)
  async updateQuantity(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { quantity?: number; batches?: BatchInput[]; reason?: string; creditReleaseReason?: string }) {
    return ok('Quantity updated', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${BOOKING}_update`); return this.flow.updateQuantity(ctx, id, body || {}, who); }));
  }
}
