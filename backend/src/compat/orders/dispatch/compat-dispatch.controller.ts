import { Body, Get, HttpCode, Param, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Response } from 'express';
import { assertCan, can, Principal, scopesFor } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { MIN_REASON } from '../../../core/documents/lifecycle';
import { Ctx, DbService } from '../../../db/db.service';
import { clients, dispatchLines, plants, products, shippingLabels } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DispatchInput, DispatchLineInput, DispatchService, DSP, OVER_DELIVER_RIGHT } from '../../../modules/dispatch/dispatch.service';
import { ShippingLabelInput, ShippingLabelService } from '../../../modules/dispatch/shipping-label.service';
import { CRT, CustomerReturnService } from '../../../modules/dispatch/customer-return.service';
import { DeliveryService } from '../../../modules/dispatch/delivery.service';
import { activeReasonsOf } from '../../../modules/masters/reason-views';
import { ClientsService } from '../../../modules/masters/clients.service';
import { OrdersService } from '../../../modules/sales/orders.service';
import { SobService } from '../../../modules/sales/sob.service';
import { UsersService } from '../../../modules/users/users.service';
import { CompatController, CompatError, OldStatus, oldOk } from '../../compat-http';
import { LEGACY_ID, legacyId, platformId, UUID } from '../../compat-ids';
import { collectPages, mongoIds, oldListQuery, OldPage } from '../../compat-shapes';
import { ownedDoc, plantFor, readAs, runAs, textOf } from '../orders-shared';
import { challanDayOf, dispatchStatuses, labelStatus, numberOf, oldDispatch, oldLabel, oldLabelRow } from './old-dispatch';

type Order = Awaited<ReturnType<OrdersService['get']>>;
type Body = Record<string, unknown>;

const DISPATCH_READ = 'dispatch_read';
const DISPATCH_CREATE = 'dispatch_create';
// Proof of delivery and the invoice reference (owner 2026-12-21): who may edit a dispatched one's transport
const DISPATCH_UPDATE = 'dispatch_update';
/** A dispatch cancelled (its delivery reversed, its order open for dispatch again): the _delete right, as the platform's */
const DISPATCH_CANCEL = 'dispatch_delete';
const LABEL_READ = 'shippingLabel_read';
const LABEL_CREATE = 'shippingLabel_create';
const LABEL_UPDATE = 'shippingLabel_update';

const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const same = (a: string | null | undefined, b: string) => (a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/** The orders of one request, read once each */
const orderCache = (orders: OrdersService, ctx: Ctx) => {
  const seen = new Map<string, Promise<Order>>();
  return (id: string) => {
    if (!seen.has(id)) seen.set(id, orders.get(ctx, id));
    return seen.get(id) as Promise<Order>;
  };
};

/**
 * Dispatch (delivery challans), as the current app's /admin/dispatch (main:backend/modules/dispatch), on the platform's
 * DispatchService, with its rights (dispatch_read / dispatch_create; the current app checked none) and plant checks:
 *   GET  /dispatch      the screens' list (?sort=-createdAt&limit=1000, ?search=<challan>&limit=10): every dispatch
 *                       with its lines, newest first; search: number, challan, client, PO, vehicle, transporter, LR;
 *                       `status` as the current list (none / 1: not cancelled, 2 / 3: cancelled); `filter`,
 *                       `searchFields` and other `sort`s are not read (the screens send none of them here)
 *   POST /dispatch      the Dispatch form's save: dispatched at once (the current app's single save). Its client and
 *                       lines come as the current app stores them (names and numbers): the client by name (else the
 *                       lines' orders' client), each line's SOB number → its order, its batch name → the order's batch;
 *                       a line of 0 pieces is not a dispatch line on the platform (left out); the figures the form
 *                       works out (ordered, produced, already dispatched, balance, status) are the platform's own
 *   GET  /dispatch/:id  one dispatch (not called by the screens; the tests read it)
 */
@CompatController('dispatch')
export class CompatDispatchController {
  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly dispatches: DispatchService,
    private readonly orders: OrdersService,
    private readonly sobs: SobService,
    private readonly clients: ClientsService,
    private readonly returns: CustomerReturnService,
    private readonly delivery: DeliveryService,
  ) {}

  /** Dispatches with their lines, in the current shape; each line's order quantity (the list's orderTotalQty) */
  private async oldDispatches(ctx: Ctx, ids: string[]) {
    const order = orderCache(this.orders, ctx);
    const out = [];
    for (const id of ids) {
      const d = await this.dispatches.get(ctx, id);
      const quantities = new Map<string, number>();
      const pos = new Map<string, string | null>();
      for (const l of d.lines) {
        const o = await order(l.orderId);
        quantities.set(l.orderId, o.quantity);
        pos.set(l.orderId, o.poNo ?? null);
      }
      out.push(oldDispatch(d, (orderId) => quantities.get(orderId) ?? null, (orderId) => pos.get(orderId) ?? null));
    }
    return out;
  }

  @Get()
  @RequirePermission(DISPATCH_READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const q = oldListQuery(query);
    const scope = scopesFor(who, DISPATCH_READ);
    const page = await readAs(this.db, who, async (ctx) => {
      const ids = await collectPages<{ id: string }>({ page: query.page, limit: query.limit }, (p, limit) => this.dispatches.list(ctx, { q: q.search, status: dispatchStatuses(q.status), page: String(p), limit: String(limit) }, scope));
      return { data: await this.oldDispatches(ctx, ids.data.map((r) => r.id)), pagination: ids.pagination } as OldPage<unknown>;
    });
    return oldOk('Dispatches fetched successfully', mongoIds(page));
  }

  /**
   * An SOB's order's usable finished goods by batch (?sobNo=): what a dispatch line may choose to send (owner 2026-11-22). Declared before
   * ':id' (2026-11-26: after it, ':id' took 'fg-lots' and the screen got "Dispatch record not found")
   */
  @Get('fg-lots')
  @RequirePermission(DISPATCH_READ)
  async fgLots(@Auth() who: Principal, @Query('sobNo') sobNo: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const no = trimmed(sobNo);
      if (!no) return [];
      const orderId = await this.orderOfSob(ctx, no, 1);
      const rows = (await ctx.tx.execute<{ batch: string; quantity: string }>(sql`
        select b.batch, sum(b.quantity) as quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id
        where l.kind = 'fg' and b.special_stock = 'order' and b.special_ref = ${orderId} and b.stock_type = 'unrestricted' and b.quantity > 0
        group by b.batch order by b.batch`)).rows;
      return rows.map((r) => ({ batch: r.batch, quantity: Math.floor(Number(r.quantity)) }));
    });
    return oldOk('Usable finished goods by batch', out);
  }

  /**
   * The challan number the Delivery challan series would give now (the form's placeholder), whether it may be typed,
   * and whether the caller may go beyond the over-delivery allowance (?plantId=; none: the caller's plant)
   */
  @Get('next-challan')
  @RequirePermission(DISPATCH_CREATE)
  async nextChallan(@Auth() who: Principal, @Query('plantId') plantId?: string, @Query('challanDate') challanDate?: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plant = await plantFor(ctx, who, DISPATCH_CREATE, plantId);
      const day = challanDayOf(challanDate);
      const next = await this.dispatches.nextChallan(ctx, plant, typeof day === 'string' && day ? day : null);
      const [org] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, plant));
      return { ...next, mayOverDeliver: can(who, OVER_DELIVER_RIGHT, { companyId: org.companyId, plantId: plant }) };
    });
    return oldOk('Next challan number', out);
  }

  @Get(':id')
  @RequirePermission(DISPATCH_READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const [d] = await readAs(this.db, who, async (ctx) => this.oldDispatches(ctx, [await ownedDoc(this.docs, ctx, who, id, DSP, DISPATCH_READ, 'Dispatch record not found')]));
    return oldOk('Dispatch fetched successfully', mongoIds(d));
  }

  /**
   * Cancelled with a reason (owner 2026-11-22: the screens had no way; the platform's route had it): its pieces come back
   * into the finished goods store, its order is open for dispatch again
   */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(DISPATCH_CANCEL)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const reason = textOf(body?.reason).trim();
    if (reason.length < MIN_REASON) throw new CompatError(400, `Say why the dispatch is cancelled (at least ${MIN_REASON} characters)`);
    const [d] = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, DSP, DISPATCH_CANCEL, 'Dispatch record not found');
      await this.dispatches.cancel(ctx, uuid, reason);
      return this.oldDispatches(ctx, [uuid]);
    });
    return oldOk('Dispatch cancelled', mongoIds(d));
  }

  /** Its invoice and delivery (owner 2026-12-21, proof of delivery): each line sent, damaged, short, delivered, back */
  @Get(':id/delivery')
  @RequirePermission(DISPATCH_READ)
  async deliveryOf(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Delivery', mongoIds(await readAs(this.db, who, async (ctx) => this.delivery.get(ctx, await ownedDoc(this.docs, ctx, who, id, DSP, DISPATCH_READ, 'Dispatch record not found')))));
  }

  /** The invoice made for it in the accounts software: { invoiceNo, invoiceDate } (empty clears) */
  @Put(':id/invoice')
  @RequirePermission(DISPATCH_UPDATE)
  async invoice(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.delivery.setInvoice(ctx, await ownedDoc(this.docs, ctx, who, id, DSP, DISPATCH_UPDATE, 'Dispatch record not found'), { invoiceNo: body?.invoiceNo, invoiceDate: body?.invoiceDate }));
    return oldOk(out.invoiceNo ? `Invoice ${out.invoiceNo} kept on ${out.challanNo}` : `${out.challanNo}: no invoice`, mongoIds(out));
  }

  /** Delivered: { deliveredAt, receivedBy, note?, lines: [{ lineId, damaged, short }] } */
  @Post(':id/deliver')
  @HttpCode(200)
  @RequirePermission(DISPATCH_UPDATE)
  async deliver(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, DSP, DISPATCH_UPDATE, 'Dispatch record not found');
      const lines = Array.isArray(body?.lines) ? body.lines as Record<string, unknown>[] : [];
      return this.delivery.confirm(ctx, uuid, {
        deliveredAt: body?.deliveredAt, receivedBy: body?.receivedBy, note: body?.note,
        lines: await Promise.all(lines.map(async (l) => ({ lineId: await platformId(ctx.tx, dispatchLines, l.lineId, 'Line not found'), damaged: l.damaged, short: l.short }))),
      });
    });
    return oldOk(`${out.challanNo} delivered`, mongoIds(out));
  }

  /** A delivery confirmed by mistake undone: { reason } */
  @Post(':id/undo-delivery')
  @HttpCode(200)
  @RequirePermission(DISPATCH_UPDATE)
  async undoDelivery(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.delivery.undo(ctx, await ownedDoc(this.docs, ctx, who, id, DSP, DISPATCH_UPDATE, 'Dispatch record not found'), body?.reason));
    return oldOk(`${out.challanNo}: its delivery is undone`, mongoIds(out));
  }

  /** What a dispatch's lines sent and what came back of them, its returns, and the reasons a return takes (owner 2026-11-22) */
  @Get(':id/returns')
  @RequirePermission(DISPATCH_READ)
  async returnsOf(@Auth() who: Principal, @Param('id') id: string) {
    const out = await readAs(this.db, who, async (ctx) => ({
      ...(await this.returns.returnable(ctx, await ownedDoc(this.docs, ctx, who, id, DSP, DISPATCH_READ, 'Dispatch record not found'))),
      reasons: (await activeReasonsOf(ctx, 'customer_return')).map((r) => ({ code: r.code, label: r.label, needsNote: r.needsNote })),
    }));
    return oldOk('Returns of the dispatch', mongoIds(out));
  }

  /** A customer's return against it: { returnDate?, reasonCode, note?, lines: [{ lineId, quantity }] } */
  @Post(':id/returns')
  @HttpCode(201)
  @RequirePermission('customerReturn_create')
  async returnTo(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, DSP, 'customerReturn_create', 'Dispatch record not found');
      const lines = Array.isArray(body?.lines) ? body.lines as Record<string, unknown>[] : [];
      return this.returns.create(ctx, uuid, {
        returnDate: textOf(body?.returnDate) || null, reasonCode: textOf(body?.reasonCode) || null, note: textOf(body?.note) || null,
        lines: await Promise.all(lines.map(async (l) => ({ lineId: await platformId(ctx.tx, dispatchLines, l.lineId, 'Line not found'), quantity: Number(l.quantity) }))),
      });
    });
    return oldOk(`${done.number}: ${done.quantity} back from the customer`, mongoIds(done));
  }

  /** A return cancelled: { reason } */
  @Post('returns/:id/cancel')
  @HttpCode(200)
  @RequirePermission('customerReturn_create')
  async cancelReturn(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.returns.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, CRT, 'customerReturn_create', 'Customer Return not found'), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }

  /** The SOB numbered `sobNo` (not cancelled): its order */
  private async orderOfSob(ctx: Ctx, sobNo: string, line: number): Promise<string> {
    const found = await this.sobs.list(ctx, { q: sobNo, status: 'pending,complete' }, 'all', { page: 1, limit: 50, offset: 0 });
    const sob = found.data.find((s) => same(s.number, sobNo));
    if (!sob) throw new CompatError(400, `Line ${line}: SOB ${sobNo} not found`);
    return sob.orderId;
  }

  /** The client the form names: a client of that name (else mailing name), or null */
  private async clientNamed(ctx: Ctx, value: string): Promise<string | null> {
    if (LEGACY_ID.test(value) || UUID.test(value)) return platformId(ctx.tx, clients, value, 'Client not found');
    const found = await this.clients.list(ctx, { q: value, status: 'all', limit: '200' });
    const hit = found.data.find((c) => same(c.name, value)) ?? found.data.find((c) => same(c.mailingName, value));
    return hit?.id ?? null;
  }

  /** The form's body as the platform's dispatch: the client and lines by their ids */
  private async input(ctx: Ctx, body: Body): Promise<DispatchInput> {
    const order = orderCache(this.orders, ctx);
    const lines: DispatchLineInput[] = [];
    const raw = Array.isArray(body.lines) ? (body.lines as Body[]) : [];
    for (const [i, l] of raw.entries()) {
      const qty = numberOf(l?.dispatchQty);
      if (qty === 0 || qty === null || qty === undefined || qty === '') continue;
      const sobNo = trimmed(l?.sobNo);
      if (!sobNo || sobNo === '-') throw new CompatError(400, `Line ${i + 1}: which SOB? (sobNo)`);
      const orderId = await this.orderOfSob(ctx, sobNo, i + 1);
      const o = await order(orderId);
      let batchId: string | null = null;
      const batchNo = trimmed(l?.batchNo);
      if (o.batchRequired && batchNo && batchNo !== '-') {
        const b = o.batches.find((x) => same(x.name, batchNo));
        if (!b) throw new CompatError(400, `Line ${i + 1}: batch ${batchNo} is not one of ${o.number}'s`);
        batchId = b.id;
      }
      // The finished goods batch to send (owner 2026-11-22: the job's batch; none: the oldest first)
      const fgBatch = trimmed(l?.fgBatch);
      lines.push({ orderId, batchId, dispatchQty: qty as number, fgBatch: fgBatch && fgBatch !== '-' ? fgBatch : null });
    }
    const named = await this.clientNamed(ctx, trimmed(body.client));
    const clientId = named ?? (lines[0] ? (await order(lines[0].orderId as string)).clientId : undefined);
    if (!clientId) throw new CompatError(400, `Client ${trimmed(body.client)} not found`);
    const pick = (k: string) => (body[k] === undefined ? undefined : body[k]);
    return {
      clientId,
      challanNo: trimmed(body.challanNo),
      challanDate: challanDayOf(pick('challanDate')) as string | undefined,
      dispatchType: pick('dispatchType') as string | undefined,
      poNo: pick('poNo') as string | undefined,
      shipToAddress: pick('shipToAddress') as string | undefined,
      transporter: pick('transporter') as string | undefined,
      lrDocketNo: pick('lrDocketNo') as string | undefined,
      vehicleNo: pick('vehicleNo') as string | undefined,
      eWayBillNo: pick('eWayBillNo') as string | undefined,
      boxesCount: numberOf(pick('boxesCount')) as number | undefined,
      grossWeight: numberOf(pick('grossWeight')) as number | undefined,
      overDeliveryReason: trimmed(body.overDeliveryReason) || null,
      lines,
    };
  }

  /** The current app's refusals are 400 (a challan saved already, a line beyond what was produced …) */
  @Post()
  @RequirePermission(DISPATCH_CREATE)
  @OldStatus({ 409: 400 })
  async create(@Auth() who: Principal, @Body() body: Body) {
    // The challan number may be left empty: the Delivery challan series gives it (report 2026-12-01 item 16)
    if (!trimmed(body?.client)) throw new CompatError(400, 'Client is required');
    const made = await runAs(this.db, who, async (ctx) => {
      const input = await this.input(ctx, body);
      const d = await this.dispatches.create(ctx, { ...input, dispatchNow: true }, (org) => assertCan(who, DISPATCH_CREATE, org, 'dispatch from this plant'), { mayOverDeliver: (org) => can(who, OVER_DELIVER_RIGHT, org) });
      return (await this.oldDispatches(ctx, [d.id]))[0];
    });
    return oldOk('Dispatch created successfully', mongoIds(made));
  }
}

/** The label fields the form sends (anything else in the body is not a label's) */
const LABEL_FIELDS = ['companyName', 'senderCompanyName', 'contact', 'productName', 'packing', 'quantity', 'nos', 'bundle', 'shipperDimension', 'netWt', 'grossWt', 'shippingAddress',
  'deliveryAtType', 'consigneeName', 'consigneeAddress', 'consigneeGst', 'billingAddress', 'totalBoxes', 'partialShipperHandling'] as const;

const labelInput = (body: Body): ShippingLabelInput => {
  const out: Record<string, unknown> = {};
  for (const k of LABEL_FIELDS) if (body?.[k] !== undefined) out[k] = body[k];
  // An empty sender is the plant's company (the current PDF printed its own name for an empty sender)
  if (typeof out.senderCompanyName === 'string' && !out.senderCompanyName.trim()) delete out.senderCompanyName;
  return out as ShippingLabelInput;
};

/** The receiver's client and the product as the form sends them (legacy ids), only those given (owner 2026-11-21) */
const labelIds = async (ctx: Ctx, b: Body) => ({
  ...(b?.client !== undefined ? { clientId: b.client ? await platformId(ctx.tx, clients, b.client, 'Client not found') : null } : {}),
  ...(b?.product !== undefined ? { productId: b.product ? await platformId(ctx.tx, products, b.product, 'Product not found') : null } : {}),
});

/** The label's PDF as the current app streams it (attachment, its file name) */
const pdfFile = (res: Response, file: { fileName: string; content: Buffer }, extra: Record<string, string> = {}) => {
  res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  return new StreamableFile(file.content, { type: 'application/pdf', length: file.content.length });
};

/**
 * Shipping labels, as the current app's /admin/shipping-label (main:backend/modules/shippingLabel), on the platform's
 * ShippingLabelService, with its rights (shippingLabel_read / _create / _update; the current app checked none) and
 * plant checks:
 *   GET  /shipping-label               the Shipping Labels list (ListingLayout): newest first, search as the current
 *                                      list (company, batch, product, packing, quantity); status none / 1 live, 2 deleted
 *   POST /shipping-label               a new label at the user's plant (plantFor); ?download=true answers its PDF
 *   GET  /shipping-label/from-dispatch ?line=: a new label of a dispatched line, filled (owner 2026-12-26)
 *   GET  /shipping-label/:id           the form (createdBy with its name)
 *   PUT  /shipping-label/:id           an edit; ?download=true answers the PDF
 *   GET  /shipping-label/:id/download  the PDF: one label per shipper, 8 to an A4 page (the platform's /pdf)
 * The label's quantity is answered as text, empty fields as '', as the current model keeps them.
 */
@CompatController('shipping-label')
export class CompatShippingLabelController {
  constructor(
    private readonly db: DbService,
    private readonly labels: ShippingLabelService,
    private readonly users: UsersService,
  ) {}

  /** The label of this id, the caller holding `permission` for its company and plant (the platform controller's check) */
  private async owned(ctx: Ctx, who: Principal, id: unknown, permission: string) {
    const uuid = await platformId(ctx.tx, shippingLabels, id, 'Shipping label record not found');
    const l = await this.labels.get(ctx, uuid);
    assertCan(who, permission, { companyId: l.companyId, plantId: l.plantId }, 'work on this shipping label');
    return l;
  }

  private async oldOne(ctx: Ctx, l: Awaited<ReturnType<ShippingLabelService['get']>>) {
    const by = l.createdBy ? await this.users.get(ctx, l.createdBy).catch(() => null) : null;
    return oldLabel(l, by ? { id: by.id, name: by.name, userName: by.userName } : null);
  }

  @Get()
  @RequirePermission(LABEL_READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const q = oldListQuery(query);
    const status = labelStatus(q.status);
    const scope = scopesFor(who, LABEL_READ);
    const page = await readAs(this.db, who, (ctx) => collectPages({ page: query.page, limit: query.limit }, async (p, limit) => {
      if (status === 'none') return { data: [], pagination: { total: 0, page: p, limit, totalPages: 0, hasNextPage: false, hasPrevPage: p > 1 } };
      const got = await this.labels.list(ctx, { q: q.search, status: status === 'deleted' ? 'deleted' : undefined, page: String(p), limit: String(limit) }, scope);
      return { data: got.data.map(oldLabelRow), pagination: got.pagination };
    }));
    return oldOk('Shipping labels fetched successfully', mongoIds(page));
  }

  /** What a new label of a dispatched line opens with (?line=): its receiver, product, batch and pieces without a label */
  @Get('from-dispatch')
  @RequirePermission(LABEL_CREATE)
  async fromDispatch(@Auth() who: Principal, @Query('line') line: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const lineId = await platformId(ctx.tx, dispatchLines, line, 'Dispatch line not found');
      return this.labels.prefill(ctx, lineId, (org) => assertCan(who, LABEL_CREATE, org, 'make shipping labels for this plant'));
    });
    return oldOk('Shipping label of a challan', mongoIds({ ...out, client: out.clientId, product: out.productId }));
  }

  @Get(':id/download')
  @RequirePermission(LABEL_READ)
  async download(@Auth() who: Principal, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const file = await readAs(this.db, who, async (ctx) => { const l = await this.owned(ctx, who, id, LABEL_READ); return this.labels.pdf(ctx, l.id); });
    return pdfFile(res, file);
  }

  @Get(':id')
  @RequirePermission(LABEL_READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const doc = await readAs(this.db, who, async (ctx) => this.oldOne(ctx, await this.owned(ctx, who, id, LABEL_READ)));
    return oldOk('Shipping label fetched successfully', mongoIds(doc));
  }

  /** The current app's first check, in its words; then the platform's (its messages, 400) */
  @Post()
  @RequirePermission(LABEL_CREATE)
  @OldStatus({ 409: 400 })
  async create(@Auth() who: Principal, @Body() body: Body, @Query('download') download: unknown, @Res({ passthrough: true }) res: Response) {
    const b = body || {};
    if (!b.companyName || !b.shippingAddress || !b.billingAddress || b.totalBoxes === undefined || b.totalBoxes === null) {
      throw new CompatError(400, 'Please provide all required fields: companyName, shippingAddress, billingAddress, totalBoxes');
    }
    const made = await runAs(this.db, who, async (ctx) => {
      const plantId = await plantFor(ctx, who, LABEL_CREATE, b.plantId);
      const l = await this.labels.create(ctx, { ...labelInput(b), ...(await labelIds(ctx, b)), plantId, ...(b.dispatchLineId ? { dispatchLineId: await platformId(ctx.tx, dispatchLines, b.dispatchLineId, 'Dispatch line not found') } : {}) }, (org) => assertCan(who, LABEL_CREATE, org, 'make shipping labels for this plant'));
      return { doc: await this.oldOne(ctx, l), pdf: textOf(download) === 'true' ? await this.labels.pdf(ctx, l.id) : null };
    });
    // With ?download=true the current app streams the PDF (200) with the new label's id in a header
    if (made.pdf) { res.status(200); return pdfFile(res, made.pdf, { 'X-Shipping-Label-Id': String(legacyId(made.doc.id)) }); }
    return oldOk('Shipping label created successfully', mongoIds(made.doc));
  }

  @Put(':id')
  @RequirePermission(LABEL_UPDATE)
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body, @Query('download') download: unknown, @Res({ passthrough: true }) res: Response) {
    const done = await runAs(this.db, who, async (ctx) => {
      const before = await this.owned(ctx, who, id, LABEL_UPDATE);
      const l = await this.labels.update(ctx, before.id, { ...labelInput(body || {}), ...(await labelIds(ctx, body || {})) });
      return { doc: await this.oldOne(ctx, l), pdf: textOf(download) === 'true' ? await this.labels.pdf(ctx, l.id) : null };
    });
    if (done.pdf) return pdfFile(res, done.pdf);
    return oldOk('Shipping label updated successfully', mongoIds(done.doc));
  }
}
