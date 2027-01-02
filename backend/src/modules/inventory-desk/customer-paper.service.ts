import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Principal, assertCan, can } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { clients, customerPaperLines, customerPapers, items as itemsTable, plants, storageLocations } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { ReservationService } from '../stock/reservation.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { itemFacts, q3 } from './item-views';
import { RacksService } from './racks.service';

export const CP = 'CP';

export interface QcRowInput { lineId: string; matches?: unknown; damaged?: unknown }
interface PaperLine { lineId: string; pallet: string; quantity: number; matches: boolean | null; damaged: number; badHere: boolean }

/**
 * A customer's own paper (owner 2027-01-01): its own item, named for the customer, in stock at no value, offered only to
 * that customer's jobs (Material Needs, in place of the job's paper). It comes in without a PO, counted and checked as
 * any delivery; what no job needs goes back to the customer with a challan
 */
@Injectable()
export class CustomerPaperService {
  constructor(
    private readonly docs: DocumentService, private readonly items: ItemsService, private readonly ledger: StockLedgerService, private readonly reservations: ReservationService, private readonly racks: RacksService,
  ) {}

  private async org(ctx: Ctx, plantId: string) {
    const [p] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId));
    return { companyId: p.companyId, plantId };
  }

  /** Whose paper may come */
  async customers(ctx: Ctx) {
    return (await ctx.tx.execute<{ id: string; name: string }>(sql`select id, name from clients where status = 1 order by name`)).rows;
  }

  /** The customer's own item of a paper: found, or made now from that paper */
  async itemFor(ctx: Ctx, paperId: string, clientId: string, scrapOwner: 'customer' | 'us'): Promise<string> {
    const [paper] = await ctx.tx.select().from(itemsTable).where(eq(itemsTable.id, paperId)).limit(1);
    if (!paper || paper.itemType !== 'paper' || paper.hasVariants) throw new DomainError('Choose the paper', 422);
    if (paper.ownerClientId) {
      if (paper.ownerClientId !== clientId) throw new DomainError(`${paper.name} is another customer's own paper`, 422);
      return paper.id;
    }
    const [client] = await ctx.tx.select({ name: clients.name }).from(clients).where(eq(clients.id, clientId)).limit(1);
    if (!client) throw new DomainError('Choose the customer', 422);
    // Papers of one name differ in size, mill and finish: each is its own item, or sheets of two sizes would be one stock
    const a = (paper.attributes ?? {}) as Record<string, unknown>;
    const has = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
    const parts = [paper.name, Number(a.widthIn) > 0 && Number(a.lengthIn) > 0 ? `${has(a.widthIn)} × ${has(a.lengthIn)}` : '', ...[has(a.mill), has(a.finish)].filter((x) => x && !paper.name.toLowerCase().includes(x.toLowerCase()))];
    const name = `${parts.filter(Boolean).join(' - ')} (${client.name}'s own)`;
    const had = (await ctx.tx.execute<{ id: string }>(sql`select id from items where owner_client_id = ${clientId} and lower(name) = lower(${name}) limit 1`)).rows[0];
    if (had) {
      await this.items.ownedBy(ctx, had.id, clientId, scrapOwner);
      return had.id;
    }
    const made = await this.items.create(ctx, {
      itemType: 'paper', name, stockUom: paper.stockUom, hsnCode: paper.hsnCode, paperTypeId: paper.paperTypeId, itemGroupId: paper.itemGroupId, attributes: paper.attributes as Record<string, unknown>, reason: 'The customer\'s own paper, at Receiving',
    });
    await this.items.ownedBy(ctx, made.id, clientId, scrapOwner);
    return made.id;
  }

  async receive(ctx: Ctx, actor: Principal, plantId: string, input: { clientId: string; paperId: string; scrapOwner?: string; storageLocationId?: string; challanNo?: string; vehicleNo?: string; rows?: { challan?: unknown; counted: unknown }[] }) {
    const org = await this.org(ctx, plantId);
    assertCan(actor, 'grn_create', org, 'receive a customer\'s paper');
    const rows = (input.rows ?? []).map((r) => ({ counted: Number(r.counted || 0), challan: Number(r.challan || 0) })).filter((r) => r.counted > 0 || r.challan > 0);
    if (!rows.some((r) => r.counted > 0)) throw new DomainError('Enter the count first', 422);
    if (rows.some((r) => !Number.isInteger(r.counted) || r.counted < 0 || !(r.challan >= 0))) throw new DomainError('Sheets are counted in whole numbers', 422);
    if (!input.challanNo?.trim()) throw new DomainError('Enter the challan number', 422);
    const store = await this.store(ctx, plantId, input.storageLocationId);
    const itemId = await this.itemFor(ctx, input.paperId, input.clientId, input.scrapOwner === 'us' ? 'us' : 'customer');
    const id = randomUUID();
    const { label } = await this.docs.register(ctx, { id, docType: CP, ...org });
    await ctx.tx.insert(customerPapers).values({
      id, tenantId: ctx.tenantId, ...org, direction: 'receipt', clientId: input.clientId, itemId, storageLocationId: store, docDate: await this.ledger.checkPostingDate(ctx, { companyId: org.companyId, plantIds: [plantId] }, undefined), challanNo: input.challanNo.trim(),
      vehicleNo: input.vehicleNo?.trim() || null, challanQuantity: String(rows.reduce((t, r) => t + r.challan, 0)), createdBy: ctx.userId,
    });
    const pallets = rows.filter((r) => r.counted > 0);
    await ctx.tx.insert(customerPaperLines).values(pallets.map((r, i) => ({ tenantId: ctx.tenantId, paperId: id, lineNo: i + 1, batch: `${label}-P${i + 1}`, quantity: String(r.counted) })));
    return { id, number: label, pallets: pallets.length };
  }

  private async store(ctx: Ctx, plantId: string, given?: string) {
    const rows = await ctx.tx.select().from(storageLocations).where(eq(storageLocations.plantId, plantId));
    const stores = rows.filter((l) => l.kind === 'store' && l.status === 1 && !l.isGroup);
    const loc = given ? stores.find((l) => l.id === given) : stores.length === 1 ? stores[0] : undefined;
    if (!loc) throw new DomainError('Choose the store', 422);
    return loc.id;
  }

  private async get(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from customer_papers where id = ${id} for update`);
    const [h] = await ctx.tx.select().from(customerPapers).where(eq(customerPapers.id, id)).limit(1);
    if (!h) throw new DomainError('Not found', 404);
    const doc = await this.docs.get(ctx, id);
    const lines = (await ctx.tx.select().from(customerPaperLines).where(eq(customerPaperLines.paperId, id))).sort((a, b) => a.lineNo - b.lineNo);
    return { ...h, number: doc.label, status: doc.status, lines };
  }

  /** Every receipt and return, the newest first, with its pallets */
  async list(ctx: Ctx, plantId: string, o: { q?: string; status?: string; page?: number; limit?: number } = {}) {
    const like = `%${(o.q ?? '').trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const limit = Math.min(100, Math.max(1, Number(o.limit) || 20));
    const page = Math.max(1, Number(o.page) || 1);
    const toGive = sql`(d.status = 'done' and exists (select 1 from customer_paper_lines l where l.paper_id = p.id and l.damaged > 0 and l.bad_returned_at is null))`;
    const from = sql`from customer_papers p join documents d on d.id = p.id join clients c on c.id = p.client_id join items i on i.id = p.item_id where p.plant_id = ${plantId}
      and (d.number ilike ${like} or c.name ilike ${like} or i.name ilike ${like} or coalesce(p.challan_no, '') ilike ${like})
      and ${o.status === 'waiting_qc' ? sql`d.status = 'waiting_qc'` : o.status === 'to_give_back' ? toGive : sql`true`}`;
    const counts = (await ctx.tx.execute<{ waiting: number; give: number }>(sql`
      select count(*) filter (where d.status = 'waiting_qc')::int as waiting, count(*) filter (where ${toGive})::int as give from customer_papers p join documents d on d.id = p.id where p.plant_id = ${plantId}`)).rows[0];
    const total = (await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n ${from}`)).rows[0].n;
    const rows = (await ctx.tx.execute<{ id: string; number: string; status: string; direction: string; client: string; challan_no: string | null; vehicle_no: string | null; doc_date: string; item_id: string; lines: PaperLine[] }>(sql`
      select p.id, d.number, d.status, p.direction, c.name as client, p.challan_no, p.vehicle_no, p.doc_date::text, p.item_id,
        (select json_agg(json_build_object('lineId', l.id, 'pallet', l.batch, 'quantity', l.quantity, 'matches', l.matches, 'damaged', coalesce(l.damaged, 0), 'badHere', coalesce(l.damaged, 0) > 0 and l.bad_returned_at is null) order by l.line_no) from customer_paper_lines l where l.paper_id = p.id) as lines
      ${from} order by d.created_at desc limit ${limit} offset ${(page - 1) * limit}`)).rows;
    const facts = await itemFacts(ctx, rows.map((r) => r.item_id));
    return {
      data: rows.map((r) => ({ id: r.id, number: r.number, status: r.status, direction: r.direction, customer: r.client, challanNo: r.challan_no, vehicleNo: r.vehicle_no, date: r.doc_date, item: facts.get(r.item_id)!, lines: r.lines })),
      counts, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** Checked as any delivery: what matches (less the damaged sheets) goes in stock at no value; the rest waits to go back */
  async qc(ctx: Ctx, actor: Principal, id: string, rows: QcRowInput[]) {
    const p = await this.get(ctx, id);
    const org = { companyId: p.companyId, plantId: p.plantId };
    assertCan(actor, 'grn_qc', org, `check ${p.number}`);
    if (p.createdBy === actor.userId && !can(actor, 'grn_qc_own', org)) throw new DomainError(`You received ${p.number}: checking it needs the right grn_qc_own`, 403);
    if (p.status !== 'waiting_qc') throw new DomainError(`${p.number} was already checked`, 409);
    const good = [];
    for (const l of p.lines) {
      const r = (rows ?? []).find((x) => x.lineId === l.id);
      const quantity = Number(l.quantity);
      if (!r || typeof r.matches !== 'boolean') throw new DomainError(`${l.batch}: say if it matches`, 422);
      const damaged = r.matches ? Number(r.damaged || 0) : quantity;
      if (r.matches && !(Number.isInteger(damaged) && damaged >= 0 && damaged < quantity)) throw new DomainError(`${l.batch}: damaged is 0 or more, and less than the pallet`, 422);
      await ctx.tx.update(customerPaperLines).set({ matches: r.matches, damaged: String(damaged) }).where(eq(customerPaperLines.id, l.id));
      if (quantity > damaged) good.push({ batch: l.batch, quantity: q3(quantity - damaged), lineId: l.id });
    }
    let postedDocId: string | null = null;
    if (good.length) {
      postedDocId = (await this.ledger.post(ctx, {
        reference: { docId: id }, idempotencyKey: `CP:${id}:qc`, reason: `${p.number}: the customer's own paper`,
        lines: good.map((g) => ({ movementType: 'material_receipt', itemId: p.itemId, storageLocationId: p.storageLocationId, batch: g.batch, quantity: g.quantity, rate: 0, source: { docType: CP, lineId: g.lineId } })),
      }, { fromDocument: true })).id;
      await this.racks.arrived(ctx, good.map((g) => ({ itemId: p.itemId, storageLocationId: p.storageLocationId, batch: g.batch })));
    }
    await ctx.tx.update(customerPapers).set({ qcBy: actor.userId, qcAt: new Date(), postedDocId }).where(eq(customerPapers.id, id));
    await this.docs.transition(ctx, { id, action: 'qc' });
    return { number: p.number, posted: true, waits: null };
  }

  /** A receipt typed wrong, before its QC */
  async cancel(ctx: Ctx, actor: Principal, id: string, reason: string) {
    const p = await this.get(ctx, id);
    assertCan(actor, 'grn_create', { companyId: p.companyId, plantId: p.plantId }, `cancel ${p.number}`);
    if (!reason?.trim()) throw new DomainError('Give the reason', 422);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: reason.trim() });
  }

  /** The damaged and wrong sheets of a receipt given back to the customer */
  async badReturned(ctx: Ctx, actor: Principal, id: string) {
    const p = await this.get(ctx, id);
    assertCan(actor, 'stock_post', { companyId: p.companyId, plantId: p.plantId }, 'give paper back to the customer');
    const here = p.lines.filter((l) => !l.badReturnedAt && Number(l.damaged) > 0);
    if (p.status !== 'done' || !here.length) throw new DomainError('Nothing of it is here to give back', 409);
    for (const l of here) await ctx.tx.update(customerPaperLines).set({ badReturnedAt: new Date() }).where(eq(customerPaperLines.id, l.id));
  }

  /** What no job holds of a customer's paper, back to them with a challan */
  async giveBalance(ctx: Ctx, actor: Principal, plantId: string, itemId: string, input: { challanNo?: string; vehicleNo?: string }) {
    const org = await this.org(ctx, plantId);
    assertCan(actor, 'stock_post', org, 'give paper back to the customer');
    await this.reservations.lockHolds(ctx, [{ itemId, plantId }]);
    const item = (await itemFacts(ctx, [itemId])).get(itemId);
    if (!item?.ownerId) throw new DomainError('That is not a customer\'s own paper', 422);
    let left = q3((await this.reservations.allocation(ctx, itemId, plantId)).free);
    if (left <= 0) throw new DomainError('Nothing is left over to return', 409);
    const total = left;
    const lots = (await this.reservations.usableLots(ctx, [itemId], [plantId])).get(`${itemId}|${plantId}`) ?? [];
    const take = lots.flatMap((l) => { const q = Math.min(left, l.quantity); left = q3(left - q); return q > 0 ? [{ storageLocationId: l.storageLocationId, batch: l.batch, quantity: q3(q) }] : []; });
    const id = randomUUID();
    const { label } = await this.docs.register(ctx, { id, docType: CP, ...org });
    await ctx.tx.insert(customerPapers).values({
      id, tenantId: ctx.tenantId, ...org, direction: 'return', clientId: item.ownerId, itemId, storageLocationId: take[0].storageLocationId, docDate: await this.ledger.checkPostingDate(ctx, { companyId: org.companyId, plantIds: [plantId] }, undefined),
      challanNo: input.challanNo?.trim() || label, vehicleNo: input.vehicleNo?.trim() || null, createdBy: ctx.userId,
    });
    const rows = await ctx.tx.insert(customerPaperLines).values(take.map((t, i) => ({ tenantId: ctx.tenantId, paperId: id, lineNo: i + 1, batch: t.batch || '-', quantity: String(t.quantity), matches: true }))).returning({ id: customerPaperLines.id, lineNo: customerPaperLines.lineNo });
    const posted = await this.ledger.post(ctx, {
      reference: { docId: id }, idempotencyKey: `CP:${id}:return`, reason: `${label}: balance returned to ${item.owner}`,
      lines: take.map((t, i) => ({ movementType: 'material_issue', itemId, storageLocationId: t.storageLocationId, batch: t.batch, quantity: t.quantity, source: { docType: CP, lineId: rows.find((r) => r.lineNo === i + 1)!.id } })),
    }, { fromDocument: true });
    await ctx.tx.update(customerPapers).set({ postedDocId: posted.id }).where(eq(customerPapers.id, id));
    await this.docs.transition(ctx, { id, action: 'qc' });
    return { id, number: label, quantity: total, item, challanNo: input.challanNo?.trim() || label, vehicleNo: input.vehicleNo?.trim() || null, pallets: take.map((t) => ({ batch: t.batch, quantity: t.quantity })) };
  }
}
