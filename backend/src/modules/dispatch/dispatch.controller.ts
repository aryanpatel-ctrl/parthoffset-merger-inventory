import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { assertCan, can, Principal, scopesFor } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { DispatchInput, DispatchRights, DispatchService, DSP, OVER_DELIVER_RIGHT } from './dispatch.service';
import { ShippingLabelInput, ShippingLabelService } from './shipping-label.service';

/**
 * Rights (the current app checks none on these pages; each is now a right by plant): dispatch_* for dispatches
 * (create also dispatches; cancel is the _delete right, as elsewhere), shippingLabel_* for shipping labels
 */
const DISPATCH = 'dispatch';
const LABEL = 'shippingLabel';
/** May the caller send beyond the over-delivery allowance there (right overDeliveryReceipt_allow, with a reason)? */
const rightsOf = (who: Principal): DispatchRights => ({ mayOverDeliver: (org) => can(who, OVER_DELIVER_RIGHT, org) });

class Base {
  constructor(protected readonly db: DbService) {}

  protected run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }
}

/** Dispatches (delivery challans): saved as a draft or dispatched at once, edited, dispatched, cancelled; an order's dispatch status */
@Controller('admin/dispatch')
export class DispatchController extends Base {
  constructor(db: DbService, private readonly docs: DocumentService, private readonly dispatches: DispatchService) {
    super(db);
  }

  /** The dispatch's company / plant must be one the caller may do `permission` for */
  private async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const doc = await this.docs.get(ctx, id);
    if (doc.docType !== DSP) throw new DomainError('Dispatch not found', 404);
    assertCan(who, permission, { companyId: doc.companyId, plantId: doc.plantId }, `work on ${doc.label}`);
  }

  @Post()
  @RequirePermission(`${DISPATCH}_create`)
  async create(@Auth() who: Principal, @Body() body: DispatchInput & { dispatchNow?: boolean }) {
    // The plant's right first: nothing of another plant's orders is said to someone who may not dispatch from it
    const made = await this.run(who, (ctx) => this.dispatches.create(ctx, body || {}, (org) => assertCan(who, `${DISPATCH}_create`, org, 'dispatch from this plant'), rightsOf(who)));
    return ok(made.status === 'dispatched' ? 'Dispatch created successfully' : 'Dispatch saved as draft', made);
  }

  @Get()
  @RequirePermission(`${DISPATCH}_read`)
  async list(@Auth() who: Principal, @Query() query: { q?: string; status?: string; clientId?: string; page?: string; limit?: string }) {
    return ok('Dispatches fetched successfully', await this.run(who, (ctx) => this.dispatches.list(ctx, query, scopesFor(who, `${DISPATCH}_read`))));
  }

  /** Orders that can be dispatched now, with what is ordered, produced, dispatched and still to go */
  @Get('open-orders')
  @RequirePermission(`${DISPATCH}_read`)
  async openOrders(@Auth() who: Principal, @Query() query: { clientId?: string; plantId?: string; q?: string }) {
    return ok('Orders to dispatch', await this.run(who, (ctx) => this.dispatches.openOrders(ctx, query, scopesFor(who, `${DISPATCH}_read`))));
  }

  /** One order's dispatch status: ordered, produced, dispatched, pending (per batch) and its dispatches */
  @Get('orders/:orderId')
  @RequirePermission(`${DISPATCH}_read`)
  async orderStatus(@Auth() who: Principal, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return ok('Order dispatch status', await this.run(who, async (ctx) => {
      const s = await this.dispatches.orderStatus(ctx, orderId);
      assertCan(who, `${DISPATCH}_read`, { companyId: s.companyId, plantId: s.plantId }, `see ${s.orderNumber}'s dispatches`);
      return s;
    }));
  }

  @Get(':id')
  @RequirePermission(`${DISPATCH}_read`)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Dispatch fetched successfully', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${DISPATCH}_read`); return this.dispatches.get(ctx, id); }));
  }

  /** What it came from (its orders) */
  @Get(':id/flow')
  @RequirePermission(`${DISPATCH}_read`)
  async flowOf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Document flow', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${DISPATCH}_read`); return this.docs.flow(ctx, id); }));
  }

  @Patch(':id')
  @RequirePermission(`${DISPATCH}_update`)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: DispatchInput) {
    return ok('Dispatch updated successfully', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${DISPATCH}_update`); return this.dispatches.update(ctx, id, body || {}, rightsOf(who)); }));
  }

  @Post(':id/dispatch')
  @RequirePermission(`${DISPATCH}_create`)
  async dispatch(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { overDeliveryReason?: string }) {
    return ok('Dispatched', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${DISPATCH}_create`); return this.dispatches.dispatch(ctx, id, { ...rightsOf(who), overDeliveryReason: body?.overDeliveryReason ?? null }); }));
  }

  /** The challan number the series would give a dispatch from this plant now (?plantId=&challanDate=), and whether one may be typed */
  @Get('next-challan/:plantId')
  @RequirePermission(`${DISPATCH}_create`)
  async nextChallan(@Auth() who: Principal, @Param('plantId', ParseUUIDPipe) plantId: string, @Query('challanDate') challanDate?: string) {
    return ok('Next challan number', await this.run(who, (ctx) => this.dispatches.nextChallan(ctx, plantId, challanDate || null)));
  }

  @Post(':id/cancel')
  @RequirePermission(`${DISPATCH}_delete`)
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Dispatch cancelled', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${DISPATCH}_delete`); return this.dispatches.cancel(ctx, id, body?.reason || ''); }));
  }
}

/** Shipping labels: typed or filled from a dispatch line, edited, deleted (kept); the data the PDF prints, and the PDF */
@Controller('admin/shipping-label')
export class ShippingLabelController extends Base {
  constructor(db: DbService, private readonly labels: ShippingLabelService) {
    super(db);
  }

  private async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const l = await this.labels.get(ctx, id);
    assertCan(who, permission, { companyId: l.companyId, plantId: l.plantId }, 'work on this shipping label');
    return l;
  }

  @Post()
  @RequirePermission(`${LABEL}_create`)
  async create(@Auth() who: Principal, @Body() body: ShippingLabelInput) {
    return ok('Shipping label created successfully', await this.run(who, (ctx) => this.labels.create(ctx, body || {}, (org) => assertCan(who, `${LABEL}_create`, org, 'make shipping labels for this plant'))));
  }

  @Get()
  @RequirePermission(`${LABEL}_read`)
  async list(@Auth() who: Principal, @Query() query: { q?: string; status?: string; dispatchId?: string; page?: string; limit?: string }) {
    return ok('Shipping labels fetched successfully', await this.run(who, (ctx) => this.labels.list(ctx, query, scopesFor(who, `${LABEL}_read`))));
  }

  @Get(':id')
  @RequirePermission(`${LABEL}_read`)
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Shipping label fetched successfully', await this.run(who, (ctx) => this.owned(ctx, who, id, `${LABEL}_read`)));
  }

  /** What the PDF prints: the layout and every box with its quantity and packing (the PDF itself is rendered elsewhere) */
  @Get(':id/print-data')
  @RequirePermission(`${LABEL}_read`)
  async printData(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Shipping label print data', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${LABEL}_read`); return this.labels.printData(ctx, id); }));
  }

  /** The labels' PDF, one label per shipper, 8 to an A4 page (the current app's GET /shipping-label/:id/download) */
  @Get(':id/pdf')
  @RequirePermission(`${LABEL}_read`)
  async pdf(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const file = await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${LABEL}_read`); return this.labels.pdf(ctx, id); });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.content);
  }

  @Patch(':id')
  @RequirePermission(`${LABEL}_update`)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ShippingLabelInput) {
    return ok('Shipping label updated successfully', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${LABEL}_update`); return this.labels.update(ctx, id, body || {}); }));
  }

  @Delete(':id')
  @RequirePermission(`${LABEL}_delete`)
  async remove(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Shipping label deleted successfully', await this.run(who, async (ctx) => { await this.owned(ctx, who, id, `${LABEL}_delete`); return this.labels.remove(ctx, id, body?.reason); }));
  }
}
