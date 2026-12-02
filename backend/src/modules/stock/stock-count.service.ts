import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { locationSubtreeSql } from '../../core/org/location-tree';
import { Ctx } from '../../db/db.service';
import { companies, items, plants, stockBalances, stockCountLines, stockCounts, storageLocations } from '../../db/schema';
import { itemTypeOf } from '../masters/domain/item-types';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { checkDate } from './domain/batch-rules';
import { bookAtCount, CountedLine, countDifference, countTypeOf, finalCount, otherCorrections } from './domain/adjustment-rules';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { CountAdjustmentLine, StockAdjustmentService } from './stock-adjustment.service';

export const AUD = 'AUD';
const CREATE = 'inventoryAudit_create';
const UPDATE = 'inventoryAudit_update';
const APPROVE = 'inventoryAudit_approve';
/** Counts still counting: a lot is in one of them at a time */
const COUNTING = ['in_progress', 'pending_review'];
const label = (s: string) => s.replace(/_/g, ' ');
const n = (v: string | null) => (v === null ? null : Number(v));

export interface CountInput { plantId?: string; title?: string; countType?: string; countDate?: string | null; locationIds?: string[]; itemTypes?: string[]; remarks?: string | null }
/** A count (or recount) of one line, in `uom` (the item's stock unit when none) */
export interface CountEntry { lineId: string; quantity: number; uom?: string; remarks?: string | null }

/**
 * Stock counts, the backend of the current app's inventory audits (inventoryAudit.service.js; the count screen is not
 * needed, owner 2026-10-24; SAP: physical inventory document with freeze book inventory; Dynamics 365: counting
 * journal): made as a draft with its scope (a plant, its storage locations and item types), started (the lots in
 * scope listed, each lot in one open count at a time), counted and recounted line by line (each with the book quantity
 * at that moment), submitted for review once every line is counted, completed by a reviewer, and then one stock
 * adjustment made from its differences: counted − book AT THE COUNT, so what moved since stays (owner decision
 * 2026-10-24); that adjustment goes through the same approval and posting as any. Cancelled while a draft or counting.
 */
@Injectable()
export class StockCountService {
  constructor(
    private readonly docs: DocumentService,
    private readonly items: ItemsService,
    private readonly adjustments: StockAdjustmentService,
    private readonly audit: AuditService,
  ) {}

  private async plant(ctx: Ctx, plantId: string | undefined) {
    if (!plantId) throw new DomainError('Which plant\'s stock is counted? (plantId)', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, status: plants.status, timeZone: companies.timeZone })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p || p.status !== 1) throw new DomainError('Plant not found', 404);
    return p;
  }

  /** The scope, checked: storage locations of the plant (a group: every rack and bin under it), item types that exist */
  private async scope(ctx: Ctx, plantId: string, input: CountInput, before?: { locationIds: string[]; itemTypes: string[] }) {
    const locationIds = [...new Set(input.locationIds ?? before?.locationIds ?? [])];
    for (const id of locationIds) {
      const [loc] = await ctx.tx.select({ plantId: storageLocations.plantId, name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, id)).limit(1);
      if (!loc) throw new DomainError('A storage location of the count was not found', 404);
      if (loc.plantId !== plantId) throw new DomainError(`${loc.name} is not at the count's plant`, 422);
    }
    const itemTypes = [...new Set(input.itemTypes ?? before?.itemTypes ?? [])].map((t) => itemTypeOf(t));
    return { locationIds, itemTypes };
  }

  async create(ctx: Ctx, input: CountInput, actor?: Principal) {
    const plant = await this.plant(ctx, input.plantId);
    if (actor) assertCan(actor, CREATE, { companyId: plant.companyId, plantId: plant.id }, 'count stock');
    const title = input.title?.trim();
    if (!title) throw new DomainError('A stock count needs a title', 422);
    const scope = await this.scope(ctx, plant.id, input);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: AUD, companyId: plant.companyId, plantId: plant.id });
    await ctx.tx.insert(stockCounts).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, title, countType: countTypeOf(input.countType),
      countDate: input.countDate ? checkDate(input.countDate, 'The count date') : localToday(plant.timeZone), ...scope, remarks: input.remarks?.trim() || null, createdBy: ctx.userId,
    });
    return this.get(ctx, id);
  }

  /** A draft only: its title, type, date, scope and remarks */
  async update(ctx: Ctx, id: string, input: CountInput, actor?: Principal) {
    const count = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: count.companyId, plantId: count.plantId }, `edit ${count.number}`);
    if (count.status !== 'draft') throw new DomainError(`${count.number} is ${label(count.status)}: only a draft count is edited`, 409);
    if (input.plantId && input.plantId !== count.plantId) throw new DomainError('A count\'s plant can\'t change', 422);
    const next = {
      title: input.title === undefined ? count.title : (input.title?.trim() || ''),
      countType: countTypeOf(input.countType ?? count.countType),
      countDate: input.countDate ? checkDate(input.countDate, 'The count date') : count.countDate,
      remarks: input.remarks === undefined ? count.remarks : input.remarks?.trim() || null,
      ...(await this.scope(ctx, count.plantId, input, count)),
    };
    if (!next.title) throw new DomainError('A stock count needs a title', 422);
    const changes = (Object.keys(next) as (keyof typeof next)[]).filter((f) => JSON.stringify(count[f]) !== JSON.stringify(next[f])).map((f) => ({ field: f, from: count[f], to: next[f] }));
    await ctx.tx.update(stockCounts).set({ ...next, updatedAt: new Date() }).where(eq(stockCounts.id, id));
    if (changes.length) await this.audit.record(ctx, { docType: AUD, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /**
   * Started: the lots in scope with stock are its lines (with the book quantity now); refused when one of them is in
   * another count still counting (two counts of one shelf would both correct it)
   */
  async start(ctx: Ctx, id: string, actor?: Principal) {
    const count = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: count.companyId, plantId: count.plantId }, `start ${count.number}`);
    if (count.status !== 'draft') throw new DomainError(`Can't start ${count.number}: it is ${label(count.status)}`, 409);
    // One start per plant at a time: two counts started together can't both take the same lots
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`count-start:${ctx.tenantId}:${count.plantId}`}, 0))`);
    const lots = await ctx.tx.execute<{ storage_location_id: string; item_id: string; batch: string; stock_type: string; quantity: string }>(sql`
      select b.storage_location_id, b.item_id, b.batch, b.stock_type, b.quantity
      from stock_balances b join storage_locations l on l.id = b.storage_location_id join items i on i.id = b.item_id
      where b.plant_id = ${count.plantId} and b.quantity > 0 and b.special_stock = ''
        ${count.locationIds.length ? sql`and b.storage_location_id in ${locationSubtreeSql(count.locationIds)}` : sql``}
        ${count.itemTypes.length ? sql`and i.item_type in ${count.itemTypes}` : sql``}
      order by l.name, i.name, b.batch, b.stock_type`);
    if (!lots.rows.length) throw new DomainError(`No stock in the scope of ${count.number}: nothing to count`, 422);
    const busy = await ctx.tx.execute<{ number: string; status: string; n: number }>(sql`
      select d.number, d.status, count(*)::int as n
      from stock_count_lines cl join documents d on d.id = cl.count_id
      join stock_balances b on b.storage_location_id = cl.storage_location_id and b.item_id = cl.item_id and b.batch = cl.batch and b.stock_type = cl.stock_type and b.special_stock = ''
      where d.status in ${COUNTING} and cl.count_id <> ${id} and b.plant_id = ${count.plantId} and b.quantity > 0
        ${count.locationIds.length ? sql`and b.storage_location_id in ${locationSubtreeSql(count.locationIds)}` : sql``}
        ${count.itemTypes.length ? sql`and b.item_id in (select id from items where item_type in ${count.itemTypes})` : sql``}
      group by d.number, d.status order by d.number`);
    if (busy.rows.length) {
      throw new DomainError(`The same stock is already being counted in ${busy.rows.map((b) => `${b.number} (${label(b.status)}; ${b.n} lot${b.n === 1 ? '' : 's'})`).join(', ')}: two open counts of one shelf would both correct it. Complete or cancel that count first, or narrow this one's locations or item types.`, 409);
    }
    await ctx.tx.insert(stockCountLines).values(lots.rows.map((l, i) => ({
      tenantId: ctx.tenantId, countId: id, lineNo: i + 1, itemId: l.item_id, storageLocationId: l.storage_location_id, batch: l.batch, stockType: l.stock_type, bookAtStart: l.quantity,
    })));
    await this.docs.transition(ctx, { id, action: 'start' });
    await ctx.tx.update(stockCounts).set({ startedAt: new Date(), startedBy: ctx.userId, updatedAt: new Date() }).where(eq(stockCounts.id, id));
    return this.get(ctx, id);
  }

  /** The lot's quantity in the books now */
  private async bookNow(ctx: Ctx, l: { storageLocationId: string; itemId: string; batch: string; stockType: string }): Promise<number> {
    const [lot] = await ctx.tx.select({ quantity: stockBalances.quantity }).from(stockBalances).where(and(
      eq(stockBalances.storageLocationId, l.storageLocationId), eq(stockBalances.itemId, l.itemId), eq(stockBalances.batch, l.batch), eq(stockBalances.stockType, l.stockType), eq(stockBalances.specialStock, ''),
    )).limit(1);
    return lot ? Number(lot.quantity) : 0;
  }

  /**
   * Counts (or recounts) of lines, each with the book quantity at that moment (the basis of its difference). A new
   * count replaces the line's earlier count and recount; a recount needs a count first. Every entry names a line of
   * this count, or nothing is counted
   */
  async count(ctx: Ctx, id: string, entries: CountEntry[] | undefined, actor?: Principal, { recount = false } = {}) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const count = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: count.companyId, plantId: count.plantId }, `count ${count.number}`);
    const what = recount ? 'Recounts' : 'Counts';
    if (count.status !== 'in_progress') throw new DomainError(`${what} are entered while ${count.number} is in progress (it is ${label(count.status)})`, 409);
    if (!Array.isArray(entries) || !entries.length) throw new DomainError(`Give the ${recount ? 'recount' : 'count'} of at least one line`, 422);
    const byId = new Map(count.lines.map((l) => [l.id, l]));
    const unknown = entries.filter((e) => !byId.has(e?.lineId));
    if (unknown.length) throw new DomainError(`${unknown.length === 1 ? 'A line counted is' : `${unknown.length} lines counted are`} not on ${count.number}: nothing was counted`, 422);
    const seen = new Set<string>();
    const at = new Date();
    const changes = [];
    for (const e of entries) {
      const l = byId.get(e.lineId) as (typeof count.lines)[number];
      if (seen.has(l.id)) throw new DomainError(`Line ${l.lineNo} is counted twice: nothing was counted`, 422);
      seen.add(l.id);
      if (!(typeof e.quantity === 'number' && Number.isFinite(e.quantity) && e.quantity >= 0)) throw new DomainError(`Line ${l.lineNo}: the quantity counted is 0 or more`, 422);
      if (recount && l.counted === null) throw new DomainError(`Line ${l.lineNo} is not counted yet: count it before recounting`, 409);
      const units = await unitsOf(ctx);
      const quantity = units.round(await this.items.toStockUnits(ctx, l.itemId, e.quantity, units.of(e.uom || l.uom)), l.uom);
      const book = await this.bookNow(ctx, l);
      const remarks = e.remarks === undefined ? l.remarks : e.remarks?.trim() || null;
      await ctx.tx.update(stockCountLines).set(recount
        ? { recounted: String(quantity), bookAtRecount: String(book), recountedBy: ctx.userId, recountedAt: at, remarks }
        : { counted: String(quantity), bookAtCount: String(book), countedBy: ctx.userId, countedAt: at, recounted: null, bookAtRecount: null, recountedBy: null, recountedAt: null, remarks })
        .where(eq(stockCountLines.id, l.id));
      changes.push({ field: `line ${l.lineNo} ${recount ? 'recounted' : 'counted'}`, from: recount ? l.recounted : l.counted, to: { quantity, bookAtCount: book, uom: l.uom } });
    }
    await this.audit.record(ctx, { docType: AUD, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** Sent for review once every line is counted */
  async submit(ctx: Ctx, id: string, actor?: Principal) {
    const count = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: count.companyId, plantId: count.plantId }, `submit ${count.number}`);
    const open = count.lines.filter((l) => l.counted === null);
    if (count.status === 'in_progress' && open.length) {
      throw new DomainError(`${open.length} line${open.length === 1 ? ' is' : 's are'} not counted yet (line ${open.slice(0, 10).map((l) => l.lineNo).join(', ')}${open.length > 10 ? ' …' : ''})`, 422);
    }
    await this.docs.transition(ctx, { id, action: 'submit' });
    await ctx.tx.update(stockCounts).set({ submittedAt: new Date(), submittedBy: ctx.userId, updatedAt: new Date() }).where(eq(stockCounts.id, id));
    return this.get(ctx, id);
  }

  /** The reviewer completes it (inventoryAudit_approve), with remarks */
  async complete(ctx: Ctx, id: string, remarks: string | undefined, actor?: Principal) {
    const count = await this.get(ctx, id);
    if (actor) assertCan(actor, APPROVE, { companyId: count.companyId, plantId: count.plantId }, `complete ${count.number}`);
    await this.docs.transition(ctx, { id, action: 'complete' });
    await ctx.tx.update(stockCounts).set({ completedAt: new Date(), completedBy: ctx.userId, reviewRemarks: remarks?.trim() || null, updatedAt: new Date() }).where(eq(stockCounts.id, id));
    return this.get(ctx, id);
  }

  /**
   * The adjustment of a completed count's differences, once (inventoryAudit_approve): per counted line, counted − book
   * at the count (the recount's), so later movements stay; a line whose lot moved since is listed (outdatedLines). No
   * double correction: refused while another count's adjustment of one of its lots is not posted yet; a lot another
   * count's adjustment corrected after this line was counted is left out (correctedElsewhere)
   */
  async generateAdjustment(ctx: Ctx, id: string, actor?: Principal) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const count = await this.get(ctx, id);
    if (actor) assertCan(actor, APPROVE, { companyId: count.companyId, plantId: count.plantId }, `make the adjustment of ${count.number}`);
    if (count.status !== 'completed') throw new DomainError(`${count.number} is ${label(count.status)}: the adjustment is made from a completed count`, 409);
    if (count.adjustmentId) throw new DomainError(`The adjustment of ${count.number} was already made (${count.adjustmentNumber})`, 409);
    const waiting: string[] = [];
    const correctedElsewhere = [];
    const outdatedLines = [];
    const lines: CountAdjustmentLine[] = [];
    for (const l of count.lines.filter((x) => x.counted !== null)) {
      const others = await this.adjustments.otherCountCorrections(ctx, { ...l, countId: id });
      const found = otherCorrections(l, others);
      const where = `${l.itemName} in ${l.storageLocation}${l.batch ? `, batch ${l.batch}` : ''}`;
      if (found.waiting.length) waiting.push(`${where} (${found.waiting.join(', ')})`);
      const book = bookAtCount(l) as number;
      const counted = finalCount(l) as number;
      const difference = countDifference(l, (await unitsOf(ctx)).decimals(l.uom));
      if (roundTo(l.currentQty - book, 3) !== 0) outdatedLines.push({ lineNo: l.lineNo, itemName: l.itemName, storageLocation: l.storageLocation, batch: l.batch, uom: l.uom, counted, bookAtCount: book, currentQty: l.currentQty, movedSinceCount: roundTo(l.currentQty - book, 3), difference });
      if (difference === 0) continue;
      if (found.postedAfter.length) { correctedElsewhere.push({ lineNo: l.lineNo, itemName: l.itemName, storageLocation: l.storageLocation, batch: l.batch, correctedBy: found.postedAfter }); continue; }
      const moved = roundTo(l.currentQty - book, 3);
      lines.push({
        countLineId: l.id, itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: difference,
        remarks: `From ${count.number}: counted ${counted} ${l.uom} against ${book} in the books at the count${moved ? `; ${moved} moved since the count, ${l.currentQty} now` : ''}`,
      });
    }
    if (waiting.length) {
      throw new DomainError(`Another count's adjustment of the same stock is not posted yet: ${waiting.join('; ')}. Post or cancel it first, so the stock is not corrected twice. Nothing was made.`, 409);
    }
    if (!lines.length) {
      throw new DomainError(correctedElsewhere.length
        ? `No adjustment needed: ${correctedElsewhere.map((c) => `${c.itemName} in ${c.storageLocation} was already corrected after this count by ${c.correctedBy.join(', ')}`).join('; ')}; the other lines have no difference`
        : `No differences on ${count.number}: no adjustment needed`, 422);
    }
    const adjustment = await this.adjustments.createFromCount(ctx, { id, number: count.number, plantId: count.plantId }, lines);
    await ctx.tx.update(stockCounts).set({ adjustmentId: adjustment.id, updatedAt: new Date() }).where(eq(stockCounts.id, id));
    await this.audit.record(ctx, { docType: AUD, docId: id, action: 'update', changes: [{ field: 'adjustment', from: null, to: adjustment.number }] });
    return { count: await this.get(ctx, id), adjustment, outdatedLines, correctedElsewhere };
  }

  /** A draft or one still counting, with a reason */
  async cancel(ctx: Ctx, id: string, reason: string, actor?: Principal) {
    const count = await this.get(ctx, id);
    if (actor) assertCan(actor, UPDATE, { companyId: count.companyId, plantId: count.plantId }, `cancel ${count.number}`);
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    return this.get(ctx, id);
  }

  /** The count with each line's figures: book at start, count, recount, book at the count, now, moved since, difference */
  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select().from(stockCounts).where(eq(stockCounts.id, id)).limit(1);
    if (!h) throw new DomainError('Stock count not found', 404);
    const adjustment = h.adjustmentId ? await this.docs.get(ctx, h.adjustmentId) : null;
    const rows = await ctx.tx.select({ l: stockCountLines, itemName: items.name, uom: items.stockUom, storageLocation: storageLocations.name, now: stockBalances.quantity })
      .from(stockCountLines).innerJoin(items, eq(items.id, stockCountLines.itemId)).innerJoin(storageLocations, eq(storageLocations.id, stockCountLines.storageLocationId))
      .leftJoin(stockBalances, and(eq(stockBalances.storageLocationId, stockCountLines.storageLocationId), eq(stockBalances.itemId, stockCountLines.itemId), eq(stockBalances.batch, stockCountLines.batch), eq(stockBalances.stockType, stockCountLines.stockType), eq(stockBalances.specialStock, '')))
      .where(eq(stockCountLines.countId, id)).orderBy(asc(stockCountLines.lineNo));
    const units = await unitsOf(ctx);
    return {
      id: h.id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, title: h.title, countType: h.countType, countDate: h.countDate,
      locationIds: h.locationIds, itemTypes: h.itemTypes, remarks: h.remarks, createdBy: h.createdBy, startedAt: h.startedAt, startedBy: h.startedBy, submittedAt: h.submittedAt,
      submittedBy: h.submittedBy, completedAt: h.completedAt, completedBy: h.completedBy, reviewRemarks: h.reviewRemarks, adjustmentId: h.adjustmentId, adjustmentNumber: adjustment?.label ?? null,
      lines: rows.map(({ l, itemName, uom, storageLocation, now }) => {
        const state: CountedLine = { counted: n(l.counted), bookAtCount: n(l.bookAtCount), countedAt: l.countedAt, recounted: n(l.recounted), bookAtRecount: n(l.bookAtRecount), recountedAt: l.recountedAt };
        const currentQty = now === null ? 0 : Number(now);
        const book = bookAtCount(state);
        return {
          id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName, uom, storageLocationId: l.storageLocationId, storageLocation, batch: l.batch, stockType: l.stockType,
          bookAtStart: Number(l.bookAtStart), ...state, countedBy: l.countedBy, recountedBy: l.recountedBy, remarks: l.remarks, currentQty,
          // The lot moved since the count that is used (Odoo: outdated): its difference stays counted − book at the count
          movedSinceCount: book === null ? null : roundTo(currentQty - book, 3), outdated: book !== null && roundTo(currentQty - book, 3) !== 0,
          difference: book === null ? null : countDifference(state, units.decimals(uom)),
        };
      }),
    };
  }
}
