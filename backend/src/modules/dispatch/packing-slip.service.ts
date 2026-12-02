import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { oneOf, statusesOf } from '../../common/list-filters';
import { paged, parsePaging } from '../../common/paging';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { clients, dispatches, documents, packingSlipItems, packingSlips } from '../../db/schema';
import { qualified } from '../../db/sql-helpers';
import { DispatchService, Scope } from './dispatch.service';

/** The Packing Slip's document type (ERPNext: Packing Slip, naming MAT-PAC-.YYYY.-) */
export const PAC = 'PAC';
/** dispatch → packing slip in the document flow */
export const PACKED_AS = 'packed_as';

export interface PackingSlipItemInput { lineId?: string; qty?: number; netWeight?: number | null; description?: string | null }
export interface PackingSlipInput { fromCaseNo?: number | null; toCaseNo?: number | null; grossWeightPkg?: number | null; items?: PackingSlipItemInput[] }

const scopeSql = (scope: Scope) => (scope === 'all' ? sql`true`
  : sql`(${scope.companyIds.length ? sql`${documents.companyId} in ${scope.companyIds}` : sql`false`} or ${scope.plantIds.length ? sql`${documents.plantId} in ${scope.plantIds}` : sql`false`})`);
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const whole = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * Packing Slips (ERPNext: Packing Slip, owner 2026-12-02): the packages a dispatch goes in, numbered From Package No. to
 * To Package No., each dispatch line packed and how many, with the Net Weight (net weight per piece × quantity) and the
 * Gross Weight of the packages in kg. Made from a dispatch (ERPNext's Create › Packing Slip: every line not yet packed,
 * the rest of it, from the next free package number). ERPNext's checks and words: package numbers from 1, To not below
 * From, never used by another submitted slip of the dispatch ("Package No(s) already in use. Try from Package No …");
 * a line's quantity more than 0 and never more than the line less what submitted slips packed of it ("Packing Slip is
 * already created for Item …", "Qty cannot be greater than …"). Draft → submitted (counts in the line's Packed Qty) →
 * cancelled with a reason. A dispatch's slips are cancelled with it (ERPNext: cancel_packing_slips)
 */
@Injectable()
export class PackingSlipService {
  constructor(private readonly docs: DocumentService, private readonly dispatches: DispatchService) {}

  /** What submitted slips (other than `except`) packed of each dispatch line */
  async packedOf(ctx: Ctx, lineIds: string[], except?: string) {
    if (!lineIds.length) return new Map<string, number>();
    const rows = await ctx.tx.select({ lineId: packingSlipItems.dispatchLineId, q: sql<number>`sum(${packingSlipItems.qty})::int` })
      .from(packingSlipItems).innerJoin(documents, eq(documents.id, packingSlipItems.slipId))
      .where(and(inArray(packingSlipItems.dispatchLineId, lineIds), eq(documents.status, 'submitted'), except ? ne(packingSlipItems.slipId, except) : undefined))
      .groupBy(packingSlipItems.dispatchLineId);
    return new Map(rows.map((r) => [r.lineId, Number(r.q)]));
  }

  /** The next free package number of a dispatch: one after the highest of its submitted slips (ERPNext: get_recommended_case_no) */
  private async nextCaseNo(ctx: Ctx, dispatchId: string, except?: string) {
    const [row] = (await ctx.tx.execute<{ n: number | null }>(sql`
      select max(p.to_case_no)::int as n from packing_slips p join documents d on d.id = p.id
      where p.dispatch_id = ${dispatchId} and d.status = 'submitted' ${except ? sql`and p.id <> ${except}` : sql``}`)).rows;
    return Number(row?.n ?? 0) + 1;
  }

  /** The dispatch a slip is for, locked, and refused once it is cancelled (ERPNext: only a Delivery Note not cancelled) */
  private async dispatchFor(ctx: Ctx, dispatchId: string) {
    await ctx.tx.execute(sql`select id from dispatches where id = ${dispatchId} for update`);
    const d = await this.dispatches.get(ctx, dispatchId);
    if (d.status === 'cancelled') throw new DomainError(`${d.number} is cancelled: a Packing Slip is made only for a draft or dispatched Dispatch`, 409);
    return d;
  }

  /**
   * ERPNext's checks of a slip: its package numbers and its items against the dispatch's lines. `self` is the slip
   * checked (its own submitted quantities don't count against it)
   */
  private async check(ctx: Ctx, d: Awaited<ReturnType<DispatchService['get']>>, input: PackingSlipInput, self?: string) {
    const from = whole(input.fromCaseNo) ?? await this.nextCaseNo(ctx, d.id, self);
    if (!Number.isInteger(from) || from < 1) throw new DomainError('The \'From Package No.\' field must neither be empty nor its value less than 1.', 422);
    const to = whole(input.toCaseNo) ?? from;
    if (!Number.isInteger(to)) throw new DomainError('The \'To Package No.\' is a whole number', 422);
    if (to < from) throw new DomainError('\'To Package No.\' cannot be less than \'From Package No.\'', 422);
    // Another submitted slip of the dispatch uses one of these numbers (ERPNext checks it only when To is typed; always here)
    const [clash] = (await ctx.tx.execute<{ id: string }>(sql`
      select p.id from packing_slips p join documents d on d.id = p.id
      where p.dispatch_id = ${d.id} and d.status = 'submitted' ${self ? sql`and p.id <> ${self}` : sql``}
        and p.from_case_no <= ${to} and p.to_case_no >= ${from} limit 1`)).rows;
    if (clash) throw new DomainError(`Package No(s) already in use. Try from Package No ${await this.nextCaseNo(ctx, d.id, self)}`, 422);

    const wanted = input.items ?? [];
    if (!wanted.length) throw new DomainError('Add at least one item to the Packing Slip', 422);
    const packed = await this.packedOf(ctx, d.lines.map((l) => l.id), self);
    const seen = new Map<string, number>();
    const items = wanted.map((w, i) => {
      const row = i + 1;
      const line = d.lines.find((l) => l.id === w.lineId);
      if (!line) throw new DomainError(`Row ${row}: Please provide a valid Dispatch line reference.`, 422);
      if (seen.has(line.id)) throw new DomainError(`Row ${row}: ${line.productName} is on this Packing Slip already (row ${seen.get(line.id)})`, 422);
      seen.set(line.id, row);
      const qty = Number(w.qty);
      if (!Number.isFinite(qty) || qty <= 0) throw new DomainError(`Row ${row}: Qty must be greater than 0.`, 422);
      if (!Number.isInteger(qty)) throw new DomainError(`Row ${row}: Qty is in pieces (a whole number)`, 422);
      const remaining = line.dispatchQty - (packed.get(line.id) ?? 0);
      if (remaining <= 0) throw new DomainError(`Row ${row}: Packing Slip is already created for Item ${line.productName}.`, 422);
      if (qty > remaining) throw new DomainError(`Row ${row}: Qty cannot be greater than ${remaining} for the Item ${line.productName}.`, 422);
      const netWeight = whole(w.netWeight);
      if (netWeight !== null && (!Number.isFinite(netWeight) || netWeight < 0)) throw new DomainError(`Row ${row}: Net Weight is 0 or more (kg)`, 422);
      const description = String(w.description ?? '').trim() || null;
      if (description && description.length > 1000) throw new DomainError(`Row ${row}: the description is at most 1000 characters`, 422);
      return { line, qty, netWeight, description };
    });
    // ERPNext: Net Weight is the items' net weight × qty; Gross Weight left empty is the Net Weight
    const net = round3(items.reduce((t, x) => t + (x.netWeight ?? 0) * x.qty, 0));
    const grossTyped = whole(input.grossWeightPkg);
    if (grossTyped !== null && (!Number.isFinite(grossTyped) || grossTyped < 0)) throw new DomainError('Gross Weight is 0 or more (kg)', 422);
    const gross = grossTyped ? round3(grossTyped) : net;
    return { from, to, net, gross, items };
  }

  private async writeItems(ctx: Ctx, slipId: string, items: Awaited<ReturnType<PackingSlipService['check']>>['items']) {
    await ctx.tx.delete(packingSlipItems).where(eq(packingSlipItems.slipId, slipId));
    await ctx.tx.insert(packingSlipItems).values(items.map((x, i) => ({
      tenantId: ctx.tenantId, slipId, lineNo: i + 1, dispatchLineId: x.line.id, orderId: x.line.orderId, productName: x.line.productName,
      batchNo: x.line.fgBatch ?? x.line.batchNo ?? null, description: x.description, qty: x.qty, netWeight: x.netWeight === null ? null : String(x.netWeight),
    })));
  }

  /**
   * A new draft from a dispatch (ERPNext: Delivery Note › Create › Packing Slip): every line not packed yet with what is
   * left of it, from the next free package number; or the items and numbers given
   */
  async create(ctx: Ctx, dispatchId: string, input: PackingSlipInput = {}) {
    const d = await this.dispatchFor(ctx, dispatchId);
    let given = input.items;
    if (!given?.length) {
      const packed = await this.packedOf(ctx, d.lines.map((l) => l.id));
      given = d.lines.filter((l) => l.dispatchQty > (packed.get(l.id) ?? 0)).map((l) => ({ lineId: l.id, qty: l.dispatchQty - (packed.get(l.id) ?? 0) }));
      if (!given.length) throw new DomainError(`Every line of ${d.number} is packed already`, 409);
    }
    const c = await this.check(ctx, d, { ...input, items: given });
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: PAC, companyId: d.companyId, plantId: d.plantId, from: { id: d.id, relation: PACKED_AS } });
    await ctx.tx.insert(packingSlips).values({
      id, tenantId: ctx.tenantId, companyId: d.companyId, plantId: d.plantId, dispatchId: d.id, fromCaseNo: c.from, toCaseNo: c.to,
      netWeightPkg: String(c.net), grossWeightPkg: String(c.gross), createdBy: ctx.userId,
    });
    await this.writeItems(ctx, id, c.items);
    return this.get(ctx, id);
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from packing_slips where id = ${id} for update`);
    return this.get(ctx, id);
  }

  /** A draft changed: package numbers, Gross Weight, its items (what is left out is no longer on it) */
  async update(ctx: Ctx, id: string, input: PackingSlipInput) {
    const before = await this.locked(ctx, id);
    if (before.status !== 'draft') throw new DomainError(`${before.number} is ${before.status}: only a draft is changed`, 409);
    const d = await this.dispatchFor(ctx, before.dispatch.id);
    const c = await this.check(ctx, d, {
      fromCaseNo: input.fromCaseNo !== undefined ? input.fromCaseNo : before.fromCaseNo,
      toCaseNo: input.toCaseNo !== undefined ? input.toCaseNo : before.toCaseNo,
      grossWeightPkg: input.grossWeightPkg !== undefined ? input.grossWeightPkg : before.grossWeightPkg,
      items: input.items ?? before.items.map((x) => ({ lineId: x.lineId, qty: x.qty, netWeight: x.netWeight, description: x.description })),
    }, id);
    await ctx.tx.update(packingSlips).set({ fromCaseNo: c.from, toCaseNo: c.to, netWeightPkg: String(c.net), grossWeightPkg: String(c.gross), updatedAt: new Date() }).where(eq(packingSlips.id, id));
    await this.writeItems(ctx, id, c.items);
    return this.get(ctx, id);
  }

  /** Submitted: checked again against the slips submitted since; its quantities now count as packed */
  async submit(ctx: Ctx, id: string) {
    const s = await this.locked(ctx, id);
    if (s.status !== 'draft') throw new DomainError(`Can't submit ${s.number}: it is ${s.status}`, 409);
    const d = await this.dispatchFor(ctx, s.dispatch.id);
    await this.check(ctx, d, { fromCaseNo: s.fromCaseNo, toCaseNo: s.toCaseNo, grossWeightPkg: s.grossWeightPkg, items: s.items.map((x) => ({ lineId: x.lineId, qty: x.qty, netWeight: x.netWeight, description: x.description })) }, id);
    await this.docs.transition(ctx, { id, action: 'submit' });
    await ctx.tx.update(packingSlips).set({ submittedAt: new Date(), updatedAt: new Date() }).where(eq(packingSlips.id, id));
    return this.get(ctx, id);
  }

  /** Cancelled with a reason, a draft or a submitted one (its quantities are packed no more) */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the Packing Slip is cancelled (at least ${MIN_REASON} characters)`, 422);
    const s = await this.locked(ctx, id);
    if (s.status === 'cancelled') throw new DomainError(`${s.number} is already cancelled`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(packingSlips).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(packingSlips.id, id));
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select({ s: packingSlips, dispatchNo: sql<string>`(select number from documents dd where dd.id = ${qualified(packingSlips.dispatchId)})`, challanNo: dispatches.challanNo, clientName: clients.name, dispatchStatus: sql<string>`(select status from documents dd where dd.id = ${qualified(packingSlips.dispatchId)})` })
      .from(packingSlips).innerJoin(dispatches, eq(dispatches.id, packingSlips.dispatchId)).innerJoin(clients, eq(clients.id, dispatches.clientId))
      .where(eq(packingSlips.id, id)).limit(1);
    if (!h) throw new DomainError('Packing Slip not found', 404);
    const { s } = h;
    const rows = await ctx.tx.select().from(packingSlipItems).where(eq(packingSlipItems.slipId, id)).orderBy(asc(packingSlipItems.lineNo));
    const lineNos = new Map((await this.dispatches.get(ctx, s.dispatchId)).lines.map((l) => [l.id, l]));
    return {
      id, number: doc.label, status: doc.status, companyId: s.companyId, plantId: s.plantId,
      dispatch: { id: s.dispatchId, number: h.dispatchNo, status: h.dispatchStatus, challanNo: h.challanNo, clientName: h.clientName },
      fromCaseNo: s.fromCaseNo, toCaseNo: s.toCaseNo, packages: s.toCaseNo - s.fromCaseNo + 1,
      netWeightPkg: Number(s.netWeightPkg), grossWeightPkg: Number(s.grossWeightPkg), weightUom: 'Kg',
      submittedAt: s.submittedAt, cancelledAt: s.cancelledAt, cancelReason: s.cancelReason, createdAt: s.createdAt,
      items: rows.map((r) => {
        const line = lineNos.get(r.dispatchLineId);
        return {
          lineNo: r.lineNo, lineId: r.dispatchLineId, dispatchLineNo: line?.lineNo ?? null, orderId: r.orderId, orderNo: line?.orderNo ?? null, productName: r.productName, batchNo: r.batchNo,
          description: r.description, qty: r.qty, uom: 'PCS', netWeight: r.netWeight === null ? null : Number(r.netWeight), weightUom: 'Kg', dispatchQty: line?.dispatchQty ?? null,
        };
      }),
      totalQty: rows.reduce((t, r) => t + r.qty, 0),
    };
  }

  /** A dispatch's slips, oldest first, and what its lines have packed (submitted slips) */
  async ofDispatch(ctx: Ctx, dispatchId: string) {
    const rows = await ctx.tx.select({ id: packingSlips.id, number: documents.number, status: documents.status, fromCaseNo: packingSlips.fromCaseNo, toCaseNo: packingSlips.toCaseNo })
      .from(packingSlips).innerJoin(documents, eq(documents.id, packingSlips.id)).where(eq(packingSlips.dispatchId, dispatchId)).orderBy(asc(packingSlips.createdAt));
    return rows;
  }

  /** Packing Slips of the caller's plants, newest first; searched by number, dispatch, challan, client */
  async list(ctx: Ctx, query: { q?: string; status?: string; dispatchId?: string; page?: string; limit?: string }, scope: Scope) {
    const paging = parsePaging(query);
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return paged([], 0, paging);
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const dispatchNo = sql`(select number from documents dd where dd.id = ${qualified(packingSlips.dispatchId)})`;
    const where = and(
      eq(documents.docType, PAC), scopeSql(scope), oneOf(documents.status, statusesOf(query.status)),
      query.dispatchId ? eq(packingSlips.dispatchId, query.dispatchId) : undefined,
      q ? or(ilike(documents.number, likeText(q)), ilike(dispatches.challanNo, likeText(q)), ilike(clients.name, likeText(q)), sql`${dispatchNo} ilike ${likeText(q)}`) : undefined,
    );
    const rows = await ctx.tx.select({
      id: packingSlips.id, number: documents.number, status: documents.status, dispatchId: packingSlips.dispatchId, dispatchNo: sql<string>`${dispatchNo}`, challanNo: dispatches.challanNo,
      clientName: clients.name, fromCaseNo: packingSlips.fromCaseNo, toCaseNo: packingSlips.toCaseNo, netWeightPkg: packingSlips.netWeightPkg, grossWeightPkg: packingSlips.grossWeightPkg, createdAt: documents.createdAt,
      totalQty: sql<number>`(select coalesce(sum(i.qty), 0)::int from packing_slip_items i where i.slip_id = ${qualified(packingSlips.id)})`,
    }).from(packingSlips).innerJoin(documents, eq(documents.id, packingSlips.id)).innerJoin(dispatches, eq(dispatches.id, packingSlips.dispatchId)).innerJoin(clients, eq(clients.id, dispatches.clientId))
      .where(where).orderBy(desc(documents.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(packingSlips).innerJoin(documents, eq(documents.id, packingSlips.id))
      .innerJoin(dispatches, eq(dispatches.id, packingSlips.dispatchId)).innerJoin(clients, eq(clients.id, dispatches.clientId)).where(where);
    return paged(rows.map((r) => ({ ...r, netWeightPkg: Number(r.netWeightPkg), grossWeightPkg: Number(r.grossWeightPkg) })), total, paging);
  }
}
