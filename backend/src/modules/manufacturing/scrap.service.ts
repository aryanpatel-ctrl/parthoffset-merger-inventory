import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { SettingsService } from '../../core/settings/settings.service';
import { localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, documents, items, plants, scrapSaleLines, scrapSales, stockBalances, storageLocations } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { JobCardService } from '../production/job-card.service';
import { StockLedgerService } from '../stock/stock-ledger.service';

/** The setting: the item a job's waste goes into the scrap yard as (none yet: "Paper scrap", in Kg, made once) */
export const SCRAP_ITEM = 'manufacturing.scrap_item';
/** The Scrap Sale's document type */
export const SCS = 'SCS';
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const q4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Scrap as stock (ERPNext: the Manufacture entry's scrap items into the scrap warehouse, the finished good's cost less
 * the scrap's value). A job's waste, entered at its steps by reason, weighs what its paper weighs: a unit at a step is
 * the job's paper weight over that step's planned quantity (a printing sheet, a piece). Its receipts post the waste of
 * the steps since the receipt before into the plant's scrap yard at the scrap item's rate a Kg; a Scrap Sale sells it
 */
@Injectable()
export class ScrapService {
  constructor(
    private readonly docs: DocumentService,
    private readonly settings: SettingsService,
    private readonly org: OrgService,
    private readonly items: ItemsService,
    private readonly cards: JobCardService,
    private readonly ledger: StockLedgerService,
  ) {}

  /** The scrap item (the setting's; none yet: "Paper scrap" in Kg, made now and kept in the setting) and its rate a Kg */
  async item(ctx: Ctx) {
    let id = (await this.settings.get<string | null>(ctx, SCRAP_ITEM, {})).value ?? null;
    if (id) {
      const [found] = await ctx.tx.select({ id: items.id }).from(items).where(eq(items.id, id)).limit(1);
      if (!found) id = null;
    }
    if (!id) {
      // One already added by hand is taken (an item's name is once per type)
      const [named] = await ctx.tx.select({ id: items.id }).from(items).where(and(eq(items.itemType, 'other'), eq(items.status, 1), sql`lower(trim(${items.name})) = 'paper scrap'`)).limit(1);
      const made = named ?? await this.items.create(ctx, { itemType: 'other', name: 'Paper scrap', stockUom: 'Kg' } as never);
      id = made.id as string;
      await this.settings.set(ctx, SCRAP_ITEM, id);
    }
    const [it] = await ctx.tx.select({ id: items.id, name: items.name, uom: items.stockUom, rate: items.rate, rateUom: items.rateUom }).from(items).where(eq(items.id, id as string)).limit(1);
    const perRateUnit = it.rateUom && it.rateUom !== it.uom ? await this.items.toStockUnits(ctx, it.id, 1, it.rateUom).catch(() => 1) : 1;
    return { id: it.id, name: it.name, uom: it.uom, rate: it.rate ? q4(Number(it.rate) / (perRateUnit || 1)) : 0 };
  }

  /** What one sheet of the job's paper weighs, in Kg (none: its paper has no size and GSM) */
  private async paperSheetKg(ctx: Ctx, paperItemId: string) {
    const perKg = await this.items.toStockUnits(ctx, paperItemId, 1, 'Kg').catch(() => 0);
    return perKg > 0 ? 1 / perKg : 0;
  }

  /**
   * The job's waste so far by weight (its steps' live entries: waste and what a final entry did not account for; not
   * what was thrown away or never came back from a job worker), and
   * what its receipts posted of it: what a receipt now would post
   */
  async estimate(ctx: Ctx, cardId: string) {
    const card = await this.cards.get(ctx, cardId);
    const sheetKg = await this.paperSheetKg(ctx, card.paperItemId);
    // Not with us, so not in the scrap yard (owner 2026-12-04): what a job work Rejection Note made Waste (thrown away;
    // its entry is the step's waste) and what a job worker never sent back (a Subcontracting Receipt's Short). An
    // in-house note (owner 2026-12-13) made no entry: its Scrap goes into the yard with the rest, its Waste does not
    const steps = (await ctx.tx.execute<{ planned_in: string; waste: string }>(sql`
      select o.planned_in, greatest(0, coalesce(sum(e.waste + e.not_accounted), 0)
        - coalesce((select sum(n.waste) from rejection_notes n join documents nd on nd.id = n.id where n.opc_id = o.id and nd.status = 'submitted' and n.check_id is null), 0)
        + coalesce((select sum(n.scrap) from rejection_notes n join documents nd on nd.id = n.id where n.opc_id = o.id and nd.status = 'submitted' and n.check_id is not null), 0)
        - coalesce((select sum(i.short_qty) from subcontracting_receipt_items i join documents rd on rd.id = i.receipt_id join job_work_challans c on c.id = i.challan_id
            where c.opc_id = o.id and rd.status = 'completed'), 0)) as waste
      from operation_cards o join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null
      left join operation_card_rows e on e.card_id = o.id and e.reversed_at is null
      where o.card_id = ${cardId} and o.kind = 'step' group by o.id, o.planned_in`)).rows;
    const paperKg = card.paperSheets * sheetKg;
    const totalKg = q3(steps.reduce((t, s) => t + (Number(s.planned_in) > 0 ? (Number(s.waste) * paperKg) / Number(s.planned_in) : 0), 0));
    const [{ counted }] = (await ctx.tx.execute<{ counted: string }>(sql`
      select coalesce(sum(r.scrap_counted_kg), 0) as counted from production_receipts r join documents d on d.id = r.id where r.card_id = ${cardId} and d.status <> 'cancelled'`)).rows;
    return { totalKg, newKg: q3(Math.max(0, totalKg - Number(counted))), weighable: sheetKg > 0 };
  }

  /** A receipt's scrap into the plant's scrap yard: `kg` (weighed, or the estimate) at the scrap item's rate */
  async post(ctx: Ctx, input: { plantId: string; receiptId: string; label: string; postingDate: string; kg: number }) {
    if (!(input.kg > 0)) return { docId: null, value: 0, kg: 0 };
    const it = await this.item(ctx);
    const yard = (await this.org.manufacturingPlaces(ctx, input.plantId)).scrap;
    const doc = await this.ledger.post(ctx, {
      postingDate: input.postingDate, reference: { docId: input.receiptId }, idempotencyKey: `PRD:${input.receiptId}:scrap`, reason: `${input.label}: its steps' waste into the scrap yard`,
      // The receipt's scrap has no line of its own: the receipt (PRD; not imported: production-receipt.service imports
      // this one) is its source
      lines: [{ movementType: 'scrap_receipt', itemId: it.id, storageLocationId: yard.id, quantity: q3(input.kg), rate: it.rate, source: { docType: 'PRD', lineId: input.receiptId } }],
    }, { fromDocument: true });
    return { docId: doc.id, value: q4(input.kg * it.rate), kg: q3(input.kg) };
  }

  /** The scrap yards of the plants: their lots now, and the sales, newest first */
  async yard(ctx: Ctx, plantIds: string[]) {
    if (!plantIds.length) return { lots: [], sales: [], received: [] };
    const lots = await ctx.tx.select({ itemId: stockBalances.itemId, itemName: items.name, uom: items.stockUom, location: storageLocations.name, plantId: storageLocations.plantId, quantity: stockBalances.quantity, value: stockBalances.value })
      .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId))
      .where(and(eq(storageLocations.kind, 'scrap'), inArray(storageLocations.plantId, plantIds), sql`${stockBalances.quantity} > 0`)).orderBy(asc(items.name));
    const sales = await ctx.tx.select({ id: scrapSales.id }).from(scrapSales).innerJoin(documents, eq(documents.id, scrapSales.id))
      .where(inArray(scrapSales.plantId, plantIds)).orderBy(desc(scrapSales.saleDate), desc(documents.createdAt)).limit(100);
    const received = (await ctx.tx.execute<{ id: string; number: string; job: string; receipt_date: string; scrap_kg: string; scrap_value: string }>(sql`
      select r.id, d.number, (select number from documents jd where jd.id = r.card_id) as job, r.receipt_date, r.scrap_kg, r.scrap_value
      from production_receipts r join documents d on d.id = r.id where r.plant_id in ${plantIds} and d.status <> 'cancelled' and r.scrap_kg > 0 order by r.created_at desc limit 50`)).rows;
    return {
      lots: lots.map((l) => ({ ...l, quantity: Number(l.quantity), value: Number(l.value) })),
      sales: await Promise.all(sales.map((s) => this.get(ctx, s.id))),
      received: received.map((r) => ({ id: r.id, number: r.number, jobNumber: r.job, receiptDate: r.receipt_date, kg: Number(r.scrap_kg), value: Number(r.scrap_value) })),
    };
  }

  /** A Scrap Sale: { plantId, buyer, saleDate?, vehicleNo?, note?, lines: [{ itemId, quantity, rate }] } out of the plant's scrap yard */
  async sell(ctx: Ctx, input: { plantId: string; buyer?: string | null; saleDate?: string | null; vehicleNo?: string | null; note?: string | null; lines?: { itemId?: string; quantity?: number; rate?: number }[] }) {
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, input.plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    const buyer = String(input.buyer ?? '').trim();
    if (!buyer) throw new DomainError('Who buys it? (the buyer)', 422);
    const today = localToday(plant.timeZone);
    const saleDate = String(input.saleDate || today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate) || saleDate > today) throw new DomainError(`The sale date is a date like ${today}, not in the future`, 422);
    // A blank or 0 line is left out; a word or a negative is refused, never dropped
    const lines = (input.lines ?? []).filter((l) => !(l?.quantity === undefined || l?.quantity === null || (l.quantity as unknown) === '' || Number(l.quantity) === 0));
    if (!lines.length) throw new DomainError('Enter what is sold', 422);
    const yard = (await this.org.manufacturingPlaces(ctx, plant.id)).scrap;
    for (const [i, l] of lines.entries()) {
      if (!(Number.isFinite(Number(l.quantity)) && Number(l.quantity) > 0)) throw new DomainError(`Line ${i + 1}: the quantity is a number more than 0`, 422);
      // The price is asked, never taken as 0 when left blank
      if (l.rate === undefined || l.rate === null || (l.rate as unknown) === '' || !(Number(l.rate) >= 0)) throw new DomainError(`Line ${i + 1}: the price is 0 or more`, 422);
      const [lot] = await ctx.tx.select({ quantity: stockBalances.quantity, name: items.name }).from(stockBalances).innerJoin(items, eq(items.id, stockBalances.itemId))
        .where(and(eq(stockBalances.storageLocationId, yard.id), eq(stockBalances.itemId, l.itemId as string), eq(stockBalances.stockType, 'unrestricted'))).limit(1);
      if (!lot || q3(Number(l.quantity) - Number(lot.quantity)) > 0) throw new DomainError(`Line ${i + 1}: only ${Number(lot?.quantity ?? 0)} of ${lot?.name ?? 'that item'} is in the scrap yard`, 422);
    }
    const id = randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: SCS, companyId: plant.companyId, plantId: plant.id });
    // Each sale line's id, known before its posting: its source line
    const lineIds = lines.map(() => randomUUID());
    const doc = await this.ledger.post(ctx, {
      postingDate: saleDate, reference: { docId: id }, idempotencyKey: `SCS:${id}:out`, reason: `${reg.label}: scrap sold to ${buyer}`,
      lines: lines.map((l, i) => ({ movementType: 'scrap_sale', itemId: l.itemId as string, storageLocationId: yard.id, quantity: q3(Number(l.quantity)), source: { docType: SCS, lineId: lineIds[i] } })),
    }, { fromDocument: true });
    await ctx.tx.insert(scrapSales).values({ id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, buyer: buyer.slice(0, 200), saleDate, vehicleNo: input.vehicleNo?.trim().toUpperCase() || null, note: input.note?.trim() || null, materialDocId: doc.id, createdBy: ctx.userId });
    for (const [i, l] of lines.entries()) {
      const book = -doc.movements.filter((m) => m.itemId === l.itemId).reduce((t, m) => t + m.value, 0);
      await ctx.tx.insert(scrapSaleLines).values({ id: lineIds[i], tenantId: ctx.tenantId, saleId: id, lineNo: i + 1, itemId: l.itemId as string, quantity: String(q3(Number(l.quantity))), rate: String(Number(l.rate)), bookValue: String(q4(book)) });
    }
    return this.get(ctx, id);
  }

  /** A sale cancelled with a reason: its scrap back in the yard */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the sale is cancelled (at least ${MIN_REASON} characters)`, 422);
    const sale = await this.get(ctx, id);
    if (sale.status === 'cancelled') throw new DomainError(`${sale.number} is already cancelled`, 409);
    if (sale.materialDocId) await this.ledger.reverse(ctx, sale.materialDocId, `${sale.number} cancelled: ${why}`, { fromDocument: true });
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [s] = await ctx.tx.select().from(scrapSales).where(eq(scrapSales.id, id)).limit(1);
    if (!s) throw new DomainError('Scrap Sale not found', 404);
    const lines = await ctx.tx.select({ l: scrapSaleLines, itemName: items.name, uom: items.stockUom }).from(scrapSaleLines).innerJoin(items, eq(items.id, scrapSaleLines.itemId))
      .where(eq(scrapSaleLines.saleId, id)).orderBy(asc(scrapSaleLines.lineNo));
    const out = lines.map(({ l, itemName, uom }) => ({ lineNo: l.lineNo, itemId: l.itemId, itemName, uom, quantity: Number(l.quantity), rate: Number(l.rate), amount: q4(Number(l.quantity) * Number(l.rate)), bookValue: Number(l.bookValue) }));
    return {
      id, number: doc.label, status: doc.status, plantId: s.plantId, buyer: s.buyer, saleDate: s.saleDate, vehicleNo: s.vehicleNo, note: s.note, materialDocId: s.materialDocId, lines: out,
      amount: q4(out.reduce((t, l) => t + l.amount, 0)), bookValue: q4(out.reduce((t, l) => t + l.bookValue, 0)), at: s.createdAt,
    };
  }
}
