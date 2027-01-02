import { Body, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { DomainError } from '../../../core/domain-error';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { WorkflowService } from '../../../core/workflow/workflow.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { revisionLabel } from '../../../modules/sales/domain/order-rules';
import { CategoriesService } from '../../../modules/masters/categories.service';
import { ClientsService } from '../../../modules/masters/clients.service';
import { ItemsService } from '../../../modules/masters/items.service';
import { OrderModesService } from '../../../modules/masters/order-modes.service';
import { PaperTypesService } from '../../../modules/masters/paper-types.service';
import { ProcessOptionsService } from '../../../modules/masters/process-options.service';
import { ProductsService } from '../../../modules/masters/products.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { OR, SOB } from '../../../modules/sales/order-flow-hooks';
import { OrderFlowService } from '../../../modules/sales/order-flow.service';
import { workUnderWay } from '../../../modules/manufacturing/held-work-views';
import { OrdersService } from '../../../modules/sales/orders.service';
import { SobService } from '../../../modules/sales/sob.service';
import { UsersService } from '../../../modules/users/users.service';
import { CompatController, CompatError, oldOk, decisionOf } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { parsePaging } from '../../../common/paging';
import { addDays } from '../../../common/local-dates';
import { docOfType, oldPaging, ownedDoc, plantFor, readAs, runAs, listAsked } from '../orders-shared';
import { batchesOf, loadMasters, orderInputOf, reasonOf, SalesMasters, sobInputOf, sobRateOf, timeZoneOf } from './sales-input';
import { orderListAsk, sobListAsk } from './sales-lists';
import { oldOrder, oldSob, orderMasterIds, PlatformOrder, PlatformSob, processLogIds, processLogsOf, quantityLogsOf, REMARK_MARK, sobMasterIds } from './sales-shapes';
import { asc, eq, inArray } from 'drizzle-orm';
import { changeLog, items, processOptions } from '../../../db/schema';
import { people, person } from '../../inventory/shared';
import { assertFresh } from '../../compat-version';

const ORDER = 'orderreceivedreport';
const BOOKING = 'salesOrderBooking';
type Body = Record<string, unknown>;
const ORDER_NOT_FOUND = 'Order not found';
const SOB_NOT_FOUND = 'Sales Order Booking not found';

const emptyPage = (paging: { page: number; limit: number }) => ({ data: [], pagination: { total: 0, page: paging.page, limit: paging.limit, totalPages: 0, hasNextPage: false, hasPrevPage: paging.page > 1 } });

/** The record status sent by a list's Cancel (status 3) or the Cancelled Records screen's revoke (status 1, isRevoked) */
const recordAsk = (body: Body): 'cancel' | 'revoke' | null => {
  if (Number(body.status) === 3 || Number(body.status) === 2) return 'cancel';
  if (body.isRevoked === true || body.isRevoked === 'true') return 'revoke';
  return null;
};

/** The fields of an edit other than the status ones (an edit that only moves the status changes nothing else) */
const editFields = (body: Body, statusField: string) => Object.keys(body).filter((k) => ![statusField, 'status', 'isRevoked', 'cancelReason', 'editReasons', '_editReasons', 'reason', 'remark', '_id', 'id'].includes(k));

class SalesBase {
  protected readonly masters: SalesMasters;

  constructor(
    protected readonly db: DbService,
    protected readonly docs: DocumentService,
    protected readonly orders: OrdersService,
    protected readonly sobs: SobService,
    protected readonly flow: OrderFlowService,
    clients: ClientsService, products: ProductsService, categories: CategoriesService, paperTypes: PaperTypesService,
    orderModes: OrderModesService, options: ProcessOptionsService, items: ItemsService, users: UsersService,
  ) {
    this.masters = { clients, products, categories, paperTypes, orderModes, options, items, users };
  }

  protected async orderDocs(ctx: Ctx, list: PlatformOrder[]) {
    const m = await loadMasters(ctx, this.masters, list.map(orderMasterIds));
    // Its Job Cards (cancelled ones not): one made locks the order's edit, as TEAM's (the list's Edit and the form say why)
    const cards = await this.orders.workOrdersOf(ctx, list.map((o) => o.id));
    return list.map((o) => ({ ...oldOrder(o, m), jobCards: cards.get(o.id) ?? [], jobCardGenerated: (cards.get(o.id) ?? []).length > 0 }));
  }

  protected async sobDocs(ctx: Ctx, list: PlatformSob[]) {
    const m = await loadMasters(ctx, this.masters, list.map(sobMasterIds));
    return list.map((s) => oldSob(s, m));
  }
}

/**
 * Order Received, as the current app's /admin/order-received (main:backend/modules/order): the list (its screens' query read
 * by sales-lists.ts), take an order (one per product), the order, its edit (PUT and PATCH): fields, complete (its SOB is
 * made), back to pending, the list's Cancel (status 3). On the platform's OrdersService / OrderFlowService, its rights
 * (orderreceivedreport_*) and its plant check.
 */
@CompatController('order-received')
export class CompatOrderReceivedController extends SalesBase {
  constructor(
    db: DbService, docs: DocumentService, orders: OrdersService, sobs: SobService, flow: OrderFlowService,
    clients: ClientsService, products: ProductsService, categories: CategoriesService, paperTypes: PaperTypesService,
    orderModes: OrderModesService, options: ProcessOptionsService, items: ItemsService, users: UsersService,
  ) {
    super(db, docs, orders, sobs, flow, clients, products, categories, paperTypes, orderModes, options, items, users);
  }

  @Get()
  @RequirePermission(`${ORDER}_read`)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const paging = oldPaging(query);
    const page = await readAs(this.db, who, async (ctx) => {
      const ask = await orderListAsk(ctx, query);
      if (!ask.query) return emptyPage(paging);
      const got = await this.orders.list(ctx, ask.query, scopeOfAny(who, [`${ORDER}_read`]), paging);
      const full = await this.orders.getMany(ctx, got.data.map((r) => r.id));
      return { data: await this.orderDocs(ctx, full), pagination: got.pagination };
    });
    return oldOk('Orders fetched successfully', mongoIds(page));
  }

  /**
   * The Orders list's rows, slim (owner 2026-11-09, a list shows its key columns): number, client, product (a repeat said),
   * quantity, due date (its order date and days to deliver), status; the same search, status, plant scope and right as the
   * platform's list. The counts per status come from /counts
   */
  @Get('rows')
  @RequirePermission(`${ORDER}_read`)
  async rows(@Auth() who: Principal, @Query() query: Body) {
    const paging = parsePaging({ page: query.page as string | undefined, limit: query.limit as string | undefined });
    const status = typeof query.status === 'string' && query.status ? query.status : undefined;
    const got = await readAs(this.db, who, async (ctx) => this.orders.list(ctx, { ...await listAsked(ctx, query), status }, scopeOfAny(who, [`${ORDER}_read`]), paging));
    const rows = got.data.map((r) => ({ ...r, dueDate: addDaysTo(r.orderDate, r.etcDays) }));
    return oldOk('Orders', mongoIds({ data: rows, pagination: got.pagination }));
  }

  /** The Orders list's counts per status, for its tabs (the same search, plant scope and right) */
  @Get('counts')
  @RequirePermission(`${ORDER}_read`)
  async counts(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('Order counts', await readAs(this.db, who, async (ctx) => this.orders.counts(ctx, { ...await listAsked(ctx, query), sort: undefined }, scopeOfAny(who, [`${ORDER}_read`]))));
  }

  @Post()
  @RequirePermission(`${ORDER}_create`)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => {
      const plantId = await plantFor(ctx, who, `${ORDER}_create`, body?.plantId);
      const input = await orderInputOf(ctx, this.masters, body || {}, await timeZoneOf(ctx, plantId));
      const orders = await this.orders.create(ctx, { ...input, plantId });
      return this.orderDocs(ctx, await this.orders.getMany(ctx, orders.map((o) => o.id)));
    });
    if (made.length > 1) return oldOk(`${made.length} orders created successfully (one for each product)`, mongoIds({ data: made, allCreated: true }));
    return oldOk('Order created successfully', mongoIds(made[0]));
  }

  @Get(':id')
  @RequirePermission(`${ORDER}_read`)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const doc = await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OR, `${ORDER}_read`, ORDER_NOT_FOUND);
      return (await this.orderDocs(ctx, [await this.orders.get(ctx, uuid)]))[0];
    });
    return oldOk('Order fetched successfully', mongoIds(doc));
  }

  @Put(':id')
  @RequirePermission(`${ORDER}_update`)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return this.edit(who, id, body || {});
  }

  /** Closed short by hand (owner 2026-11-22, ERPNext: a Sales Order's Close): { reason } */
  @Post(':id/close-short')
  @HttpCode(200)
  @RequirePermission(`${ORDER}_close`)
  async closeShort(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OR, `${ORDER}_close`, ORDER_NOT_FOUND);
      return (await this.orderDocs(ctx, [await this.orders.closeShort(ctx, uuid, reasonOf(body) ?? '')]))[0];
    });
    return oldOk(`${doc.orderNo} is closed`, mongoIds(doc));
  }

  /**
   * On hold (report 2026-12-01 item 17; ERPNext: Sales Order Hold): { reason }. No Job Sheet, MR or dispatch is made for
   * it until it is resumed
   */
  @Post(':id/hold')
  @HttpCode(200)
  @RequirePermission(`${ORDER}_close`)
  async hold(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OR, `${ORDER}_close`, ORDER_NOT_FOUND);
      return (await this.orderDocs(ctx, [await this.orders.hold(ctx, uuid, reasonOf(body) ?? '')]))[0];
    });
    return oldOk(`${doc.orderNo} is on hold`, mongoIds(doc));
  }

  /** What of it is under way now, and who stopped it since its hold (owner 2027-01-02): for its Hold and Resume */
  @Get(':id/under-way')
  @RequirePermission(`${ORDER}_close`)
  async underWay(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Under way', mongoIds(await readAs(this.db, who, async (ctx) => workUnderWay(ctx, await ownedDoc(this.docs, ctx, who, id, OR, `${ORDER}_close`, ORDER_NOT_FOUND)))));
  }

  /** Resumed: { note? } */
  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermission(`${ORDER}_close`)
  async resume(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OR, `${ORDER}_close`, ORDER_NOT_FOUND);
      return (await this.orderDocs(ctx, [await this.orders.resume(ctx, uuid, body?.note)]))[0];
    });
    return oldOk(`${doc.orderNo} is resumed`, mongoIds(doc));
  }

  /** A closed order open for dispatch again (owner decision 2026-10-31, on the screens 2026-11-22): { reason } */
  @Post(':id/reopen-for-dispatch')
  @HttpCode(200)
  @RequirePermission(`${ORDER}_close`)
  async reopenForDispatch(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OR, `${ORDER}_close`, ORDER_NOT_FOUND);
      const reason = reasonOf(body) ?? '';
      if (reason.trim().length < 5) throw new DomainError('Say why the order is opened for dispatch again (at least 5 characters)', 422);
      return (await this.orderDocs(ctx, [await this.orders.reopenForDispatch(ctx, uuid, reason)]))[0];
    });
    return oldOk(`${doc.orderNo} is open for dispatch again`, mongoIds(doc));
  }

  @Patch(':id')
  @RequirePermission(`${ORDER}_update`)
  async patch(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return this.edit(who, id, body || {});
  }

  /**
   * The current app's one edit: the list's Cancel (status 3, needs orderreceivedreport_delete as the platform's
   * cancel), the fields, then orderReceivedStatus (complete: its SOB is made; pending: back from complete)
   */
  private async edit(who: Principal, id: string, body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const ask = recordAsk(body);
      const uuid = ask ? await ownedDoc(this.docs, ctx, who, id, OR, `${ORDER}_delete`, ORDER_NOT_FOUND) : await ownedDoc(this.docs, ctx, who, id, OR, `${ORDER}_update`, ORDER_NOT_FOUND);
      await assertFresh(ctx, 'orders_received', uuid, body, 'This order');
      if (ask === 'cancel') {
        await this.flow.cancelOrder(ctx, uuid, reasonOf(body) ?? '');
      } else if (ask === 'revoke') {
        // The Cancelled Records' Restore: back as it was, its SOB left as it is
        await this.orders.restore(ctx, uuid, reasonOf(body));
      } else {
        if (editFields(body, 'orderReceivedStatus').length) {
          const before = await this.orders.get(ctx, uuid);
          const input = await orderInputOf(ctx, this.masters, body, await timeZoneOf(ctx, before.plantId), before);
          // Its days to deliver: their own right, checked by the order flow; a larger value, its client's credit too
          await this.flow.updateOrder(ctx, uuid, input, { actor: who, creditReleaseReason: typeof body.creditReleaseReason === 'string' ? body.creditReleaseReason : null });
        }
        const wanted = typeof body.orderReceivedStatus === 'string' ? body.orderReceivedStatus.trim().toLowerCase() : '';
        const now = (await this.orders.get(ctx, uuid)).status;
        if (['complete', 'completed'].includes(wanted) && now === 'pending') await this.flow.completeOrder(ctx, uuid, { actor: who, releaseReason: typeof body.creditReleaseReason === 'string' ? body.creditReleaseReason : null, soonReason: typeof body.soonReason === 'string' ? body.soonReason : null });
        else if (wanted === 'pending' && now === 'complete') await this.orders.reopen(ctx, uuid, reasonOf(body));
      }
      return (await this.orderDocs(ctx, [await this.orders.get(ctx, uuid)]))[0];
    });
    return oldOk(recordAsk(body) === 'cancel' ? 'Order deleted successfully' : 'Order updated successfully', mongoIds(doc));
  }
}

/**
 * Sales Order Booking, as the current app's /admin/sales-order-booking: the list, the SOB of an order (by-order), the
 * SOB, its edit (PUT and PATCH: the process, complete, back to pending, the list's Cancel), Update Quantity; POST only
 * for an order still pending (the platform makes the SOB when its order is completed). On the platform's SobService /
 * OrderFlowService, its rights (salesOrderBooking_*) and its plant check.
 */
@CompatController('sales-order-booking')
export class CompatSobController extends SalesBase {
  constructor(
    db: DbService, docs: DocumentService, orders: OrdersService, sobs: SobService, flow: OrderFlowService,
    clients: ClientsService, products: ProductsService, categories: CategoriesService, paperTypes: PaperTypesService,
    orderModes: OrderModesService, options: ProcessOptionsService, items: ItemsService, users: UsersService, private readonly workflow: WorkflowService,
  ) {
    super(db, docs, orders, sobs, flow, clients, products, categories, paperTypes, orderModes, options, items, users);
  }

  @Get()
  @RequirePermission(`${BOOKING}_read`)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const paging = oldPaging(query);
    const page = await readAs(this.db, who, async (ctx) => {
      const ask = await sobListAsk(ctx, query);
      if (!ask.query) return emptyPage(paging);
      const got = await this.sobs.list(ctx, ask.query, scopeOfAny(who, [`${BOOKING}_read`]), paging);
      const full = await this.sobs.getMany(ctx, got.data.map((r) => r.id));
      return { data: await this.sobDocs(ctx, full), pagination: got.pagination };
    });
    return oldOk('Sales Order Bookings fetched successfully', mongoIds(page));
  }

  /**
   * The SOB list's rows, slim (owner 2026-11-09): number, client, product (a repeat said), quantity, its order, status;
   * the same search, status, plant scope and right as the platform's list. The counts per status come from /counts
   */
  @Get('rows')
  @RequirePermission(`${BOOKING}_read`)
  async rows(@Auth() who: Principal, @Query() query: Body) {
    const paging = parsePaging({ page: query.page as string | undefined, limit: query.limit as string | undefined });
    const status = typeof query.status === 'string' && query.status ? query.status : undefined;
    const got = await readAs(this.db, who, async (ctx) => this.sobs.list(ctx, { ...await listAsked(ctx, query), status }, scopeOfAny(who, [`${BOOKING}_read`]), paging));
    return oldOk('SOBs', mongoIds(got));
  }

  /** The SOB list's counts per status, for its tabs (the same search, plant scope and right) */
  @Get('counts')
  @RequirePermission(`${BOOKING}_read`)
  async counts(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('SOB counts', await readAs(this.db, who, async (ctx) => this.sobs.counts(ctx, { ...await listAsked(ctx, query), sort: undefined }, scopeOfAny(who, [`${BOOKING}_read`]))));
  }

  /**
   * The current app's create: on the platform an SOB is made when its order is completed, so a create names its order
   * (orderReceivedId): a pending order is completed (its SOB made) and the process sent is saved on it
   */
  @Post()
  @RequirePermission(`${ORDER}_update`)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const ref = body?.orderReceivedId && typeof body.orderReceivedId === 'object' ? (body.orderReceivedId as Body)._id : body?.orderReceivedId;
      if (!ref) throw new CompatError(400, 'An SOB is made from its order: complete the order received (orderReceivedId)');
      const orderId = await ownedDoc(this.docs, ctx, who, ref, OR, `${ORDER}_update`, ORDER_NOT_FOUND);
      const order = await this.orders.get(ctx, orderId);
      if (order.status !== 'pending') throw new CompatError(400, `${order.number} already has its SOB`);
      const { sob } = await this.flow.completeOrder(ctx, orderId, { actor: who });
      const made = await this.sobs.get(ctx, sob.id);
      const input = await sobInputOf(ctx, body, made);
      if (Object.keys(input).length) await this.sobs.update(ctx, sob.id, input, who);
      return (await this.sobDocs(ctx, [await this.sobs.get(ctx, sob.id)]))[0];
    });
    return oldOk('Sales Order Booking created successfully', mongoIds(doc));
  }

  /** The order's SOB (its open one, else its latest) as the current app's findByOrderReceivedId; none: null */
  @Get('by-order/:orderReceivedId')
  @RequirePermission(`${BOOKING}_read`)
  async byOrder(@Auth() who: Principal, @Param('orderReceivedId') orderReceivedId: string) {
    const doc = await readAs(this.db, who, async (ctx) => {
      const orderId = await docOfType(ctx, orderReceivedId, OR, ORDER_NOT_FOUND);
      const got = await this.sobs.list(ctx, { orderId }, scopeOfAny(who, [`${BOOKING}_read`]), { page: 1, limit: 50, offset: 0 });
      const full = await this.sobs.getMany(ctx, got.data.map((r) => r.id));
      const chosen = full.find((s) => s.status !== 'cancelled') ?? full[0];
      return chosen ? (await this.sobDocs(ctx, [chosen]))[0] : null;
    });
    return oldOk('Sales Order Booking fetched successfully', mongoIds(doc));
  }

  @Get(':id')
  @RequirePermission(`${BOOKING}_read`)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const doc = await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, SOB, `${BOOKING}_read`, SOB_NOT_FOUND);
      const sob = await this.sobs.get(ctx, uuid);
      // Its Quantity Change History: the order's quantity changes since the SOB was made (its change documents)
      const history = await ctx.tx.select({ changes: changeLog.changes, reason: changeLog.reason, userId: changeLog.userId, at: changeLog.at })
        .from(changeLog).where(eq(changeLog.docId, sob.orderId)).orderBy(asc(changeLog.seq));
      // Its Process Selection Change History: its own process changes after approval (its change log), ids by name
      const own = await ctx.tx.select({ action: changeLog.action, changes: changeLog.changes, reason: changeLog.reason, userId: changeLog.userId, at: changeLog.at })
        .from(changeLog).where(eq(changeLog.docId, sob.id)).orderBy(asc(changeLog.seq));
      const names = await people(ctx, [...history, ...own].map((h) => h.userId));
      const ids = processLogIds(own);
      const named = new Map(ids.length ? [
        ...(await ctx.tx.select({ id: processOptions.id, name: processOptions.name }).from(processOptions).where(inArray(processOptions.id, ids))).map((r) => [r.id, r.name] as const),
        ...(await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, ids))).map((r) => [r.id, r.name] as const),
      ] : []);
      const m = await loadMasters(ctx, this.masters, [sobMasterIds(sob)]);
      const personOf = (u: string | null) => person(names, u)?.name ?? '';
      return oldSob(sob, m, quantityLogsOf(history, sob.createdAt, personOf), processLogsOf(own, (id) => named.get(id) ?? id, personOf));
    });
    return oldOk('Sales Order Booking fetched successfully', mongoIds(doc));
  }

  @Put(':id')
  @RequirePermission(`${BOOKING}_update`)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return this.edit(who, id, body || {});
  }

  @Patch(':id')
  @RequirePermission(`${BOOKING}_update`)
  async patch(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return this.edit(who, id, body || {});
  }

  /** The list's Cancel (status 3: salesOrderBooking_delete), the process, then salesOrderBookingStatus (complete / back to pending) */
  private async edit(who: Principal, id: string, body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const ask = recordAsk(body);
      const uuid = ask ? await ownedDoc(this.docs, ctx, who, id, SOB, `${BOOKING}_delete`, SOB_NOT_FOUND) : await ownedDoc(this.docs, ctx, who, id, SOB, `${BOOKING}_update`, SOB_NOT_FOUND);
      await assertFresh(ctx, 'sales_order_bookings', uuid, body, 'This SOB');
      if (ask === 'cancel') {
        await this.sobs.cancel(ctx, uuid, reasonOf(body) ?? '');
      } else if (ask === 'revoke') {
        await this.sobs.restore(ctx, uuid, reasonOf(body));
      } else {
        const wanted = typeof body.salesOrderBookingStatus === 'string' ? body.salesOrderBookingStatus.trim().toLowerCase() : '';
        // Taken back from approval first: the form sends its whole page with the status, and an SOB waiting is not changed
        if (wanted === 'pending' && (await this.sobs.get(ctx, uuid)).status === 'pending_approval') await this.sobs.recall(ctx, uuid);
        if (editFields(body, 'salesOrderBookingStatus').length) {
          // The artwork number and the extra notes are the order's: typed on the SOB they are saved on its order (the
          // current app saved both from the SOB, the artwork number upper-cased); the ArtWork and Job Sheet read them there
          const sob = await this.sobs.get(ctx, uuid);
          const number = typeof body.artWorkNumber === 'string' ? body.artWorkNumber.trim().toUpperCase() : '';
          const onOrder: { artworkNumber?: string; extraNotes?: string | null } = {};
          if (number && number !== (sob.order.artworkNumber ?? '')) onOrder.artworkNumber = number;
          if (body.extraNotes !== undefined) {
            const notes = typeof body.extraNotes === 'string' && body.extraNotes.trim() ? body.extraNotes.trim() : null;
            if (notes !== (sob.order.extraNotes ?? null)) onOrder.extraNotes = notes;
          }
          if (Object.keys(onOrder).length) await this.orders.update(ctx, sob.order.id, onOrder);
          // The rate is the order's too: one typed on the SOB is saved on its order (2026-11-18: an order with no rate
          // took none from the SOB, which said "saved"), with its reason when it differs from the product's rate
          const rate = sobRateOf(body);
          if (rate !== undefined && rate !== sob.order.rate) {
            await this.orders.update(ctx, sob.order.id, { rate, ...(typeof body.rateChangeReason === 'string' && body.rateChangeReason.trim() ? { rateChangeReason: body.rateChangeReason.trim() } : {}) });
          }
          const input = await sobInputOf(ctx, body, await this.sobs.get(ctx, uuid));
          if (Object.keys(input).length) await this.sobs.update(ctx, uuid, input, who);
        }
        const now = (await this.sobs.get(ctx, uuid)).status;
        if (['complete', 'completed'].includes(wanted) && now === 'pending') await this.flow.completeSob(ctx, uuid);
        else if (wanted === 'pending' && now === 'complete') await this.sobs.reopen(ctx, uuid, reasonOf(body));
      }
      return (await this.sobDocs(ctx, [await this.sobs.get(ctx, uuid)]))[0];
    });
    return oldOk(recordAsk(body) === 'cancel' ? 'Sales Order Booking deleted successfully' : 'Sales Order Booking updated successfully', mongoIds(doc));
  }

  /** Its revisions, and the approval waiting: the step, and whether this user may decide it */
  @Get(':id/approval')
  @RequirePermission(`${BOOKING}_read`)
  async approval(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('SOB approval', mongoIds(await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, SOB, `${BOOKING}_read`, SOB_NOT_FOUND);
      const sob = await this.sobs.get(ctx, uuid);
      return { status: sob.status, revision: revisionLabel(sob.revision), revisions: await this.sobs.revisions(ctx, uuid), waiting: await this.workflow.waitingOn(ctx, who, uuid), lastReason: sob.status === 'pending' ? await this.sobs.lastReason(ctx, uuid) : null };
    })));
  }

  /** The approver's decision: { decision: approve | reject, comment }. The rule's step right is the workflow's further check */
  @Post(':id/decide')
  @HttpCode(200)
  @RequirePermission(`${BOOKING}_approve`)
  async decide(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('SOB decided', mongoIds(await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, SOB, `${BOOKING}_read`, SOB_NOT_FOUND);
      const decision = decisionOf(body?.decision);
      await this.flow.decideSob(ctx, who, uuid, decision, typeof body?.comment === 'string' ? body.comment : undefined);
      return { status: (await this.sobs.get(ctx, uuid)).status };
    })));
  }

  /** Update Quantity (UpdateQuantityModal): { newQuantity, batches, reason, remark } → the platform's updateQuantity */
  @Put(':id/update-quantity')
  @RequirePermission(`${BOOKING}_update`)
  @HttpCode(200)
  async updateQuantity(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, SOB, `${BOOKING}_update`, SOB_NOT_FOUND);
      const sob = await this.sobs.get(ctx, uuid);
      const quantity = Number(String(body?.newQuantity ?? body?.quantity ?? '').replace(/,/g, ''));
      if (!Number.isFinite(quantity) || quantity <= 0) throw new CompatError(400, 'New quantity must be a positive number');
      const batches = Array.isArray(body?.batches) && body.batches.length ? await batchesOf(ctx, body.batches, await timeZoneOf(ctx, sob.plantId)) : undefined;
      // The reason and the remark, kept apart for the Quantity Change History (quantityLogsOf reads them back)
      const remark = typeof body?.remark === 'string' ? body.remark.trim() : '';
      const reason = `${typeof body?.reason === 'string' ? body.reason.trim() : ''}${remark ? `${REMARK_MARK}${remark}` : ''}`;
      const creditReleaseReason = typeof body?.creditReleaseReason === 'string' ? body.creditReleaseReason : null;
      await this.flow.updateQuantity(ctx, uuid, { quantity, ...(batches ? { batches } : {}), reason, creditReleaseReason }, who);
      return (await this.sobDocs(ctx, [await this.sobs.get(ctx, uuid)]))[0];
    });
    return oldOk('Sales Order Booking quantity updated successfully', mongoIds(doc));
  }
}

/** A date (YYYY-MM-DD) and a number of days later */
const addDaysTo = (date: string | null, days: number | null) => (date && days !== null && Number.isFinite(Number(days)) ? addDays(date, Number(days)) : null);
