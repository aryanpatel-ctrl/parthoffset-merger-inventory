import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { localToday } from '../../common/local-dates';
import { paged } from '../../common/paging';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { clients, companies, documents, items, plants, scrapNotes, scrapSales, stockBalances, storageLocations, workOrders } from '../../db/schema';
import { qualified } from '../../db/sql-helpers';
import { ItemsService } from '../masters/items.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { JobDetailsService } from './job-details.service';
import { SCRAP_ITEM, SCRAP_NOTE, SCRAP_SALE, WORK_ORDER } from './manufacturing-types';
import { runKey, runsOf } from './shop-floor-reads';
import { WorkOrderService } from './work-order.service';
import { ReusableWasteService } from './reusable-waste.service';

/** theirs: a job of mixed papers whose bin holds the customer's own scrap */
export interface ScrapNoteInput { theirs?: unknown; woId?: string | null; plantId?: string | null; itemId?: string | null; quantity?: unknown; noteDate?: unknown; note?: unknown }
export interface ScrapSaleInput { plantId?: string | null; itemId?: string | null; buyer?: unknown; quantity?: unknown; rate?: unknown; saleDate?: unknown; vehicleNo?: unknown; note?: unknown }

const q3 = (n: number) => Math.round(n * 1000) / 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Square inches to square metres */
const IN2_M2 = 0.00064516;
const sizeOf = (v: string | null | undefined) => {
  const m = /(\d+(?:\.\d+)?)\s*[x×X*]\s*(\d+(?:\.\d+)?)/.exec(String(v ?? ''));
  return m && Number(m[1]) > 0 && Number(m[2]) > 0 ? Number(m[1]) * Number(m[2]) : null;
};

/**
 * What one unit of a job's work weighs in Kg, from its paper's size and GSM (pure): a paper sheet as bought, a printing
 * sheet (the paper cut into `paperCut`), a piece (a printing sheet over its ups). Null: the paper's size or GSM is not known
 */
export const unitKg = (f: { paperAreaIn2: number | null; gsm: number | null; paperCut: number; ups: number }, unit: string): number | null => {
  if (!f.paperAreaIn2 || !f.gsm) return null;
  const paper = (f.paperAreaIn2 * IN2_M2 * f.gsm) / 1000;
  const sheet = paper / Math.max(1, f.paperCut);
  return unit === 'paper sheets' ? paper : unit === 'sheets' ? sheet : sheet / Math.max(1, f.ups);
};

/**
 * Scrap as stock (the architecture flow: scrap declaration → scrap location stock → scrap ledger → scrap sale;
 * migration 0366). A work order's waste and scrap sheets are counts on the floor; a Scrap Note turns them into stock:
 * what the bin weighed goes into the plant's scrap yard as the scrap item (its estimate, from the paper's size and GSM,
 * kept beside it). Scrap from elsewhere (old plates, damaged board) is declared the same way without a work order. A
 * Scrap Sale takes it out to a buyer. Both post through the stock ledger at once and are cancelled with why (their
 * posting reversed), never edited. Scrap of a customer's own paper stays that customer's (owner 2027-01-01): it is kept
 * apart as their item and only given back, never sold. Nothing is declared by itself: each is a button
 */
@Injectable()
export class ScrapService {
  constructor(
    private readonly docs: DocumentService,
    private readonly settings: SettingsService,
    private readonly org: OrgService,
    private readonly items: ItemsService,
    private readonly ledger: StockLedgerService,
    private readonly workOrders: WorkOrderService,
    private readonly details: JobDetailsService,
    private readonly reusable: ReusableWasteService,
  ) {}

  /** The default scrap item (the setting's; none yet: "Paper scrap" in Kg, made now and kept in the setting) */
  async defaultItem(ctx: Ctx) {
    let id = (await this.settings.get<string | null>(ctx, SCRAP_ITEM, {})).value ?? null;
    if (id) {
      const [found] = await ctx.tx.select({ id: items.id }).from(items).where(eq(items.id, id)).limit(1);
      if (!found) id = null;
    }
    if (!id) {
      const [named] = await ctx.tx.select({ id: items.id }).from(items).where(and(eq(items.itemType, 'other'), sql`lower(${items.name}) = 'paper scrap'`)).limit(1);
      id = named?.id ?? (await this.items.create(ctx, { itemType: 'other', name: 'Paper scrap', stockUom: 'Kg' } as never)).id as string;
      await this.settings.set(ctx, SCRAP_ITEM, id);
    }
    return this.itemOf(ctx, id as string);
  }

  private async itemOf(ctx: Ctx, id: string) {
    const [it] = await ctx.tx.select({ id: items.id, name: items.name, uom: items.stockUom, status: items.status, itemType: items.itemType, ownerClientId: items.ownerClientId, owner: clients.name }).from(items).leftJoin(clients, eq(clients.id, items.ownerClientId)).where(eq(items.id, id)).limit(1);
    if (!it) throw new DomainError('Scrap item not found', 404);
    if (it.itemType === 'finished') throw new DomainError(`${it.name} is a finished goods item: scrap is kept as a scrap item (Paper scrap, or another of Master › Item)`, 422);
    return it;
  }

  /**
   * Whose a work order's scrap is (owner 2027-01-01): it used a customer's own paper whose scrap is the customer's. all:
   * every paper it was given is; else the bin may hold either. Null: the scrap is ours
   */
  async ownerOf(ctx: Ctx, woId: string) {
    const rows = (await ctx.tx.execute<{ client_id: string | null; name: string | null; theirs: boolean }>(sql`
      select distinct i.owner_client_id as client_id, c.name, coalesce(i.scrap_owner = 'customer', false) as theirs from mr_lines l join material_requisitions m on m.id = l.mr_id join items i on i.id = l.item_id
        left join clients c on c.id = i.owner_client_id where m.job_doc_id = ${woId} and i.item_type = 'paper' and l.issued_qty > 0`)).rows;
    const own = rows.find((r) => r.theirs);
    return own ? { clientId: own.client_id as string, name: own.name as string, all: rows.every((r) => r.theirs) } : null;
  }

  /** The item a customer's own scrap is kept as ("Paper scrap, Cipla"): found, or made now */
  private async customerItem(ctx: Ctx, owner: { clientId: string; name: string }) {
    const [had] = await ctx.tx.select({ id: items.id }).from(items).where(and(eq(items.ownerClientId, owner.clientId), eq(items.itemType, 'other'))).limit(1);
    const id = had?.id ?? (await this.items.create(ctx, { itemType: 'other', name: `Paper scrap, ${owner.name}`, stockUom: 'Kg', reason: 'The customer\'s own scrap' } as never)).id as string;
    await this.items.ownedBy(ctx, id, owner.clientId, 'customer');
    return this.itemOf(ctx, id);
  }

  private async plantOf(ctx: Ctx, plantId: string | null | undefined) {
    const rows = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId))
      .where(plantId ? eq(plants.id, plantId) : undefined).orderBy(asc(plants.code)).limit(2);
    if (!rows.length) throw new DomainError('Plant not found', 404);
    if (!plantId && rows.length > 1) throw new DomainError('Choose the plant', 422);
    return rows[0];
  }

  private dayOf(v: unknown, zone: string, what: string) {
    const today = localToday(zone);
    const d = typeof v === 'string' && v.trim() ? v.trim().slice(0, 10) : today;
    if (!DAY.test(d) || Number.isNaN(Date.parse(d)) || d > today) throw new DomainError(`${what} is a day like ${today}, not in the future`, 422);
    return d;
  }

  private qtyOf(v: unknown, what: string) {
    const n = Number(v);
    if (!(n > 0) || !Number.isFinite(n)) throw new DomainError(`${what}: a weight above 0`, 422);
    if (n > 1_000_000) throw new DomainError(`${what} is too much to be right`, 422);
    return q3(n);
  }

  private noteOf(v: unknown) {
    const t = typeof v === 'string' ? v.trim() : '';
    if (t.length > 500) throw new DomainError('The note is at most 500 characters', 422);
    return t || null;
  }

  /**
   * A work order's waste and scrap by weight: each operation's waste (its Make Ready's sheets with it) and scrap, in its
   * own unit, at what that unit weighs; what its Scrap Notes declared so far; what is left to declare. weighable false:
   * its paper has no size or GSM, so nothing can be worked out (the bin's weight is typed all the same)
   */
  async estimate(ctx: Ctx, woId: string) {
    const view = await this.workOrders.get(ctx, woId);
    let f: Parameters<typeof unitKg>[0] = { paperAreaIn2: null, gsm: null, paperCut: 1, ups: 1 };
    try {
      const d = await this.details.of(ctx, view.jobSheetId);
      const plan = await this.details.sheetPlan(ctx, view.jobPlanId);
      f = {
        paperAreaIn2: sizeOf(d.paper.sizeIn), gsm: [d.paper.gsm, ...d.products.map((p) => p.gsm)].map((g) => Number(g)).find((g) => g > 0) ?? null,
        paperCut: Number(plan.paperCut) || 1, ups: Number(d.ups) || 1,
      };
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
    }
    const runs = await runsOf(ctx, [woId]);
    // What QC rejected is scrap too (its decisions' scrap, and the Sorting it rejected), as Time and Waste counts it
    // The Sorting pieces found bad when checked (Blanking) are waste
    const byQc = new Map((await ctx.tx.execute<{ seq: number; scrap: number; bad: number }>(sql`
      select r.seq, coalesce((select sum(x.sorting_bad) from work_order_outputs x where x.run_id = r.id and x.cancelled_at is null), 0)::int as bad, (coalesce((select sum(d.scrap_qty) from work_order_qc_decisions d where d.run_id = r.id and d.cancelled_at is null), 0)
        + coalesce((select sum(i.sorting_rejected_qty) from work_order_inspections i where i.run_id = r.id and i.cancelled_at is null), 0))::int as scrap
      from work_order_runs r where r.wo_id = ${woId}`)).rows.map((r) => [r.seq, { scrap: Number(r.scrap), bad: Number(r.bad) }]));
    // Reusable waste is not scrap (owner 2027-01-01): what is still there stays in its stock, what another job's Make Ready
    // took or went out with a job work order is not in this job's bin; what this job's Make Ready took of another job's is
    const lots = await this.reusable.ofWorkOrder(ctx, woId);
    const moved = new Map((await ctx.tx.execute<{ seq: number; away: number; taken: number }>(sql`
      select r.seq,
        coalesce((select sum(u.quantity) from work_order_make_ready_uses u join work_order_runs ur on ur.id = u.run_id where u.from_wo_id = r.wo_id and u.from_seq = r.seq and ur.wo_id <> r.wo_id), 0)::int as away,
        coalesce((select sum(u.quantity) from work_order_make_ready_uses u where u.run_id = r.id and u.from_wo_id is not null and u.from_wo_id <> r.wo_id), 0)::int as taken
      from work_order_runs r where r.wo_id = ${woId}`)).rows.map((r) => [Number(r.seq), { away: Number(r.away), taken: Number(r.taken) }]));
    const lines = view.operations.map((o) => {
      const run = runs.get(runKey(woId, o.seq)) as (ReturnType<typeof runs.get> & { scrap?: number }) | undefined;
      const lot = o.outUnit === 'pcs' ? undefined : lots.get(o.seq);
      const reusable = Math.max(0, lot?.there ?? 0);
      const gone = reusable + (lot ? Math.max(0, lot.atJobWork) + lot.usedOutside : 0) + (moved.get(o.seq)?.away ?? 0);
      const scrap = Math.max(0, (run?.scrap ?? 0) + (byQc.get(o.seq)?.scrap ?? 0) - gone) + (moved.get(o.seq)?.taken ?? 0);
      const waste = (run?.waste ?? 0) + (byQc.get(o.seq)?.bad ?? 0);
      const count = waste + scrap;
      const each = unitKg(f, o.outUnit);
      return { seq: o.seq, label: o.label, waste, scrap, reusable, unit: o.outUnit, kg: each === null ? null : q3(count * each) };
    }).filter((l) => l.waste + l.scrap + l.reusable > 0);
    const weighable = unitKg(f, 'sheets') !== null;
    const totalKg = weighable ? q3(lines.reduce((t, l) => t + (l.kg ?? 0), 0)) : null;
    const [{ declared }] = (await ctx.tx.execute<{ declared: string }>(sql`
      select coalesce(sum(n.quantity), 0) as declared from scrap_notes n join documents d on d.id = n.id where n.wo_id = ${woId} and d.status <> 'cancelled'`)).rows;
    const declaredKg = q3(Number(declared));
    return { woId, woNumber: view.number, owner: await this.ownerOf(ctx, woId), weighable, lines, totalKg, declaredKg, leftKg: totalKg === null ? null : q3(Math.max(0, totalKg - declaredKg)) };
  }

  /** A Scrap Note { woId? | plantId?, itemId?, quantity (what the bin weighed), noteDate?, note? }: posted into the scrap yard at once */
  async declare(ctx: Ctx, input: ScrapNoteInput) {
    const wo = input.woId ? (await ctx.tx.select({ id: workOrders.id, plantId: workOrders.plantId }).from(workOrders).where(eq(workOrders.id, input.woId)).limit(1))[0] : null;
    if (input.woId && !wo) throw new DomainError('Work order not found', 404);
    const plant = await this.plantOf(ctx, wo?.plantId ?? input.plantId);
    // A customer's own paper: its scrap is theirs; of mixed papers the one declaring says which bin it is
    const own = wo ? await this.ownerOf(ctx, wo.id) : null;
    const theirs = !!own && (own.all || input.theirs === true || (input.theirs === undefined && !input.itemId));
    const item = theirs ? await this.customerItem(ctx, own) : input.itemId ? await this.itemOf(ctx, input.itemId) : await this.defaultItem(ctx);
    if (wo && !theirs && item.ownerClientId) throw new DomainError(`${item.name} is a customer's own: this job's scrap is not`, 422);
    if (item.status !== 1) throw new DomainError(`${item.name} is inactive (Master › Item)`, 422);
    const quantity = this.qtyOf(input.quantity, 'What the scrap weighs');
    const noteDate = this.dayOf(input.noteDate, plant.timeZone, 'The day');
    const note = this.noteOf(input.note);
    if (!wo && !note) throw new DomainError('Say what scrap it is (it comes from no work order)', 422);
    const est = wo ? await this.estimate(ctx, wo.id) : null;
    const yard = (await this.org.manufacturingPlaces(ctx, plant.id)).scrap;
    const id = randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: SCRAP_NOTE, companyId: plant.companyId, plantId: plant.id, ...(wo ? { from: { id: wo.id, relation: 'scrap' } } : {}) });
    // No cost on manufacturing for now (owner 2026-11-17): the scrap comes in at no value; a sale's price is its own
    const posted = await this.ledger.post(ctx, {
      postingDate: noteDate, reference: { docId: id }, idempotencyKey: `SCN:${id}:in`, reason: `${reg.label}: ${est ? `${est.woNumber} waste` : note} into the scrap yard`,
      lines: [{ movementType: 'scrap_receipt', itemId: item.id, storageLocationId: yard.id, quantity, rate: 0 }],
    }, { fromDocument: true });
    await ctx.tx.insert(scrapNotes).values({
      id, tenantId: ctx.tenantId, plantId: plant.id, woId: wo?.id ?? null, itemId: item.id, noteDate, quantity: String(quantity),
      estimatedQty: est?.leftKg === null || est?.leftKg === undefined ? null : String(est.leftKg), note, materialDocId: posted.id, createdBy: ctx.userId,
    });
    return this.note(ctx, id);
  }

  /** A Scrap Sale { plantId?, itemId?, buyer, quantity, rate?, saleDate?, vehicleNo?, note? } out of the plant's scrap yard */
  async sell(ctx: Ctx, input: ScrapSaleInput) {
    const plant = await this.plantOf(ctx, input.plantId);
    const item = input.itemId ? await this.itemOf(ctx, input.itemId) : await this.defaultItem(ctx);
    // A customer's own scrap goes back to that customer, at no price
    const back = item.ownerClientId ? item.owner : null;
    const buyer = (typeof input.buyer === 'string' ? input.buyer.trim() : '') || back || '';
    if (back && buyer.toLowerCase() !== back.toLowerCase()) throw new DomainError(`${item.name} belongs to ${back}: it goes back to them, it can't be sold to ${buyer}`, 422);
    if (!buyer) throw new DomainError('Who buys it? (the buyer)', 422);
    if (buyer.length > 200) throw new DomainError('The buyer is at most 200 characters', 422);
    const quantity = this.qtyOf(input.quantity, 'What is sold');
    const rate = input.rate === undefined || input.rate === null || input.rate === '' ? 0 : Number(input.rate);
    if (!(rate >= 0) || !Number.isFinite(rate)) throw new DomainError('The price is 0 or more', 422);
    if (back && rate > 0) throw new DomainError(`${item.name} belongs to ${back}: it goes back to them at no price`, 422);
    const saleDate = this.dayOf(input.saleDate, plant.timeZone, 'The sale day');
    const yard = (await this.org.manufacturingPlaces(ctx, plant.id)).scrap;
    const [lot] = await ctx.tx.select({ quantity: sql<string>`coalesce(sum(${stockBalances.quantity}), 0)` }).from(stockBalances)
      .where(and(eq(stockBalances.storageLocationId, yard.id), eq(stockBalances.itemId, item.id), eq(stockBalances.stockType, 'unrestricted'), eq(stockBalances.specialStock, '')));
    const there = q3(Number(lot?.quantity ?? 0));
    if (quantity > there) throw new DomainError(`Only ${there} ${item.uom} of ${item.name} ${there === 1 ? 'is' : 'are'} in the scrap yard (${quantity} given)`, 422);
    const vehicle = typeof input.vehicleNo === 'string' ? input.vehicleNo.trim().toUpperCase().slice(0, 30) : '';
    const id = randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: SCRAP_SALE, companyId: plant.companyId, plantId: plant.id });
    const posted = await this.ledger.post(ctx, {
      postingDate: saleDate, reference: { docId: id }, idempotencyKey: `SCS:${id}:out`, reason: `${reg.label}: scrap ${back ? 'given back' : 'sold'} to ${buyer}`,
      lines: [{ movementType: 'scrap_sale', itemId: item.id, storageLocationId: yard.id, quantity }],
    }, { fromDocument: true });
    await ctx.tx.insert(scrapSales).values({
      id, tenantId: ctx.tenantId, plantId: plant.id, itemId: item.id, buyer, saleDate, quantity: String(quantity), rate: String(rate), vehicleNo: vehicle || null,
      note: this.noteOf(input.note), materialDocId: posted.id, createdBy: ctx.userId,
    });
    return this.sale(ctx, id);
  }

  /** A note or a sale cancelled with why: its posting reversed (a note's scrap already sold is refused by the ledger: nothing goes below zero) */
  async cancel(ctx: Ctx, kind: 'note' | 'sale', id: string, reason: unknown) {
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    const row = kind === 'note' ? await this.note(ctx, id) : await this.sale(ctx, id);
    if (row.status === 'cancelled') throw new DomainError(`${row.number} is cancelled already`, 409);
    if (row.materialDocId) await this.ledger.reverse(ctx, row.materialDocId, `${row.number} cancelled: ${why}`, { fromDocument: true });
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return kind === 'note' ? this.note(ctx, id) : this.sale(ctx, id);
  }

  private async notes(ctx: Ctx, where?: ReturnType<typeof eq>) {
    const wo = sql<string | null>`(select w.number from documents w where w.id = ${qualified(scrapNotes.woId)})`;
    const rows = await ctx.tx.select({
      id: scrapNotes.id, number: documents.number, status: documents.status, plantId: scrapNotes.plantId, woId: scrapNotes.woId, woNumber: wo, itemId: scrapNotes.itemId, itemName: items.name, uom: items.stockUom,
      date: scrapNotes.noteDate, quantity: scrapNotes.quantity, estimatedQty: scrapNotes.estimatedQty, note: scrapNotes.note, materialDocId: scrapNotes.materialDocId, createdAt: scrapNotes.createdAt,
    }).from(scrapNotes).innerJoin(documents, eq(documents.id, scrapNotes.id)).innerJoin(items, eq(items.id, scrapNotes.itemId)).where(and(where, inPlants(ctx, scrapNotes.plantId))).orderBy(desc(scrapNotes.createdAt));
    return rows.map((r) => ({
      ...r, kind: 'note' as const, number: this.docs.labelOf(SCRAP_NOTE, r.number), woNumber: r.woNumber ? this.docs.labelOf(WORK_ORDER, r.woNumber) : null,
      quantity: Number(r.quantity), estimatedQty: r.estimatedQty === null ? null : Number(r.estimatedQty), statusWord: r.status === 'cancelled' ? 'Cancelled' : 'In the yard',
      party: null as string | null, rate: null as number | null, vehicleNo: null as string | null,
    }));
  }

  private async sales(ctx: Ctx, where?: ReturnType<typeof eq>) {
    const rows = await ctx.tx.select({
      id: scrapSales.id, number: documents.number, status: documents.status, plantId: scrapSales.plantId, itemId: scrapSales.itemId, itemName: items.name, uom: items.stockUom,
      date: scrapSales.saleDate, quantity: scrapSales.quantity, rate: scrapSales.rate, party: scrapSales.buyer, ownerClientId: items.ownerClientId, vehicleNo: scrapSales.vehicleNo, note: scrapSales.note,
      materialDocId: scrapSales.materialDocId, createdAt: scrapSales.createdAt,
    }).from(scrapSales).innerJoin(documents, eq(documents.id, scrapSales.id)).innerJoin(items, eq(items.id, scrapSales.itemId)).where(and(where, inPlants(ctx, scrapSales.plantId))).orderBy(desc(scrapSales.createdAt));
    return rows.map((r) => ({
      ...r, kind: 'sale' as const, number: this.docs.labelOf(SCRAP_SALE, r.number), quantity: Number(r.quantity), rate: Number(r.rate), givenBack: !!r.ownerClientId, statusWord: r.status === 'cancelled' ? 'Cancelled' : r.ownerClientId ? 'Given back' : 'Sold',
      woId: null as string | null, woNumber: null as string | null, estimatedQty: null as number | null,
    }));
  }

  async note(ctx: Ctx, id: string) {
    const [r] = await this.notes(ctx, eq(scrapNotes.id, id));
    if (!r) throw new DomainError('Scrap Note not found', 404);
    return r;
  }

  async sale(ctx: Ctx, id: string) {
    const [r] = await this.sales(ctx, eq(scrapSales.id, id));
    if (!r) throw new DomainError('Scrap Sale not found', 404);
    return r;
  }

  /** What is in the scrap yards now, by item */
  async stock(ctx: Ctx) {
    const rows = await ctx.tx.select({ itemId: stockBalances.itemId, itemName: items.name, uom: items.stockUom, owner: clients.name, plantId: storageLocations.plantId, quantity: sql<string>`sum(${stockBalances.quantity})` })
      .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId)).leftJoin(clients, eq(clients.id, items.ownerClientId))
      .where(and(eq(storageLocations.kind, 'scrap'), eq(stockBalances.specialStock, ''), inPlants(ctx, storageLocations.plantId))).groupBy(stockBalances.itemId, items.name, items.stockUom, clients.name, storageLocations.plantId)
      .having(sql`sum(${stockBalances.quantity}) > 0`).orderBy(asc(items.name));
    return rows.map((r) => ({ ...r, quantity: q3(Number(r.quantity)) }));
  }

  /**
   * The Scrap Yard's list: ?tab= in (Scrap Notes) / out (Scrap Sales) / cancelled, a word of a number, work order, buyer
   * or note; the newest first. With what is in the yard now and each tab's count
   */
  async list(ctx: Ctx, query: { tab?: string | null; q?: string | null; woId?: string | null; page?: number; limit?: number }) {
    const all = [...(await this.notes(ctx)), ...(await this.sales(ctx))].filter((r) => !query.woId || r.woId === query.woId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const tabOf = (r: (typeof all)[number]) => (r.status === 'cancelled' ? 'cancelled' : r.kind === 'note' ? 'in' : 'out');
    const word = query.q?.trim().toLowerCase();
    const tab = ['in', 'out', 'cancelled'].find((t) => t === query.tab);
    const filtered = all.filter((r) => (!tab || tabOf(r) === tab) && (!word || [r.number, r.woNumber, r.party, r.note, r.itemName].some((x) => String(x ?? '').toLowerCase().includes(word))));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const counts: Record<string, number> = { all: all.length, in: 0, out: 0, cancelled: 0 };
    for (const r of all) counts[tabOf(r)] += 1;
    return { ...paged(filtered.slice((page - 1) * limit, page * limit), filtered.length, { page, limit }), counts, stock: await this.stock(ctx) };
  }

  /** What the forms offer: the scrap items (the default, those in a yard now, the other "other" items named scrap) */
  async options(ctx: Ctx) {
    const base = await this.defaultItem(ctx);
    const inYard = (await this.stock(ctx)).map((s) => s.itemId);
    const named = await ctx.tx.select({ id: items.id }).from(items).where(and(eq(items.itemType, 'other'), eq(items.status, 1), sql`${items.name} ilike '%scrap%'`));
    const ids = [...new Set([base.id, ...inYard, ...named.map((n) => n.id)])];
    const list = await ctx.tx.select({ id: items.id, name: items.name, uom: items.stockUom, owner: clients.name }).from(items).leftJoin(clients, eq(clients.id, items.ownerClientId)).where(inArray(items.id, ids)).orderBy(asc(items.name));
    return { items: list, defaultItemId: base.id, stock: await this.stock(ctx) };
  }
}
