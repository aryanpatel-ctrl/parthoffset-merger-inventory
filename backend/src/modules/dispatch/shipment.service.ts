import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { localToday } from '../../common/local-dates';
import { oneOf, statusesOf } from '../../common/list-filters';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { clients, companies, dispatches, documents, plants, shipmentDispatches, shipmentParcels, shipments, suppliers } from '../../db/schema';
import { qualified } from '../../db/sql-helpers';
import { clientAddressesOf } from '../masters/address-views';
import { Scope } from './dispatch.service';

/** The Shipment's document type (ERPNext: Shipment) */
export const SHP = 'SHP';
/** dispatch → shipment in the document flow */
export const SHIPPED_AS = 'shipped_as';
export const PARTY_TYPES = ['Company', 'Customer', 'Supplier'] as const;
export const SHIPMENT_TYPES = ['Goods', 'Documents'] as const;
export const PICKUP_TYPES = ['Pickup', 'Self delivery'] as const;
export const TRACKING_STATUSES = ['In Progress', 'Delivered', 'Returned', 'Lost'] as const;
/** What changes once submitted (ERPNext: allow on submit; and, with no courier link here, the courier's own details) */
const AFTER_SUBMIT = ['pickupDate', 'pickupFrom', 'pickupTo', 'trackingStatus', 'trackingStatusInfo', 'serviceProvider', 'carrier', 'carrierService', 'awbNumber', 'shipmentRef', 'shipmentAmount', 'trackingUrl'] as const;
const COURIER = ['serviceProvider', 'carrier', 'carrierService', 'awbNumber', 'shipmentRef', 'trackingUrl', 'trackingStatusInfo'] as const;

export interface ParcelInput { length?: number | null; width?: number | null; height?: number | null; weight?: number | null; count?: number | null }
export interface ShipmentInput {
  plantId?: string;
  pickupFromType?: string; pickupPartyId?: string | null; pickupAddress?: string | null; pickupContact?: string | null;
  deliveryToType?: string; deliveryPartyId?: string | null; deliveryAddress?: string | null; deliveryContact?: string | null;
  pickupDate?: string | null; pickupFrom?: string | null; pickupTo?: string | null; shipmentType?: string; pickupType?: string; pallets?: boolean;
  descriptionOfContent?: string | null; valueOfGoods?: number | null; parcels?: ParcelInput[]; dispatchIds?: string[];
  serviceProvider?: string | null; carrier?: string | null; carrierService?: string | null; awbNumber?: string | null; shipmentRef?: string | null; shipmentAmount?: number | null;
  trackingUrl?: string | null; trackingStatus?: string | null; trackingStatusInfo?: string | null;
}

const scopeSql = (scope: Scope) => (scope === 'all' ? sql`true`
  : sql`(${scope.companyIds.length ? sql`${documents.companyId} in ${scope.companyIds}` : sql`false`} or ${scope.plantIds.length ? sql`${documents.plantId} in ${scope.plantIds}` : sql`false`})`);
const textOf = (v: unknown, label: string, max: number) => {
  const s = typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v).trim();
  if (s.length > max) throw new DomainError(`${label} is at most ${max} characters`, 422);
  return s || null;
};
const oneOfList = <T extends string>(v: unknown, list: readonly T[], label: string): T => {
  if (!(list as readonly string[]).includes(String(v))) throw new DomainError(`${label} is one of ${list.join(', ')}`, 422);
  return v as T;
};
const timeOf = (v: unknown, label: string) => {
  const s = String(v ?? '').trim();
  if (!/^\d{2}:\d{2}(:\d{2})?$/.test(s)) throw new DomainError(`${label} is a time (HH:MM)`, 422);
  return s.slice(0, 5);
};
const amountOf = (v: unknown, label: string) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new DomainError(`${label} is 0 or more`, 422);
  return Math.round(n * 100) / 100;
};

/**
 * Shipments (ERPNext: Shipment, owner 2026-12-02): goods or documents sent by a courier or a parcel service, made from a
 * dispatched challan (ERPNext: Delivery Note › Create › Shipment: from the company at the plant's address to the
 * customer at its ship-to address, the dispatch on it) or typed. ERPNext's checks and words: "Parcel weight cannot be 0",
 * "Pickup To time should be greater than Pickup From time", "Pickup Date cannot be before this day", a dispatch once
 * ("You have entered a duplicate Dispatch on Row …"), and on submit "Please enter Shipment Parcel information", "Value of
 * goods cannot be 0". Total Weight = Σ parcel weight × count. Once submitted only the pickup date and times, the tracking
 * status and the courier's details change. Cancelled with a reason
 */
@Injectable()
export class ShipmentService {
  constructor(private readonly docs: DocumentService, private readonly audit: AuditService) {}

  private async partyOf(ctx: Ctx, type: string, id: string | null | undefined, label: string) {
    if (!id) return null;
    const table = type === 'Company' ? companies : type === 'Customer' ? clients : suppliers;
    const [row] = await ctx.tx.select({ id: table.id, name: table.name }).from(table).where(eq(table.id, id)).limit(1);
    if (!row) throw new DomainError(`${label}: ${type} not found`, 422);
    return row;
  }

  /** The fields checked (a draft's whole form; `before`: what is not sent stays) */
  private async fields(ctx: Ctx, plant: { id: string; timeZone: string }, input: ShipmentInput, before?: Awaited<ReturnType<ShipmentService['get']>>) {
    const pick = <K extends keyof ShipmentInput>(k: K, was: unknown) => (input[k] !== undefined ? input[k] : was);
    const pickupFromType = oneOfList(pick('pickupFromType', before?.pickupFromType ?? 'Company'), PARTY_TYPES, 'Pickup from');
    const deliveryToType = oneOfList(pick('deliveryToType', before?.deliveryToType ?? 'Customer'), PARTY_TYPES, 'Delivery to');
    const pickupParty = await this.partyOf(ctx, pickupFromType, pick('pickupPartyId', before?.pickupPartyId ?? null) as string | null, 'Pickup from');
    const deliveryParty = await this.partyOf(ctx, deliveryToType, pick('deliveryPartyId', before?.deliveryPartyId ?? null) as string | null, 'Delivery to');
    const pickupAddress = textOf(pick('pickupAddress', before?.pickupAddress), 'Pickup address', 1000);
    if (!pickupAddress) throw new DomainError('The pickup Address is required', 422);
    const deliveryAddress = textOf(pick('deliveryAddress', before?.deliveryAddress), 'Delivery address', 1000);
    if (!deliveryAddress) throw new DomainError('The delivery Address is required', 422);
    const pickupDate = String(pick('pickupDate', before?.pickupDate) ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate)) throw new DomainError('Pickup Date is required', 422);
    if (pickupDate !== before?.pickupDate && pickupDate < localToday(plant.timeZone)) throw new DomainError('Pickup Date cannot be before this day', 422);
    const pickupFrom = timeOf(pick('pickupFrom', before?.pickupFrom ?? '09:00'), 'Pickup from');
    const pickupTo = timeOf(pick('pickupTo', before?.pickupTo ?? '17:00'), 'Pickup to');
    if (pickupTo < pickupFrom) throw new DomainError('Pickup To time should be greater than Pickup From time', 422);
    const descriptionOfContent = textOf(pick('descriptionOfContent', before?.descriptionOfContent), 'Description of Content', 1000);
    if (!descriptionOfContent) throw new DomainError('Description of Content is required', 422);
    const parcelsIn = (input.parcels ?? before?.parcels ?? []) as ParcelInput[];
    const parcels = parcelsIn.map((p, i) => {
      const weight = Number(p.weight);
      if (!Number.isFinite(weight) || weight <= 0) throw new DomainError('Parcel weight cannot be 0', 422);
      const count = Number(p.count ?? 1);
      if (!Number.isInteger(count) || count < 1) throw new DomainError(`Parcel ${i + 1}: Count is a whole number, 1 or more`, 422);
      return { length: amountOf(p.length, `Parcel ${i + 1}: Length`), width: amountOf(p.width, `Parcel ${i + 1}: Width`), height: amountOf(p.height, `Parcel ${i + 1}: Height`), weight: Math.round(weight * 1000) / 1000, count };
    });
    const dispatchIds = (input.dispatchIds ?? before?.dispatches.map((d) => d.id) ?? []) as string[];
    const seen = new Map<string, number>();
    for (const [i, id] of dispatchIds.entries()) {
      if (seen.has(id)) throw new DomainError(`You have entered a duplicate Dispatch on Row ${i + 1}. Please rectify and try again.`, 422);
      seen.set(id, i + 1);
      const [d] = await ctx.tx.select({ number: documents.number, status: documents.status, plantId: dispatches.plantId }).from(dispatches).innerJoin(documents, eq(documents.id, dispatches.id)).where(eq(dispatches.id, id)).limit(1);
      if (!d) throw new DomainError(`Row ${i + 1}: Dispatch not found`, 422);
      if (d.status !== 'dispatched') throw new DomainError(`Row ${i + 1}: ${d.number} is ${d.status}: a Shipment carries dispatched challans`, 422);
      if (d.plantId !== plant.id) throw new DomainError(`Row ${i + 1}: ${d.number} goes from another plant`, 422);
    }
    const trackingStatus = pick('trackingStatus', before?.trackingStatus ?? null);
    const courier = Object.fromEntries(COURIER.map((k) => [k, textOf(pick(k, before?.[k] ?? null), k === 'trackingUrl' ? 'Tracking URL' : k, k === 'trackingUrl' ? 500 : 140)])) as Record<(typeof COURIER)[number], string | null>;
    return {
      pickupFromType, deliveryToType,
      pickupCompanyId: pickupFromType === 'Company' ? pickupParty?.id ?? null : null, pickupClientId: pickupFromType === 'Customer' ? pickupParty?.id ?? null : null, pickupSupplierId: pickupFromType === 'Supplier' ? pickupParty?.id ?? null : null,
      deliveryCompanyId: deliveryToType === 'Company' ? deliveryParty?.id ?? null : null, deliveryClientId: deliveryToType === 'Customer' ? deliveryParty?.id ?? null : null, deliverySupplierId: deliveryToType === 'Supplier' ? deliveryParty?.id ?? null : null,
      pickupAddress, pickupContact: textOf(pick('pickupContact', before?.pickupContact), 'Pickup contact', 500), deliveryAddress, deliveryContact: textOf(pick('deliveryContact', before?.deliveryContact), 'Delivery contact', 500),
      pickupDate, pickupFrom, pickupTo,
      shipmentType: oneOfList(pick('shipmentType', before?.shipmentType ?? 'Goods'), SHIPMENT_TYPES, 'Shipment Type'),
      pickupType: oneOfList(pick('pickupType', before?.pickupType ?? 'Pickup'), PICKUP_TYPES, 'Pickup Type'),
      pallets: !!pick('pallets', before?.pallets ?? false), descriptionOfContent,
      valueOfGoods: amountOf(pick('valueOfGoods', before?.valueOfGoods ?? 0), 'Value of Goods') ?? 0,
      totalWeight: Math.round(parcels.reduce((t, p) => t + p.weight * p.count, 0) * 1000) / 1000,
      ...courier, shipmentAmount: amountOf(pick('shipmentAmount', before?.shipmentAmount ?? null), 'Shipment Amount'),
      trackingStatus: trackingStatus ? oneOfList(trackingStatus, TRACKING_STATUSES, 'Tracking Status') : null,
      parcels, dispatchIds,
    };
  }

  private async plantOf(ctx: Ctx, plantId: string) {
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, address: plants.address, timeZone: companies.timeZone, company: companies.name })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p) throw new DomainError('Plant not found', 422);
    return p;
  }

  private async write(ctx: Ctx, id: string, f: Awaited<ReturnType<ShipmentService['fields']>>, before?: string[]) {
    const { parcels, dispatchIds, ...head } = f;
    await ctx.tx.update(shipments).set({ ...head, valueOfGoods: String(head.valueOfGoods), totalWeight: String(head.totalWeight), shipmentAmount: head.shipmentAmount === null ? null : String(head.shipmentAmount), updatedAt: new Date() }).where(eq(shipments.id, id));
    await ctx.tx.delete(shipmentParcels).where(eq(shipmentParcels.shipmentId, id));
    if (parcels.length) await ctx.tx.insert(shipmentParcels).values(parcels.map((p, i) => ({ tenantId: ctx.tenantId, shipmentId: id, lineNo: i + 1, length: p.length === null ? null : String(p.length), width: p.width === null ? null : String(p.width), height: p.height === null ? null : String(p.height), weight: String(p.weight), count: p.count })));
    await ctx.tx.delete(shipmentDispatches).where(eq(shipmentDispatches.shipmentId, id));
    if (dispatchIds.length) await ctx.tx.insert(shipmentDispatches).values(dispatchIds.map((d, i) => ({ tenantId: ctx.tenantId, shipmentId: id, lineNo: i + 1, dispatchId: d })));
    for (const d of dispatchIds.filter((x) => !(before ?? []).includes(x))) await this.docs.link(ctx, { fromId: d, toId: id, relation: SHIPPED_AS });
    for (const d of (before ?? []).filter((x) => !dispatchIds.includes(x))) await this.docs.unlink(ctx, { fromId: d, toId: id, relation: SHIPPED_AS });
  }

  /**
   * ERPNext's Delivery Note › Create › Shipment: a new shipment's fields filled from a dispatched challan (not saved:
   * the form opens with them): from the company at the plant's address to the customer at the challan's ship-to address
   * (else the customer's first address, its contact), today, its products as the Description of Content, the challan on it
   */
  async prefill(ctx: Ctx, dispatchId: string) {
    const [d] = await ctx.tx.select({ id: dispatches.id, plantId: dispatches.plantId, clientId: dispatches.clientId, shipTo: dispatches.shipToAddress, number: documents.number, status: documents.status })
      .from(dispatches).innerJoin(documents, eq(documents.id, dispatches.id)).where(eq(dispatches.id, dispatchId)).limit(1);
    if (!d) throw new DomainError('Dispatch not found', 404);
    if (d.status !== 'dispatched') throw new DomainError(`${d.number} is ${d.status}: a Shipment is made from a dispatched challan`, 409);
    const plant = await this.plantOf(ctx, d.plantId);
    const products = (await ctx.tx.execute<{ name: string }>(sql`select distinct product_name as name from dispatch_lines where dispatch_id = ${d.id} order by 1`)).rows.map((r) => r.name);
    const [first] = await clientAddressesOf(ctx, [d.clientId], { activeOnly: true });
    const officeAddress = first ? [first.address, first.city, first.state, first.pincode].filter(Boolean).join(', ') : null;
    const contact = first ? [first.contactName, first.contactPhone, first.contactEmail].filter(Boolean).join(', ') || null : null;
    return {
      plantId: d.plantId, pickupFromType: 'Company', pickupPartyId: plant.companyId, pickupAddress: plant.address ?? '', deliveryToType: 'Customer', deliveryPartyId: d.clientId,
      deliveryAddress: d.shipTo || officeAddress || '', deliveryContact: contact, pickupDate: localToday(plant.timeZone), pickupFrom: '09:00', pickupTo: '17:00',
      shipmentType: 'Goods', pickupType: 'Pickup', descriptionOfContent: products.join(', ').slice(0, 1000) || null, dispatchIds: [d.id],
    } satisfies ShipmentInput;
  }

  /** A draft: typed, or (fromDispatchId) filled from a dispatched challan first (prefill) with what is given over it */
  async create(ctx: Ctx, input: ShipmentInput & { fromDispatchId?: string }) {
    let given: ShipmentInput = input;
    let plantId = input.plantId;
    if (input.fromDispatchId) {
      const filled = await this.prefill(ctx, input.fromDispatchId);
      plantId = filled.plantId;
      given = { ...filled, ...Object.fromEntries(Object.entries(input).filter(([k, v]) => v !== undefined && k !== 'fromDispatchId' && k !== 'plantId')) };
    }
    if (!plantId) throw new DomainError('Which plant does the shipment leave from?', 422);
    const plant = await this.plantOf(ctx, plantId);
    const f = await this.fields(ctx, plant, given);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: SHP, companyId: plant.companyId, plantId: plant.id, ...(f.dispatchIds[0] ? { from: { id: f.dispatchIds[0], relation: SHIPPED_AS } } : {}) });
    await ctx.tx.insert(shipments).values({ id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, pickupAddress: f.pickupAddress, deliveryAddress: f.deliveryAddress, pickupDate: f.pickupDate, descriptionOfContent: f.descriptionOfContent, createdBy: ctx.userId });
    await this.write(ctx, id, f, f.dispatchIds.slice(0, 1));
    return this.get(ctx, id);
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from shipments where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** A draft changed as a whole; a submitted one only its pickup date and times, tracking and courier's details (recorded) */
  async update(ctx: Ctx, id: string, input: ShipmentInput & { reason?: string | null }) {
    const before = await this.locked(ctx, id);
    if (before.status === 'cancelled') throw new DomainError(`${before.number} is cancelled: it can't be changed`, 409);
    const plant = await this.plantOf(ctx, before.plantId);
    if (before.status === 'submitted') {
      const fixed = Object.keys(input).filter((k) => k !== 'reason' && input[k as keyof ShipmentInput] !== undefined && !(AFTER_SUBMIT as readonly string[]).includes(k)
        && JSON.stringify(input[k as keyof ShipmentInput]) !== JSON.stringify((before as Record<string, unknown>)[k]));
      if (fixed.length) throw new DomainError(`${before.number} is submitted: only the pickup date and times, the tracking status and the courier's details change (not ${fixed.join(', ')})`, 409);
    }
    const f = await this.fields(ctx, plant, input, before);
    const changes = diff(before as unknown as Record<string, unknown>, { ...before, ...f } as Record<string, unknown>, [...AFTER_SUBMIT]);
    await this.write(ctx, id, f, before.dispatches.map((d) => d.id));
    if (before.status === 'submitted' && changes.length) await this.audit.record(ctx, { docType: SHP, docId: id, action: 'update', changes, reason: textOf(input.reason, 'Reason', 500) });
    return this.get(ctx, id);
  }

  /** Submitted: ERPNext's on_submit checks */
  async submit(ctx: Ctx, id: string) {
    const s = await this.locked(ctx, id);
    if (s.status !== 'draft') throw new DomainError(`Can't submit ${s.number}: it is ${s.status}`, 409);
    if (!s.parcels.length) throw new DomainError('Please enter Shipment Parcel information', 422);
    if (!s.valueOfGoods) throw new DomainError('Value of goods cannot be 0', 422);
    await this.docs.transition(ctx, { id, action: 'submit' });
    await ctx.tx.update(shipments).set({ submittedAt: new Date(), updatedAt: new Date() }).where(eq(shipments.id, id));
    return this.get(ctx, id);
  }

  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the Shipment is cancelled (at least ${MIN_REASON} characters)`, 422);
    const s = await this.locked(ctx, id);
    if (s.status === 'cancelled') throw new DomainError(`${s.number} is already cancelled`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(shipments).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(shipments.id, id));
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [s] = await ctx.tx.select().from(shipments).where(eq(shipments.id, id)).limit(1);
    if (!s) throw new DomainError('Shipment not found', 404);
    const name = async (type: string, ids: (string | null)[]) => {
      const pid = ids.find(Boolean) ?? null;
      return pid ? (await this.partyOf(ctx, type, pid, type))?.name ?? null : null;
    };
    const parcels = await ctx.tx.select().from(shipmentParcels).where(eq(shipmentParcels.shipmentId, id)).orderBy(asc(shipmentParcels.lineNo));
    const carried = await ctx.tx.select({ id: dispatches.id, number: documents.number, status: documents.status, challanNo: dispatches.challanNo, challanDate: dispatches.challanDate, clientName: clients.name })
      .from(shipmentDispatches).innerJoin(dispatches, eq(dispatches.id, shipmentDispatches.dispatchId)).innerJoin(documents, eq(documents.id, dispatches.id)).innerJoin(clients, eq(clients.id, dispatches.clientId))
      .where(eq(shipmentDispatches.shipmentId, id)).orderBy(asc(shipmentDispatches.lineNo));
    const num = (v: string | null) => (v === null ? null : Number(v));
    return {
      id, number: doc.label, status: doc.status, companyId: s.companyId, plantId: s.plantId,
      pickupFromType: s.pickupFromType, pickupPartyId: s.pickupCompanyId ?? s.pickupClientId ?? s.pickupSupplierId, pickupName: await name(s.pickupFromType, [s.pickupCompanyId, s.pickupClientId, s.pickupSupplierId]),
      pickupAddress: s.pickupAddress, pickupContact: s.pickupContact,
      deliveryToType: s.deliveryToType, deliveryPartyId: s.deliveryCompanyId ?? s.deliveryClientId ?? s.deliverySupplierId, deliveryName: await name(s.deliveryToType, [s.deliveryCompanyId, s.deliveryClientId, s.deliverySupplierId]),
      deliveryAddress: s.deliveryAddress, deliveryContact: s.deliveryContact,
      pickupDate: s.pickupDate, pickupFrom: String(s.pickupFrom).slice(0, 5), pickupTo: String(s.pickupTo).slice(0, 5), shipmentType: s.shipmentType, pickupType: s.pickupType, pallets: s.pallets,
      descriptionOfContent: s.descriptionOfContent, valueOfGoods: Number(s.valueOfGoods), totalWeight: Number(s.totalWeight),
      serviceProvider: s.serviceProvider, carrier: s.carrier, carrierService: s.carrierService, awbNumber: s.awbNumber, shipmentRef: s.shipmentRef, shipmentAmount: num(s.shipmentAmount),
      trackingUrl: s.trackingUrl, trackingStatus: s.trackingStatus, trackingStatusInfo: s.trackingStatusInfo,
      submittedAt: s.submittedAt, cancelledAt: s.cancelledAt, cancelReason: s.cancelReason, createdAt: s.createdAt,
      parcels: parcels.map((p) => ({ lineNo: p.lineNo, length: num(p.length), width: num(p.width), height: num(p.height), weight: Number(p.weight), count: p.count })),
      dispatches: carried,
    };
  }

  /** Shipments of the caller's plants, newest first; searched by number, AWB, carrier, the receiver, a dispatch's challan */
  async list(ctx: Ctx, query: { q?: string; status?: string; page?: string; limit?: string }, scope: Scope) {
    const paging = parsePaging(query);
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return paged([], 0, paging);
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const receiver = sql<string | null>`coalesce((select name from clients c where c.id = ${qualified(shipments.deliveryClientId)}), (select name from suppliers x where x.id = ${qualified(shipments.deliverySupplierId)}), (select name from companies y where y.id = ${qualified(shipments.deliveryCompanyId)}))`;
    const where = and(
      eq(documents.docType, SHP), scopeSql(scope), oneOf(documents.status, statusesOf(query.status)),
      q ? or(ilike(documents.number, likeText(q)), ilike(shipments.awbNumber, likeText(q)), ilike(shipments.carrier, likeText(q)), sql`${receiver} ilike ${likeText(q)}`,
        sql`exists (select 1 from shipment_dispatches sd join dispatches x on x.id = sd.dispatch_id where sd.shipment_id = ${qualified(shipments.id)} and x.challan_no ilike ${likeText(q)})`) : undefined,
    );
    const rows = await ctx.tx.select({
      id: shipments.id, number: documents.number, status: documents.status, pickupDate: shipments.pickupDate, deliveryTo: receiver, carrier: shipments.carrier, awbNumber: shipments.awbNumber,
      trackingStatus: shipments.trackingStatus, totalWeight: shipments.totalWeight, valueOfGoods: shipments.valueOfGoods,
      parcels: sql<number>`(select coalesce(sum(count), 0)::int from shipment_parcels p where p.shipment_id = ${qualified(shipments.id)})`,
    }).from(shipments).innerJoin(documents, eq(documents.id, shipments.id)).where(where).orderBy(desc(documents.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(shipments).innerJoin(documents, eq(documents.id, shipments.id)).where(where);
    return paged(rows.map((r) => ({ ...r, totalWeight: Number(r.totalWeight), valueOfGoods: Number(r.valueOfGoods) })), total, paging);
  }

  /** The dispatched challans of a plant a shipment may carry, newest first */
  async openDispatches(ctx: Ctx, plantId: string, q?: string) {
    const like = q?.trim() ? likeText(q.trim()) : null;
    return ctx.tx.select({ id: dispatches.id, number: documents.number, challanNo: dispatches.challanNo, challanDate: dispatches.challanDate, clientName: clients.name })
      .from(dispatches).innerJoin(documents, eq(documents.id, dispatches.id)).innerJoin(clients, eq(clients.id, dispatches.clientId))
      .where(and(eq(dispatches.plantId, plantId), inArray(documents.status, ['dispatched']), like ? or(ilike(documents.number, like), ilike(dispatches.challanNo, like), ilike(clients.name, like)) : undefined))
      .orderBy(desc(documents.createdAt)).limit(100);
  }
}

