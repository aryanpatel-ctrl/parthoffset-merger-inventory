import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { can, Principal, scopesFor } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { clients, companies, dispatches, drivers, plants, suppliers, vehicles } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DeliveryMastersService, DRIVER_STATUSES, DriverInput, FUEL_TYPES, VehicleInput } from '../../../modules/dispatch/delivery-masters.service';
import { DeliveryStopInput, DeliveryTripInput, DeliveryTripService, DT } from '../../../modules/dispatch/delivery-trip.service';
import { platformId } from '../../compat-ids';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'dispatch_read';
const WRITE = 'dispatch_create';
const NOT_FOUND = 'Delivery Trip not found';
type Body = Record<string, unknown> | undefined;

/** The companies where the caller holds `permission` at a plant (Vehicles and Drivers are a company's) */
const companiesFor = async (ctx: Ctx, who: Principal, permission: string) => {
  const rows = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).orderBy(asc(companies.code));
  return [...new Set(rows.filter((p) => can(who, permission, { companyId: p.companyId, plantId: p.id })).map((p) => p.companyId))];
};
const companyOf = async (ctx: Ctx, who: Principal, permission: string, plantId?: unknown) => {
  const plant = await plantFor(ctx, who, permission, plantId);
  const [p] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, plant)).limit(1);
  return p.companyId;
};
const numberOrNull = (v: unknown) => (v === undefined ? undefined : v === null || v === '' ? null : Number(v));
const pickText = (b: Body, k: string) => (b?.[k] === undefined ? undefined : b[k] === null ? null : String(b[k]));

/**
 * Delivery Trips (ERPNext: Delivery Trip, owner 2026-12-02), read with dispatch_read, made, changed, submitted, visited
 * and cancelled with dispatch_create, at the trip's plant:
 *   GET  /delivery-trip                         the list (the Job Sheet style list's words, its tab's statuses on tripStatus)
 *   GET  /delivery-trip/form?plantId=           the Vehicles (active) and Drivers (Active) a trip may take, the plant
 *   GET  /delivery-trip/dispatches?plantId=&q=&tripId=  the dispatches a trip may take (ERPNext: Get Delivery Notes)
 *   GET  /delivery-trip/:id                     one trip
 *   POST /delivery-trip                         a draft: { plantId?, vehicleId, driverId?, departureTime, totalDistance?, stops: [...] }
 *   PUT  /delivery-trip/:id                     a draft changed
 *   POST /delivery-trip/:id/submit              submitted (Scheduled)
 *   POST /delivery-trip/:id/stops/:lineNo/visited  { visited: true | false }
 *   POST /delivery-trip/:id/cancel              { reason }
 */
@CompatController('delivery-trip')
export class CompatDeliveryTripController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly trips: DeliveryTripService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const ask = listAsk(query, 'tripStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.trips.list(ctx, { q: ask.q ?? undefined, status: ask.statuses.length ? ask.statuses.join(',') : ask.status || undefined, page: String(page), limit: String(limit) }, scopesFor(who, READ));
    });
    return oldOk('Delivery Trips', mongoIds(out));
  }

  @Get('form')
  @RequirePermission(WRITE)
  async form(@Auth() who: Principal, @Query('plantId') plantId?: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plant = await plantFor(ctx, who, WRITE, plantId);
      const [p] = await ctx.tx.select({ companyId: plants.companyId, name: plants.name }).from(plants).where(eq(plants.id, plant)).limit(1);
      return {
        plantId: plant, plantName: p.name, plants: await plantsFor(ctx, who, WRITE),
        vehicles: await ctx.tx.select({ id: vehicles.id, licensePlate: vehicles.licensePlate, make: vehicles.make, model: vehicles.model, status: vehicles.status }).from(vehicles)
          .where(eq(vehicles.companyId, p.companyId)).orderBy(asc(vehicles.licensePlate)),
        drivers: await ctx.tx.select({ id: drivers.id, fullName: drivers.fullName, driverStatus: drivers.driverStatus, cellNumber: drivers.cellNumber, expiryDate: drivers.expiryDate }).from(drivers)
          .where(eq(drivers.companyId, p.companyId)).orderBy(asc(drivers.fullName)),
        customers: await ctx.tx.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.status, 1)).orderBy(asc(clients.name)),
      };
    });
    return oldOk('Delivery Trip form', mongoIds(out));
  }

  @Get('dispatches')
  @RequirePermission(READ)
  async dispatches(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plant = await plantFor(ctx, who, READ, query.plantId);
      const self = textOf(query.tripId) ? await ownedDoc(this.docs, ctx, who, query.tripId, DT, READ, NOT_FOUND) : undefined;
      return this.trips.openDispatches(ctx, plant, textOf(query.q) || undefined, self);
    });
    return oldOk('Dispatches for a Delivery Trip', mongoIds(out));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Delivery Trip', mongoIds(await readAs(this.db, who, async (ctx) => this.trips.get(ctx, await ownedDoc(this.docs, ctx, who, id, DT, READ, NOT_FOUND)))));
  }

  /** The body's trip, its ids the platform's */
  private async input(ctx: Ctx, body: Body): Promise<DeliveryTripInput> {
    const stops = Array.isArray(body?.stops)
      ? await Promise.all((body.stops as Record<string, unknown>[]).map(async (s): Promise<DeliveryStopInput> => ({
        dispatchId: textOf(s.dispatchId) ? await platformId(ctx.tx, dispatches, s.dispatchId, 'Dispatch not found') : null,
        clientId: textOf(s.clientId) ? await platformId(ctx.tx, clients, s.clientId, 'Customer not found') : null,
        address: textOf(s.address) || null, contact: textOf(s.contact) || null, details: textOf(s.details) || null, estimatedArrival: textOf(s.estimatedArrival) || null,
        distance: numberOrNull(s.distance) ?? null,
      })))
      : undefined;
    return {
      vehicleId: textOf(body?.vehicleId) ? await platformId(ctx.tx, vehicles, body?.vehicleId, 'Vehicle not found') : undefined,
      driverId: body?.driverId === undefined ? undefined : textOf(body?.driverId) ? await platformId(ctx.tx, drivers, body?.driverId, 'Driver not found') : null,
      departureTime: textOf(body?.departureTime) || undefined, totalDistance: numberOrNull(body?.totalDistance), stops,
    };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission(WRITE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => {
      const plantId = await plantFor(ctx, who, WRITE, body?.plantId);
      return this.trips.create(ctx, { ...(await this.input(ctx, body)), plantId });
    });
    return oldOk(`${made.number} saved`, mongoIds(made));
  }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.trips.update(ctx, await ownedDoc(this.docs, ctx, who, id, DT, WRITE, NOT_FOUND), await this.input(ctx, body)));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.trips.submit(ctx, await ownedDoc(this.docs, ctx, who, id, DT, WRITE, NOT_FOUND)));
    return oldOk(`${done.number} is scheduled`, mongoIds(done));
  }

  @Post(':id/stops/:lineNo/visited')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async visited(@Auth() who: Principal, @Param('id') id: string, @Param('lineNo') lineNo: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.trips.visit(ctx, await ownedDoc(this.docs, ctx, who, id, DT, WRITE, NOT_FOUND), Number(lineNo), body?.visited !== false));
    return oldOk(`${done.number}: ${done.statusLabel}`, mongoIds(done));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.trips.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, DT, WRITE, NOT_FOUND), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}

const vehicleInput = (b: Body): VehicleInput => ({
  licensePlate: pickText(b, 'licensePlate') ?? undefined, make: pickText(b, 'make'), model: pickText(b, 'model'), fuelType: pickText(b, 'fuelType'), chassisNo: pickText(b, 'chassisNo'),
  acquisitionDate: pickText(b, 'acquisitionDate'), lastOdometer: numberOrNull(b?.lastOdometer), insuranceCompany: pickText(b, 'insuranceCompany'), policyNo: pickText(b, 'policyNo'),
  insuranceStartDate: pickText(b, 'insuranceStartDate'), insuranceEndDate: pickText(b, 'insuranceEndDate'), lastCarbonCheck: pickText(b, 'lastCarbonCheck'), color: pickText(b, 'color'),
});

/**
 * Master › Vehicle (ERPNext: Vehicle, owner 2026-12-02): read with dispatch_read, kept with dispatch_create, per company
 *   GET /vehicle (?search=, the tab's statuses on vehicleStatus: active / inactive), GET /vehicle/:id, POST /vehicle,
 *   PUT /vehicle/:id, POST /vehicle/:id/status { status: 1 | 0, reason? }
 */
@CompatController('vehicle')
export class CompatVehicleController {
  constructor(private readonly db: DbService, private readonly masters: DeliveryMastersService) {}

  private async owned(ctx: Ctx, who: Principal, id: unknown, permission: string) {
    const uuid = await platformId(ctx.tx, vehicles, id, 'Vehicle not found');
    const [v] = await ctx.tx.select({ companyId: vehicles.companyId }).from(vehicles).where(eq(vehicles.id, uuid)).limit(1);
    if (!v || !(await companiesFor(ctx, who, permission)).includes(v.companyId)) throw new CompatError(404, 'Vehicle not found');
    return uuid;
  }

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const ask = listAsk(query, 'vehicleStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.masters.vehicles(ctx, { q: ask.q ?? undefined, statuses: ask.statuses, page: String(page), limit: String(limit) }, await companiesFor(ctx, who, READ));
    });
    return oldOk('Vehicles', { ...mongoIds(out), fuelTypes: FUEL_TYPES });
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Vehicle', mongoIds(await readAs(this.db, who, async (ctx) => this.masters.vehicle(ctx, await this.owned(ctx, who, id, READ)))));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission(WRITE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.masters.createVehicle(ctx, await companyOf(ctx, who, WRITE, body?.plantId), vehicleInput(body)));
    return oldOk(`Vehicle ${made.licensePlate} saved`, mongoIds(made));
  }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.masters.updateVehicle(ctx, await this.owned(ctx, who, id, WRITE), vehicleInput(body)));
    return oldOk(`Vehicle ${done.licensePlate} saved`, mongoIds(done));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission(WRITE)
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.masters.setVehicleStatus(ctx, await this.owned(ctx, who, id, WRITE), Number(body?.status), textOf(body?.reason) || null));
    return oldOk(`Vehicle ${done.licensePlate} is ${done.status === 1 ? 'active' : 'inactive'}`, mongoIds(done));
  }
}

const driverInput = async (ctx: Ctx, b: Body): Promise<DriverInput> => ({
  fullName: pickText(b, 'fullName') ?? undefined, driverStatus: pickText(b, 'driverStatus') ?? undefined,
  transporterId: b?.transporterId === undefined ? undefined : textOf(b.transporterId) ? await platformId(ctx.tx, suppliers, b.transporterId, 'Transporter not found') : null,
  cellNumber: pickText(b, 'cellNumber'), licenseNumber: pickText(b, 'licenseNumber'), issuingDate: pickText(b, 'issuingDate'), expiryDate: pickText(b, 'expiryDate'), address: pickText(b, 'address'),
});

/**
 * Master › Driver (ERPNext: Driver, owner 2026-12-02): read with dispatch_read, kept with dispatch_create, per company
 *   GET /driver (?search=, the tab's statuses on driverStatus: Active / Suspended / Left), GET /driver/:id, POST /driver,
 *   PUT /driver/:id; GET /driver/transporters: the suppliers a driver may drive for
 */
@CompatController('driver')
export class CompatDriverController {
  constructor(private readonly db: DbService, private readonly masters: DeliveryMastersService) {}

  private async owned(ctx: Ctx, who: Principal, id: unknown, permission: string) {
    const uuid = await platformId(ctx.tx, drivers, id, 'Driver not found');
    const [d] = await ctx.tx.select({ companyId: drivers.companyId }).from(drivers).where(eq(drivers.id, uuid)).limit(1);
    if (!d || !(await companiesFor(ctx, who, permission)).includes(d.companyId)) throw new CompatError(404, 'Driver not found');
    return uuid;
  }

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const ask = listAsk(query, 'driverStatus');
      const { page, limit } = oldPaging(query, 25);
      return this.masters.drivers(ctx, { q: ask.q ?? undefined, statuses: ask.statuses, page: String(page), limit: String(limit) }, await companiesFor(ctx, who, READ));
    });
    return oldOk('Drivers', { ...mongoIds(out), statuses: DRIVER_STATUSES });
  }

  @Get('transporters')
  @RequirePermission(READ)
  async transporters(@Auth() who: Principal) {
    const out = await readAs(this.db, who, async (ctx) => ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(eq(suppliers.status, 1)).orderBy(asc(suppliers.name)));
    return oldOk('Transporters', mongoIds(out));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Driver', mongoIds(await readAs(this.db, who, async (ctx) => this.masters.driver(ctx, await this.owned(ctx, who, id, READ)))));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission(WRITE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.masters.createDriver(ctx, await companyOf(ctx, who, WRITE, body?.plantId), await driverInput(ctx, body)));
    return oldOk(`Driver ${made.fullName} saved`, mongoIds(made));
  }

  @Put(':id')
  @RequirePermission(WRITE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.masters.updateDriver(ctx, await this.owned(ctx, who, id, WRITE), await driverInput(ctx, body)));
    return oldOk(`Driver ${done.fullName} saved`, mongoIds(done));
  }
}
