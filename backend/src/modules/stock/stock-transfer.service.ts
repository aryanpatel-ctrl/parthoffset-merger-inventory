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
import { OrgService } from '../../core/org/org.service';
import { Ctx } from '../../db/db.service';
import { companies, documents, items, plants, stockBalances, stockBatches, stockTransferLines, stockTransfers, storageLocations, suppliers } from '../../db/schema';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { BatchService } from './batch.service';
import { USABLE_KINDS } from './reservation.service';
import { StockLedgerService } from './stock-ledger.service';
import { ReturnHoldHooks } from './return-hold-hooks';
import { StoragePolicyService } from './storage-policy.service';
import { vendorStockKindOf } from '../process-steps/domain/process-step-rules';
import { VendorStockHooks } from './vendor-stock-hooks';

export const TRF = 'TRF';
const READ = 'stock_read';
const POST = 'stock_post';
/** Writing off what was lost on the way: who approves a stock correction */
const LOSS = 'stockAdjustment_approve';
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
type Transfer = Awaited<ReturnType<StockTransferService['get']>>;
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
 *   - sent (owner 2027-01-01): posted into "In transit", confirmed by the place it goes to; what does not arrive stays
 *     there until it does, or the sender settles it: found or lost. To another plant of the same company always so
 *   - a part of a paper pallet that goes to another place gets its own number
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
    private readonly org: OrgService,
    private readonly batches: BatchService,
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
    const plantId = from?.plantId ?? input.plantId ?? null;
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
      if (plantId && lot.plantId !== plantId) throw new DomainError(`${what} is at another plant: every lot of a transfer leaves from the same plant`, 422);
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
    if (lines.some((l) => l.plantId !== plant)) throw new DomainError('Every lot of a transfer leaves from the same plant', 422);
    // To another plant of the company (owner 2027-01-01): a putaway or a transfer, sent here and confirmed there
    const toPlantId = to && to.plantId !== plant ? to.plantId : null;
    if (to && toPlantId) {
      if (!['putaway', 'transfer'].includes(purpose)) throw new DomainError(`${to.name} is at another plant: only a transfer goes there`, 422);
      const of = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(inArray(plants.id, [plant, toPlantId]));
      if (new Set(of.map((p) => p.companyId)).size > 1) throw new DomainError(`${to.name} belongs to another company: goods go there as a sale, not a transfer`, 422);
    }
    // No source given and every line from one location: that location is the transfer's source (shown on it)
    const sources = [...new Set(lines.map((l) => l.storageLocationId))];
    return { purpose, fromLocationId: from?.id ?? (sources.length === 1 ? sources[0] : null), toLocationId: to?.id ?? null, toPlantId, toSupplierId: vendor?.id ?? null, vendorStockKind, plantId: plant, lines };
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
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: c.plantId, purpose: c.purpose, fromLocationId: c.fromLocationId, toLocationId: c.toLocationId, toPlantId: c.toPlantId, toSupplierId: c.toSupplierId, vendorStockKind: c.vendorStockKind,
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
    if (t.sentAt) throw new DomainError(`${t.number} is on its way: it is confirmed or cancelled, not edited.`, 409);
    const merged: TransferInput = {
      purpose: input.purpose ?? t.purpose, fromLocationId: input.fromLocationId !== undefined ? input.fromLocationId : t.fromLocationId,
      toLocationId: input.toLocationId !== undefined ? input.toLocationId : t.toLocationId, plantId: t.plantId,
      toSupplierId: input.toSupplierId !== undefined ? input.toSupplierId : t.toSupplierId, vendorStockKind: input.vendorStockKind !== undefined ? input.vendorStockKind : t.vendorStockKind,
      lines: input.lines ?? t.lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, remarks: l.remarks })),
    };
    const c = await this.check(ctx, merged, t.toSupplierId);
    const transferDate = input.transferDate !== undefined ? await this.transferDate(ctx, t.companyId, input.transferDate) : t.transferDate;
    await ctx.tx.update(stockTransfers).set({ purpose: c.purpose, fromLocationId: c.fromLocationId, toLocationId: c.toLocationId, toPlantId: c.toPlantId, toSupplierId: c.toSupplierId, vendorStockKind: c.vendorStockKind, transferDate, reason: input.reason !== undefined ? input.reason?.trim() || null : t.reason, updatedAt: new Date() }).where(eq(stockTransfers.id, id));
    await ctx.tx.delete(stockTransferLines).where(eq(stockTransferLines.transferId, id));
    await this.insertLines(ctx, id, c.lines);
    const after = await this.get(ctx, id);
    const view = (x: typeof t) => ({ purpose: x.purpose, from: x.fromLocationId, to: x.toLocationId, vendor: x.toSupplierName, 'vendor stock': x.vendorStockKind, date: x.transferDate, reason: x.reason, lines: x.lines.map((l) => [l.itemId, l.storageLocationId, l.batch, l.quantity]) });
    const changes = Object.entries(view(after)).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((view(t) as Record<string, unknown>)[k])).map(([field, to]) => ({ field, from: (view(t) as Record<string, unknown>)[field], to }));
    if (changes.length) await this.audit.record(ctx, { docType: TRF, docId: id, action: 'update', changes });
    return after;
  }

  /** Never given: a part of a pallet moved without its own number would be two pallets of one number */
  private async nextPart(ctx: Ctx, companyId: string, itemId: string, batch: string): Promise<string> {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pallet-part|${ctx.tenantId}|${itemId}`}, 0))`);
    // Its parts are known by the pallet they came from: P1-A, and a part of P1-A is P1-B. The batch is on record, so its
    // parts follow its expiry date, its retests and its blocks
    const rec = await this.batches.ensure(ctx, companyId, itemId, batch, 'a part of it is moved under its own number');
    const [root] = await ctx.tx.select({ batch: stockBatches.batch }).from(stockBatches).where(eq(stockBatches.id, rec.rootId)).limit(1);
    const used = new Set((await ctx.tx.execute<{ batch: string }>(sql`
      select batch from stock_batches where item_id = ${itemId} and batch like ${`${root.batch.replace(/[\\%_]/g, (c) => `\\${c}`)}-%`} union select batch from stock_balances where item_id = ${itemId} union select to_batch from stock_transfer_lines where item_id = ${itemId} and to_batch is not null`)).rows.map((r) => r.batch.toLowerCase()));
    for (let n = 0; n < 26 * 27; n += 1) {
      const letters = (n < 26 ? '' : String.fromCharCode(64 + Math.floor(n / 26))) + String.fromCharCode(65 + (n % 26));
      const name = `${root.batch}-${letters}`;
      if (!used.has(name.toLowerCase())) return name;
    }
    throw new DomainError(`${root.batch} has too many parts: count it and give it a new number`, 409);
  }

  /**
   * The number each line arrives under, kept on it (owner 2027-01-01, gap 3): a part of a paper pallet that goes to
   * another place gets its own (each label names one pallet); a whole pallet, and every other material, keeps its own
   */
  private async numberParts(ctx: Ctx, t: Transfer) {
    if (!['putaway', 'transfer'].includes(t.purpose)) return;
    for (const l of t.lines) {
      let toBatch: string | null = null;
      if (l.itemType === 'paper' && l.batch && l.storageLocationId !== t.toLocationId) {
        const [bal] = await ctx.tx.select({ q: stockBalances.quantity }).from(stockBalances)
          .where(and(eq(stockBalances.storageLocationId, l.storageLocationId), eq(stockBalances.itemId, l.itemId), eq(stockBalances.batch, l.batch), eq(stockBalances.stockType, l.stockType), eq(stockBalances.specialStock, ''))).limit(1);
        if (roundTo(Number(bal?.q ?? 0) - l.quantity, 3) > 0) toBatch = await this.nextPart(ctx, t.companyId, l.itemId, l.batch);
      }
      if (toBatch !== l.toBatch) await ctx.tx.update(stockTransferLines).set({ toBatch }).where(eq(stockTransferLines.id, l.id));
    }
  }

  /**
   * On its way (owner 2027-01-01; 0373, 0375): the goods left. They are posted into the receiving plant's "In transit",
   * today, where nobody can take them, and stay there until that place has them or what is missing is settled
   */
  async send(ctx: Ctx, id: string, actor?: Principal) {
    const t = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: t.companyId, plantId: t.plantId }, `send ${t.number}`);
    if (t.status !== 'draft') throw new DomainError(`${t.number} is already ${t.status}.`, 409);
    if (t.sentAt) throw new DomainError(`${t.number} is already on its way`, 409);
    if (!['putaway', 'transfer'].includes(t.purpose) || !t.toLocationId) throw new DomainError(`${t.number} has no other place of ours to confirm it`, 422);
    await this.checkAgain(ctx, t);
    await this.numberParts(ctx, t);
    const out = await this.get(ctx, id);
    const transit = await this.org.transitOf(ctx, t.toPlantId ?? t.plantId);
    const posted = await this.ledger.post(ctx, {
      reference: { docId: id }, idempotencyKey: `TRF:${id}:send`, reason: `${t.number}: sent to ${t.toLocation?.name ?? 'the other place'}`,
      lines: out.lines.map((l) => ({ movementType: 'to_transit', itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, uom: l.stockUom, toStorageLocationId: transit.id, ...(l.toBatch ? { toBatch: l.toBatch } : {}), source: { docType: TRF, lineId: l.id } })),
    }, { fromDocument: true });
    await ctx.tx.update(stockTransfers).set({ sentAt: new Date(), sentBy: ctx.userId, transferDate: posted.postingDate, updatedAt: new Date() }).where(eq(stockTransfers.id, id));
    await this.audit.event(ctx, { docType: TRF, docId: id, kind: 'sent', text: `sent to ${t.toLocation?.name ?? 'the other place'}, on its way` });
    return this.get(ctx, id);
  }

  /** What of each line is still in transit, and how much of it is taken now (a line not given: `rest` all of it, else none) */
  private async taken(ctx: Ctx, t: Transfer, given: { lineId: string; quantity: unknown }[] | undefined, rest: boolean, what: string) {
    const units = await unitsOf(ctx);
    return t.lines.map((l) => {
      const g = given?.find((x) => x?.lineId === l.id);
      const quantity = g ? Number(g.quantity) : rest ? l.onWay : 0;
      if (!(Number.isFinite(quantity) && quantity >= 0) || (g && (g.quantity === '' || g.quantity === null))) throw new DomainError(`"${l.itemName}": enter how much ${what} (0 when none)`, 422);
      if (roundTo(quantity - l.onWay, 3) > 0) throw new DomainError(`"${l.itemName}": only ${l.onWay} ${l.stockUom} ${l.onWay === l.quantity ? 'was sent' : 'is still on the way'}`, 422);
      if (quantity > 0) units.assertQuantity(quantity, l.stockUom, `"${l.itemName}"`);
      return { l, quantity };
    });
  }

  /** All of it arrived, was found or is lost: the transfer is posted; nothing arrived and nothing is lost: it is cancelled */
  private async finish(ctx: Ctx, id: string, postedDocId: string) {
    const t = await this.get(ctx, id);
    await ctx.tx.update(stockTransfers).set({ updatedAt: new Date(), ...(t.lines.some((l) => l.receivedQuantity > 0) ? { postedDocId, postedBy: ctx.userId, postedAt: new Date() } : {}) }).where(eq(stockTransfers.id, id));
    if (t.lines.every((l) => l.onWay === 0)) await this.docs.transition(ctx, t.lines.some((l) => l.receivedQuantity > 0 || l.lostQuantity > 0) ? { id, action: 'submit' } : { id, action: 'cancel', reason: 'Nothing arrived: all of it is back' });
    return this.get(ctx, id);
  }

  private assertOnWay(t: Transfer) {
    if (t.status !== 'draft' || !t.sentAt) throw new DomainError(`${t.number} is not on its way${t.status === 'submitted' ? ': it is received already' : ''}`, 409);
  }

  /**
   * The other place confirms what arrived: that much comes out of transit into it, today. What did not arrive stays in
   * transit: it is received later, or the sender settles it. Answers what arrived (the lots that now need a rack)
   */
  async receive(ctx: Ctx, id: string, input: { lines?: { lineId: string; quantity: unknown }[] }, actor?: Principal) {
    const t = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: t.companyId, plantId: t.toPlantId ?? t.plantId }, `receive ${t.number}`);
    this.assertOnWay(t);
    const got = (await this.taken(ctx, t, input.lines, true, 'arrived')).filter((g) => g.quantity > 0);
    if (!got.length) throw new DomainError('Enter what arrived. Nothing at all: the sender settles it (found or lost)', 422);
    const transit = await this.org.transitOf(ctx, t.toPlantId ?? t.plantId);
    const posted = await this.ledger.post(ctx, {
      reference: { docId: id }, reason: `${t.number}: received`,
      lines: got.map(({ l, quantity }) => ({ movementType: 'from_transit', itemId: l.itemId, storageLocationId: transit.id, batch: l.toBatch ?? l.batch, stockType: l.stockType, quantity, uom: l.stockUom, toStorageLocationId: t.toLocationId as string, source: { docType: TRF, lineId: l.id } })),
    }, { fromDocument: true });
    for (const { l, quantity } of got) await ctx.tx.update(stockTransferLines).set({ receivedQuantity: sql`${stockTransferLines.receivedQuantity} + ${String(quantity)}::numeric` }).where(eq(stockTransferLines.id, l.id));
    const short = t.lines.map((l) => ({ l, left: roundTo(l.onWay - (got.find((g) => g.l.id === l.id)?.quantity ?? 0), 3) })).filter((x) => x.left > 0);
    await this.audit.event(ctx, { docType: TRF, docId: id, kind: short.length ? 'short' : 'received', text: `received ${got.map((g) => `${g.l.itemName} ${g.quantity} ${g.l.stockUom}`).join('; ')}${short.length ? `; still on the way: ${short.map((x) => `${x.l.itemName} ${x.left} ${x.l.stockUom}`).join('; ')}` : ''}` });
    const transfer = await this.finish(ctx, id, posted.id);
    return { transfer, materialDocument: posted, arrived: got.map(({ l }) => ({ itemId: l.itemId, storageLocationId: t.toLocationId as string, batch: l.toBatch ?? l.batch })) };
  }

  /**
   * What never arrived, settled by the place that sent it, with why: found (it never left, or came back: into its place
   * again) or lost (written off, by someone who may approve a stock correction). What of a pallet comes back after a
   * part of it arrived has its own number: the pallet's own is at the other place
   */
  async settle(ctx: Ctx, id: string, input: { as: unknown; reason: unknown; lines?: { lineId: string; quantity: unknown }[] }, actor?: Principal) {
    const t = await this.locked(ctx, id);
    if (input.as !== 'found' && input.as !== 'lost') throw new DomainError('Say what happened to it: found or lost', 422);
    const lost = input.as === 'lost';
    const org = { companyId: t.companyId, plantId: t.plantId };
    if (actor) assertCan(actor, POST, org, `settle ${t.number}`);
    if (actor && lost) assertCan(actor, LOSS, org, 'write stock off as lost');
    this.assertOnWay(t);
    const why = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say what happened (at least ${MIN_REASON} characters)`, 422);
    const got = (await this.taken(ctx, t, input.lines, true, lost ? 'is lost' : 'was found')).filter((g) => g.quantity > 0);
    if (!got.length) throw new DomainError('Nothing of it is still on the way', 422);
    const transit = await this.org.transitOf(ctx, t.toPlantId ?? t.plantId);
    const lines = [];
    for (const { l, quantity } of got) {
      const batch = l.toBatch ?? l.batch;
      const base = { itemId: l.itemId, storageLocationId: transit.id, batch, stockType: l.stockType, quantity, uom: l.stockUom, source: { docType: TRF, lineId: l.id } };
      if (lost) { lines.push({ ...base, movementType: 'transit_lost' }); continue; }
      const back = l.toBatch ? l.batch : l.itemType === 'paper' && l.batch && l.receivedQuantity > 0 ? await this.nextPart(ctx, t.companyId, l.itemId, l.batch) : batch;
      lines.push({ ...base, movementType: 'from_transit', toStorageLocationId: l.storageLocationId, toBatch: back });
    }
    // Goods that are not there any more, whoever's job counted on them: its hold is worked out again
    const posted = await this.ledger.post(ctx, { reference: { docId: id }, reason: `${t.number}: ${lost ? 'lost on the way' : 'back where it came from'}: ${why}`, lines }, { fromDocument: true, physicalLoss: true });
    const column = lost ? stockTransferLines.lostQuantity : stockTransferLines.returnedQuantity;
    for (const { l, quantity } of got) await ctx.tx.update(stockTransferLines).set({ [lost ? 'lostQuantity' : 'returnedQuantity']: sql`${column} + ${String(quantity)}::numeric` }).where(eq(stockTransferLines.id, l.id));
    await this.audit.event(ctx, { docType: TRF, docId: id, kind: lost ? 'lost' : 'found', text: `${lost ? 'lost on the way' : 'back where it came from'}: ${got.map((g) => `${g.l.itemName} ${g.quantity} ${g.l.stockUom}`).join('; ')}: ${why}` });
    return this.finish(ctx, id, posted.id);
  }

  /** Checked again when it is posted: a return may hold more of a quarantine lot than when the draft was made, a location switched off */
  private async checkAgain(ctx: Ctx, t: Transfer) {
    await this.check(ctx, { purpose: t.purpose, fromLocationId: t.fromLocationId, toLocationId: t.toLocationId, toSupplierId: t.toSupplierId, vendorStockKind: t.vendorStockKind, plantId: t.plantId, lines: t.lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, uom: l.stockUom })) });
  }

  /** Posted on its date as one material document: out of each lot, into the destination (a scrap: out of stock) */
  async submit(ctx: Ctx, id: string, actor?: Principal) {
    const draft = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: draft.companyId, plantId: draft.plantId }, `submit ${draft.number}`);
    if (draft.status !== 'draft') throw new DomainError(`${draft.number} is already ${draft.status}.`, 409);
    if (draft.sentAt) throw new DomainError(`${draft.number} is on its way: the other place confirms what arrived`, 409);
    if (draft.toPlantId) throw new DomainError(`${draft.toLocation?.name ?? 'The destination'} is at another plant: send it, and that plant confirms what arrived`, 409);
    await this.checkAgain(ctx, draft);
    await this.numberParts(ctx, draft);
    const t = await this.get(ctx, id);
    const why = `${t.number}: ${t.purpose === 'send_to_vendor' ? `sent to ${t.toSupplierName}` : label(t.purpose)}${t.reason ? ` - ${t.reason}` : ''}`;
    const posted = await this.ledger.post(ctx, {
      postingDate: t.transferDate, reference: { docId: id }, idempotencyKey: `TRF:${id}:post`, reason: why,
      lines: t.lines.map((l) => (t.purpose === 'scrap' || t.purpose === 'send_to_vendor'
        ? { movementType: t.purpose === 'scrap' ? 'scrap' : 'to_tool_vendor', itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, uom: l.stockUom, source: { docType: TRF, lineId: l.id } }
        : { movementType: 'transfer', itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, uom: l.stockUom, toStorageLocationId: t.toLocationId as string, toStockType: 'unrestricted', ...(l.toBatch ? { toBatch: l.toBatch } : {}), source: { docType: TRF, lineId: l.id } })),
    }, { ...(actor ? { actor } : {}), fromDocument: true });
    if (t.toSupplierId && t.vendorStockKind) await this.vendorStock.add(ctx, { id, number: t.number }, { supplierId: t.toSupplierId, kind: vendorStockKindOf(t.vendorStockKind) }, t.lines.reduce((sum, l) => sum + l.quantity, 0), why, -posted.movements.reduce((sum, m) => sum + m.value, 0));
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
    // Received at the other plant already: it leaves that plant's stock again, so the right is needed there too
    if (actor && t.status === 'submitted' && t.toPlantId) assertCan(actor, POST, { companyId: t.companyId, plantId: t.toPlantId }, `cancel ${t.number}`);
    if (t.status === 'cancelled') throw new DomainError(`${t.number} is already cancelled.`, 409);
    let reversalDocId: string | null = null;
    // On its way: back where it came from. A part of it arrived already: only what is missing is settled
    if (t.status === 'draft' && t.sentAt && t.lines.some((l) => l.receivedQuantity + l.returnedQuantity + l.lostQuantity > 0)) throw new DomainError(`A part of ${t.number} is received or settled already: receive or settle the rest`, 409);
    if (t.status === 'submitted' && t.toSupplierId) await this.vendorStock.takeBack(ctx, { id, number: t.number }, `${t.number} cancelled: ${why}`);
    // Each of its postings undone, the last first (sent, received, settled); the rights were asked above.
    // What lies at a tooling vendor is taken back by takeBack, and posted with it
    const posted = t.postedDocId || t.sentAt ? (await ctx.tx.execute<{ id: string }>(sql`
      select m.id from material_documents m join documents d on d.id = m.id where m.reference_doc_id = ${id} and d.status <> 'reversed'
        and not exists (select 1 from stock_movements x where x.material_doc_id = m.id and x.movement_type in ('blank_in', 'blank_out')) order by m.moment desc, d.created_at desc`)).rows : [];
    for (const p of posted) reversalDocId = (await this.ledger.reverse(ctx, p.id, `${t.number} cancelled: ${why}`, { fromDocument: true })).id;
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    if (reversalDocId) await ctx.tx.update(stockTransfers).set({ reversalDocId, updatedAt: new Date() }).where(eq(stockTransfers.id, id));
    return this.get(ctx, id);
  }

  /** The list's Delete: a draft only, kept cancelled with its deletion flag */
  async remove(ctx: Ctx, id: string, reason: string | null | undefined, actor?: Principal) {
    const t = await this.locked(ctx, id);
    if (actor) assertCan(actor, POST, { companyId: t.companyId, plantId: t.plantId }, `delete ${t.number}`);
    if (t.status !== 'draft' || t.sentAt) throw new DomainError(`${t.number} is ${t.status === 'draft' ? 'on its way' : t.status}; cancel it instead of deleting.`, 409);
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
    const locs = locIds.length ? await ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, kind: storageLocations.kind, code: storageLocations.code, plantId: storageLocations.plantId, plantName: plants.name }).from(storageLocations).innerJoin(plants, eq(plants.id, storageLocations.plantId)).where(inArray(storageLocations.id, locIds)) : [];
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
    h: typeof stockTransfers.$inferSelect, doc: { label: string; status: string }, loc: (lid: string | null) => { id: string; name: string; kind: string; code: string | null; plantId: string; plantName: string } | null,
    vendor: { id: string; name: string; address: string | null; city: string | null; pincode: string | null; gstin: string | null; phone: string | null } | null,
    lines: { l: typeof stockTransferLines.$inferSelect; itemName: string; itemCode: string | null; itemType: string; stockUom: string; locationName: string }[],
  ) {
    const id = h.id;
    return {
      id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, purpose: h.purpose as TransferPurpose,
      fromLocationId: h.fromLocationId, fromLocation: loc(h.fromLocationId), toLocationId: h.toLocationId, toLocation: loc(h.toLocationId), toPlantId: h.toPlantId,
      toSupplierId: h.toSupplierId, toSupplierName: vendor?.name ?? null, toSupplier: vendor, vendorStockKind: h.vendorStockKind,
      transferDate: h.transferDate, reason: h.reason, sentAt: h.sentAt, sentBy: h.sentBy, postedDocId: h.postedDocId, postedBy: h.postedBy, postedAt: h.postedAt, reversalDocId: h.reversalDocId, deletedAt: h.deletedAt,
      createdBy: h.createdBy, createdAt: h.createdAt, updatedAt: h.updatedAt,
      lines: lines.map(({ l, itemName, itemCode, itemType, stockUom, locationName }) => ({
        id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName, itemCode, itemType, stockUom, storageLocationId: l.storageLocationId, locationName, batch: l.batch, stockType: l.stockType,
        quantity: Number(l.quantity), toBatch: l.toBatch, receivedQuantity: Number(l.receivedQuantity), returnedQuantity: Number(l.returnedQuantity), lostQuantity: Number(l.lostQuantity),
        // Still in transit
        onWay: h.sentAt && doc.status === 'draft' ? roundTo(Number(l.quantity) - Number(l.receivedQuantity) - Number(l.returnedQuantity) - Number(l.lostQuantity), 3) : 0, remarks: l.remarks,
      })),
    };
  }

  /** Its own plant's, and what is sent to a plant of theirs */
  private seen(scope: DataScope) {
    return or(inScope(scope, stockTransfers.companyId, stockTransfers.plantId) ?? sql`true`, inScope(scope, stockTransfers.companyId, stockTransfers.toPlantId) ?? sql`true`);
  }

  private where(query: TransferListQuery, scope: DataScope): SQL | undefined {
    const parts: (SQL | undefined)[] = [this.seen(scope), sql`${stockTransfers.deletedAt} is null`];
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
      .where(and(this.seen(scope), sql`${stockTransfers.deletedAt} is null`)).groupBy(documents.status);
    const byStatus: Record<string, number> = { draft: 0, submitted: 0, cancelled: 0 };
    for (const r of rows) byStatus[r.status] = r.n;
    return { total: rows.reduce((t, r) => t + r.n, 0), byStatus };
  }

  static readonly READ = READ;
  static readonly POST = POST;
}
