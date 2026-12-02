import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { Principal, scopesFor } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { clients, companies, dispatches, plants, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DSP } from '../../../modules/dispatch/dispatch.service';
import { PARTY_TYPES, PICKUP_TYPES, SHIPMENT_TYPES, ShipmentInput, ShipmentService, SHP, TRACKING_STATUSES } from '../../../modules/dispatch/shipment.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'dispatch_read';
const WRITE = 'dispatch_create';
const NOT_FOUND = 'Shipment not found';
type Body = Record<string, unknown> | undefined;
const TEXTS = ['pickupFromType', 'pickupAddress', 'pickupContact', 'deliveryToType', 'deliveryAddress', 'deliveryContact', 'pickupDate', 'pickupFrom', 'pickupTo', 'shipmentType', 'pickupType',
  'descriptionOfContent', 'serviceProvider', 'carrier', 'carrierService', 'awbNumber', 'shipmentRef', 'trackingUrl', 'trackingStatus', 'trackingStatusInfo'] as const;
const numberOrNull = (v: unknown) => (v === undefined ? undefined : v === null || v === '' ? null : Number(v));

/** A party of the type, by its legacy or platform id */
const partyId = async (ctx: Ctx, type: unknown, id: unknown) => {
  if (id === undefined) return undefined;
  if (!textOf(id)) return null;
  const table = type === 'Company' ? companies : type === 'Supplier' ? suppliers : clients;
  return platformId(ctx.tx, table, id, `${String(type ?? 'Customer')} not found`);
};

/**
 * Shipments (ERPNext: Shipment, owner 2026-12-02), read with dispatch_read, made, changed, submitted and cancelled with
 * dispatch_create, at the plant:
 *   GET  /shipment                     the list (the Job Sheet style list's words, its tab's statuses on shipmentStatus)
 *   GET  /shipment/form?plantId=       the choices: companies, customers, suppliers, the dispatched challans, the fixed lists
 *   GET  /shipment/:id                 one shipment
 *   POST /shipment                     a draft typed: { plantId?, …the fields, parcels: [...], dispatchIds: [...] }
 *   POST /shipment/from-dispatch/:id   a draft from a dispatched challan (ERPNext: Delivery Note › Create › Shipment)
 *   PUT  /shipment/:id                 changed (a submitted one: the pickup date and times, tracking, courier's details)
 *   POST /shipment/:id/submit · POST /shipment/:id/cancel { reason }
 */
@CompatController('shipment')
export class CompatShipmentController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly shipments: ShipmentService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const ask = listAsk(query, 'shipmentStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.shipments.list(ctx, { q: ask.q ?? undefined, status: ask.statuses.length ? ask.statuses.join(',') : ask.status || undefined, page: String(page), limit: String(limit) }, scopesFor(who, READ));
    });
    return oldOk('Shipments', mongoIds(out));
  }

  @Get('form')
  @RequirePermission(WRITE)
  async form(@Auth() who: Principal, @Query('plantId') plantId?: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plant = await plantFor(ctx, who, WRITE, plantId);
      const [p] = await ctx.tx.select({ companyId: plants.companyId, name: plants.name, address: plants.address }).from(plants).where(eq(plants.id, plant)).limit(1);
      return {
        plantId: plant, plantName: p.name, plantAddress: p.address, companyId: p.companyId,
        companies: await ctx.tx.select({ id: companies.id, name: companies.name }).from(companies).orderBy(asc(companies.name)),
        customers: await ctx.tx.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.status, 1)).orderBy(asc(clients.name)),
        suppliers: await ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(eq(suppliers.status, 1)).orderBy(asc(suppliers.name)),
        dispatches: await this.shipments.openDispatches(ctx, plant),
        partyTypes: PARTY_TYPES, shipmentTypes: SHIPMENT_TYPES, pickupTypes: PICKUP_TYPES, trackingStatuses: TRACKING_STATUSES,
      };
    });
    return oldOk('Shipment form', mongoIds(out));
  }

  /** A new shipment's fields from a dispatched challan, not saved (ERPNext: Delivery Note › Create › Shipment) */
  @Get('prefill/:dispatchId')
  @RequirePermission(WRITE)
  async prefill(@Auth() who: Principal, @Param('dispatchId') dispatchId: string) {
    const out = await readAs(this.db, who, async (ctx) => this.shipments.prefill(ctx, await ownedDoc(this.docs, ctx, who, dispatchId, DSP, WRITE, 'Dispatch not found')));
    return oldOk('A Shipment from the challan', mongoIds(out));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Shipment', mongoIds(await readAs(this.db, who, async (ctx) => this.shipments.get(ctx, await ownedDoc(this.docs, ctx, who, id, SHP, READ, NOT_FOUND)))));
  }

  /** The body's shipment, its ids the platform's (only the fields sent) */
  private async input(ctx: Ctx, b: Body): Promise<ShipmentInput & { reason?: string | null }> {
    const out: Record<string, unknown> = {};
    for (const k of TEXTS) if (b?.[k] !== undefined) out[k] = b[k] === null ? null : String(b[k]);
    if (b?.pallets !== undefined) out.pallets = !!b.pallets;
    if (b?.valueOfGoods !== undefined) out.valueOfGoods = numberOrNull(b.valueOfGoods);
    if (b?.shipmentAmount !== undefined) out.shipmentAmount = numberOrNull(b.shipmentAmount);
    if (b?.pickupPartyId !== undefined) out.pickupPartyId = await partyId(ctx, b.pickupFromType ?? 'Company', b.pickupPartyId);
    if (b?.deliveryPartyId !== undefined) out.deliveryPartyId = await partyId(ctx, b.deliveryToType ?? 'Customer', b.deliveryPartyId);
    if (Array.isArray(b?.parcels)) out.parcels = (b.parcels as Record<string, unknown>[]).map((p) => ({ length: numberOrNull(p.length), width: numberOrNull(p.width), height: numberOrNull(p.height), weight: numberOrNull(p.weight), count: numberOrNull(p.count) }));
    if (Array.isArray(b?.dispatchIds)) out.dispatchIds = await Promise.all((b.dispatchIds as unknown[]).map((d) => platformId(ctx.tx, dispatches, d, 'Dispatch not found')));
    if (b?.reason !== undefined) out.reason = textOf(b.reason) || null;
    return out as ShipmentInput;
  }

  @Post()
  @HttpCode(201)
  @RequirePermission(WRITE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.shipments.create(ctx, { ...(await this.input(ctx, body)), plantId: await plantFor(ctx, who, WRITE, body?.plantId) }));
    return oldOk(`${made.number} saved`, mongoIds(made));
  }

  @Post('from-dispatch/:dispatchId')
  @HttpCode(201)
  @RequirePermission(WRITE)
  async fromDispatch(@Auth() who: Principal, @Param('dispatchId') dispatchId: string, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.shipments.create(ctx, { ...(await this.input(ctx, body)), fromDispatchId: await ownedDoc(this.docs, ctx, who, dispatchId, DSP, WRITE, 'Dispatch not found') }));
    return oldOk(`${made.number} saved`, mongoIds(made));
  }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.shipments.update(ctx, await ownedDoc(this.docs, ctx, who, id, SHP, WRITE, NOT_FOUND), await this.input(ctx, body)));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.shipments.submit(ctx, await ownedDoc(this.docs, ctx, who, id, SHP, WRITE, NOT_FOUND)));
    return oldOk(`${done.number} submitted`, mongoIds(done));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.shipments.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, SHP, WRITE, NOT_FOUND), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
