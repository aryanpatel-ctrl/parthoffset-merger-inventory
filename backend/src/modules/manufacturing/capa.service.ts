import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { paged } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { capaRecords, documents, floorPeople, purchaseReturns, suppliers, workOrderQcDecisions, workOrders } from '../../db/schema';
import { qualified } from '../../db/sql-helpers';
import { WORK_ORDER } from './manufacturing-types';

export interface CapaInput {
  /** Raised from a QC decision on rejected sheets: its work order and operation come from it */
  decisionId?: string | null;
  /** A complaint to a supplier (owner 2027-01-01): the purchase return it is about */
  returnId?: string | null;
  /** Or its work order (by id or by its number as typed) and operation; none: a problem found elsewhere */
  woId?: string | null; woNumber?: unknown; seq?: unknown;
  problem?: unknown; rootCause?: unknown; corrective?: unknown; preventive?: unknown;
  ownerId?: string | null; dueDate?: unknown;
}
export const CAPA_STATUSES = ['open', 'done', 'cancelled'] as const;
export const CAPA_WORDS: Record<string, string> = { open: 'Open', done: 'Done', cancelled: 'Cancelled' };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX = 1000;

const textOf = (v: unknown, what: string): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > MAX) throw new DomainError(`${what} is at most ${MAX} characters`, 422);
  return t || null;
};
export const capaNumber = (n: number) => `CAPA-${String(n).padStart(4, '0')}`;

/**
 * CAPA (the architecture flow, in-process QC: a QC failure has its corrective and preventive action; migration 0365).
 * Raised by a button (from a QC decision on rejected sheets, or on its own), then worked on while open: the root cause,
 * what corrects it now, what prevents it again, who sees it through and by when. Done once both actions are written and
 * someone says how it was checked; cancelled with why. Nothing here changes stock or the job: it is the record of what
 * was learnt
 */
@Injectable()
export class CapaService {
  constructor(private readonly audit: AuditService, private readonly docs: DocumentService) {}

  private async ownerOf(ctx: Ctx, id: string | null | undefined) {
    if (!id) return null;
    const [p] = await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name, status: floorPeople.status }).from(floorPeople).where(eq(floorPeople.id, id)).limit(1);
    if (!p) throw new DomainError('That person is not in Master › Employees', 404);
    if (p.status !== 1) throw new DomainError(`${p.name} is inactive (Master › Employees)`, 422);
    return p.id;
  }

  private dayOf(v: unknown) {
    const d = typeof v === 'string' ? v.trim() : '';
    if (!d) return null;
    if (!DAY.test(d) || Number.isNaN(Date.parse(d))) throw new DomainError('Give the day it is due (YYYY-MM-DD)', 422);
    return d;
  }

  /** The work order a CAPA is about: from its decision, its id, or its number as typed; none is fine */
  private async sourceOf(ctx: Ctx, input: CapaInput): Promise<{ woId: string | null; seq: number | null; decisionId: string | null }> {
    if (input.decisionId) {
      const [d] = await ctx.tx.select({ id: workOrderQcDecisions.id, woId: workOrderQcDecisions.woId, seq: workOrderQcDecisions.seq }).from(workOrderQcDecisions).where(eq(workOrderQcDecisions.id, input.decisionId)).limit(1);
      if (!d) throw new DomainError('QC decision not found', 404);
      return { woId: d.woId, seq: d.seq, decisionId: d.id };
    }
    let woId = input.woId ?? null;
    const typed = typeof input.woNumber === 'string' ? input.woNumber.trim() : '';
    if (!woId && typed) {
      const [w] = await ctx.tx.select({ id: workOrders.id }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id))
        .where(sql`${documents.docType} = ${WORK_ORDER} and (lower(${documents.number}) = lower(${typed}) or lower(${documents.number}) = lower(${typed.replace(/^[a-z]+[-\s]*/i, '')}))`).limit(1);
      if (!w) throw new DomainError(`No work order ${typed}`, 404);
      woId = w.id;
    }
    const n = input.seq === null || input.seq === undefined || input.seq === '' ? null : Number(input.seq);
    if (n !== null && (!Number.isInteger(n) || n < 1)) throw new DomainError('The operation is its number on the work order', 422);
    if (n !== null && !woId) throw new DomainError('An operation needs its work order', 422);
    return { woId, seq: n, decisionId: null };
  }

  /** A complaint's supplier, from its purchase return; one open complaint a return */
  private async supplierOf(ctx: Ctx, returnId: string | null | undefined) {
    if (!returnId) return {};
    const [r] = await ctx.tx.select({ id: purchaseReturns.id, supplierId: purchaseReturns.supplierId }).from(purchaseReturns).where(eq(purchaseReturns.id, returnId)).limit(1);
    if (!r) throw new DomainError('Purchase return not found', 404);
    const [open] = await ctx.tx.select({ no: capaRecords.capaNo }).from(capaRecords).where(and(eq(capaRecords.returnId, r.id), eq(capaRecords.status, 'open'))).limit(1);
    if (open) throw new DomainError(`${capaNumber(open.no)} is open for this return already`, 409);
    return { returnId: r.id, supplierId: r.supplierId };
  }

  /** A CAPA raised: the problem said; the rest may be written now or later */
  async raise(ctx: Ctx, input: CapaInput) {
    const problem = textOf(input.problem, 'The problem');
    if (!problem || problem.length < MIN_REASON) throw new DomainError(`Say the problem (at least ${MIN_REASON} characters)`, 422);
    const from = { ...(await this.sourceOf(ctx, input)), ...(await this.supplierOf(ctx, input.returnId)) };
    if (from.decisionId) {
      const [open] = await ctx.tx.select({ no: capaRecords.capaNo }).from(capaRecords).where(and(eq(capaRecords.decisionId, from.decisionId), eq(capaRecords.status, 'open'))).limit(1);
      if (open) throw new DomainError(`${capaNumber(open.no)} is open for this decision already`, 409);
    }
    // One number at a time
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`capa-no:${ctx.tenantId}`}))`);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`coalesce(max(${capaRecords.capaNo}), 0)::int` }).from(capaRecords);
    const [row] = await ctx.tx.insert(capaRecords).values({
      tenantId: ctx.tenantId, capaNo: n + 1, ...from, problem, rootCause: textOf(input.rootCause, 'The root cause'), corrective: textOf(input.corrective, 'The corrective action'),
      preventive: textOf(input.preventive, 'The preventive action'), ownerId: await this.ownerOf(ctx, input.ownerId), dueDate: this.dayOf(input.dueDate), createdBy: ctx.userId,
    }).returning({ id: capaRecords.id });
    if (from.woId) await this.audit.record(ctx, { docType: WORK_ORDER, docId: from.woId, action: 'event', kind: 'capa_raised', changes: [{ field: 'CAPA', from: null, to: capaNumber(n + 1) }], reason: problem.slice(0, 500) });
    return this.get(ctx, row.id);
  }

  private async locked(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(capaRecords).where(eq(capaRecords.id, id)).for('update').limit(1);
    if (!r) throw new DomainError('CAPA not found', 404);
    if (r.status !== 'open') throw new DomainError(`${capaNumber(r.capaNo)} is ${CAPA_WORDS[r.status].toLowerCase()} already`, 409);
    return r;
  }

  /** Its texts, owner and due day changed while it is open (only what is given) */
  async update(ctx: Ctx, id: string, input: CapaInput) {
    const r = await this.locked(ctx, id);
    const set: Partial<typeof capaRecords.$inferInsert> = { updatedAt: new Date() };
    if (input.problem !== undefined) {
      const problem = textOf(input.problem, 'The problem');
      if (!problem || problem.length < MIN_REASON) throw new DomainError(`Say the problem (at least ${MIN_REASON} characters)`, 422);
      set.problem = problem;
    }
    if (input.rootCause !== undefined) set.rootCause = textOf(input.rootCause, 'The root cause');
    if (input.corrective !== undefined) set.corrective = textOf(input.corrective, 'The corrective action');
    if (input.preventive !== undefined) set.preventive = textOf(input.preventive, 'The preventive action');
    if (input.ownerId !== undefined) set.ownerId = await this.ownerOf(ctx, input.ownerId);
    if (input.dueDate !== undefined) set.dueDate = this.dayOf(input.dueDate);
    await ctx.tx.update(capaRecords).set(set).where(eq(capaRecords.id, r.id));
    return this.get(ctx, r.id);
  }

  /** Done (both actions written, and how it was checked) or cancelled (why) */
  async close(ctx: Ctx, id: string, to: 'done' | 'cancelled', note: unknown) {
    const r = await this.locked(ctx, id);
    const said = textOf(note, 'The note') ?? '';
    if (to === 'done') {
      const missing = [!r.rootCause && 'the root cause', !r.corrective && 'the corrective action', !r.preventive && 'the preventive action'].filter(Boolean);
      if (missing.length) throw new DomainError(`${capaNumber(r.capaNo)} is done once ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} written`, 409);
      if (said.length < MIN_REASON) throw new DomainError(`Say how it was checked that it worked (at least ${MIN_REASON} characters)`, 422);
    } else if (said.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.update(capaRecords).set({ status: to, closeNote: said, closedAt: new Date(), closedBy: ctx.userId, updatedAt: new Date() }).where(eq(capaRecords.id, r.id));
    if (r.woId) await this.audit.record(ctx, { docType: WORK_ORDER, docId: r.woId, action: 'event', kind: `capa_${to}`, changes: [{ field: 'CAPA', from: 'open', to }], reason: `${capaNumber(r.capaNo)}: ${said}`.slice(0, 500) });
    return this.get(ctx, r.id);
  }

  async get(ctx: Ctx, id: string) {
    const found = (await this.rows(ctx, id))[0];
    if (!found) throw new DomainError('CAPA not found', 404);
    return found;
  }

  private async rows(ctx: Ctx, id?: string) {
    const rows = await ctx.tx.select({
      id: capaRecords.id, capaNo: capaRecords.capaNo, woId: capaRecords.woId, woNumber: documents.number, seq: capaRecords.seq, decisionId: capaRecords.decisionId,
      problem: capaRecords.problem, rootCause: capaRecords.rootCause, corrective: capaRecords.corrective, preventive: capaRecords.preventive,
      ownerId: capaRecords.ownerId, ownerName: floorPeople.name, dueDate: capaRecords.dueDate, status: capaRecords.status, closeNote: capaRecords.closeNote,
      closedAt: capaRecords.closedAt, createdAt: capaRecords.createdAt, supplierId: capaRecords.supplierId, supplierName: suppliers.name, returnId: capaRecords.returnId,
      returnNumber: sql<string | null>`(select x.number from documents x where x.id = ${qualified(capaRecords.returnId)})`,
      cause: sql<string | null>`(select r.label from work_order_qc_decisions q join reasons r on r.id = q.cause_id where q.id = ${qualified(capaRecords.decisionId)})`,
    }).from(capaRecords).leftJoin(documents, eq(documents.id, capaRecords.woId)).leftJoin(floorPeople, eq(floorPeople.id, capaRecords.ownerId)).leftJoin(suppliers, eq(suppliers.id, capaRecords.supplierId))
      // A CAPA of a work order is its plant's; one of no work order is everyone's
      .where(and(id ? eq(capaRecords.id, id) : undefined, ctx.plantIds ? sql`((${capaRecords.woId} is null and ${capaRecords.returnId} is null) or exists (select 1 from purchase_returns x where x.id = ${qualified(capaRecords.returnId)} and ${inPlants(ctx, sql`x.plant_id`)}) or exists (select 1 from work_orders w where w.id = ${qualified(capaRecords.woId)} and ${inPlants(ctx, sql`w.plant_id`)}))` : undefined))
      .orderBy(asc(capaRecords.capaNo));
    const today = new Date().toISOString().slice(0, 10);
    return rows.map((r) => ({
      ...r, number: capaNumber(r.capaNo), woNumber: r.woNumber ? this.docs.labelOf(WORK_ORDER, r.woNumber) : null, statusWord: CAPA_WORDS[r.status] ?? r.status,
      overdue: r.status === 'open' && !!r.dueDate && r.dueDate < today,
      // What Done still waits for (its button's hover)
      doneWhy: r.status !== 'open' ? '' : [!r.rootCause && 'the root cause', !r.corrective && 'the corrective action', !r.preventive && 'the preventive action'].filter(Boolean).join(', '),
    }));
  }

  /** The list: ?tab= open / overdue / done / cancelled, a word of its number, work order, problem or owner; the newest first */
  async list(ctx: Ctx, query: { tab?: string | null; q?: string | null; woId?: string | null; returnId?: string | null; suppliers?: boolean; page?: number; limit?: number }) {
    const all = (await this.rows(ctx)).filter((r) => (!query.woId || r.woId === query.woId) && (!query.returnId || r.returnId === query.returnId) && (!query.suppliers || !!r.supplierId));
    const word = query.q?.trim().toLowerCase();
    const inTab = (r: (typeof all)[number], tab: string) => (tab === 'overdue' ? r.overdue : r.status === tab);
    const tab = [...CAPA_STATUSES, 'overdue'].find((t) => t === query.tab);
    const filtered = all.filter((r) => (!tab || inTab(r, tab)) && (!word || [r.number, r.woNumber, r.supplierName, r.returnNumber, r.problem, r.ownerName, r.rootCause].some((x) => String(x ?? '').toLowerCase().includes(word))))
      .sort((a, b) => b.capaNo - a.capaNo);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const counts: Record<string, number> = { all: all.length, overdue: all.filter((r) => r.overdue).length };
    for (const t of CAPA_STATUSES) counts[t] = all.filter((r) => r.status === t).length;
    return { ...paged(filtered.slice((page - 1) * limit, page * limit), filtered.length, { page, limit }), counts };
  }

  /** Who may see one through: the active people of Master › Employees */
  async options(ctx: Ctx) {
    return { people: await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name }).from(floorPeople).where(eq(floorPeople.status, 1)).orderBy(asc(floorPeople.name)) };
  }
}
