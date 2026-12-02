import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { oneOf, statusesOf } from '../../common/list-filters';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { clients, deliveryStops, deliveryTrips, dispatches, documents, drivers, plants, vehicles } from '../../db/schema';
import { qualified } from '../../db/sql-helpers';
import { DSP, Scope } from './dispatch.service';

/** The Delivery Trip's document type (ERPNext: Delivery Trip, naming MAT-DT-.YYYY.-) */
export const DT = 'DT';
/** dispatch → delivery trip in the document flow */
export const DELIVERED_ON = 'delivered_on';

export interface DeliveryStopInput { dispatchId?: string | null; clientId?: string | null; address?: string | null; contact?: string | null; details?: string | null; estimatedArrival?: string | null; distance?: number | null }
export interface DeliveryTripInput { plantId?: string; vehicleId?: string; driverId?: string | null; departureTime?: string; totalDistance?: number | null; stops?: DeliveryStopInput[] }

/** The trip's own status words: its Completed is completed (the shared list words read completed as complete) */
const TRIP_ALIASES = { deleted: 'cancelled', canceled: 'cancelled' };
const scopeSql = (scope: Scope) => (scope === 'all' ? sql`true`
  : sql`(${scope.companyIds.length ? sql`${documents.companyId} in ${scope.companyIds}` : sql`false`} or ${scope.plantIds.length ? sql`${documents.plantId} in ${scope.plantIds}` : sql`false`})`);
const textOf = (v: unknown, label: string, max: number) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length > max) throw new DomainError(`${label} is at most ${max} characters`, 422);
  return s || null;
};
const timeOf = (v: unknown, label: string) => {
  if (v === null || v === undefined || v === '') return null;
  const t = new Date(String(v));
  if (Number.isNaN(t.getTime())) throw new DomainError(`${label} is a date and time`, 422);
  return t;
};
const kmOf = (v: unknown, label: string) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new DomainError(`${label} is 0 or more (km)`, 422);
  return Math.round(n * 100) / 100;
};

/**
 * Delivery Trips (ERPNext: Delivery Trip, owner 2026-12-02): a vehicle and its driver leaving at a Departure Time with
 * stops in order, each a customer's address and the dispatch delivered there (ERPNext: Delivery Stop with its Delivery
 * Note). Saved, its dispatches carry its vehicle number, driver and the trip (ERPNext: update_delivery_notes; a
 * dispatch taken off the trip loses them again). Submitted (Scheduled): a driver is set ("A driver must be set to
 * submit."), no dispatch on it is still a draft. Each stop is ticked Visited once there: In Transit, then Completed when
 * every stop is. Cancelled with a reason, its dispatches lose the trip. A dispatch goes on one trip at a time
 */
@Injectable()
export class DeliveryTripService {
  constructor(private readonly docs: DocumentService, private readonly audit: AuditService) {}

  /** The trip's vehicle (active, of the company) and driver (Active) */
  private async vehicleAndDriver(ctx: Ctx, companyId: string, vehicleId: string | undefined, driverId: string | null | undefined, before?: { vehicleId: string; driverId: string | null }) {
    if (!vehicleId) throw new DomainError('Vehicle is required', 422);
    const [v] = await ctx.tx.select().from(vehicles).where(and(eq(vehicles.id, vehicleId), eq(vehicles.companyId, companyId))).limit(1);
    if (!v) throw new DomainError('Vehicle not found', 422);
    if (v.status !== 1 && v.id !== before?.vehicleId) throw new DomainError(`Vehicle ${v.licensePlate} is inactive`, 422);
    let driver: typeof drivers.$inferSelect | null = null;
    if (driverId) {
      [driver] = await ctx.tx.select().from(drivers).where(and(eq(drivers.id, driverId), eq(drivers.companyId, companyId))).limit(1);
      if (!driver) throw new DomainError('Driver not found', 422);
      if (driver.driverStatus !== 'Active' && driver.id !== before?.driverId) throw new DomainError(`Driver ${driver.fullName} is ${driver.driverStatus}: only an Active driver goes on a trip`, 422);
    }
    return { vehicle: v, driver };
  }

  /** The stops checked: each with an address; a dispatch of the plant, not cancelled, once, on no other trip */
  private async stopsOf(ctx: Ctx, plantId: string, input: DeliveryStopInput[] | undefined, self?: string) {
    const out = [];
    const seen = new Map<string, number>();
    for (const [i, s] of (input ?? []).entries()) {
      const row = i + 1;
      let clientId = s.clientId || null;
      let address = textOf(s.address, `Row ${row}: Address`, 1000);
      let dispatchId: string | null = s.dispatchId || null;
      if (dispatchId) {
        const [d] = await ctx.tx.select({ id: dispatches.id, plantId: dispatches.plantId, clientId: dispatches.clientId, shipTo: dispatches.shipToAddress, number: documents.number, status: documents.status, tripId: dispatches.deliveryTripId })
          .from(dispatches).innerJoin(documents, eq(documents.id, dispatches.id)).where(eq(dispatches.id, dispatchId)).limit(1);
        if (!d) throw new DomainError(`Row ${row}: Dispatch not found`, 422);
        if (d.status === 'cancelled') throw new DomainError(`Row ${row}: ${d.number} is cancelled`, 422);
        if (d.plantId !== plantId) throw new DomainError(`Row ${row}: ${d.number} goes from another plant`, 422);
        if (seen.has(d.id)) throw new DomainError(`Row ${row}: ${d.number} is on this trip already (row ${seen.get(d.id)})`, 422);
        seen.set(d.id, row);
        if (d.tripId && d.tripId !== self) {
          const [other] = (await ctx.tx.execute<{ number: string; status: string }>(sql`select number, status from documents where id = ${d.tripId}`)).rows;
          if (other && other.status !== 'cancelled') throw new DomainError(`Row ${row}: ${d.number} is on Delivery Trip ${other.number} already`, 409);
        }
        clientId = d.clientId;
        address = address ?? textOf(d.shipTo, `Row ${row}: Address`, 1000);
        dispatchId = d.id;
      }
      if (clientId && !dispatchId) {
        const [c] = await ctx.tx.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId)).limit(1);
        if (!c) throw new DomainError(`Row ${row}: Customer not found`, 422);
      }
      if (!address) throw new DomainError(`Row ${row}: Address is required`, 422);
      out.push({
        clientId, address, dispatchId, contact: textOf(s.contact, `Row ${row}: Contact`, 200), details: textOf(s.details, `Row ${row}: Details`, 2000),
        estimatedArrival: timeOf(s.estimatedArrival, `Row ${row}: Estimated Arrival`), distance: kmOf(s.distance, `Row ${row}: Distance`),
      });
    }
    return out;
  }

  private async writeStops(ctx: Ctx, tripId: string, stops: Awaited<ReturnType<DeliveryTripService['stopsOf']>>) {
    await ctx.tx.delete(deliveryStops).where(eq(deliveryStops.tripId, tripId));
    if (stops.length) {
      await ctx.tx.insert(deliveryStops).values(stops.map((s, i) => ({
        tenantId: ctx.tenantId, tripId, lineNo: i + 1, clientId: s.clientId, address: s.address, contact: s.contact, dispatchId: s.dispatchId, details: s.details,
        estimatedArrival: s.estimatedArrival, distance: s.distance === null ? null : String(s.distance),
      })));
    }
  }

  /**
   * ERPNext's update_delivery_notes: the trip's dispatches carry its vehicle number, driver and the trip; one taken off
   * (or every one, the trip cancelled) loses them (its vehicle number only while it is still the trip's). Recorded on
   * each dispatch
   */
  private async followDispatches(ctx: Ctx, tripId: string, clear = false) {
    const t = await this.head(ctx, tripId);
    const on = clear ? [] : (await ctx.tx.select({ id: deliveryStops.dispatchId }).from(deliveryStops).where(and(eq(deliveryStops.tripId, tripId), sql`${deliveryStops.dispatchId} is not null`))).map((r) => r.id as string);
    const had = (await ctx.tx.select({ id: dispatches.id, vehicleNo: dispatches.vehicleNo, driverName: dispatches.driverName }).from(dispatches).where(eq(dispatches.deliveryTripId, tripId)));
    const why = `Delivery Trip ${t.number}`;
    for (const d of had.filter((x) => !on.includes(x.id))) {
      const vehicleNo = d.vehicleNo === t.licensePlate ? null : d.vehicleNo;
      await ctx.tx.update(dispatches).set({ deliveryTripId: null, driverName: null, vehicleNo, updatedAt: new Date() }).where(eq(dispatches.id, d.id));
      await this.audit.record(ctx, { docType: DSP, docId: d.id, action: 'update', changes: [{ field: 'deliveryTrip', from: t.number, to: null }, ...(vehicleNo !== d.vehicleNo ? [{ field: 'vehicleNo', from: d.vehicleNo, to: vehicleNo }] : [])], reason: `${why}: ${clear ? 'cancelled' : 'taken off it'}` });
      await this.docs.unlink(ctx, { fromId: d.id, toId: tripId, relation: DELIVERED_ON });
    }
    for (const id of on) {
      const [d] = await ctx.tx.select({ vehicleNo: dispatches.vehicleNo, driverName: dispatches.driverName, tripId: dispatches.deliveryTripId }).from(dispatches).where(eq(dispatches.id, id)).limit(1);
      const changes = [
        ...(d.tripId !== tripId ? [{ field: 'deliveryTrip', from: null, to: t.number }] : []),
        ...(d.vehicleNo !== t.licensePlate ? [{ field: 'vehicleNo', from: d.vehicleNo, to: t.licensePlate }] : []),
        ...(d.driverName !== t.driverName ? [{ field: 'driverName', from: d.driverName, to: t.driverName }] : []),
      ];
      if (!changes.length) continue;
      await ctx.tx.update(dispatches).set({ deliveryTripId: tripId, vehicleNo: t.licensePlate, driverName: t.driverName, updatedAt: new Date() }).where(eq(dispatches.id, id));
      await this.audit.record(ctx, { docType: DSP, docId: id, action: 'update', changes, reason: why });
      if (d.tripId !== tripId) await this.docs.link(ctx, { fromId: id, toId: tripId, relation: DELIVERED_ON });
    }
  }

  async create(ctx: Ctx, input: DeliveryTripInput) {
    if (!input.plantId) throw new DomainError('Which plant does the trip leave from?', 422);
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, input.plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 422);
    const { driver } = await this.vehicleAndDriver(ctx, plant.companyId, input.vehicleId, input.driverId);
    const departureTime = timeOf(input.departureTime, 'Departure Time');
    if (!departureTime) throw new DomainError('Departure Time is required', 422);
    const stops = await this.stopsOf(ctx, plant.id, input.stops);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: DT, companyId: plant.companyId, plantId: plant.id });
    await ctx.tx.insert(deliveryTrips).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, vehicleId: input.vehicleId as string, driverId: driver?.id ?? null, driverName: driver?.fullName ?? null,
      departureTime, totalDistance: input.totalDistance === undefined || input.totalDistance === null ? null : String(kmOf(input.totalDistance, 'Total Estimated Distance')), createdBy: ctx.userId,
    });
    await this.writeStops(ctx, id, stops);
    await this.followDispatches(ctx, id);
    return this.get(ctx, id);
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from delivery_trips where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** A draft changed as a whole (what is not sent stays) */
  async update(ctx: Ctx, id: string, input: DeliveryTripInput) {
    const before = await this.locked(ctx, id);
    if (before.status !== 'draft') throw new DomainError(`${before.number} is ${before.statusLabel}: only a draft is changed (a stop is ticked Visited)`, 409);
    const vehicleId = input.vehicleId ?? before.vehicleId;
    const driverId = input.driverId !== undefined ? input.driverId : before.driverId;
    const { driver } = await this.vehicleAndDriver(ctx, before.companyId, vehicleId, driverId, before);
    const departureTime = input.departureTime !== undefined ? timeOf(input.departureTime, 'Departure Time') : new Date(before.departureTime);
    if (!departureTime) throw new DomainError('Departure Time is required', 422);
    const totalDistance = input.totalDistance !== undefined ? kmOf(input.totalDistance, 'Total Estimated Distance') : before.totalDistance;
    const stops = input.stops ? await this.stopsOf(ctx, before.plantId, input.stops, id) : null;
    await ctx.tx.update(deliveryTrips).set({ vehicleId, driverId: driver?.id ?? null, driverName: driver?.fullName ?? null, departureTime, totalDistance: totalDistance === null ? null : String(totalDistance), updatedAt: new Date() }).where(eq(deliveryTrips.id, id));
    if (stops) await this.writeStops(ctx, id, stops);
    await this.followDispatches(ctx, id);
    return this.get(ctx, id);
  }

  /** Submitted (Scheduled): ERPNext's checks: a driver, at least one stop, no draft dispatch */
  async submit(ctx: Ctx, id: string) {
    const t = await this.locked(ctx, id);
    if (t.status !== 'draft') throw new DomainError(`Can't submit ${t.number}: it is ${t.statusLabel}`, 409);
    if (!t.driverId) throw new DomainError('A driver must be set to submit.', 422);
    if (!t.stops.length) throw new DomainError('Add at least one Delivery Stop', 422);
    const drafts = t.stops.filter((s) => s.dispatch && s.dispatch.status === 'draft').map((s) => s.dispatch?.number as string);
    if (drafts.length) throw new DomainError(`Dispatches should not be in draft state when submitting a Delivery Trip. The following Dispatches are still in draft state: ${[...new Set(drafts)].join(', ')}. Please dispatch them first.`, 409);
    await this.docs.transition(ctx, { id, action: 'submit' });
    await ctx.tx.update(deliveryTrips).set({ submittedAt: new Date(), updatedAt: new Date() }).where(eq(deliveryTrips.id, id));
    return this.get(ctx, id);
  }

  /** A stop ticked Visited (or not) on a submitted trip: In Transit once one is, Completed when every one is (ERPNext: update_status) */
  async visit(ctx: Ctx, id: string, lineNo: number, visited: boolean) {
    const t = await this.locked(ctx, id);
    if (!['scheduled', 'in_transit', 'completed'].includes(t.status)) throw new DomainError(`${t.number} is ${t.statusLabel}: a stop is ticked Visited once the trip is submitted`, 409);
    const stop = t.stops.find((s) => s.lineNo === Number(lineNo));
    if (!stop) throw new DomainError(`Stop ${lineNo} is not on ${t.number}`, 422);
    if (stop.visited === !!visited) return t;
    await ctx.tx.update(deliveryStops).set({ visited: !!visited, visitedAt: visited ? new Date() : null, updatedAt: new Date() }).where(and(eq(deliveryStops.tripId, id), eq(deliveryStops.lineNo, stop.lineNo)));
    const [{ all, some }] = (await ctx.tx.execute<{ all: boolean; some: boolean }>(sql`select bool_and(visited) as all, bool_or(visited) as some from delivery_stops where trip_id = ${id}`)).rows;
    const next = all ? 'completed' : some ? 'in_transit' : 'scheduled';
    if (next !== t.status) await this.docs.transition(ctx, { id, action: next === 'completed' ? 'complete' : next === 'in_transit' ? 'in_transit' : 'reschedule' });
    return this.get(ctx, id);
  }

  /** Cancelled with a reason: its dispatches lose the trip, its vehicle and driver (ERPNext: on_cancel) */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the Delivery Trip is cancelled (at least ${MIN_REASON} characters)`, 422);
    const t = await this.locked(ctx, id);
    if (t.status === 'cancelled') throw new DomainError(`${t.number} is already cancelled`, 409);
    await this.followDispatches(ctx, id, true);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(deliveryTrips).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(deliveryTrips.id, id));
    return this.get(ctx, id);
  }

  private async head(ctx: Ctx, id: string) {
    const [h] = await ctx.tx.select({ t: deliveryTrips, number: documents.number, status: documents.status, licensePlate: vehicles.licensePlate })
      .from(deliveryTrips).innerJoin(documents, eq(documents.id, deliveryTrips.id)).innerJoin(vehicles, eq(vehicles.id, deliveryTrips.vehicleId))
      .where(eq(deliveryTrips.id, id)).limit(1);
    if (!h) throw new DomainError('Delivery Trip not found', 404);
    return { ...h.t, number: h.number, status: h.status, licensePlate: h.licensePlate };
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const h = await this.head(ctx, id);
    const [names] = await ctx.tx.select({ plant: plants.name, make: vehicles.make, model: vehicles.model, cell: drivers.cellNumber }).from(deliveryTrips)
      .innerJoin(plants, eq(plants.id, deliveryTrips.plantId)).innerJoin(vehicles, eq(vehicles.id, deliveryTrips.vehicleId)).leftJoin(drivers, eq(drivers.id, deliveryTrips.driverId))
      .where(eq(deliveryTrips.id, id)).limit(1);
    const stops = await ctx.tx.select({
      s: deliveryStops, clientName: clients.name, dispatchNo: sql<string | null>`(select number from documents dd where dd.id = ${qualified(deliveryStops.dispatchId)})`,
      dispatchStatus: sql<string | null>`(select status from documents dd where dd.id = ${qualified(deliveryStops.dispatchId)})`, challanNo: dispatches.challanNo,
      totalQty: sql<number | null>`(select sum(quantity)::int from dispatch_lines dl where dl.dispatch_id = ${qualified(deliveryStops.dispatchId)})`,
    }).from(deliveryStops).leftJoin(clients, eq(clients.id, deliveryStops.clientId)).leftJoin(dispatches, eq(dispatches.id, deliveryStops.dispatchId))
      .where(eq(deliveryStops.tripId, id)).orderBy(asc(deliveryStops.lineNo));
    return {
      id, number: doc.label, status: doc.status, statusLabel: STATUS_WORDS[doc.status] ?? doc.status, companyId: h.companyId, plantId: h.plantId, plantName: names.plant,
      vehicleId: h.vehicleId, vehicle: h.licensePlate, vehicleName: [names.make, names.model].filter(Boolean).join(' ') || null,
      driverId: h.driverId, driverName: h.driverName, driverCell: names.cell ?? null,
      departureTime: h.departureTime, totalDistance: h.totalDistance === null ? null : Number(h.totalDistance), distanceUom: 'Km',
      submittedAt: h.submittedAt, cancelledAt: h.cancelledAt, cancelReason: h.cancelReason, createdAt: h.createdAt,
      stops: stops.map(({ s, clientName, dispatchNo, dispatchStatus, challanNo, totalQty }) => ({
        lineNo: s.lineNo, clientId: s.clientId, clientName, address: s.address, contact: s.contact, details: s.details, visited: s.visited, visitedAt: s.visitedAt,
        estimatedArrival: s.estimatedArrival, distance: s.distance === null ? null : Number(s.distance),
        dispatch: s.dispatchId ? { id: s.dispatchId, number: dispatchNo, status: dispatchStatus, challanNo, totalQty } : null,
      })),
    };
  }

  /** Trips of the caller's plants, newest departure first; searched by number, vehicle, driver, a stop's customer or challan */
  async list(ctx: Ctx, query: { q?: string; status?: string; page?: string; limit?: string }, scope: Scope) {
    const paging = parsePaging(query);
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return paged([], 0, paging);
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const where = and(
      eq(documents.docType, DT), scopeSql(scope), oneOf(documents.status, statusesOf(query.status, TRIP_ALIASES)),
      q ? or(ilike(documents.number, likeText(q)), ilike(vehicles.licensePlate, likeText(q)), ilike(deliveryTrips.driverName, likeText(q)),
        sql`exists (select 1 from delivery_stops s left join clients c on c.id = s.client_id left join dispatches x on x.id = s.dispatch_id where s.trip_id = ${qualified(deliveryTrips.id)} and (c.name ilike ${likeText(q)} or x.challan_no ilike ${likeText(q)}))`) : undefined,
    );
    const rows = await ctx.tx.select({
      id: deliveryTrips.id, number: documents.number, status: documents.status, vehicle: vehicles.licensePlate, driverName: deliveryTrips.driverName, departureTime: deliveryTrips.departureTime,
      totalDistance: deliveryTrips.totalDistance,
      stops: sql<number>`(select count(*)::int from delivery_stops s where s.trip_id = ${qualified(deliveryTrips.id)})`,
      visited: sql<number>`(select count(*)::int from delivery_stops s where s.trip_id = ${qualified(deliveryTrips.id)} and s.visited)`,
      customers: sql<string[]>`(select coalesce(array_agg(distinct c.name), '{}') from delivery_stops s join clients c on c.id = s.client_id where s.trip_id = ${qualified(deliveryTrips.id)})`,
    }).from(deliveryTrips).innerJoin(documents, eq(documents.id, deliveryTrips.id)).innerJoin(vehicles, eq(vehicles.id, deliveryTrips.vehicleId))
      .where(where).orderBy(desc(deliveryTrips.departureTime)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(deliveryTrips).innerJoin(documents, eq(documents.id, deliveryTrips.id))
      .innerJoin(vehicles, eq(vehicles.id, deliveryTrips.vehicleId)).where(where);
    return paged(rows.map((r) => ({ ...r, totalDistance: r.totalDistance === null ? null : Number(r.totalDistance), statusLabel: STATUS_WORDS[r.status] ?? r.status })), total, paging);
  }

  /**
   * The dispatches a trip may take (ERPNext: Get Delivery Notes): dispatched from the plant, on no live trip, newest
   * first; searched by number, challan or customer
   */
  async openDispatches(ctx: Ctx, plantId: string, q?: string, self?: string) {
    const like = q?.trim() ? likeText(q.trim()) : null;
    const rows = await ctx.tx.select({
      id: dispatches.id, number: documents.number, status: documents.status, challanNo: dispatches.challanNo, challanDate: dispatches.challanDate, clientId: dispatches.clientId, clientName: clients.name,
      shipToAddress: dispatches.shipToAddress, totalQty: sql<number>`(select coalesce(sum(quantity), 0)::int from dispatch_lines dl where dl.dispatch_id = ${qualified(dispatches.id)})`,
    }).from(dispatches).innerJoin(documents, eq(documents.id, dispatches.id)).innerJoin(clients, eq(clients.id, dispatches.clientId))
      .where(and(
        eq(dispatches.plantId, plantId), inArray(documents.status, ['dispatched', 'draft']),
        or(isNull(dispatches.deliveryTripId), self ? eq(dispatches.deliveryTripId, self) : undefined, sql`(select status from documents td where td.id = ${qualified(dispatches.deliveryTripId)}) = 'cancelled'`),
        like ? or(ilike(documents.number, like), ilike(dispatches.challanNo, like), ilike(clients.name, like)) : undefined,
      )).orderBy(desc(documents.createdAt)).limit(100);
    return rows;
  }

  /** A dispatch's trip (its connections) */
  async ofDispatch(ctx: Ctx, dispatchId: string) {
    const rows = await ctx.tx.select({ id: deliveryTrips.id, number: documents.number, status: documents.status }).from(deliveryStops)
      .innerJoin(deliveryTrips, eq(deliveryTrips.id, deliveryStops.tripId)).innerJoin(documents, eq(documents.id, deliveryTrips.id))
      .where(and(eq(deliveryStops.dispatchId, dispatchId), ne(documents.status, 'cancelled')));
    return rows;
  }
}

/** ERPNext's status words */
export const STATUS_WORDS: Record<string, string> = { draft: 'Draft', scheduled: 'Scheduled', in_transit: 'In Transit', completed: 'Completed', cancelled: 'Cancelled' };
