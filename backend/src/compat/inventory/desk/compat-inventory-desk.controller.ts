import { Body, Get, Headers, HttpCode, HttpException, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { ScanRecordsService } from '../../../core/records/scan-records.service';
import { ScannersService } from '../../../core/records/scanners.service';
import { Ctx, DbService } from '../../../db/db.service';
import { grns, items, materialRequisitions, purchaseReturnLines, purchaseReturns } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { CustomerPaperService } from '../../../modules/inventory-desk/customer-paper.service';
import { DeskNeedsService } from '../../../modules/inventory-desk/desk-needs.service';
import { DeskReceivingService } from '../../../modules/inventory-desk/desk-receiving.service';
import { DeskStoreService } from '../../../modules/inventory-desk/desk-store.service';
import { FloorMapService } from '../../../modules/inventory-desk/floor-map.service';
import { LotRef, RacksService } from '../../../modules/inventory-desk/racks.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { oldPaging, plantFor, readAs, runAs, textOf } from '../../orders/orders-shared';
import { listAsk } from '../../orders/production/list-ask';
import { idIn } from '../shared';
import { lotIdOf } from '../stock/lot-id';

type Body = Record<string, unknown> | undefined;
type Query = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Pallets, racks and stores go out with the platform's own ids, and come back as they were read */
const idOf = (v: unknown, what = 'That'): string => {
  const id = textOf(v);
  if (!UUID.test(id)) throw new CompatError(404, `${what} is not found. Reload the page.`);
  return id;
};
const rowsOf = <T>(v: unknown): T[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') as T[] : []);

const STOCK = 'stock_read';
const POST_STOCK = 'stock_post';
/** Who approves stock corrections approves the map too, and says which scanners may be used */
const APPROVE = 'stockAdjustment_approve';

/**
 * What the inventory pages do by pallet (owner 2027-01-01): racks and where each pallet stands (GRN, stock item), a
 * pallet found by its label (Material Issue, Stock Transfer), a rack counted (Stock Reconciliation), Review in one
 * click, bad sheets for a smaller size (Purchase Return) and the customers' own paper. The plant: the one given, else
 * the person's own
 */
@CompatController('inventory-desk')
export class CompatInventoryDeskController {
  constructor(
    private readonly db: DbService, private readonly needs: DeskNeedsService, private readonly receiving: DeskReceivingService, private readonly customer: CustomerPaperService,
    private readonly store: DeskStoreService, private readonly racks: RacksService,
    private readonly scans: ScanRecordsService, private readonly scanners: ScannersService, private readonly map: FloorMapService,
  ) {}

  private read<T>(who: Principal, right: string, q: Query, work: (ctx: Ctx, plantId: string) => Promise<T>) {
    return readAs(this.db, who, async (ctx) => work(ctx, await plantFor(ctx, who, right, q.plantId)));
  }

  private write<T>(who: Principal, right: string, body: Body, work: (ctx: Ctx, plantId: string) => Promise<T>) {
    return runAs(this.db, who, async (ctx) => work(ctx, await plantFor(ctx, who, right, body?.plantId)));
  }

  /** Review in one click: every open line from stock first, the rest to buy */
  @Post('needs/:id/approve')
  @RequirePermission('materialRequisition_approve')
  @HttpCode(200)
  async approve(@Auth() who: Principal, @Param('id') id: string) {
    const r = await runAs(this.db, who, async (ctx) => this.needs.approve(ctx, who, await idIn(ctx.tx, materialRequisitions, id, 'Material requisition not found')));
    return oldOk(r.short ? `${r.mr.number} approved. ${r.short === 1 ? 'One item is' : `${r.short} items are`} to buy: send for RFQ.` : `${r.mr.number} approved, all from stock`, { lines: r.lines, short: r.short });
  }

  // ---- Racks and pallets ----

  @Get('racks')
  @RequirePermission(STOCK)
  async rackList(@Auth() who: Principal, @Query() q: Query) {
    return oldOk('Racks', await this.read(who, STOCK, q, async (ctx, plantId) => ({ racks: await this.racks.list(ctx, plantId), stores: await this.racks.stores(ctx, plantId) })));
  }

  @Post('racks')
  @RequirePermission(POST_STOCK)
  @HttpCode(200)
  async addRack(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Rack added', await this.write(who, POST_STOCK, body, (ctx, plantId) => this.racks.add(ctx, plantId, { storageLocationId: idOf(body?.storageLocationId, 'The store'), name: body?.name, maxPallets: body?.maxPallets })));
  }

  @Post('racks/:id')
  @RequirePermission(POST_STOCK)
  @HttpCode(200)
  async changeRack(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    await this.write(who, POST_STOCK, body, (ctx, plantId) => this.racks.change(ctx, plantId, idOf(id, 'The rack'), { name: body?.name, maxPallets: body?.maxPallets, active: typeof body?.active === 'boolean' ? body.active : undefined }));
    return oldOk('Saved', null);
  }

  /** ?grn=<id> or ?item=<id>: its pallets in the stores, and the racks they may stand in */
  @Get('lots')
  @RequirePermission(STOCK)
  async lots(@Auth() who: Principal, @Query() q: Query) {
    return oldOk('Pallets', await this.read(who, STOCK, q, async (ctx, plantId) => {
      const of = textOf(q.grn) ? { grnId: await idIn(ctx.tx, grns, q.grn, 'GRN not found') } : { itemId: await idIn(ctx.tx, items, q.item, 'Item not found') };
      return { lots: await this.store.lotsOf(ctx, plantId, of), racks: (await this.racks.list(ctx, plantId)).filter((r) => r.status === 1) };
    }));
  }

  @Post('lots/rack')
  @RequirePermission(POST_STOCK)
  @HttpCode(200)
  async place(@Auth() who: Principal, @Body() body: Body) {
    const lots = rowsOf<LotRef & { rackId: string }>(body?.lots);
    if (!lots.length) throw new CompatError(400, 'Choose the racks first');
    await this.write(who, POST_STOCK, body, async (ctx, plantId) => {
      for (const l of lots) await this.racks.put(ctx, plantId, { itemId: idOf(l.itemId, 'The pallet'), storageLocationId: idOf(l.storageLocationId, 'The pallet'), batch: textOf(l.batch) }, idOf(l.rackId, 'The rack'));
    });
    return oldOk(lots.length === 1 ? 'Put away' : `${lots.length} pallets put away`, null);
  }

  /** ?code=: what a pallet's label says. stockId: the row the old forms name a lot by */
  @Get('store/find')
  @RequirePermission(STOCK)
  async find(@Auth() who: Principal, @Query() q: Query, @Headers('x-scanner') key?: string) {
    const from = await this.scanners.check(who, key);
    const found = await this.read(who, STOCK, q, (ctx, plantId) => this.store.findLots(ctx, plantId, textOf(q.code)));
    if (!found.length) await this.scans.refused(who, q.code, 'Pallet', 'Not in stock', null, from?.id);
    return oldOk('Pallets', found.map((l) => ({ ...l, stockId: lotIdOf({ storageLocationId: l.storageLocationId, itemId: l.itemId, batch: l.batch, stockType: 'unrestricted' }) })));
  }

  /** { code, to, quantity?, from?, scannedAt? }: a pallet scanned and where it goes. Refused: kept in the scan records */
  @Post('store/scan-move')
  @RequirePermission(POST_STOCK)
  @HttpCode(200)
  async scanMove(@Auth() who: Principal, @Body() body: Body, @Headers('x-scanner') key?: string) {
    const at = new Date(textOf(body?.scannedAt));
    let from: { id: string } | null = null;
    try {
      from = await this.scanners.check(who, key);
      const r = await this.write(who, POST_STOCK, body, (ctx, plantId) => this.store.scanMove(ctx, who, plantId, { code: textOf(body?.code), to: textOf(body?.to), quantity: body?.quantity, from: textOf(body?.from) ? idOf(body?.from, 'The place') : null }));
      return oldOk(r.done ? r.text : 'In more than one place', r);
    } catch (e) {
      const why = e instanceof DomainError || e instanceof HttpException ? e.message : null;
      if (why) await this.scans.refused(who, `${textOf(body?.code)} to ${textOf(body?.to)}`, 'Scan to move', why, Number.isNaN(at.getTime()) ? null : at, from?.id);
      throw e;
    }
  }

  /** ?kind= refused / label / again (printed again), ?q= a code or a person */
  @Get('scan-records')
  @RequirePermission(STOCK)
  async scanRecords(@Auth() who: Principal, @Query() q: Query) {
    return oldOk('Scan records', await readAs(this.db, who, (ctx) => this.scans.list(ctx, { kind: textOf(q.kind), q: textOf(q.q) }, oldPaging(q, 25))));
  }

  @Get('scanners')
  @RequirePermission(STOCK)
  async scannerList(@Auth() who: Principal, @Headers('x-scanner') key?: string) {
    return oldOk('Scanners', await readAs(this.db, who, (ctx) => this.scanners.list(ctx, key)));
  }

  /** { name }: this device registered; its key is answered once and sent with its scans (X-Scanner) */
  @Post('scanners')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  async registerScanner(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Registered', await runAs(this.db, who, (ctx) => this.scanners.register(ctx, body?.name)));
  }

  @Post('scanners/:id')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  async turnScanner(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const r = await runAs(this.db, who, (ctx) => this.scanners.turn(ctx, idOf(id, 'The scanner'), body?.on === true));
    return oldOk(`${r.name} is turned ${body?.on === true ? 'on' : 'off'}`, null);
  }

  // ---- The floor map ----

  @Get('floor-map')
  @RequirePermission(STOCK)
  async floorMap(@Auth() who: Principal, @Query() q: Query) {
    return oldOk('Floor map', await this.read(who, STOCK, q, (ctx, plantId) => this.map.get(ctx, plantId)));
  }

  /** { version (the one it was drawn from), shapes }: a new version */
  @Post('floor-map')
  @RequirePermission(POST_STOCK)
  @HttpCode(200)
  async saveFloorMap(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Floor map saved: it shows once another person approves it', await this.write(who, POST_STOCK, body, (ctx, plantId) => this.map.save(ctx, plantId, { version: body?.version, shapes: body?.shapes })));
  }

  /** { version, approve, note }: the waiting drawing approved or refused, never by who drew it */
  @Post('floor-map/decide')
  @RequirePermission(APPROVE)
  @HttpCode(200)
  async decideFloorMap(@Auth() who: Principal, @Body() body: Body) {
    return oldOk(body?.approve === true ? 'Floor map approved' : 'Floor map refused', await this.write(who, APPROVE, body, (ctx, plantId) => this.map.decide(ctx, plantId, { version: body?.version, approve: body?.approve === true, note: body?.note })));
  }

  @Get('racks/:id/lots')
  @RequirePermission(STOCK)
  async rackLots(@Auth() who: Principal, @Param('id') id: string, @Query() q: Query) {
    return oldOk('Pallets', await this.read(who, STOCK, q, (ctx, plantId) => this.map.rackLots(ctx, plantId, idOf(id, 'The rack'))));
  }

  // ---- A rack counted ----

  @Get('store/count')
  @RequirePermission(STOCK)
  async rackToCount(@Auth() who: Principal, @Query() q: Query) {
    return oldOk('Rack', await this.read(who, STOCK, q, (ctx, plantId) => this.store.rackToCount(ctx, plantId, idOf(q.storageLocationId, 'The store'), textOf(q.rackId) === 'none' ? 'none' : idOf(q.rackId, 'The rack'))));
  }

  @Post('store/count')
  @RequirePermission('stockAdjustment_create')
  @HttpCode(200)
  async count(@Auth() who: Principal, @Body() body: Body) {
    const c = await this.write(who, 'stockAdjustment_create', body, (ctx, plantId) => this.store.count(ctx, who, plantId, { storageLocationId: idOf(body?.storageLocationId, 'The store'), rackId: textOf(body?.rackId) === 'none' ? 'none' : idOf(body?.rackId, 'The rack'), lines: rowsOf(body?.lines) }));
    return oldOk(!c.differs ? 'Everything matches' : c.posted ? `${c.number}: stock is corrected` : `${c.number}: the approver sees the difference`, c);
  }

  // ---- Rejected sheets for a smaller size ----

  @Post('returns/:id/smaller')
  @RequirePermission('purchaseReturn_update')
  @HttpCode(200)
  async smaller(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const s = await runAs(this.db, who, async (ctx) => this.receiving.smaller(ctx, who, await idIn(ctx.tx, purchaseReturns, id, 'Purchase return not found'), await idIn(ctx.tx, purchaseReturnLines, body?.lineId, 'That pallet is not on this return'), { widthIn: body?.widthIn, lengthIn: body?.lengthIn, sheets: body?.sheets }));
    return oldOk(`${s.sheets} sheets of ${s.item.size} are in stock`, s);
  }

  // ---- The customers' own paper ----

  @Get('customer-paper')
  @RequirePermission('grn_read')
  async customerPaper(@Auth() who: Principal, @Query() q: Query) {
    const ask = listAsk(q, 'paperTab');
    const { page, limit } = oldPaging(q, 25);
    return oldOk('Customer paper', await this.read(who, 'grn_read', q, async (ctx, plantId) => {
      const list = await this.customer.list(ctx, plantId, { q: ask.q ?? undefined, status: ask.statuses[0], page, limit });
      return { data: list.data.map((r) => ({ ...r, _id: r.id })), total: list.pagination.total, page: list.pagination.page, limit: list.pagination.limit, totalPages: list.pagination.pages, counts: list.counts };
    }));
  }

  @Get('customer-paper/choices')
  @RequirePermission('grn_read')
  async customerChoices(@Auth() who: Principal, @Query() q: Query) {
    return oldOk('Customers', await this.read(who, 'grn_read', q, async (ctx, plantId) => ({ customers: await this.customer.customers(ctx), stores: await this.racks.stores(ctx, plantId) })));
  }

  @Post('customer-paper')
  @RequirePermission('grn_create')
  @HttpCode(200)
  async receiveCustomer(@Auth() who: Principal, @Body() body: Body) {
    const made = await this.write(who, 'grn_create', body, async (ctx, plantId) => this.customer.receive(ctx, who, plantId, {
      clientId: idOf(body?.clientId, 'The customer'), paperId: await idIn(ctx.tx, items, body?.paperId, 'Choose the paper'), scrapOwner: textOf(body?.scrapOwner), storageLocationId: textOf(body?.storageLocationId) || undefined, challanNo: textOf(body?.challanNo), vehicleNo: textOf(body?.vehicleNo),
      rows: rowsOf<{ challan?: unknown; counted: unknown }>(body?.rows),
    }));
    return oldOk(`${made.number}: received, waiting for its check`, made);
  }

  @Post('customer-paper/:id/qc')
  @RequirePermission('grn_qc')
  @HttpCode(200)
  async customerQc(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await this.write(who, 'grn_qc', body, (ctx) => this.customer.qc(ctx, who, idOf(id, 'The receipt'), rowsOf(body?.lines)));
    return oldOk(`${done.number} is checked`, done);
  }

  @Post('customer-paper/:id/cancel')
  @RequirePermission('grn_create')
  @HttpCode(200)
  async customerCancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    await this.write(who, 'grn_create', body, (ctx) => this.customer.cancel(ctx, who, idOf(id, 'The receipt'), textOf(body?.reason)));
    return oldOk('Cancelled', null);
  }

  /** Its damaged and wrong sheets given back */
  @Post('customer-paper/:id/bad-back')
  @RequirePermission(POST_STOCK)
  @HttpCode(200)
  async customerBad(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    await this.write(who, POST_STOCK, body, (ctx) => this.customer.badReturned(ctx, who, idOf(id, 'The receipt')));
    return oldOk('Given back to the customer', null);
  }

  /** What no job holds of a customer's paper goes back to them */
  @Post('customer-paper/balance/:itemId')
  @RequirePermission(POST_STOCK)
  @HttpCode(200)
  async returnBalance(@Auth() who: Principal, @Param('itemId') itemId: string, @Body() body: Body) {
    const r = await this.write(who, POST_STOCK, body, async (ctx, plantId) => this.customer.giveBalance(ctx, who, plantId, await idIn(ctx.tx, items, itemId, 'Item not found'), { challanNo: textOf(body?.challanNo), vehicleNo: textOf(body?.vehicleNo) }));
    return oldOk(`${r.number}: ${r.quantity} sheets returned to ${r.item.owner}`, r);
  }
}
