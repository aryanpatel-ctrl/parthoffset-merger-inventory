import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { assertCan, Principal } from '../../core/authz/authz';
import { SettingsService } from '../../core/settings/settings.service';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { isManufacturingPlace, LOCATION_KINDS, LocationKind } from '../../core/org/location-kinds';
import { companies, items, materialDocuments, plants, stockBalances, stockBatches, stockMovements, stockPeriodCloses, storageLocations } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { UNITS, unitOf } from '../masters/domain/units';
import { BatchRecord, BatchService } from './batch.service';
import { checkBatchMove, checkDate, isUsableBatch } from './domain/batch-rules';
import { AGE_STARTERS, MOVEMENT_TYPES, MovementType, movementTypeOf, SpecialStock, specialOf, StockType, stockTypeOf, TRANSFERS } from './domain/movement-types';
import { roundTo } from '../../common/numbers';
import { firstDayAfter, openPeriodFrom, postingMoment } from './domain/posting-date';
import { localToday } from '../../common/local-dates';
import { ReservationService, USABLE_KINDS } from './reservation.service';
import { HoldHistoryService } from './hold-history.service';

export const MATDOC = 'MATDOC';
/** Setting: how many months before this one stock may still be posted in (0: this month only) */
export const OPEN_MONTHS_BACK = 'stock.open_months_back';
/** The reason the data move gives the opening stock's material document (src/data-move/steps/stock.ts) */
export const OPENING_REASON = 'Opening stock: the current app\'s stock at the move';

export interface PostingLine {
  movementType: string;
  itemId: string;
  storageLocationId: string;
  batch?: string;
  stockType?: string;
  /** In `uom` (the item's stock unit when none), always positive: the movement type gives the direction */
  quantity: number;
  uom?: string;
  /** Per `uom`: what an in movement that brings its own value is worth (receipt, opening) */
  rate?: number;
  toStorageLocationId?: string;
  toStockType?: string;
  toBatch?: string;
  /** Special stock (domain/movement-types SPECIAL_STOCKS): the lot is kept for its owner (job: a Job Card …); none: free */
  specialStock?: string;
  specialRef?: string;
  /** A transfer into another owner's stock (free paper issued to a Job Card's work in process); none: the same as from */
  toSpecialStock?: string;
  toSpecialRef?: string;
  /** A receipt's or opening stock's batch expiry date (a new batch takes it; a batch that has one must have the same) */
  expiryDate?: string | null;
}

export interface PostingInput {
  lines: PostingLine[];
  postingDate?: string;
  /** The document this posting comes from (GRN, issue slip …): linked in the document flow */
  reference?: { docId: string };
  idempotencyKey?: string;
  reason?: string;
}

interface Lot { storageLocationId: string; itemId: string; batch: string; stockType: StockType; specialStock: SpecialStock; specialRef: string }
interface Leg {
  at: string; itemName: string; lot: Lot; plantId: string; usable: boolean; quantity: number; value: number | null; entryQuantity: number; entryUom: string; movementType: string;
  reversalOf?: string; pairWith?: number; rateForEmptyLot?: number; expiryDate?: string | null;
  /** An in leg's age: a transfer's (worked out at posting), an out leg's reversal (the age it left with); null: its own */
  agedFrom?: Date | null;
}

/** Usable stock: unrestricted, free (no owner's special stock), in a usable kind of location */
const isUsable = (kind: string, lot: { stockType: string; specialStock: string }) => lot.stockType === 'unrestricted' && lot.specialStock === '' && USABLE_KINDS.includes(kind);
const olderOf = (a: Date | null, b: Date | null) => (a && b ? (a <= b ? a : b) : a ?? b);
const kindWords = (kinds: readonly string[]) => kinds.map((k) => LOCATION_KINDS[k as LocationKind]?.toLowerCase() ?? k).join(' or ');
const specialWords = (s: SpecialStock) => (s === 'job' ? 'a Job Card\'s stock' : s === 'order' ? 'an order\'s stock' : s === 'vendor' ? 'stock at a supplier' : 'free stock');
/**
 * Where a movement may post (review M8): work in process, finished goods and a job worker's place take only
 * manufacturing documents' movements (a plain receipt, issue, transfer, count or adjustment never moves a job's or the
 * finished goods' stock); a manufacturing movement posts only in its own places, each side the special stock it is
 */
const placeAllowed = (loc: { name: string; kind: string }, mt: MovementType, at: string, side: 'from' | 'to', special: SpecialStock) => {
  const m = mt.manufacturing;
  if (!m) {
    if (isManufacturingPlace(loc.kind)) {
      throw new DomainError(`${at}: ${loc.name} is a manufacturing place (${LOCATION_KINDS[loc.kind as LocationKind].toLowerCase()}): only manufacturing documents post there, not this ${mt.label.toLowerCase()}`, 422);
    }
    return;
  }
  const kinds = side === 'from' ? m.from : m.to ?? [];
  if (!kinds.includes(loc.kind as LocationKind)) {
    throw new DomainError(`${at}: this ${mt.label.toLowerCase()} ${side === 'to' || mt.direction === 'in' ? 'goes into' : 'comes from'} ${kindWords(kinds)}, not ${loc.name}`, 422);
  }
  const want = side === 'from' ? m.fromSpecial : m.toSpecial;
  if (want !== undefined && special !== want) {
    throw new DomainError(`${at}: this ${mt.label.toLowerCase()} ${side === 'to' || mt.direction === 'in' ? 'makes' : 'takes'} ${specialWords(want)}, not ${specialWords(special)}`, 422);
  }
};
/**
 * The age an in leg keeps: `since`, the age its stock brings; nothing (null) when it goes into its own batch and that
 * batch's first receipt is that age (the stock aging report gives it there by itself); as old as the movement when
 * nothing older is known
 */
const keptAge = (since: Date | null, batchSince: Date | null, sameBatch: boolean, moment: Date): Date | null => {
  if (sameBatch && batchSince && since && batchSince.getTime() === since.getTime()) return null;
  return since ?? moment;
};
const lotKey = (l: Lot) => `${l.storageLocationId}|${l.itemId}|${l.batch}|${l.stockType}|${l.specialStock}|${l.specialRef}`;
/** How a lot reads in a message: its location, batch, stock type and owner */
const lotWords = (name: string, l: Lot) => `${name}${l.batch ? `, batch ${l.batch}` : ''}${l.stockType !== 'unrestricted' ? ` (${l.stockType})` : ''}${l.specialStock ? ` (${l.specialStock} stock)` : ''}`;
const MONEY = 4;
const lotBatch = alias(stockBatches, 'lot_batch');
const lotBatchRoot = alias(stockBatches, 'lot_batch_root');

/**
 * The stock ledger: the only way stock changes. One posting is one material document in one transaction: its lines
 * are checked, the lots they touch are locked (in a fixed order, so two postings never deadlock), no lot may go
 * below zero (for a back-dated posting: at its date and at every later movement), values follow the lot's moving
 * average, and the balances change with the lines. Lines are never edited: a mistake is reversed, at the values it
 * was posted at. Batches: a receipt's expiry date is kept on its batch; stock of an expired batch, or of one a failed
 * retest blocked, is never issued nor moved into usable stock, and it is not usable stock (reservations, free stock).
 */
@Injectable()
export class StockLedgerService {
  constructor(
    private readonly items: ItemsService,
    private readonly docs: DocumentService,
    private readonly reservations: ReservationService,
    private readonly settings: SettingsService,
    private readonly batches: BatchService,
    private readonly holds: HoldHistoryService,
  ) {}

  /**
   * The first day stock may be posted on in a company: its open periods are this month and the `stock.open_months_back`
   * months before it (default 1, SAP's current and previous period)
   */
  async openFrom(ctx: Ctx, companyId: string): Promise<string> {
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    const { value } = await this.settings.get<number>(ctx, OPEN_MONTHS_BACK, { companyId });
    const window = openPeriodFrom(localToday(company.timeZone), value);
    // A closed period stays closed whatever the window allows (SAP: MMPV); the later of the two
    const [closed] = await ctx.tx.select({ through: stockPeriodCloses.closedThrough }).from(stockPeriodCloses).where(eq(stockPeriodCloses.companyId, companyId)).limit(1);
    const afterClose = closed ? firstDayAfter(closed.through) : null;
    return afterClose && afterClose > window ? afterClose : window;
  }

  /**
   * Post a material document. `forMrLineId`: an issue to that MR line, which may also take the line's own reservation
   */
  /**
   * physicalLoss (owner 2026-11-26): stock that is really gone (written off, counted short) leaves whoever holds it; the
   * holds are worked out again from what is left, and a job that held it shows short with its cause
   */
  async post(ctx: Ctx, input: PostingInput, options: { actor?: Principal; fromDocument?: boolean; forMrLineId?: string; forMrLineIds?: string[]; direct?: boolean; physicalLoss?: boolean } = {}) {
    if (input.idempotencyKey) {
      // One posting per key, also when the same request comes twice at once (a double click, a retry): the second waits
      // here for the first and then answers with its document, never a second posting nor a database error
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`stock-post|${ctx.tenantId}|${input.idempotencyKey}`}, 0))`);
      const [done] = await ctx.tx.select({ id: materialDocuments.id }).from(materialDocuments).where(eq(materialDocuments.idempotencyKey, input.idempotencyKey)).limit(1);
      if (done) return this.get(ctx, done.id);
    }
    // A direct posting (POST admin/stock/postings; SAP: MIGO without a reference) belongs to no document: it can't claim one
    if (options.direct && input.reference) throw new DomainError('A direct stock posting is not linked to a document: post it from that document instead', 422);
    if (!Array.isArray(input.lines) || input.lines.length === 0) throw new DomainError('A stock posting needs at least one line', 422);
    if (input.lines.length > 500) throw new DomainError('A stock posting has at most 500 lines', 422);

    const legs: Leg[] = [];
    let companyId: string | null = null;
    const plantsUsed = new Set<string>();
    for (const [i, line] of input.lines.entries()) {
      const at = `Line ${i + 1}`;
      const mt = movementTypeOf(line.movementType);
      if (mt.fromDocument && !options.fromDocument) throw new DomainError(`${at}: ${/^[aeiou]/i.test(mt.label) ? 'an' : 'a'} ${mt.label.toLowerCase()} is posted from its document, not directly`, 422);
      if (!(typeof line.quantity === 'number' && Number.isFinite(line.quantity) && line.quantity > 0)) throw new DomainError(`${at}: the quantity must be more than 0`, 422);
      const item = await this.items.get(ctx, line.itemId);
      if (mt.direction === 'in' && mt.needsRate && item.status !== 1) throw new DomainError(`${at}: ${item.name} is inactive and can't be received`, 422);
      const uom = unitOf(line.uom || item.stockUom);
      const decimals = UNITS[item.stockUom].decimals;
      const qty = roundTo(await this.items.toStockUnits(ctx, item.id, line.quantity, uom), decimals);
      if (qty <= 0) throw new DomainError(`${at}: ${line.quantity} ${uom} is less than one ${item.stockUom}`, 422);
      const from = await this.location(ctx, line.storageLocationId, at);
      companyId = companyId ?? from.companyId;
      if (from.companyId !== companyId) throw new DomainError(`${at}: one material document is for one company`, 422);
      const lot: Lot = { storageLocationId: from.id, itemId: item.id, batch: (line.batch || '').trim(), stockType: stockTypeOf(line.stockType), ...specialOf(line.specialStock, line.specialRef) };
      placeAllowed(from, mt, at, 'from', lot.specialStock);
      // Stock in quality inspection or blocked is never given out to be used, by anyone (SAP: 261 only from unrestricted
      // stock; quality stock leaves by its usage decision)
      if (mt.issues && lot.stockType !== 'unrestricted') throw new DomainError(`${at}: ${item.name} ${lot.stockType === 'quality' ? 'is in quality inspection: it is issued once its QC accepts it' : 'is blocked stock: it is never issued'}`, 422);
      // Stock in quality inspection or blocked leaves only through its own document (the GRN's QC, a purchase return, a
      // release from quarantine, a scrap transfer), never by a posting of no document. Putting stock into blocked stock is
      // a restriction and may be posted directly (SAP: 344)
      if (!options.fromDocument && mt.direction !== 'in' && lot.stockType !== 'unrestricted') {
        throw new DomainError(`${at}: ${item.name} is ${lot.stockType === 'quality' ? 'in quality inspection' : 'blocked stock'}: it leaves only through its own document (the GRN's QC, a purchase return, a release from quarantine or a scrap transfer), not a direct posting`, 422);
      }
      const expiryDate = line.expiryDate ? checkDate(line.expiryDate, `${at}: the expiry date`) : null;
      if (expiryDate && !(mt.direction === 'in' && mt.needsRate)) throw new DomainError(`${at}: an expiry date comes with a receipt or opening stock`, 422);
      if (expiryDate && !lot.batch) throw new DomainError(`${at}: an expiry date belongs to a batch: give the batch`, 422);
      plantsUsed.add(from.plantId);
      if (options.actor) assertCan(options.actor, 'stock_post', { companyId: from.companyId, plantId: from.plantId }, 'post stock');
      const rate = line.rate === undefined || line.rate === null ? undefined : Number(line.rate);
      if (rate !== undefined && !(Number.isFinite(rate) && rate >= 0)) throw new DomainError(`${at}: the rate must be 0 or more`, 422);
      const base = { at, itemName: item.name, entryQuantity: line.quantity, entryUom: uom, movementType: line.movementType };

      if (mt.direction === 'in') {
        if (mt.needsRate && rate === undefined) throw new DomainError(`${at}: a ${mt.label.toLowerCase()} needs its rate`, 422);
        legs.push({ ...base, lot, plantId: from.plantId, usable: isUsable(from.kind, lot), quantity: qty, value: mt.needsRate ? roundTo(line.quantity * (rate as number), MONEY) : null, rateForEmptyLot: rate === undefined ? undefined : (rate * line.quantity) / qty, expiryDate });
      } else if (mt.direction === 'out') {
        legs.push({ ...base, lot, plantId: from.plantId, usable: isUsable(from.kind, lot), quantity: -qty, value: null, entryQuantity: -line.quantity });
      } else {
        const to = line.toStorageLocationId ? await this.location(ctx, line.toStorageLocationId, at) : from;
        if (to.companyId !== companyId) throw new DomainError(`${at}: stock moves between companies by a sale and a purchase, not a transfer`, 422);
        const target: Lot = {
          storageLocationId: to.id, itemId: item.id, batch: line.toBatch === undefined ? lot.batch : line.toBatch.trim(), stockType: stockTypeOf(line.toStockType ?? lot.stockType),
          ...(line.toSpecialStock === undefined ? { specialStock: lot.specialStock, specialRef: lot.specialRef } : specialOf(line.toSpecialStock, line.toSpecialRef)),
        };
        if (lotKey(target) === lotKey(lot)) throw new DomainError(`${at}: a transfer needs another storage location, stock type, batch or owner`, 422);
        placeAllowed(to, mt, at, 'to', target.specialStock);
        if (options.actor) assertCan(options.actor, 'stock_post', { companyId: to.companyId, plantId: to.plantId }, 'post stock');
        plantsUsed.add(to.plantId);
        legs.push({ ...base, lot, plantId: from.plantId, usable: isUsable(from.kind, lot), quantity: -qty, value: null, entryQuantity: -line.quantity });
        legs.push({ ...base, lot: target, plantId: to.plantId, usable: isUsable(to.kind, target), quantity: qty, value: null, pairWith: legs.length - 1 });
      }
    }

    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId as string));
    const { postingDate, moment } = postingMoment(input.postingDate, company.timeZone, new Date(), await this.openFrom(ctx, companyId as string));
    const localDay = localToday(company.timeZone);
    const doc = await this.write(ctx, {
      legs, companyId: companyId as string, plantId: plantsUsed.size === 1 ? [...plantsUsed][0] : null, postingDate, moment, today: postingDate === localDay, localDay, checkBatches: true, input, forMrLineId: options.forMrLineId, forMrLineIds: options.forMrLineIds,
      physicalLoss: options.physicalLoss,
    });
    const moved = { itemIds: [...new Set(legs.map((l) => l.lot.itemId))], locationIds: [...new Set(legs.map((l) => l.lot.storageLocationId))], plantIds: [...plantsUsed] };
    for (const h of this.postedHandlers) await h(ctx, moved);
    return doc;
  }

  private readonly postedHandlers: ((ctx: Ctx, moved: { itemIds: string[]; locationIds: string[]; plantIds: string[] }) => Promise<void>)[] = [];

  /** After every posting, in its transaction: what it moved (the floor top-up checks the floor) */
  onPosted(handler: (ctx: Ctx, moved: { itemIds: string[]; locationIds: string[]; plantIds: string[] }) => Promise<void>): void {
    this.postedHandlers.push(handler);
  }

  /**
   * Reverse a material document: the same lines with the opposite sign, dated today. What comes back in returns at the
   * value it left with; what goes out leaves at its lot's moving average (like any outflow), and a reversed transfer
   * moves back exactly the value that leaves the other lot. Refused when the stock it brought in has since been used
   * (a lot would go below zero).
   */
  async reverse(ctx: Ctx, materialDocId: string, reason: string, options: { actor?: Principal; forMrLineId?: string; forMrLineIds?: string[]; fromDocument?: boolean; receiptReversal?: boolean } = {}) {
    if (!reason?.trim()) throw new DomainError('A reason is required to reverse a stock posting', 422);
    const doc = await this.get(ctx, materialDocId);
    // A manufacturing document's posting is undone only by that document (review M8), never directly
    const made = doc.movements.find((m) => MOVEMENT_TYPES[m.movementType]?.manufacturing);
    if (made && !options.fromDocument) throw new DomainError(`This posting is ${/^[aeiou]/i.test(MOVEMENT_TYPES[made.movementType].label) ? 'an' : 'a'} ${MOVEMENT_TYPES[made.movementType].label.toLowerCase()}: it is undone by its own document`, 422);
    if (doc.reversalOf) throw new DomainError(`${doc.number} is itself a reversal: post the movement again instead`, 422);
    if (doc.status === 'reversed') throw new DomainError(`${doc.number} is already reversed`, 409);
    // A document's posting (a GRN's receipt or QC, an issue slip, a transfer, an adjustment, a return) is undone only by
    // that document, which changes with it (SAP: a receipt is cancelled against its PO, 102 / 122, and the PO history
    // follows). Undone directly, the stock would move while the document still says it holds
    if (doc.referenceDocId && !options.fromDocument) {
      const owner = await this.docs.get(ctx, doc.referenceDocId).catch(() => null);
      throw new DomainError(`${doc.number} is the posting of ${owner?.label ?? 'a document'}: undo it there (cancel it, or its return), so the document changes with the stock`, 409);
    }
    // The data move (src/data-move): a posting the current app made is kept without lines (its stock is in the opening
    // stock), and the opening stock itself is the whole stock at go-live; reversing either would put back nothing, or
    // everything. Refused, so a document moved from the current app is corrected with a new posting instead
    if (!doc.movements.length) throw new DomainError(`${doc.number} has no stock lines to reverse (a posting made in the current app before the move: its stock is in the opening stock). Post the correction instead (a transfer, a return or a stock adjustment)`, 409);
    if (doc.reason?.startsWith(OPENING_REASON)) throw new DomainError(`${doc.number} is the opening stock of the move: it is never reversed. Correct a lot with a stock adjustment`, 409);
    const kinds = new Map((await ctx.tx.select({ id: storageLocations.id, kind: storageLocations.kind }).from(storageLocations)).map((l) => [l.id, l.kind]));
    const legOf = (m: (typeof doc.movements)[number]): Leg => {
      if (options.actor) assertCan(options.actor, 'stock_post', { companyId: doc.companyId, plantId: m.plantId }, 'post stock');
      return {
        at: `Line ${m.lineNo}`, itemName: '',
        lot: { storageLocationId: m.storageLocationId, itemId: m.itemId, batch: m.batch, stockType: m.stockType as StockType, specialStock: m.specialStock as SpecialStock, specialRef: m.specialRef },
        plantId: m.plantId, usable: isUsable(kinds.get(m.storageLocationId) as string, { stockType: m.stockType, specialStock: m.specialStock }), quantity: -m.quantity, value: -m.value, entryQuantity: -m.entryQuantity, entryUom: m.entryUom, movementType: m.movementType, reversalOf: m.id,
      };
    };
    const legs: Leg[] = [];
    // A quantity-only count went last on its lot (after the goods came in): it is taken back first, so the goods leave
    // at the value they came with
    const quantityOnly = (m: (typeof doc.movements)[number]) => MOVEMENT_TYPES[m.movementType]?.quantityOnly === true;
    for (const m of doc.movements.filter(quantityOnly)) legs.push(legOf(m));
    for (let i = 0; i < doc.movements.length; i += 1) {
      const m = doc.movements[i];
      if (quantityOnly(m)) continue;
      const next = doc.movements[i + 1];
      if (TRANSFERS.includes(m.movementType) && m.quantity < 0 && next?.movementType === m.movementType && next.quantity > 0 && next.lineNo === m.lineNo + 1) {
        // A transfer reversed: out of where it went first, then back in with exactly that value and the age it left with
        legs.push(legOf(next));
        legs.push({ ...legOf(m), value: null, pairWith: legs.length - 1, agedFrom: next.agedFrom });
        i += 1;
      } else {
        legs.push(legOf(m));
      }
    }
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, doc.companyId));
    const { postingDate, moment } = postingMoment(undefined, company.timeZone);
    // A reversal puts the stock back where it was: the batch rules of a new movement are not asked again
    const reversal = await this.write(ctx, {
      legs, companyId: doc.companyId, plantId: doc.plantId, postingDate, moment, today: true, localDay: postingDate, checkBatches: false, input: { lines: [], reason, reference: { docId: doc.id } }, reversalOf: doc.id,
      // A return from the floor reversed goes back to its MR line: it may take that line's own reservation (as its issue did)
      forMrLineId: options.forMrLineId, forMrLineIds: options.forMrLineIds, receiptReversal: options.receiptReversal,
    });
    await this.docs.transition(ctx, { id: doc.id, action: 'reverse', reason });
    return reversal;
  }

  /**
   * The holds of the items whose usable stock this posting moves (by its places and stock types: before its batches are
   * looked at), before it moves (the hold history, owner 2026-11-17):
   * the posting's document is the cause, unless the event that posts it said its own (a GRN's receipt, a job's issue). A
   * wrong receipt reversed says what it took from the jobs that held it
   */
  private async touchHolds(ctx: Ctx, w: { legs: Leg[]; input: PostingInput; receiptReversal?: boolean }) {
    const pairs = [...new Map(w.legs.filter((l) => l.usable).map((l) => [`${l.lot.itemId}|${l.plantId}`, { itemId: l.lot.itemId, plantId: l.plantId }])).values()];
    if (!pairs.length) return;
    const ref = w.input.reference ? await this.docs.get(ctx, w.input.reference.docId).catch(() => null) : null;
    const by = ref ? { id: ref.id, label: ref.label } : null;
    await this.holds.touch(ctx, pairs, w.receiptReversal
      ? { kind: 'lost', act: `Reversed ${by?.label ?? 'a receipt'} (a wrong receipt)`, what: `${by?.label ?? 'a receipt'} was reversed (a wrong receipt)`, by }
      : { kind: 'stock', act: by ? `Posted ${by.label}` : 'Posted a stock movement', by });
  }

  private async location(ctx: Ctx, id: string, at: string) {
    const [loc] = await ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, kind: storageLocations.kind, status: storageLocations.status, plantId: plants.id, companyId: plants.companyId })
      .from(storageLocations).innerJoin(plants, eq(plants.id, storageLocations.plantId)).where(eq(storageLocations.id, id)).limit(1);
    if (!loc) throw new DomainError(`${at}: storage location not found`, 404);
    if (loc.status !== 1) throw new DomainError(`${at}: storage location ${loc.name} is not active`, 422);
    return loc;
  }

  /**
   * The batches of the legs (a receipt's expiry date kept, a new batch made from a known one following it), their rules
   * for a new posting (`checkBatches`: the movement on its posting date), and what is usable stock today (not of an
   * expired or blocked batch)
   */
  private async applyBatches(ctx: Ctx, w: { legs: Leg[]; companyId: string; postingDate: string; localDay: string; checkBatches: boolean }) {
    const records = await this.batches.forPosting(ctx, w.companyId, w.legs.map((leg) => ({
      at: leg.at, itemId: leg.lot.itemId, itemName: leg.itemName, batch: leg.lot.batch, expiryDate: leg.expiryDate ?? null,
      fromBatch: leg.pairWith !== undefined ? w.legs[leg.pairWith].lot.batch : undefined,
    })));
    const recordOf = (lot: Lot): BatchRecord | null => (lot.batch ? records.get(`${lot.itemId}|${lot.batch}`) ?? null : null);
    if (w.checkBatches) {
      w.legs.forEach((leg, i) => {
        if (leg.quantity >= 0) return;
        const pair = w.legs.find((l) => l.pairWith === i);
        const from = recordOf(leg.lot);
        const into = pair ? recordOf(pair.lot) : null;
        checkBatchMove({
          at: leg.at, movementType: leg.movementType, itemName: leg.itemName, from: from?.state ?? null,
          into: pair ? { usable: pair.usable, state: into?.state ?? null, batchChange: pair.lot.batch !== leg.lot.batch, sameRoot: !!from && !!into && from.rootId === into.rootId } : undefined,
        }, w.postingDate);
      });
    }
    for (const leg of w.legs) leg.usable = leg.usable && isUsableBatch(recordOf(leg.lot)?.state ?? null, w.localDay);
    return recordOf;
  }

  /** Lock the lots (fixed order), check and value every leg, then write the document, its lines and the balances */
  private async write(ctx: Ctx, w: { legs: Leg[]; companyId: string; plantId: string | null; postingDate: string; moment: Date; today: boolean; localDay: string; checkBatches: boolean; input: PostingInput; reversalOf?: string; forMrLineId?: string; forMrLineIds?: string[]; receiptReversal?: boolean; physicalLoss?: boolean }) {
    // The hold locks before the batches' (a retest takes them in that order too: owner 2026-11-17, hold history)
    await this.touchHolds(ctx, w);
    const recordOf = await this.applyBatches(ctx, w);
    const lots = new Map(w.legs.map((l) => [lotKey(l.lot), l]));
    const balance = new Map<string, { quantity: number; value: number }>();
    for (const key of [...lots.keys()].sort()) {
      const { lot, plantId } = lots.get(key) as Leg;
      await ctx.tx.execute(sql`
        insert into stock_balances (tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref, plant_id, company_id)
        values (${ctx.tenantId}, ${lot.storageLocationId}, ${lot.itemId}, ${lot.batch}, ${lot.stockType}, ${lot.specialStock}, ${lot.specialRef}, ${plantId}, ${w.companyId})
        on conflict do nothing`);
      const res = await ctx.tx.execute<{ quantity: string; value: string }>(sql`
        select quantity, value from stock_balances
        where storage_location_id = ${lot.storageLocationId} and item_id = ${lot.itemId} and batch = ${lot.batch} and stock_type = ${lot.stockType}
          and special_stock = ${lot.specialStock} and special_ref = ${lot.specialRef}
        for update`);
      balance.set(key, { quantity: Number(res.rows[0].quantity), value: Number(res.rows[0].value) });
    }
    // A posting dated today is placed when it holds its lots, not when it was asked for: one that waited behind
    // another comes after it in the ledger (else it would look back-dated against the one that went first)
    if (w.today) w.moment = new Date();
    await this.ageMoves(ctx, w.companyId, w.legs, w.moment);

    const pending = new Map<string, number>();
    for (const leg of w.legs) {
      const key = lotKey(leg.lot);
      const now = balance.get(key) as { quantity: number; value: number };
      // A quantity-only movement (a count at receipt) and its reversal never move value: the lot's value is spread over
      // its new quantity; it may not take a lot's last stock (the value would stay with nothing)
      const quantityOnly = MOVEMENT_TYPES[leg.movementType]?.quantityOnly === true;
      if (quantityOnly && roundTo(now.quantity + leg.quantity, 3) <= 0) {
        throw new DomainError(`${leg.at}: a count can't take the last stock of ${leg.itemName || 'the item'} in this lot (its value would stay with nothing): check the count`, 409);
      }
      if (leg.quantity < 0) {
        await this.assertEnough(ctx, leg, w.moment, pending.get(key) ?? 0);
        // Out at the lot's moving average, a reversal too (the lot may be worth another rate than when the reversed
        // line was posted, e.g. after a later receipt averaged in); the last of a lot takes all its value (no residue)
        leg.value = quantityOnly ? 0 : roundTo(now.quantity + leg.quantity, 3) === 0 ? -now.value : roundTo((now.value / now.quantity) * leg.quantity, MONEY);
      } else if (quantityOnly) {
        leg.value = 0;
      } else if (leg.value === null) {
        if (leg.pairWith !== undefined) leg.value = -(w.legs[leg.pairWith].value as number);
        else if (now.quantity > 0) leg.value = roundTo((now.value / now.quantity) * leg.quantity, MONEY);
        else if (leg.rateForEmptyLot !== undefined) leg.value = roundTo(leg.rateForEmptyLot * leg.quantity, MONEY);
        else throw new DomainError('Give a rate: this lot has no stock to take its value from', 422);
      }
      now.quantity = roundTo(now.quantity + leg.quantity, 3);
      now.value = now.quantity === 0 ? 0 : roundTo(now.value + (leg.value as number), MONEY);
      pending.set(key, (pending.get(key) ?? 0) + leg.quantity);
    }

    // After the lots have enough: usable stock leaving a plant may take only free stock (plus the MR line's own reservation, for an issue to it)
    const usableOut = new Map<string, { itemId: string; plantId: string; quantity: number }>();
    for (const leg of w.legs.filter((l) => l.usable)) {
      const k = `${leg.lot.itemId}|${leg.plantId}`;
      const e = usableOut.get(k) ?? { itemId: leg.lot.itemId, plantId: leg.plantId, quantity: 0 };
      e.quantity -= leg.quantity;
      usableOut.set(k, e);
    }
    for (const e of [...usableOut.values()].filter((x) => !w.physicalLoss && roundTo(x.quantity, 3) > 0).sort((a, b) => `${a.itemId}${a.plantId}`.localeCompare(`${b.itemId}${b.plantId}`))) {
      const [item] = await ctx.tx.select({ name: items.name, uom: items.stockUom }).from(items).where(eq(items.id, e.itemId));
      await this.reservations.assertOutflow(ctx, { ...e, forMrLineId: w.forMrLineId, forMrLineIds: w.forMrLineIds, receiptReversal: w.receiptReversal, itemName: item.name, uom: item.uom });
    }

    const id = randomUUID();
    const registered = await this.docs.register(ctx, { id, docType: MATDOC, companyId: w.companyId, plantId: w.plantId, at: w.moment, from: w.input.reference ? { id: w.input.reference.docId, relation: w.reversalOf ? 'reversed_by' : 'posted_as' } : undefined });
    await ctx.tx.insert(materialDocuments).values({
      id, tenantId: ctx.tenantId, companyId: w.companyId, postingDate: w.postingDate, moment: w.moment, referenceDocId: w.input.reference?.docId ?? null,
      idempotencyKey: w.input.idempotencyKey ?? null, reversalOf: w.reversalOf ?? null, reason: w.input.reason?.trim() || null, userId: ctx.userId,
    });
    await ctx.tx.insert(stockMovements).values(w.legs.map((leg, i) => ({
      tenantId: ctx.tenantId, materialDocId: id, lineNo: i + 1, movementType: leg.movementType, itemId: leg.lot.itemId, storageLocationId: leg.lot.storageLocationId,
      plantId: leg.plantId, companyId: w.companyId, batch: leg.lot.batch, stockType: leg.lot.stockType, specialStock: leg.lot.specialStock, specialRef: leg.lot.specialRef,
      quantity: String(leg.quantity), value: String(leg.value),
      entryQuantity: String(leg.entryQuantity), entryUom: leg.entryUom, moment: w.moment, reversalOf: leg.reversalOf ?? null, expiryDate: recordOf(leg.lot)?.state.expiryDate ?? null,
      agedFrom: leg.agedFrom ?? null,
    })));
    for (const [key, b] of balance) {
      const { lot } = lots.get(key) as Leg;
      await ctx.tx.update(stockBalances).set({ quantity: String(b.quantity), value: String(b.value), updatedAt: new Date() }).where(and(
        eq(stockBalances.storageLocationId, lot.storageLocationId), eq(stockBalances.itemId, lot.itemId), eq(stockBalances.batch, lot.batch), eq(stockBalances.stockType, lot.stockType),
        eq(stockBalances.specialStock, lot.specialStock), eq(stockBalances.specialRef, lot.specialRef),
      ));
    }
    return { ...(await this.get(ctx, id)), number: registered.label };
  }

  /**
   * The age stock brings into a lot, kept on its in leg (aged_from), as the stock aging report works ages out:
   *  - a transfer's in leg: the age its stock had where it left, at the posting's moment and after this posting's
   *    earlier lines there (owner decisions 2026-10-30 and 2026-10-31): out of a lot without a batch, that lot's age;
   *    out of a batch, the batch's (its lot's age: the older of the batch's first receipt and the lot's oldest stock),
   *    into another batch or into no batch too. Into the same batch, nothing is kept when the batch's first receipt
   *    gives the stock that age where it goes (the report's rule)
   *  - an out leg reversed (an issue, scrap, a count difference …; owner decision 2026-10-31): the stock comes back
   *    with the age it left with, the lot's age just before that movement (nothing kept when the batch's first receipt
   *    gives it). A reversed transfer's in leg already has it (the age it left with)
   */
  private async ageMoves(ctx: Ctx, companyId: string, legs: Leg[], moment: Date) {
    for (const leg of legs) {
      if (leg.agedFrom !== undefined || leg.quantity <= 0) continue;
      if (leg.pairWith !== undefined) {
        const from = legs[leg.pairWith];
        const age = await this.lotAge(ctx, companyId, from.lot, { at: moment });
        let since = age.lot;
        let balance = age.balance;
        // This posting's lines before the move, on the same lot (not in the ledger yet)
        for (const earlier of legs.slice(0, leg.pairWith).filter((l) => lotKey(l.lot) === lotKey(from.lot))) {
          balance = roundTo(balance + earlier.quantity, 3);
          const own = earlier.agedFrom ?? moment;
          if (earlier.quantity > 0) since = since && since < own ? since : own;
          if (balance <= 0) since = null;
        }
        leg.agedFrom = keptAge(olderOf(age.batch, since), age.batch, !!from.lot.batch && leg.lot.batch === from.lot.batch, moment);
      } else if (leg.reversalOf) {
        const age = await this.lotAge(ctx, companyId, leg.lot, { before: leg.reversalOf });
        leg.agedFrom = keptAge(olderOf(age.batch, age.lot), age.batch, !!leg.lot.batch, moment);
      }
    }
  }

  /**
   * A lot's age at a point of the ledger (`at` a moment, or just `before` one of its movements), as the stock aging
   * report shows it as on then: `lot` its oldest stock since it was last empty (each movement's own age: its
   * aged_from, else its moment; stock that came in and was reversed by then not counted, a receipt as a transfer, owner
   * decision 2026-10-31), `batch` its batch's first receipt (a receipt or opening stock not reversed by then; a batch
   * made from another follows that one; none without a batch), `balance` its stock then
   */
  private async lotAge(ctx: Ctx, companyId: string, lot: Lot, point: { at: Date } | { before: string }) {
    const upTo = (alias: string) => {
      const a = sql.raw(alias);
      return 'at' in point
        ? sql`${a}.moment <= ${point.at}`
        : sql`(${a}.moment, ${a}.created_at, ${a}.material_doc_id, ${a}.line_no) < (select x.moment, x.created_at, x.material_doc_id, x.line_no from stock_movements x where x.id = ${point.before})`;
    };
    const res = await ctx.tx.execute<{ lot_since: Date | string | null; batch_since: Date | string | null; balance: string | null }>(sql`
      with mv as (
        select coalesce(m.aged_from, m.moment) as since, m.quantity,
               (m.quantity > 0 and exists (select 1 from stock_movements r where r.reversal_of = m.id and ${upTo('r')})) as reversed,
               sum(m.quantity) over w as bal, row_number() over w as rn
        from stock_movements m
        where m.storage_location_id = ${lot.storageLocationId} and m.item_id = ${lot.itemId} and m.batch = ${lot.batch} and m.stock_type = ${lot.stockType}
          and m.special_stock = ${lot.specialStock} and m.special_ref = ${lot.specialRef} and ${upTo('m')}
        window w as (order by m.moment, m.created_at, m.material_doc_id, m.line_no)
      ),
      emptied as (select coalesce(max(rn) filter (where bal <= 0), 0) as rn from mv),
      root as (select coalesce(lb.parent_id, lb.id) as id from stock_batches lb where lb.company_id = ${companyId} and lb.item_id = ${lot.itemId} and lb.batch = ${lot.batch})
      select (select min(since) from mv, emptied where mv.quantity > 0 and not mv.reversed and mv.rn > emptied.rn) as lot_since,
             (select bal from mv order by rn desc limit 1) as balance,
             (select min(rm.moment) from stock_movements rm
                left join stock_batches rb on rb.company_id = rm.company_id and rb.item_id = rm.item_id and rb.batch = rm.batch
               where ${lot.batch} <> '' and rm.company_id = ${companyId} and rm.item_id = ${lot.itemId}
                 and (case when exists (select 1 from root) then coalesce(rb.parent_id, rb.id) = (select id from root) else rm.batch = ${lot.batch} end)
                 and rm.movement_type in ${AGE_STARTERS} and rm.reversal_of is null and ${upTo('rm')}
                 and not exists (select 1 from stock_movements rr where rr.reversal_of = rm.id and ${upTo('rr')})) as batch_since`);
    const row = res.rows[0];
    const at = (v: Date | string | null) => (v ? new Date(v) : null);
    return { lot: at(row.lot_since), batch: at(row.batch_since), balance: Number(row.balance ?? 0) };
  }

  /**
   * Is there enough in the lot for this out leg, at its moment and at every later movement of the lot? (`pending`:
   * what this same posting already moved in the lot, at the same moment)
   */
  private async assertEnough(ctx: Ctx, leg: Leg, moment: Date, pending: number) {
    const { lot } = leg;
    const res = await ctx.tx.execute<{ at_moment: string; min_later: string | null }>(sql`
      select coalesce(sum(quantity) filter (where moment <= ${moment}), 0) as at_moment,
             min(running) filter (where moment > ${moment}) as min_later
      from (
        select moment, quantity, sum(quantity) over (order by moment, created_at, material_doc_id, line_no) as running
        from stock_movements
        where storage_location_id = ${lot.storageLocationId} and item_id = ${lot.itemId} and batch = ${lot.batch} and stock_type = ${lot.stockType}
          and special_stock = ${lot.specialStock} and special_ref = ${lot.specialRef}
      ) ledger`);
    const atMoment = Number(res.rows[0].at_moment) + pending;
    const minLater = res.rows[0].min_later === null ? null : Number(res.rows[0].min_later) + pending;
    if (roundTo(atMoment + leg.quantity, 3) < 0 || (minLater !== null && roundTo(minLater + leg.quantity, 3) < 0)) {
      const [item] = await ctx.tx.select({ name: items.name, uom: items.stockUom }).from(items).where(eq(items.id, lot.itemId));
      const [loc] = await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, lot.storageLocationId));
      const where = lotWords(loc.name, lot);
      if (roundTo(atMoment + leg.quantity, 3) < 0) {
        throw new DomainError(`Not enough stock of ${item.name} in ${where}: ${Math.max(0, roundTo(atMoment, 3))} ${item.uom} there, ${-leg.quantity} needed`, 409);
      }
      throw new DomainError(`Not enough stock of ${item.name} in ${where} for this date: later movements already used it (posting it would leave the stock below zero on a later date)`, 409);
    }
  }

  async get(ctx: Ctx, materialDocId: string) {
    const [head] = await ctx.tx.select().from(materialDocuments).where(eq(materialDocuments.id, materialDocId)).limit(1);
    if (!head) throw new DomainError('Material document not found', 404);
    const doc = await this.docs.get(ctx, materialDocId);
    const lines = await ctx.tx.select().from(stockMovements).where(eq(stockMovements.materialDocId, materialDocId)).orderBy(asc(stockMovements.lineNo));
    return {
      id: head.id, number: doc.label, status: doc.status, companyId: head.companyId, plantId: doc.plantId, postingDate: head.postingDate, reason: head.reason,
      reversalOf: head.reversalOf, referenceDocId: head.referenceDocId,
      movements: lines.map((m) => ({
        id: m.id, lineNo: m.lineNo, movementType: m.movementType, itemId: m.itemId, storageLocationId: m.storageLocationId, plantId: m.plantId,
        batch: m.batch, stockType: m.stockType, specialStock: m.specialStock, specialRef: m.specialRef, quantity: Number(m.quantity), value: Number(m.value), entryQuantity: Number(m.entryQuantity), entryUom: m.entryUom,
        expiryDate: m.expiryDate, agedFrom: m.agedFrom,
      })),
    };
  }

  /**
   * What is in stock: per lot, with item and location, its value and rate, its batch's expiry date and status and
   * whether it is expired today (filtered to what the caller may see)
   */
  async balances(ctx: Ctx, filter: { itemId?: string; itemIds?: string[]; plantId?: string; storageLocationId?: string; stockType?: string; freeOnly?: boolean; scopes?: 'all' | { companyIds: string[]; plantIds: string[] } } = {}) {
    const scope = filter.scopes && filter.scopes !== 'all' ? filter.scopes : null;
    if (scope && !scope.companyIds.length && !scope.plantIds.length) return [];
    if (filter.itemIds && !filter.itemIds.length) return [];
    const rows = await ctx.tx.select({
      itemId: stockBalances.itemId, itemCode: items.code, itemName: items.name, uom: items.stockUom, storageLocationId: stockBalances.storageLocationId,
      location: storageLocations.name, plantId: stockBalances.plantId, companyId: stockBalances.companyId, batch: stockBalances.batch, stockType: stockBalances.stockType,
      specialStock: stockBalances.specialStock, specialRef: stockBalances.specialRef, quantity: stockBalances.quantity, value: stockBalances.value, expiryDate: lotBatchRoot.expiryDate, batchStatus: lotBatchRoot.status,
      expired: sql<boolean>`coalesce(${lotBatchRoot.expiryDate} < (now() at time zone ${companies.timeZone})::date, false)`,
    }).from(stockBalances)
      .innerJoin(items, eq(items.id, stockBalances.itemId))
      .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .innerJoin(companies, eq(companies.id, stockBalances.companyId))
      .leftJoin(lotBatch, and(eq(lotBatch.companyId, stockBalances.companyId), eq(lotBatch.itemId, stockBalances.itemId), eq(lotBatch.batch, stockBalances.batch)))
      .leftJoin(lotBatchRoot, eq(lotBatchRoot.id, sql`coalesce(${lotBatch.parentId}, ${lotBatch.id})`))
      .where(and(
        sql`${stockBalances.quantity} > 0`,
        filter.itemId ? eq(stockBalances.itemId, filter.itemId) : undefined,
        filter.itemIds ? inArray(stockBalances.itemId, filter.itemIds) : undefined,
        filter.plantId ? eq(stockBalances.plantId, filter.plantId) : undefined,
        filter.storageLocationId ? eq(stockBalances.storageLocationId, filter.storageLocationId) : undefined,
        filter.stockType ? eq(stockBalances.stockType, stockTypeOf(filter.stockType)) : undefined,
        filter.freeOnly ? eq(stockBalances.specialStock, '') : undefined,
        scope ? sql`(${scope.companyIds.length ? sql`${stockBalances.companyId} in ${scope.companyIds}` : sql`false`} or ${scope.plantIds.length ? sql`${stockBalances.plantId} in ${scope.plantIds}` : sql`false`})` : undefined,
      ))
      .orderBy(asc(items.name), asc(storageLocations.name), asc(stockBalances.batch), asc(stockBalances.specialStock), asc(stockBalances.specialRef));
    return rows.map((r) => {
      const quantity = Number(r.quantity);
      const value = Number(r.value);
      return { ...r, quantity, value, rate: quantity ? roundTo(value / quantity, 6) : 0 };
    });
  }

  /** An item's movements, oldest first, with the lot's running balance after each */
  async ledger(ctx: Ctx, filter: { itemId: string; storageLocationId?: string }) {
    const res = await ctx.tx.execute<{ number: string; posting_date: string; movement_type: string; storage_location_id: string; plant_id: string; company_id: string; batch: string; stock_type: string; special_stock: string; special_ref: string; quantity: string; value: string; balance: string }>(sql`
      select d.number, md.posting_date, m.movement_type, m.storage_location_id, m.plant_id, m.company_id, m.batch, m.stock_type, m.special_stock, m.special_ref, m.quantity, m.value,
             sum(m.quantity) over (partition by m.storage_location_id, m.batch, m.stock_type, m.special_stock, m.special_ref order by m.moment, m.created_at, m.material_doc_id, m.line_no) as balance
      from stock_movements m
      join material_documents md on md.id = m.material_doc_id
      join documents d on d.id = m.material_doc_id
      where m.item_id = ${filter.itemId} ${filter.storageLocationId ? sql`and m.storage_location_id = ${filter.storageLocationId}` : sql``}
      order by m.moment, m.created_at, m.material_doc_id, m.line_no`);
    return res.rows.map((r) => ({
      number: r.number, postingDate: r.posting_date, movementType: r.movement_type, storageLocationId: r.storage_location_id, plantId: r.plant_id, companyId: r.company_id,
      batch: r.batch, stockType: r.stock_type, specialStock: r.special_stock, specialRef: r.special_ref,
      quantity: Number(r.quantity), value: Number(r.value), balance: Number(r.balance),
    }));
  }

  /** Lots whose balance is not the sum of their movements (should always be none) */
  async reconcile(ctx: Ctx) {
    const res = await ctx.tx.execute<{ storage_location_id: string; item_id: string; batch: string; stock_type: string; special_stock: string; special_ref: string; balance_qty: string; ledger_qty: string; balance_value: string; ledger_value: string }>(sql`
      select b.storage_location_id, b.item_id, b.batch, b.stock_type, b.special_stock, b.special_ref, b.quantity as balance_qty, coalesce(sum(m.quantity), 0) as ledger_qty,
             b.value as balance_value, coalesce(sum(m.value), 0) as ledger_value
      from stock_balances b
      left join stock_movements m on m.storage_location_id = b.storage_location_id and m.item_id = b.item_id and m.batch = b.batch and m.stock_type = b.stock_type
        and m.special_stock = b.special_stock and m.special_ref = b.special_ref
      group by b.storage_location_id, b.item_id, b.batch, b.stock_type, b.special_stock, b.special_ref, b.quantity, b.value
      having b.quantity <> coalesce(sum(m.quantity), 0) or abs(b.value - coalesce(sum(m.value), 0)) > 0.0001`);
    return res.rows;
  }

  /** Material documents of a reference (a GRN's postings) */
  async ofReference(ctx: Ctx, referenceDocId: string) {
    const rows = await ctx.tx.select({ id: materialDocuments.id }).from(materialDocuments).where(eq(materialDocuments.referenceDocId, referenceDocId));
    return Promise.all(rows.map((r) => this.get(ctx, r.id)));
  }
}

