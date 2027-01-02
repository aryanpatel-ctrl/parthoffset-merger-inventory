import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { userGrants } from '../../core/authz/access.service';
import { SettingsService } from '../../core/settings/settings.service';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { isManufacturingPlace, LOCATION_KINDS, LocationKind, TRANSIT } from '../../core/org/location-kinds';
import { assertNotGroup, locationSubtreeSql } from '../../core/org/location-tree';
import { companies, items, materialDocuments, plants, stockBalances, stockBatches, stockMovements, storageLocations } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { unitsOf } from '../masters/unit-views';
import { BatchRecord, BatchService } from './batch.service';
import { checkBatchMove, checkDate, isUsableBatch } from './domain/batch-rules';
import { AGE_STARTERS, MOVEMENT_TYPES, MovementType, movementTypeOf, SpecialStock, specialOf, StockType, stockTypeOf, TRANSFERS } from './domain/movement-types';
import { roundTo } from '../../common/numbers';
import { frozenFrom, frozenWhy, postingMoment } from './domain/posting-date';
import { localToday } from '../../common/local-dates';
import { HOLDABLE_KINDS, ReservationService } from './reservation.service';
import { HoldHistoryService } from './hold-history.service';

export const MATDOC = 'MATDOC';
/**
 * Stock Settings (ERPNext: Stock Settings › Stock Frozen Up To, Freeze Stocks Older Than (Days); migration 0229 put the
 * old open window and the closed stock periods on them): no stock is posted on or before the frozen date, nor on a date
 * that many days old or older, unless the user holds the right to edit frozen stock
 */
export const FROZEN_UPTO = 'stock.stock_frozen_upto';
export const FROZEN_UPTO_DAYS = 'stock.stock_frozen_upto_days';
/** ERPNext: Role Allowed to Create/Edit Back-dated Transactions (before the item's last movement in that place) */
export const BACKDATE_RIGHT = 'stock_backdate';
/** ERPNext: Role allowed to edit frozen stock */
export const FROZEN_EDIT_RIGHT = 'stock_frozen_edit';
/** Who posts: the grants checked by the back-dated and frozen rules (null: the platform itself, e.g. the data move) */
type Poster = Pick<Principal, 'grants'> | null;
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
  /**
   * The document line this line posts (ERPNext: voucher_detail_no; SAP: the reservation item an issue is against): kept
   * on every ledger row it makes (both legs of a transfer), so a document line's figures can be checked against the
   * ledger. An issue or a return on an MR line names that MR line (SOURCE_MR_LINE)
   */
  source?: LineSource;
  /**
   * A value-only line (revaluation; ERPNext: a Stock Reconciliation row's valuation rate): the lot's new rate per stock
   * unit. Its quantity is 0; its value is what brings the lot's value to its stock × this rate
   */
  targetRate?: number;
}

/** A ledger row's source line: its document type (GRN, MI, JWC …; MR for an MR line) and the line's id */
export interface LineSource { docType: string; lineId: string }
/** The source type of a movement that issues to or takes back from an MR line (its issued figure follows the ledger) */
export const SOURCE_MR_LINE = 'MR';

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
  reversalOf?: string; pairWith?: number; rateForEmptyLot?: number; expiryDate?: string | null; source?: LineSource | null;
  /** A value-only leg's new rate per stock unit (revaluation) */
  targetRate?: number;
  /** An in leg's age: a transfer's (worked out at posting), an out leg's reversal (the age it left with); null: its own */
  agedFrom?: Date | null;
  /** How its value was got (stock_movements.value_rule, 0315): a repost works it out again the same way */
  rule?: ValueRule;
}

/** How a movement got its value (0315): see drizzle/0315_stock_repost.sql */
type ValueRule = 'given' | 'average' | 'pair' | 'reverses' | 'target' | 'repack' | 'zero';

/** Usable stock: unrestricted, free (no owner's special stock), in a usable kind of location or on its way to one */
const isUsable = (kind: string, lot: { stockType: string; specialStock: string }) => lot.stockType === 'unrestricted' && lot.specialStock === '' && HOLDABLE_KINDS.includes(kind);
const olderOf = (a: Date | null, b: Date | null) => (a && b ? (a <= b ? a : b) : a ?? b);
const kindWords = (kinds: readonly string[]) => kinds.map((k) => LOCATION_KINDS[k as LocationKind]?.toLowerCase() ?? k).join(' or ');
const specialWords = (s: SpecialStock) => (s === 'job' ? 'a job\'s stock' : s === 'order' ? 'an order\'s stock' : s === 'vendor' ? 'stock at a supplier' : 'free stock');
/**
 * Where a movement may post (review M8): work in process, finished goods and a job worker's place take only
 * manufacturing documents' movements (a plain receipt, issue, transfer, count or adjustment never moves a job's or the
 * finished goods' stock); a manufacturing movement posts only in its own places, each side the special stock it is
 */
const placeAllowed = (loc: { name: string; kind: string }, mt: MovementType, at: string, side: 'from' | 'to', special: SpecialStock) => {
  const m = mt.manufacturing;
  if (!m) {
    if (loc.kind === TRANSIT) throw new DomainError(`${at}: ${loc.name} holds only what a stock transfer sent: receive or settle that transfer`, 422);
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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A line's source, checked (a document's code and a line id), or none */
const sourceOf = (s: LineSource | undefined, at: string): LineSource | null => {
  if (!s) return null;
  if (!(typeof s.docType === 'string' && /^[A-Z][A-Z0-9_]{0,19}$/.test(s.docType) && typeof s.lineId === 'string' && UUID_RE.test(s.lineId))) {
    throw new DomainError(`${at}: its source line is not a document line (a document type and a line id)`, 422);
  }
  return { docType: s.docType, lineId: s.lineId };
};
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

  /** Who is posting: the actor given, else the signed-in user of the transaction (none: the platform itself) */
  private async posterOf(ctx: Ctx, actor?: Principal): Promise<Poster> {
    if (actor) return actor;
    return ctx.userId ? { grants: await userGrants(ctx.tx, ctx.userId) } : null;
  }

  /** A company's Stock Settings for frozen stock: the frozen date, the days, and its local today */
  async frozenOf(ctx: Ctx, companyId: string) {
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    if (!company) throw new DomainError('Company not found', 404);
    const upto = (await this.settings.get<string | null>(ctx, FROZEN_UPTO, { companyId })).value ?? null;
    const days = Number((await this.settings.get<number>(ctx, FROZEN_UPTO_DAYS, { companyId })).value ?? 0);
    const today = localToday(company.timeZone);
    return { upto, days, today, timeZone: company.timeZone, ...frozenFrom(today, upto, days) };
  }

  /**
   * ERPNext's check_stock_frozen_date: a posting date on or before Stock Frozen Up To, or Freeze Stocks Older Than (Days)
   * old, is refused unless the poster holds the right to edit frozen stock (stock_frozen_edit) at every plant it posts
   * at. A date in the future is refused as before. Used by the ledger and by the forms that take a posting date
   */
  async checkPostingDate(ctx: Ctx, org: { companyId: string; plantIds?: (string | null)[] }, date: string | null | undefined, actor?: Principal): Promise<string> {
    const f = await this.frozenOf(ctx, org.companyId);
    const { postingDate } = postingMoment(date || undefined, f.timeZone);
    const why = frozenWhy(postingDate, f);
    if (why) {
      const who = await this.posterOf(ctx, actor);
      const plants = org.plantIds?.length ? org.plantIds : [null];
      // The platform itself (no user: a scheduled job) holds no right: frozen stock is frozen for it too
      if (!who || !plants.every((plantId) => can(who, FROZEN_EDIT_RIGHT, { companyId: org.companyId, plantId }))) {
        throw new DomainError(`${why}. Only a user with the right to edit frozen stock (${FROZEN_EDIT_RIGHT}) may post on ${postingDate}`, 422);
      }
    }
    return postingDate;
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
    if (options.direct && Array.isArray(input.lines) && input.lines.some((l) => l?.source)) throw new DomainError('A direct stock posting is not linked to a document line: post it from that document instead', 422);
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
      // A direct posting (no document) only for what has no document of its own (ERPNext: every stock change is a
      // Stock Entry): opening stock and write-offs go through a stock adjustment and its approval, an issue through its MR
      if (options.direct && !mt.direct) throw new DomainError(`${at}: ${mt.label.toLowerCase()} is not posted directly: ${mt.postedBy ?? 'post it from its document'}`, 422);
      if (mt.direction === 'value') {
        // A value-only line: no quantity, the lot's new rate
        const item = await this.items.get(ctx, line.itemId);
        const loc = await this.location(ctx, line.storageLocationId, at);
        companyId = companyId ?? loc.companyId;
        if (loc.companyId !== companyId) throw new DomainError(`${at}: one material document is for one company`, 422);
        const targetRate = Number(line.targetRate);
        if (!(line.targetRate !== undefined && line.targetRate !== null && Number.isFinite(targetRate) && targetRate >= 0)) throw new DomainError(`${at}: give the new valuation rate (0 or more)`, 422);
        const lot: Lot = { storageLocationId: loc.id, itemId: item.id, batch: (line.batch || '').trim(), stockType: stockTypeOf(line.stockType), ...specialOf(line.specialStock, line.specialRef) };
        placeAllowed(loc, mt, at, 'to', lot.specialStock);
        plantsUsed.add(loc.plantId);
        if (options.actor) assertCan(options.actor, 'stock_post', { companyId: loc.companyId, plantId: loc.plantId }, 'post stock');
        legs.push({ at, itemName: item.name, lot, plantId: loc.plantId, usable: isUsable(loc.kind, lot), quantity: 0, value: null, entryQuantity: 0, entryUom: item.stockUom, movementType: line.movementType, source: sourceOf(line.source, at), targetRate });
        continue;
      }
      if (!(typeof line.quantity === 'number' && Number.isFinite(line.quantity) && line.quantity > 0)) throw new DomainError(`${at}: the quantity must be more than 0`, 422);
      const item = await this.items.get(ctx, line.itemId);
      if (mt.direction === 'in' && mt.needsRate && item.status !== 1) throw new DomainError(`${at}: ${item.name} is inactive and can't be received`, 422);
      const units = await unitsOf(ctx);
      const uom = units.of(line.uom || item.stockUom);
      const qty = units.round(await this.items.toStockUnits(ctx, item.id, line.quantity, uom), item.stockUom);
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
      const base = { at, itemName: item.name, entryQuantity: line.quantity, entryUom: uom, movementType: line.movementType, source: sourceOf(line.source, at) };

      if (mt.direction === 'in') {
        if (mt.needsRate && rate === undefined) throw new DomainError(`${at}: a ${mt.label.toLowerCase()} needs its rate`, 422);
        // A rate given values a Material Receipt's line (ERPNext: its basic rate); none: the lot's own rate
        // (a Repack's finished row rated by hand too: ERPNext's set_basic_rate_manually, it takes no share of the cost)
        const valued = mt.needsRate || ((mt.rateOptional || mt.repackFinished) && rate !== undefined);
        legs.push({ ...base, lot, plantId: from.plantId, usable: isUsable(from.kind, lot), quantity: qty, value: valued ? roundTo(line.quantity * (rate as number), MONEY) : null, rateForEmptyLot: rate === undefined ? undefined : (rate * line.quantity) / qty, expiryDate });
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
    const who = await this.posterOf(ctx, options.actor);
    // Stock Settings: no posting in frozen stock without its right (ERPNext: check_stock_frozen_date)
    await this.checkPostingDate(ctx, { companyId: companyId as string, plantIds: [...plantsUsed] }, input.postingDate, options.actor);
    const { postingDate, moment } = postingMoment(input.postingDate, company.timeZone, new Date());
    const localDay = localToday(company.timeZone);
    const doc = await this.write(ctx, {
      legs, companyId: companyId as string, plantId: plantsUsed.size === 1 ? [...plantsUsed][0] : null, postingDate, moment, today: postingDate === localDay, localDay, checkBatches: true, input, forMrLineId: options.forMrLineId, forMrLineIds: options.forMrLineIds,
      physicalLoss: options.physicalLoss, who,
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
        // A reversal undoes the same document line
        source: m.sourceLineId && m.sourceDocType ? { docType: m.sourceDocType, lineId: m.sourceLineId } : null,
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
    const [loc] = await ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, kind: storageLocations.kind, status: storageLocations.status, isGroup: storageLocations.isGroup, plantId: plants.id, companyId: plants.companyId })
      .from(storageLocations).innerJoin(plants, eq(plants.id, storageLocations.plantId)).where(eq(storageLocations.id, id)).limit(1);
    if (!loc) throw new DomainError(`${at}: storage location not found`, 404);
    if (loc.status !== 1) throw new DomainError(`${at}: storage location ${loc.name} is not active`, 422);
    // Racks and bins (migration 0218): stock is posted only to the lowest level, never to a group (the database refuses it too)
    assertNotGroup(loc, at);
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

  /**
   * Lock the lots (fixed order), check and value every leg, then write the document and its lines. The balances follow
   * the lines in the database (migration 0199: a trigger adds each line to its lot's balance, as ERPNext's Bin follows
   * the Stock Ledger Entry); the app's role can't write a balance itself
   */
  private async write(ctx: Ctx, w: { legs: Leg[]; companyId: string; plantId: string | null; postingDate: string; moment: Date; today: boolean; localDay: string; checkBatches: boolean; input: PostingInput; reversalOf?: string; forMrLineId?: string; forMrLineIds?: string[]; receiptReversal?: boolean; physicalLoss?: boolean; who?: Poster }) {
    // The hold locks before the batches' (a retest takes them in that order too: owner 2026-11-17, hold history)
    await this.touchHolds(ctx, w);
    const recordOf = await this.applyBatches(ctx, w);
    const lots = new Map(w.legs.map((l) => [lotKey(l.lot), l]));
    const balance = new Map<string, { quantity: number; value: number }>();
    for (const key of [...lots.keys()].sort()) {
      const { lot } = lots.get(key) as Leg;
      // One posting per lot at a time (a lot that has no balance row yet too): held to the end of the transaction, so
      // the next posting of the lot reads this one's lines and balance once it is committed
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`stock-lot|${ctx.tenantId}|${key}`}, 0))`);
      // Dated today: what the lot holds now. Back-dated: what it held on that date (ERPNext: the previous stock ledger
      // entry's valuation), so it is valued at that date's rate; the movements after it are valued again (repost)
      const res = w.today
        ? await ctx.tx.execute<{ quantity: string; value: string }>(sql`
          select quantity, value from stock_balances
          where storage_location_id = ${lot.storageLocationId} and item_id = ${lot.itemId} and batch = ${lot.batch} and stock_type = ${lot.stockType}
            and special_stock = ${lot.specialStock} and special_ref = ${lot.specialRef}`)
        : await ctx.tx.execute<{ quantity: string; value: string }>(sql`
          select coalesce(sum(quantity), 0) as quantity, coalesce(sum(value), 0) as value from stock_movements
          where storage_location_id = ${lot.storageLocationId} and item_id = ${lot.itemId} and batch = ${lot.batch} and stock_type = ${lot.stockType}
            and special_stock = ${lot.specialStock} and special_ref = ${lot.specialRef} and moment <= ${w.moment}`);
      balance.set(key, { quantity: Number(res.rows[0]?.quantity ?? 0), value: Number(res.rows[0]?.value ?? 0) });
    }
    // A posting dated today is placed when it holds its lots, not when it was asked for: one that waited behind
    // another comes after it in the ledger (else it would look back-dated against the one that went first)
    if (w.today) w.moment = new Date();
    if (!w.today && !w.reversalOf && w.who) await this.assertBackdateAllowed(ctx, w.who, w.companyId, w.legs, w.moment);
    await this.ageMoves(ctx, w.companyId, w.legs, w.moment);

    // A Repack (ERPNext: set_basic_rate): its finished rows share what the consumed rows took out, less the other
    // targets' value and the finished rows rated by hand, by their stock quantity (the last takes the rest: no residue)
    const finished = w.legs.filter((l) => MOVEMENT_TYPES[l.movementType]?.repackFinished && l.value === null);
    const finishedQty = roundTo(finished.reduce((t, l) => t + l.quantity, 0), 3);
    let shared: number | null = null;
    let sharedQty = 0;

    const pending = new Map<string, number>();
    for (const leg of w.legs) {
      const key = lotKey(leg.lot);
      const now = balance.get(key) as { quantity: number; value: number };
      if (MOVEMENT_TYPES[leg.movementType]?.direction === 'value' && leg.reversalOf) {
        // A value change reversed: the value it moved goes back (never below nothing)
        if (roundTo(now.quantity, 3) <= 0 || roundTo(now.value + (leg.value as number), MONEY) < 0) throw new DomainError(`${leg.at}: the lot's value would go below 0: its stock has been used since`, 409);
        now.value = roundTo(now.value + (leg.value as number), MONEY);
        leg.rule = 'reverses';
        continue;
      }
      if (MOVEMENT_TYPES[leg.movementType]?.direction === 'value') {
        // A new valuation rate on the stock the lot holds (after this posting's earlier lines on it)
        if (roundTo(now.quantity, 3) <= 0) throw new DomainError(`${leg.at}: ${leg.itemName || 'the item'} has no stock in this lot to take a new valuation rate`, 409);
        const target = roundTo(now.quantity * (leg.targetRate as number), MONEY);
        leg.value = roundTo(target - now.value, MONEY);
        now.value = target;
        leg.rule = 'target';
        continue;
      }
      if (MOVEMENT_TYPES[leg.movementType]?.repackFinished && leg.value === null) {
        if (shared === null) {
          const consumed = -w.legs.filter((l) => l.movementType === 'repack_out').reduce((t, l) => t + (l.value as number), 0);
          const others = w.legs.filter((l) => l.quantity > 0 && l !== leg && !finished.includes(l) && l.movementType !== 'repack_out').reduce((t, l) => t + (l.value ?? 0), 0);
          shared = roundTo(consumed - others, MONEY);
          if (shared < 0) throw new DomainError(`The other items made and the rows rated by hand are worth more (${roundTo(others, 2)}) than what the repack consumed (${roundTo(consumed, 2)}): lower their rates`, 422);
        }
        const last = leg === finished[finished.length - 1];
        leg.value = last ? roundTo(shared - sharedQty, MONEY) : roundTo((shared * leg.quantity) / finishedQty, MONEY);
        sharedQty = roundTo(sharedQty + leg.value, MONEY);
        leg.rule = 'repack';
      }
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
        leg.rule = quantityOnly ? 'zero' : 'average';
      } else if (quantityOnly) {
        leg.value = 0;
        leg.rule = 'zero';
      } else if (leg.value === null) {
        if (leg.pairWith !== undefined) { leg.value = -(w.legs[leg.pairWith].value as number); leg.rule = 'pair'; }
        else if (now.quantity > 0) { leg.value = roundTo((now.value / now.quantity) * leg.quantity, MONEY); leg.rule = 'average'; }
        else if (leg.rateForEmptyLot !== undefined) leg.value = roundTo(leg.rateForEmptyLot * leg.quantity, MONEY);
        else throw new DomainError('Give a rate: this lot has no stock to take its value from', 422);
      } else if (leg.reversalOf && !leg.rule) {
        // Back in at the value it left with
        leg.rule = 'reverses';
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
      agedFrom: leg.agedFrom ?? null, sourceDocType: leg.source?.docType ?? null, sourceLineId: leg.source?.lineId ?? null,
      valueRule: leg.rule ?? 'given', targetRate: leg.rule === 'target' ? String(leg.targetRate) : null,
    })));
    // A back-dated posting: the movements after it are valued again (ERPNext: Repost Item Valuation)
    if (!w.today) await this.repost(ctx, id, w.companyId);
    return { ...(await this.get(ctx, id)), number: registered.label };
  }

  /**
   * Repost after a back-dated posting (ERPNext: Repost Item Valuation, stock_ledger.update_entries_after): the posting
   * changed what its lots held at its date, so the movements after it, in ledger order, are valued again by the rule
   * each was valued by (value_rule, 0315). An out movement leaves at the lot's new moving average; a transfer's in leg
   * brings what its out leg took, so the change follows the stock into the other lot (and on from there); a reversal's
   * in leg the opposite of what it reverses; a Repack's finished items share what its consumed rows took; a new
   * valuation rate is kept, its value line worked out again. A value given (a receipt's rate, opening stock) is kept.
   * Quantities, lots and moments never change. Each changed value goes through stock_repost_value, which keeps the old
   * one (stock_value_reposts) and changes the lot's balance with it. Returns how many movements changed.
   */
  async repost(ctx: Ctx, causeId: string, companyId: string): Promise<number> {
    type Row = {
      id: string; material_doc_id: string; line_no: number; movement_type: string; storage_location_id: string; item_id: string; batch: string; stock_type: string;
      special_stock: string; special_ref: string; quantity: string; value: string; value_rule: ValueRule; target_rate: string | null; reversal_of: string | null;
    };
    const keyOf = (r: Row) => [r.storage_location_id, r.item_id, r.batch, r.stock_type, r.special_stock, r.special_ref].join('|');
    // The posting's own lots, then every movement of the company after it in the ledger
    const own = (await ctx.tx.execute<Row>(sql`select * from stock_movements where material_doc_id = ${causeId}`)).rows;
    if (!own.length) return 0;
    const later = (await ctx.tx.execute<Row>(sql`
      select m.id, m.material_doc_id, m.line_no, m.movement_type, m.storage_location_id, m.item_id, m.batch, m.stock_type, m.special_stock, m.special_ref,
             m.quantity, m.value, m.value_rule, m.target_rate, m.reversal_of
      from stock_movements m, (select moment, created_at, material_doc_id from stock_movements where material_doc_id = ${causeId} limit 1) c
      where m.company_id = ${companyId} and (m.moment, m.created_at, m.material_doc_id) > (c.moment, c.created_at, c.material_doc_id)
      order by m.moment, m.created_at, m.material_doc_id, m.line_no`)).rows;
    if (!later.length) return 0;

    // Each lot as it was just after the posting: what it holds now, less what came after
    const bal = new Map<string, { q: number; v: number }>();
    const balances = await ctx.tx.execute<Row>(sql`select storage_location_id, item_id, batch, stock_type, special_stock, special_ref, quantity, value from stock_balances where company_id = ${companyId}`);
    for (const b of balances.rows) bal.set(keyOf(b), { q: Number(b.quantity), v: Number(b.value) });
    for (const r of later) {
      const b = bal.get(keyOf(r)) ?? { q: 0, v: 0 };
      bal.set(keyOf(r), { q: roundTo(b.q - Number(r.quantity), 3), v: roundTo(b.v - Number(r.value), MONEY) });
    }

    const affected = new Set(own.map(keyOf));
    const changed = new Map<string, number>();
    const valueOf = (r: Row) => changed.get(r.id) ?? Number(r.value);
    const docs: Row[][] = [];
    for (const r of later) {
      if (docs.length && docs[docs.length - 1][0].material_doc_id === r.material_doc_id) docs[docs.length - 1].push(r);
      else docs.push([r]);
    }
    for (const rows of docs) {
      const byLine = new Map(rows.map((r) => [r.line_no, r]));
      // A Repack's finished rows after its other rows (they share what the consumed rows took out)
      const repack = rows.filter((r) => r.value_rule === 'repack');
      const repackChanged = repack.length > 0 && rows.some((r) => r.movement_type === 'repack_out' && affected.has(keyOf(r)));
      for (const r of [...rows.filter((x) => x.value_rule !== 'repack'), ...repack]) {
        const k = keyOf(r);
        const b = bal.get(k) ?? { q: 0, v: 0 };
        const q = Number(r.quantity);
        const was = Number(r.value);
        let v = was;
        const pair = r.value_rule === 'pair' ? byLine.get(r.line_no - 1) : undefined;
        if (pair && changed.has(pair.id)) v = -valueOf(pair);
        else if (r.value_rule === 'reverses' && r.reversal_of && changed.has(r.reversal_of)) v = -(changed.get(r.reversal_of) as number);
        else if (r.value_rule === 'repack' && repackChanged) {
          const consumed = -rows.filter((x) => x.movement_type === 'repack_out').reduce((t, x) => t + valueOf(x), 0);
          const others = rows.filter((x) => Number(x.quantity) > 0 && x.value_rule !== 'repack' && x.movement_type !== 'repack_out').reduce((t, x) => t + valueOf(x), 0);
          const shared = roundTo(consumed - others, MONEY);
          const total = roundTo(repack.reduce((t, x) => t + Number(x.quantity), 0), 3);
          const before = repack.slice(0, repack.indexOf(r)).reduce((t, x) => t + valueOf(x), 0);
          v = r === repack[repack.length - 1] ? roundTo(shared - before, MONEY) : roundTo((shared * q) / total, MONEY);
        } else if (affected.has(k)) {
          if (r.value_rule === 'zero') v = 0;
          else if (r.value_rule === 'average' && q < 0) v = roundTo(b.q + q, 3) === 0 ? -b.v : roundTo((b.v / b.q) * q, MONEY);
          else if (r.value_rule === 'average' && b.q > 0) v = roundTo((b.v / b.q) * q, MONEY);
          else if (r.value_rule === 'target' && b.q > 0) v = roundTo(roundTo(b.q * Number(r.target_rate), MONEY) - b.v, MONEY);
        }
        v = roundTo(v, MONEY);
        if (Math.abs(v - was) > 1e-6) {
          changed.set(r.id, v);
          affected.add(k);
        }
        b.q = roundTo(b.q + q, 3);
        b.v = b.q === 0 ? 0 : roundTo(b.v + v, MONEY);
        bal.set(k, b);
      }
    }
    if (!changed.size) return 0;
    // The lots whose values change are held (fixed order) as a posting holds them, then each value changes
    const rowsById = new Map(later.map((r) => [r.id, r]));
    for (const k of [...new Set([...changed.keys()].map((id) => keyOf(rowsById.get(id) as Row)))].sort()) {
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`stock-lot|${ctx.tenantId}|${k}`}, 0))`);
    }
    for (const [id, v] of changed) await ctx.tx.execute(sql`select stock_repost_value(${id}::uuid, ${String(v)}::numeric, ${causeId}::uuid)`);
    return changed.size;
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

  /**
   * ERPNext's validate_with_last_transaction_posting_time: a posting dated before the item's last movement in a storage
   * location (a back-dated one) needs the right Role Allowed to Create/Edit Back-dated Transactions (stock_backdate) at
   * that plant. Posting dated today is never back-dated
   */
  private async assertBackdateAllowed(ctx: Ctx, who: NonNullable<Poster>, companyId: string, legs: Leg[], moment: Date) {
    const seen = new Set<string>();
    for (const leg of legs) {
      const key = `${leg.lot.itemId}|${leg.lot.storageLocationId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (can(who, BACKDATE_RIGHT, { companyId, plantId: leg.plantId })) continue;
      const res = await ctx.tx.execute<{ last: Date | string | null }>(sql`
        select max(moment) as last from stock_movements where item_id = ${leg.lot.itemId} and storage_location_id = ${leg.lot.storageLocationId} and moment > ${moment}`);
      const last = res.rows[0]?.last;
      if (!last) continue;
      const [loc] = await ctx.tx.select({ name: storageLocations.name, timeZone: companies.timeZone }).from(storageLocations)
        .innerJoin(plants, eq(plants.id, storageLocations.plantId)).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(storageLocations.id, leg.lot.storageLocationId));
      const [item] = await ctx.tx.select({ name: items.name }).from(items).where(eq(items.id, leg.lot.itemId));
      const on = localToday(loc.timeZone, new Date(last));
      throw new DomainError(`The last stock transaction of ${item.name} in ${loc.name} was on ${on}: you are not allowed to make stock transactions for it before then (a back-dated transaction needs the right ${BACKDATE_RIGHT}, Stock Settings › Role Allowed to Create/Edit Back-dated Transactions)`, 403);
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
        expiryDate: m.expiryDate, agedFrom: m.agedFrom, sourceDocType: m.sourceDocType, sourceLineId: m.sourceLineId,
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
        // A group's balances are its racks' and bins' (a bin: only its own)
        filter.storageLocationId ? sql`${stockBalances.storageLocationId} in ${locationSubtreeSql([filter.storageLocationId])}` : undefined,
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

