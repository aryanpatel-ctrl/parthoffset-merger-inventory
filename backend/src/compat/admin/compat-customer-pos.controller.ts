import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { and, asc, eq, ilike, or } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { readFor } from '../../common/read-only';
import { assertCan, Principal } from '../../core/authz/authz';
import { scopeOfAny } from '../../core/authz/data-scope';
import { Ctx, DbService } from '../../db/db.service';
import { clients, customerPos, orderModes, ordersReceived, paperTypes, plants, products } from '../../db/schema';
import { Auth, RequirePermission } from '../../modules/auth/auth.guard';
import { CustomerPoService } from '../../modules/reports/customer-po.service';
import { CustomerPosService } from '../../modules/sales/customer-pos.service';
import { CompatController, CompatError, oldOk } from '../compat-http';
import { platformId } from '../compat-ids';
import { mongoIds } from '../compat-shapes';
import { idIn, optionalIdIn, run } from '../inventory/shared';
import { assertFresh, versionOf } from '../compat-version';

const READ = 'orderreceivedreport_read';
const CREATE = 'orderreceivedreport_create';
const UPDATE = 'orderreceivedreport_update';
/** Close / Re-open and Hold / Resume (report 2026-12-01 item 17): the order's close right */
const CLOSE = 'orderreceivedreport_close';
const NOT_FOUND = 'Customer PO not found (removed in the meantime?). Reload the page.';
const FOUND = 30;
type Row = Record<string, unknown>;

/** The Customer POs screen: received with the original file, accepted into Orders, read with their stages */
@CompatController('customer-pos')
export class CompatCustomerPosController {
  constructor(private readonly db: DbService, private readonly view: CustomerPoService, private readonly pos: CustomerPosService) {}

  /** ?q, page, limit, status (received, accepted, cancelled; none: every live PO) */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() q: Record<string, string>) {
    return oldOk('Customer POs', await readFor(this.db, who, async (ctx) => mongoIds(await this.view.list(ctx, { q: q.q, page: Number(q.page) || 1, limit: Number(q.limit) || 20, status: q.status || undefined, sort: q.sort || undefined }, scopeOfAny(who, [READ])))));
  }

  /** The list's tabs: how many to accept, accepted, cancelled (the same search and plant scope) */
  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal, @Query('q') q?: string) {
    return oldOk('Customer PO counts', await readFor(this.db, who, (ctx) => this.view.counts(ctx, { q }, scopeOfAny(who, [READ]))));
  }

  /** What the form chooses from; ?search: clients */
  @Get('options')
  @RequirePermission(READ)
  async options(@Auth() who: Principal, @Query('search') search?: string) {
    return oldOk('Customer PO options', await readFor(this.db, who, async (ctx) => {
      const words = typeof search === 'string' ? search.trim() : '';
      return mongoIds({
        plants: await ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.code)),
        orderModes: await ctx.tx.select({ id: orderModes.id, name: orderModes.name }).from(orderModes).where(eq(orderModes.status, 1)).orderBy(asc(orderModes.name)),
        paperTypes: await ctx.tx.select({ id: paperTypes.id, name: paperTypes.name }).from(paperTypes).where(eq(paperTypes.status, 1)).orderBy(asc(paperTypes.name)),
        clients: await ctx.tx.select({ id: clients.id, name: clients.name, code: clients.code }).from(clients).where(and(eq(clients.status, 1), words ? or(ilike(clients.name, likeText(words)), ilike(clients.code, likeText(words))) : undefined)).orderBy(asc(clients.name)).limit(FOUND),
      });
    }));
  }

  /** ?clientId, search: a client's active products */
  @Get('products')
  @RequirePermission(READ)
  async products(@Auth() who: Principal, @Query('clientId') clientId?: string, @Query('search') search?: string) {
    return oldOk('Products', await readFor(this.db, who, async (ctx) => {
      const words = typeof search === 'string' ? search.trim() : '';
      return mongoIds(await ctx.tx.select({ id: products.id, name: products.name, code: products.code }).from(products)
        .where(and(eq(products.clientId, await idIn(ctx.tx, clients, clientId, 'Client not found')), eq(products.status, 1), words ? or(ilike(products.name, likeText(words)), ilike(products.code, likeText(words))) : undefined)).orderBy(asc(products.name)).limit(FOUND));
    }));
  }

  private input = async (ctx: Ctx, b: Row) => ({
    plantId: (await optionalIdIn(ctx.tx, plants, b?.plantId, 'Plant not found')) ?? undefined, clientId: (await optionalIdIn(ctx.tx, clients, b?.clientId, 'Client not found')) ?? undefined,
    orderModeId: (await optionalIdIn(ctx.tx, orderModes, b?.orderModeId, 'Order mode not found')) ?? undefined, poNo: b?.poNo, poDate: b?.poDate, requestedDelivery: b?.requestedDelivery, notes: b?.notes,
    lines: Array.isArray(b?.lines) ? await Promise.all((b.lines as Row[]).map(async (l) => ({ ...l, productId: (await optionalIdIn(ctx.tx, products, l?.productId, 'Product not found')) ?? undefined, paperTypeId: await optionalIdIn(ctx.tx, paperTypes, l?.paperTypeId, 'Paper type not found'), orderId: await optionalIdIn(ctx.tx, ordersReceived, l?.orderId, 'Order not found') }))) : undefined,
  });

  /**
   * The user's right where the PO is (owner 2026-11-09, the ERP check): the route's guard only says they hold it at some
   * plant, so a PO of a plant they don't work at is refused; a plant asked for is checked the same way
   */
  private async owned(ctx: Ctx, who: Principal, id: string, permission: string) {
    const uuid = await platformId(ctx.tx, customerPos, id, NOT_FOUND);
    const [po] = await ctx.tx.select({ companyId: customerPos.companyId, plantId: customerPos.plantId }).from(customerPos).where(eq(customerPos.id, uuid)).limit(1);
    if (!po) throw new CompatError(404, NOT_FOUND);
    assertCan(who, permission, po, 'work on this Customer PO');
    return uuid;
  }

  private async atPlant(ctx: Ctx, who: Principal, plantId: string | undefined, permission: string) {
    if (!plantId) return;
    const [plant] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1);
    if (plant) assertCan(who, permission, { companyId: plant.companyId, plantId }, 'work at this plant');
  }

  @Post()
  @RequirePermission(CREATE)
  async create(@Auth() who: Principal, @Body() body: Row) {
    return oldOk('Customer PO saved', await run(this.db, who, async (ctx) => {
      const input = await this.input(ctx, body);
      await this.atPlant(ctx, who, input.plantId, CREATE);
      return mongoIds(await this.pos.create(ctx, input));
    }));
  }

  /** Orders taken before Customer POs existed, joined to theirs */
  @Post('adopt-orders')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async adopt(@Auth() who: Principal) {
    return oldOk('Orders joined to their Customer POs', await run(this.db, who, (ctx) => this.pos.adoptOrders(ctx)));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Customer PO', await readFor(this.db, who, async (ctx) => {
      const uuid = await this.owned(ctx, who, id, READ);
      const [row] = await ctx.tx.select({ updatedAt: customerPos.updatedAt }).from(customerPos).where(eq(customerPos.id, uuid)).limit(1);
      return mongoIds({ ...await this.pos.get(ctx, uuid), __v: versionOf(row?.updatedAt) });
    }));
  }

  @Put(':id')
  @RequirePermission(UPDATE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Customer PO saved', await run(this.db, who, async (ctx) => {
      const uuid = await this.owned(ctx, who, id, UPDATE);
      await assertFresh(ctx, 'customer_pos', uuid, body, 'This Customer PO');
      const input = await this.input(ctx, body);
      await this.atPlant(ctx, who, input.plantId, UPDATE);
      const saved = await this.pos.update(ctx, uuid, input);
      const [row] = await ctx.tx.select({ updatedAt: customerPos.updatedAt }).from(customerPos).where(eq(customerPos.id, uuid)).limit(1);
      return mongoIds({ ...saved, __v: versionOf(row?.updatedAt) });
    }));
  }

  @Post(':id/accept')
  @HttpCode(200)
  @RequirePermission(CREATE)
  async accept(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Customer PO accepted', await run(this.db, who, async (ctx) => mongoIds(await this.pos.accept(ctx, await this.owned(ctx, who, id, CREATE)))));
  }

  /** Closed short: { reason } (its complete Orders closed short with it) */
  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission(CLOSE)
  async close(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Customer PO closed', await run(this.db, who, async (ctx) => mongoIds(await this.pos.close(ctx, await this.owned(ctx, who, id, CLOSE), body?.reason))));
  }

  /** Re-opened: { reason } (its Orders not fully dispatched open for dispatch again) */
  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission(CLOSE)
  async reopen(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Customer PO re-opened', await run(this.db, who, async (ctx) => mongoIds(await this.pos.reopen(ctx, await this.owned(ctx, who, id, CLOSE), body?.reason))));
  }

  /** On hold: { reason } (its open Orders held with it) */
  @Post(':id/hold')
  @HttpCode(200)
  @RequirePermission(CLOSE)
  async hold(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Customer PO on hold', await run(this.db, who, async (ctx) => mongoIds(await this.pos.hold(ctx, await this.owned(ctx, who, id, CLOSE), body?.reason))));
  }

  /** Resumed: { note? } */
  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermission(CLOSE)
  async resume(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Customer PO resumed', await run(this.db, who, async (ctx) => mongoIds(await this.pos.resume(ctx, await this.owned(ctx, who, id, CLOSE), body?.note))));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Customer PO cancelled', await run(this.db, who, async (ctx) => mongoIds(await this.pos.cancel(ctx, await this.owned(ctx, who, id, UPDATE), body?.reason))));
  }
}
