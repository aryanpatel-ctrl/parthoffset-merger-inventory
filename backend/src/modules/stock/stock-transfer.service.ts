import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, or, sql, SQL } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { paged, Paging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { assertNotGroup } from '../../core/org/location-tree';
import { Ctx } from '../../db/db.service';
import { companies, documents, items, plants, stockBalances, stockTransferLines, stockTransfers, storageLocations, suppliers } from '../../db/schema';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { USABLE_KINDS } from './reservation.service';
import { StockLedgerService } from './stock-ledger.service';
import { ReturnHoldHooks } from './return-hold-hooks';
import { StoragePolicyService } from './storage-policy.service';
import { vendorStockKindOf } from '../process-steps/domain/process-step-rules';
import { VendorStockHooks } from './vendor-stock-hooks';

export const TRF = 'TRF';
const READ = 'stock_read';
const POST = 'stock_post';
export const TRANSFER_PURPOSES = ['putaway', 'transfer', 'release_from_quarantine', 'scrap', 'send_to_vendor'] as const;
export type TransferPurpose = (typeof TRANSFER_PURPOSES)[number];
const MIN_REASON = 5;
const label = (s: string) => s.replace(/_/g, ' ');

export interface TransferLineInput { itemId?: string; storageLocationId?: string; batch?: string | null; stockType?: string; quantity?: number; uom?: string; remarks?: string | null }
export interface TransferInput {
  plantId?: string | null;
  purpose?: string;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  /** send_to_vendor: the tooling vendor, and which count of ours there the goods add to */
  toSupplierId?: string | null;
  vendorStockKind?: string | null;
  transferDate?: string | null;
  reason?: string | null;
  lines?: TransferLineInput[];
}
export interface TransferListQuery { q?: string; status?: string; purpose?: string }

/**
 * Stock transfers as a document, as the current app (stockTransfer.service.js; SAP: transfer postings 311 / 343 / 551
 * with their material document; Dynamics 365: transfer journal): a draft lists the lots to move and is edited; Submit
 * posts it as one material document dated on the transfer date (each line out of its lot, into the same item and batch
 * at the destination, at the lot's moving average; a scrap out of stock); Cancel reverses a submitted transfer (a draft
 * is cancelled as it is); a draft deleted from the list is kept, cancelled, with its deletion flag. The rules:
 *   - putaway / transfer: between usable locations (store, production) of one plant, usable stock only
 *   - release from quarantine: blocked stock (rejected at QC, back from the floor) into a usable location as usable
 *     stock, never what an open purchase return still holds
 *   - scrap: out of stock (usable or blocked), never what an open purchase return holds (the ledger keeps stock reserved
 *     for jobs: only free stock leaves)
 *   - send to vendor (owner 2026-12-26): our blanks out of a usable location to a tooling vendor, whole pieces, into the
 *     count kept there; cancelled, they come back while the vendor has them unused
 *   - nothing moves into a quarantine, scrap or transit location (rejected goods get there through their own documents)
 *   - only Floor Inventory items go to the production floor: a Store Inventory item stays in the store until it is
 *     issued to its job (owner 2026-11-05)
 *   - stock in quality inspection is moved only by its GRN's QC
 * Rights: stock_read to see, stock_post to make, submit and cancel (the current keys read in by rights-map.ts).
 */
@Injectable()
export class StockTransferService {
  constructor(
    private readonly docs: DocumentService,
    private readonly ledger: StockLedgerService,
    private readonly items: ItemsService,
    private readonly returns: ReturnHoldHooks,
    private readonly audit: AuditService,
    private readonly storage: StoragePolicyService,
    private readonly vendorStock: VendorStockHooks,
  ) {}

  private async location(ctx: Ctx, id: string | null | undefined, what: string) {
    if (!id) return null;
    const [loc] = await ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, kind: storageLocations.kind, status: storageLocations.status, plantId: storageLocations.plantId, isGroup: storageLocations.isGroup })
      .from(storageLocations).where(eq(storageLocations.id, id)).limit(1);
    if (!loc) throw new DomainError(`${what} was not found`, 404);
    // Racks and bins: stock moves from and to a bin, never a group
    assertNotGroup(loc, what);
    return loc;
  }

  private purposeOf(value: string | undefined): TransferPurpose {
    const p = (value || 'transfer') as TransferPurpose;
    if (!TRANSFER_PURPOSES.includes(p)) throw new DomainError(`The purpose is one of: ${TRANSFER_PURPOSES.join(', ')}`, 422);
    return p;
  }

  /** The header and lines checked (lots as they stand now; the ledger checks the stock again when it posts) */
  private async check(ctx: Ctx, input: TransferInput, current?: string | null) {
    const purpose = this.purposeOf(input.purpose);
    const from = await this.location(ctx, input.fromLocationId, 'The source location');
    const to = await this.location(ctx, input.toLocationId, 'The destination location');
    if (purpose === 'scrap' && to) throw new DomainError('A scrap has no destination location', 422);
    const toVendor = purpose === 'send_to_vendor';
    if (toVendor && to) throw new DomainError('Stock sent to a vendor has no destination location', 422);
    const vendor = toVendor ? await this.vendorStock.vendor(ctx, input.toSupplierId, current) : null;
    const vendorStockKind = toVendor ? vendorStockKindOf(input.vendorStockKind) : null;
    if (purpose !== 'scrap' && !toVendor && !to) throw new DomainError('Choose the destination location', 422);
    if (to && to.status !== 1) throw new DomainError(`The destination ${to.name} is switched off (inactive); goods cannot be moved into it. Choose an active location.`, 422);
    if (to && !USABLE_KINDS.includes(to.kind)) {
      throw new DomainError(`Goods cannot be moved into a ${to.kind} location with a stock transfer (${to.name}). ${to.kind === 'scrap' ? 'Use a scrap (purpose "Scrap") to write goods off.' : 'They go there only through their own document (QC rejection, return to quarantine).'}`, 422);
    }
    if (!Array.isArray(input.lines) || !input.lines.length) throw new DomainError('Add at least one line to move', 422);
    if (input.lines.length > 200) throw new DomainError('A stock transfer has at most 200 lines', 422);
    const plantId = from?.plantId ?? to?.plantId ?? input.plantId ?? null;
    const lines = [];
    const totals = new Map<string, number>();
    for (const [i, l] of input.lines.entries()) {
      const at = `Line ${i + 1}`;
      if (!l?.itemId || !l.storageLocationId) throw new DomainError(`${at}: choose the lot to move`, 422);
      const item = await this.items.get(ctx, l.itemId);
      if (to?.kind === 'production' && item.stockSection !== 'floor') throw new DomainError(`"${item.name}" is Store Inventory: it stays in the store until it is issued to its job. Only Floor Inventory items go to ${to.name}.`, 422);
      if (to) await this.storage.assertMayKeep(ctx, { plantId: to.plantId, item, location: to }, at);
      const lot = await this.location(ctx, l.storageLocationId, `${at}: the lot's location`) as NonNullable<Awaited<ReturnType<StockTransferService['location']>>>;
      const batch = (l.batch || '').trim();
      const stockType = l.stockType || 'unrestricted';
      if (!(typeof l.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity > 0)) throw new DomainError(`"${item.name}": the quantity to move must be more than 0`, 422);
      const quantity = (await unitsOf(ctx)).round(await this.items.toStockUnits(ctx, item.id, l.quantity, l.uom || item.stockUom), item.stockUom);
      const what = `"${item.name}"${batch ? ` (batch ${batch})` : ''} in ${lot.name}`;
      if (plantId && lot.plantId !== plantId) throw new DomainError(`${what} is at another plant: a transfer moves stock within one plant`, 422);
      if (from && lot.id !== from.id) throw new DomainError(`"${item.name}" is not in the source location of this transfer.`, 422);
      if (to && lot.id === to.id && stockType !== 'blocked') throw new DomainError(`Source and destination are the same location for ${what}.`, 422);
      if (stockType === 'quality') throw new DomainError(`${what} is in quality inspection: its GRN's QC moves it`, 409);
      const held = stockType === 'blocked' || !USABLE_KINDS.includes(lot.kind);
      if (purpose === 'release_from_quarantine' && stockType !== 'blocked') throw new DomainError(`A release from quarantine starts in quarantine (blocked stock): ${what} is usable stock.`, 422);
      if (toVendor && held) throw new DomainError(`Only usable stock is sent to a vendor: ${what} is not`, 422);
      if (toVendor && (await unitsOf(ctx)).decimals(item.stockUom) !== 0) throw new DomainError(`"${item.name}" is stocked in ${item.stockUom}: only goods counted in whole pieces are sent to a vendor`, 422);
      if ((purpose === 'putaway' || purpose === 'transfer') && held) {
        throw new DomainError(`Goods in a ${stockType === 'blocked' ? 'quarantine' : lot.kind} location cannot be moved with a ${label(purpose)}: ${what}. Use "Release from quarantine" once the purchase return is cancelled as kept.`, 422);
      }
      const key = `${lot.id}|${item.id}|${batch}|${stockType}`;
      const total = roundTo((totals.get(key) ?? 0) + quantity, 3);
      totals.set(key, total);
      const [bal] = await ctx.tx.select({ q: stockBalances.quantity }).from(stockBalances)
        .where(and(eq(stockBalances.storageLocationId, lot.id), eq(stockBalances.itemId, item.id), eq(stockBalances.batch, batch), eq(stockBalances.stockType, stockType), eq(stockBalances.specialStock, ''))).limit(1);
      const inLot = Number(bal?.q ?? 0);
      // What open purchase returns hold of a blocked lot is the supplier's until it leaves (released or scrapped: never)
      const hold = stockType === 'blocked' ? await this.returns.heldIn(ctx, { itemId: item.id, storageLocationId: lot.id, batch }) : { quantity: 0, numbers: [] as string[] };
      const free = roundTo(Math.max(0, inLot - hold.quantity), 3);
      if (roundTo(total - free, 3) > 0) {
        if (hold.quantity > 0) {
          throw new DomainError(`"${item.name}": ${hold.quantity} ${item.stockUom} in quarantine${batch ? ` (batch ${batch})` : ''} wait for an open purchase return (${hold.numbers.join(', ')}: the supplier's goods until they are dispatched); only ${free} can be ${purpose === 'scrap' ? 'scrapped' : 'released'}.`, 409);
        }
        throw new DomainError(`"${item.name}": only ${inLot} ${item.stockUom} are in ${lot.name}${batch ? ` (batch ${batch})` : ''}.${totals.get(key) !== quantity ? ` ${total} ${item.stockUom} asked over the lines of this lot.` : ''}`, 409);
      }
      lines.push({ lineNo: i + 1, itemId: item.id, storageLocationId: lot.id, batch, stockType, quantity, remarks: l.remarks?.trim() || null, plantId: lot.plantId });
    }
    const plant = plantId ?? lines[0].plantId;
    if (lines.some((l) => l.plantId !== plant)) throw new DomainError('A transfer moves stock within one plant: every lot is at the same plant', 422);
    if (to && to.plantId !== plant) throw new DomainError(`${to.name} is at another plant: a transfer moves stock within one plant`, 422);
    // No source given and every line from one location: that location is the transfer's source (shown on it)
    const sources = [...new Set(lines.map((l) => l.storageLocationId))];
    return { purpose, fromLocationId: from?.id ?? (sources.length === 1 ? sources[0] : null), toLocationId: to?.id ?? null, toSupplierId: vendor?.id ?? null, vendorStockKind, plantId: plant, lines };
  }

  private async transferDate(ctx: Ctx, companyId: string, value: string | null | undefined) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    const today = localToday(c.timeZone);
    if (!value) return today;
    const d = String(value).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new DomainError(`The transfer date is a date like ${today}`, 422);
    if (d > today) throw new DomainError('The transfer date cannot be in the future', 422);
    return d;
  }

  async create(ctx: Ctx, input: TransferInput, actor?: Principal) {
    const c = await this.check(ctx, input);
    const [plant] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, c.plantId));
    if (actor) assertCan(actor, POST, { companyId: plant.companyId, plantId: c.plantId }, 'move stock');
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: TRF, companyId: plant.companyId, plantId: c.plantId });
    await ctx.tx.insert(stockTransfers).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: c.plantId, purpose: c.purpose, fromLocationId: c.fromLocationId, toLocationId: c.toLocationId, toSupplierId: c.toSupplierId, vendorStockKind: c.vendorStockKind,
      transferDate: await this.transferDate(ctx, plant.companyId, input.transferDate), reason: input.reason?.trim() || null, createdBy: ctx.userId,
    });
    await this.insertLines(ctx, id, c.lines);
    return this.get(ctx, id);
  }

  private async insertLines(ctx: Ctx, id: string, lines: Awaited<ReturnType<StockTransferService['check']>>['lines']) {
    await ctx.tx.insert(stockTransferLines).values(lines.map((l) => ({
      tenantId: ctx.tenantId, transferId: id, lineNo: l.lineNo, itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: String(l.quantity), remarks: l.remarks,
    })));
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from stock_transfers where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** A draft only: its purpose, locations, date, reason and lines as given (checked again, every line) */
  async update(ctx: Ctx, id: string, input: TransferInput, actor?: Principal) {
    const t = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: t.companyId, plantId: t.plantId }, `edit ${t.number}`);
    if (t.status !== 'draft') throw new DomainError(`${t.number} is ${t.status}; only a draft can be edited.`, 409);
    const merged: TransferInput = {
      purpose: input.purpose ?? t.purpose, fromLocationId: input.fromLocationId !== undefined ? input.fromLocationId : t.fromLocationId,
      toLocationId: input.toLocationId !== undefined ? input.toLocationId : t.toLocationId, plantId: t.plantId,
      toSupplierId: input.toSupplierId !== undefined ? input.toSupplierId : t.toSupplierId, vendorStockKind: input.vendorStockKind !== undefined ? input.vendorStockKind : t.vendorStockKind,
      lines: input.lines ?? t.lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, remarks: l.remarks })),
    };
    const c = await this.check(ctx, merged, t.toSupplierId);
    const transferDate = input.transferDate !== undefined ? await this.transferDate(ctx, t.companyId, input.transferDate) : t.transferDate;
    await ctx.tx.update(stockTransfers).set({ purpose: c.purpose, fromLocationId: c.fromLocationId, toLocationId: c.toLocationId, toSupplierId: c.toSupplierId, vendorStockKind: c.vendorStockKind, transferDate, reason: input.reason !== undefined ? input.reason?.trim() || null : t.reason, updatedAt: new Date() }).where(eq(stockTransfers.id, id));
    await ctx.tx.delete(stockTransferLines).where(eq(stockTransferLines.transferId, id));
    await this.insertLines(ctx, id, c.lines);
    const after = await this.get(ctx, id);
    const view = (x: typeof t) => ({ purpose: x.purpose, from: x.fromLocationId, to: x.toLocationId, vendor: x.toSupplierName, 'vendor stock': x.vendorStockKind, date: x.transferDate, reason: x.reason, lines: x.lines.map((l) => [l.itemId, l.storageLocationId, l.batch, l.quantity]) });
    const changes = Object.entries(view(after)).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((view(t) as Record<string, unknown>)[k])).map(([field, to]) => ({ field, from: (view(t) as Record<string, unknown>)[field], to }));
    if (changes.length) await this.audit.record(ctx, { docType: TRF, docId: id, action: 'update', changes });
    return after;
  }

  /** Posted on its date as one material document: out of each lot, into the destination (a scrap: out of stock) */
  async submit(ctx: Ctx, id: string, actor?: Principal) {
    const t = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: t.companyId, plantId: t.plantId }, `submit ${t.number}`);
    if (t.status !== 'draft') throw new DomainError(`${t.number} is already ${t.status}.`, 409);
    // Checked again now: a return may hold more of a quarantine lot than when the draft was made, a location switched off
    await this.check(ctx, { purpose: t.purpose, fromLocationId: t.fromLocationId, toLocationId: t.toLocationId, toSupplierId: t.toSupplierId, vendorStockKind: t.vendorStockKind, plantId: t.plantId, lines: t.lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, uom: l.stockUom })) });
    const why = `${t.number}: ${t.purpose === 'send_to_vendor' ? `sent to ${t.toSupplierName}` : label(t.purpose)}${t.reason ? ` - ${t.reason}` : ''}`;
    const posted = await this.ledger.post(ctx, {
      postingDate: t.transferDate, reference: { docId: id }, idempotencyKey: `TRF:${id}:post`, reason: why,
      lines: t.lines.map((l) => (t.purpose === 'scrap' || t.purpose === 'send_to_vendor'
        ? { movementType: t.purpose === 'scrap' ? 'scrap' : 'to_tool_vendor', itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, uom: l.stockUom, source: { docType: TRF, lineId: l.id } }
        : { movementType: 'transfer', itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, uom: l.stockUom, toStorageLocationId: t.toLocationId as string, toStockType: 'unrestricted', source: { docType: TRF, lineId: l.id } })),
    }, { ...(actor ? { actor } : {}), fromDocument: true });
    if (t.toSupplierId && t.vendorStockKind) await this.vendorStock.add(ctx, { id, number: t.number }, { supplierId: t.toSupplierId, kind: vendorStockKindOf(t.vendorStockKind) }, t.lines.reduce((sum, l) => sum + l.quantity, 0), why);
    await this.docs.transition(ctx, { id, action: 'submit' });
    await ctx.tx.update(stockTransfers).set({ postedDocId: posted.id, postedBy: ctx.userId, postedAt: new Date(), updatedAt: new Date() }).where(eq(stockTransfers.id, id));
    return { transfer: await this.get(ctx, id), materialDocument: posted };
  }

  /** A draft cancelled as it is; a submitted one by reversing its posting (refused when its goods were used since) */
  async cancel(ctx: Ctx, id: string, reason: string, actor?: Principal) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Give the reason for cancelling (at least ${MIN_REASON} characters)`, 422);
    const t = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: t.companyId, plantId: t.plantId }, `cancel ${t.number}`);
    if (t.status === 'cancelled') throw new DomainError(`${t.number} is already cancelled.`, 409);
    let reversalDocId: string | null = null;
    if (t.status === 'submitted' && t.toSupplierId) await this.vendorStock.takeBack(ctx, { id, number: t.number }, `${t.number} cancelled: ${why}`);
    if (t.status === 'submitted' && t.postedDocId) reversalDocId = (await this.ledger.reverse(ctx, t.postedDocId, `${t.number} cancelled: ${why}`, { ...(actor ? { actor } : {}), fromDocument: true })).id;
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    if (reversalDocId) await ctx.tx.update(stockTransfers).set({ reversalDocId, updatedAt: new Date() }).where(eq(stockTransfers.id, id));
    return this.get(ctx, id);
  }

  /** The list's Delete: a draft only, kept cancelled with its deletion flag */
  async remove(ctx: Ctx, id: string, reason: string | null | undefined, actor?: Principal) {
    const t = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: t.companyId, plantId: t.plantId }, `delete ${t.number}`);
    if (t.status !== 'draft') throw new DomainError(`${t.number} is ${t.status}; cancel it instead of deleting.`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: 'Deleted while a draft' });
    await ctx.tx.update(stockTransfers).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(stockTransfers.id, id));
    await this.audit.record(ctx, { docType: TRF, docId: id, action: 'delete', changes: [], reason: reason?.trim() || 'No reason provided' });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [t] = await this.getMany(ctx, [id]);
    if (!t) throw new DomainError('Stock transfer not found', 404);
    return t;
  }

  /** Several transfers as get() gives each (in the order of `ids`; ids of no transfer are left out), read once for a whole list page */
  async getMany(ctx: Ctx, ids: string[]) {
    const wanted = [...new Set(ids)];
    if (!wanted.length) return [];
    const heads = await ctx.tx.select().from(stockTransfers).where(inArray(stockTransfers.id, wanted));
    const docRows = await ctx.tx.select({ id: documents.id, docType: documents.docType, number: documents.number, status: documents.status }).from(documents).where(inArray(documents.id, wanted));
    const locIds = [...new Set(heads.flatMap((h) => [h.fromLocationId, h.toLocationId]).filter((v): v is string => !!v))];
    const locs = locIds.length ? await ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, kind: storageLocations.kind, code: storageLocations.code }).from(storageLocations).where(inArray(storageLocations.id, locIds)) : [];
    const vendorIds = [...new Set(heads.map((h) => h.toSupplierId).filter((v): v is string => !!v))];
    const vendors = vendorIds.length ? await ctx.tx.select({ id: suppliers.id, name: suppliers.name, address: suppliers.address, city: suppliers.city, pincode: suppliers.pincode, gstin: suppliers.gstin, phone: suppliers.phone }).from(suppliers).where(inArray(suppliers.id, vendorIds)) : [];
    const loc = (lid: string | null) => locs.find((l) => l.id === lid) ?? null;
    const allLines = await ctx.tx.select({ l: stockTransferLines, itemName: items.name, itemCode: items.code, itemType: items.itemType, stockUom: items.stockUom, locationName: storageLocations.name })
      .from(stockTransferLines).innerJoin(items, eq(items.id, stockTransferLines.itemId)).innerJoin(storageLocations, eq(storageLocations.id, stockTransferLines.storageLocationId))
      .where(inArray(stockTransferLines.transferId, wanted)).orderBy(asc(stockTransferLines.lineNo));
    return ids.flatMap((id) => {
      const h = heads.find((x) => x.id === id);
      const d = docRows.find((x) => x.id === id);
      if (!h || !d) return [];
      const doc = { label: this.docs.labelOf(d.docType, d.number), status: d.status };
      const lines = allLines.filter((x) => x.l.transferId === id);
      return [this.shapeOf(h, doc, loc, vendors.find((v) => v.id === h.toSupplierId) ?? null, lines)];
    });
  }

  /** One transfer as get() gives it, from what getMany read */
  private shapeOf(
    h: typeof stockTransfers.$inferSelect, doc: { label: string; status: string }, loc: (lid: string | null) => { id: string; name: string; kind: string; code: string | null } | null,
    vendor: { id: string; name: string; address: string | null; city: string | null; pincode: string | null; gstin: string | null; phone: string | null } | null,
    lines: { l: typeof stockTransferLines.$inferSelect; itemName: string; itemCode: string | null; itemType: string; stockUom: string; locationName: string }[],
  ) {
    const id = h.id;
    return {
      id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, purpose: h.purpose as TransferPurpose,
      fromLocationId: h.fromLocationId, fromLocation: loc(h.fromLocationId), toLocationId: h.toLocationId, toLocation: loc(h.toLocationId),
      toSupplierId: h.toSupplierId, toSupplierName: vendor?.name ?? null, toSupplier: vendor, vendorStockKind: h.vendorStockKind,
      transferDate: h.transferDate, reason: h.reason, postedDocId: h.postedDocId, postedBy: h.postedBy, postedAt: h.postedAt, reversalDocId: h.reversalDocId, deletedAt: h.deletedAt,
      createdBy: h.createdBy, createdAt: h.createdAt, updatedAt: h.updatedAt,
      lines: lines.map(({ l, itemName, itemCode, itemType, stockUom, locationName }) => ({
        id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName, itemCode, itemType, stockUom, storageLocationId: l.storageLocationId, locationName, batch: l.batch, stockType: l.stockType,
        quantity: Number(l.quantity), remarks: l.remarks,
      })),
    };
  }

  private where(query: TransferListQuery, scope: DataScope): SQL | undefined {
    const parts: (SQL | undefined)[] = [inScope(scope, stockTransfers.companyId, stockTransfers.plantId), sql`${stockTransfers.deletedAt} is null`];
    const statuses = (query.status || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (statuses.length) parts.push(inArray(documents.status, statuses));
    if (query.purpose) parts.push(eq(stockTransfers.purpose, query.purpose));
    if (query.q?.trim()) {
      const like = `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      parts.push(or(ilike(documents.number, like), sql`exists (select 1 from stock_transfer_lines tl join items i on i.id = tl.item_id where tl.transfer_id = ${qualified(stockTransfers.id)} and i.name ilike ${like})`));
    }
    return and(...parts.filter((p): p is SQL => !!p));
  }

  /** The list (a deleted draft is not on it): the newest first */
  async list(ctx: Ctx, query: TransferListQuery, scope: DataScope, paging: Paging) {
    const where = this.where(query, scope);
    const rows = await ctx.tx.select({ id: stockTransfers.id }).from(stockTransfers).innerJoin(documents, eq(documents.id, stockTransfers.id)).where(where)
      .orderBy(desc(stockTransfers.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(stockTransfers).innerJoin(documents, eq(documents.id, stockTransfers.id)).where(where);
    return paged(await this.getMany(ctx, rows.map((r) => r.id)), n, paging);
  }

  async counts(ctx: Ctx, scope: DataScope) {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(stockTransfers).innerJoin(documents, eq(documents.id, stockTransfers.id))
      .where(and(inScope(scope, stockTransfers.companyId, stockTransfers.plantId), sql`${stockTransfers.deletedAt} is null`)).groupBy(documents.status);
    const byStatus: Record<string, number> = { draft: 0, submitted: 0, cancelled: 0 };
    for (const r of rows) byStatus[r.status] = r.n;
    return { total: rows.reduce((t, r) => t + r.n, 0), byStatus };
  }

  static readonly READ = READ;
  static readonly POST = POST;
}
