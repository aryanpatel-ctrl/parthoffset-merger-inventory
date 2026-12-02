import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { paged, parsePaging } from '../../common/paging';
import { localToday } from '../../common/local-dates';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { companies, drivers, suppliers, vehicles } from '../../db/schema';

/** ERPNext's Fuel Type choices */
export const FUEL_TYPES = ['Petrol', 'Diesel', 'Natural Gas', 'Electric'] as const;
/** ERPNext's Driver Status choices */
export const DRIVER_STATUSES = ['Active', 'Suspended', 'Left'] as const;
export const VEHICLE = 'VEHICLE';
export const DRIVER = 'DRIVER';

export interface VehicleInput {
  licensePlate?: string; make?: string | null; model?: string | null; fuelType?: string | null; chassisNo?: string | null; acquisitionDate?: string | null; lastOdometer?: number | null;
  insuranceCompany?: string | null; policyNo?: string | null; insuranceStartDate?: string | null; insuranceEndDate?: string | null; lastCarbonCheck?: string | null; color?: string | null;
}
export interface DriverInput {
  fullName?: string; driverStatus?: string; transporterId?: string | null; cellNumber?: string | null; licenseNumber?: string | null; issuingDate?: string | null; expiryDate?: string | null; address?: string | null;
}

const text = (v: unknown, label: string, max = 140): string | null => {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : v === null || v === undefined ? '' : String(v).trim();
  if (s.length > max) throw new DomainError(`${label} is at most ${max} characters`, 422);
  return s || null;
};
const day = (v: unknown, label: string): string | null => {
  const s = typeof v === 'string' ? v.trim().slice(0, 10) : '';
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw new DomainError(`${label} is a date (YYYY-MM-DD)`, 422);
  return s;
};

/**
 * Master › Vehicle and Master › Driver (ERPNext: Vehicle, Driver; owner 2026-12-02), what a Delivery Trip goes with.
 * Per company. A vehicle: License Plate (once per company, in capitals as a challan's vehicle number), the rest as
 * ERPNext's form, ERPNext's checks ("Insurance Start date should be less than Insurance End date", "Last carbon check
 * date cannot be a future date"); made inactive, never deleted. A driver: Full Name, Status (Active / Suspended /
 * Left: only an Active one goes on a trip), Transporter (a supplier), license. Changes recorded
 */
@Injectable()
export class DeliveryMastersService {
  constructor(private readonly audit: AuditService) {}

  private async today(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
    return localToday(c?.timeZone ?? 'Asia/Kolkata');
  }

  private async vehicleFields(ctx: Ctx, companyId: string, input: VehicleInput, before?: typeof vehicles.$inferSelect) {
    const pick = <K extends keyof VehicleInput>(k: K) => (input[k] !== undefined ? input[k] : before ? (before as unknown as Record<string, unknown>)[k] : null);
    const plate = text(pick('licensePlate'), 'License Plate', 20)?.toUpperCase() ?? null;
    if (!plate) throw new DomainError('License Plate is required', 422);
    const fuelType = text(pick('fuelType'), 'Fuel Type');
    if (fuelType && !(FUEL_TYPES as readonly string[]).includes(fuelType)) throw new DomainError(`Fuel Type is one of ${FUEL_TYPES.join(', ')}`, 422);
    const odo = pick('lastOdometer');
    const lastOdometer = odo === null || odo === undefined || odo === '' ? null : Number(odo);
    if (lastOdometer !== null && (!Number.isInteger(lastOdometer) || lastOdometer < 0)) throw new DomainError('Odometer Value (Last) is a whole number, 0 or more', 422);
    const insuranceStartDate = day(pick('insuranceStartDate'), 'Insurance Start Date');
    const insuranceEndDate = day(pick('insuranceEndDate'), 'Insurance End Date');
    if (insuranceStartDate && insuranceEndDate && insuranceStartDate > insuranceEndDate) throw new DomainError('Insurance Start date should be less than Insurance End date', 422);
    const lastCarbonCheck = day(pick('lastCarbonCheck'), 'Last Carbon Check');
    if (lastCarbonCheck && lastCarbonCheck > await this.today(ctx, companyId)) throw new DomainError('Last carbon check date cannot be a future date', 422);
    const [other] = await ctx.tx.select({ id: vehicles.id }).from(vehicles)
      .where(and(eq(vehicles.companyId, companyId), sql`upper(${vehicles.licensePlate}) = ${plate}`, before ? ne(vehicles.id, before.id) : undefined)).limit(1);
    if (other) throw new DomainError(`Vehicle ${plate} already exists`, 409);
    return {
      licensePlate: plate, make: text(pick('make'), 'Make'), model: text(pick('model'), 'Model'), fuelType, chassisNo: text(pick('chassisNo'), 'Chassis No'),
      acquisitionDate: day(pick('acquisitionDate'), 'Acquisition Date'), lastOdometer, insuranceCompany: text(pick('insuranceCompany'), 'Insurance Company'),
      policyNo: text(pick('policyNo'), 'Policy No'), insuranceStartDate, insuranceEndDate, lastCarbonCheck, color: text(pick('color'), 'Color'),
    };
  }

  async createVehicle(ctx: Ctx, companyId: string, input: VehicleInput) {
    const f = await this.vehicleFields(ctx, companyId, input);
    const [row] = await ctx.tx.insert(vehicles).values({ tenantId: ctx.tenantId, companyId, ...f, createdBy: ctx.userId }).returning({ id: vehicles.id });
    await this.audit.record(ctx, { docType: VEHICLE, docId: row.id, action: 'create', changes: [] });
    return this.vehicle(ctx, row.id);
  }

  async updateVehicle(ctx: Ctx, id: string, input: VehicleInput) {
    const before = await this.vehicleRow(ctx, id);
    const f = await this.vehicleFields(ctx, before.companyId, input, before);
    const changes = diff(before as unknown as Record<string, unknown>, { ...before, ...f }, Object.keys(f));
    if (changes.length) {
      await ctx.tx.update(vehicles).set({ ...f, updatedAt: new Date() }).where(eq(vehicles.id, id));
      await this.audit.record(ctx, { docType: VEHICLE, docId: id, action: 'update', changes });
    }
    return this.vehicle(ctx, id);
  }

  /** Active (1) or not (0): an inactive vehicle is offered to no new trip; a trip that has it keeps it */
  async setVehicleStatus(ctx: Ctx, id: string, status: number, reason?: string | null) {
    const before = await this.vehicleRow(ctx, id);
    if (![0, 1].includes(status)) throw new DomainError('Status is 1 (active) or 0 (inactive)', 422);
    if (before.status !== status) {
      await ctx.tx.update(vehicles).set({ status, updatedAt: new Date() }).where(eq(vehicles.id, id));
      await this.audit.record(ctx, { docType: VEHICLE, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to: status }], reason: reason ?? null });
    }
    return this.vehicle(ctx, id);
  }

  private async vehicleRow(ctx: Ctx, id: string) {
    const [v] = await ctx.tx.select().from(vehicles).where(eq(vehicles.id, id)).limit(1);
    if (!v) throw new DomainError('Vehicle not found', 404);
    return v;
  }

  async vehicle(ctx: Ctx, id: string) {
    const v = await this.vehicleRow(ctx, id);
    const trips = (await ctx.tx.execute<{ id: string; number: string; status: string; departure_time: string }>(sql`
      select t.id, d.number, d.status, t.departure_time from delivery_trips t join documents d on d.id = t.id where t.vehicle_id = ${id} order by t.departure_time desc limit 20`)).rows;
    const { tenantId: _t, ...rest } = v;
    return { ...rest, trips: trips.map((t) => ({ id: t.id, number: t.number, status: t.status, departureTime: t.departure_time })) };
  }

  async vehicles(ctx: Ctx, query: { q?: string; statuses?: string[]; page?: string; limit?: string }, companyIds: string[] | 'all') {
    const paging = parsePaging(query);
    if (companyIds !== 'all' && !companyIds.length) return paged([], 0, paging);
    const q = query.q?.trim();
    const wanted: number[] = (query.statuses ?? []).flatMap((s) => (s === 'active' ? [1] : s === 'inactive' ? [0] : []));
    const where = and(
      companyIds === 'all' ? undefined : inArray(vehicles.companyId, companyIds),
      wanted.length ? inArray(vehicles.status, wanted) : undefined,
      q ? or(ilike(vehicles.licensePlate, likeText(q)), ilike(vehicles.make, likeText(q)), ilike(vehicles.model, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select().from(vehicles).where(where).orderBy(asc(vehicles.licensePlate)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(vehicles).where(where);
    return paged(rows.map(({ tenantId: _t, ...r }) => r), total, paging);
  }

  private async driverFields(ctx: Ctx, companyId: string, input: DriverInput, before?: typeof drivers.$inferSelect) {
    const pick = <K extends keyof DriverInput>(k: K) => (input[k] !== undefined ? input[k] : before ? (before as unknown as Record<string, unknown>)[k] : null);
    const fullName = text(pick('fullName'), 'Full Name');
    if (!fullName) throw new DomainError('Full Name is required', 422);
    const driverStatus = text(pick('driverStatus'), 'Status') ?? 'Active';
    if (!(DRIVER_STATUSES as readonly string[]).includes(driverStatus)) throw new DomainError(`Status is one of ${DRIVER_STATUSES.join(', ')}`, 422);
    const transporterId = (pick('transporterId') as string | null) || null;
    if (transporterId) {
      const [s] = await ctx.tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, transporterId)).limit(1);
      if (!s) throw new DomainError('Transporter not found (a supplier)', 422);
    }
    const issuingDate = day(pick('issuingDate'), 'Issuing Date');
    const expiryDate = day(pick('expiryDate'), 'Expiry Date');
    if (issuingDate && expiryDate && expiryDate < issuingDate) throw new DomainError('The license Expiry Date is on or after its Issuing Date', 422);
    return {
      fullName, driverStatus, transporterId, cellNumber: text(pick('cellNumber'), 'Cellphone Number', 20), licenseNumber: text(pick('licenseNumber'), 'License Number', 40),
      issuingDate, expiryDate, address: text(pick('address'), 'Address', 500),
    };
  }

  async createDriver(ctx: Ctx, companyId: string, input: DriverInput) {
    const f = await this.driverFields(ctx, companyId, input);
    const [row] = await ctx.tx.insert(drivers).values({ tenantId: ctx.tenantId, companyId, ...f, createdBy: ctx.userId }).returning({ id: drivers.id });
    await this.audit.record(ctx, { docType: DRIVER, docId: row.id, action: 'create', changes: [] });
    return this.driver(ctx, row.id);
  }

  async updateDriver(ctx: Ctx, id: string, input: DriverInput) {
    const before = await this.driverRow(ctx, id);
    const f = await this.driverFields(ctx, before.companyId, input, before);
    const changes = diff(before as unknown as Record<string, unknown>, { ...before, ...f }, Object.keys(f));
    if (changes.length) {
      await ctx.tx.update(drivers).set({ ...f, updatedAt: new Date() }).where(eq(drivers.id, id));
      await this.audit.record(ctx, { docType: DRIVER, docId: id, action: 'update', changes });
    }
    return this.driver(ctx, id);
  }

  private async driverRow(ctx: Ctx, id: string) {
    const [d] = await ctx.tx.select().from(drivers).where(eq(drivers.id, id)).limit(1);
    if (!d) throw new DomainError('Driver not found', 404);
    return d;
  }

  async driver(ctx: Ctx, id: string) {
    const d = await this.driverRow(ctx, id);
    const [t] = d.transporterId ? await ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, d.transporterId)).limit(1) : [];
    const today = await this.today(ctx, d.companyId);
    const { tenantId: _t, ...rest } = d;
    return { ...rest, transporterName: t?.name ?? null, licenseExpired: !!d.expiryDate && d.expiryDate < today };
  }

  async drivers(ctx: Ctx, query: { q?: string; statuses?: string[]; page?: string; limit?: string }, companyIds: string[] | 'all') {
    const paging = parsePaging(query);
    if (companyIds !== 'all' && !companyIds.length) return paged([], 0, paging);
    const q = query.q?.trim();
    const wanted = (query.statuses ?? []).filter((s) => (DRIVER_STATUSES as readonly string[]).includes(s));
    const where = and(
      companyIds === 'all' ? undefined : inArray(drivers.companyId, companyIds),
      wanted.length ? inArray(drivers.driverStatus, wanted) : undefined,
      q ? or(ilike(drivers.fullName, likeText(q)), ilike(drivers.cellNumber, likeText(q)), ilike(drivers.licenseNumber, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select({ d: drivers, transporterName: suppliers.name }).from(drivers).leftJoin(suppliers, eq(suppliers.id, drivers.transporterId))
      .where(where).orderBy(asc(drivers.fullName)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(drivers).where(where);
    return paged(rows.map(({ d: { tenantId: _t, ...r }, transporterName }) => ({ ...r, transporterName })), total, paging);
  }
}
