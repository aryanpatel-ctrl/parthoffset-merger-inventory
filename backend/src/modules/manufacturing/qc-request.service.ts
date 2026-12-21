import { qualified } from '../../db/sql-helpers';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { OperationTypesService } from '../masters/operation-types.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { likeText } from '../../common/like';
import { OutboxService } from '../../core/events/outbox.service';
import type { Ctx } from '../../db/db.service';
import { documents, operationCardRows, processQcRequests } from '../../db/schema';

/** The IPQC Request's document type (owner 2026-12-14, the final flow: "In-Process QC request") */
export const IPQC = 'IPQC';
/** Who is told of a new request: whoever may decide in-process QC */
export const QC_DECIDE_RIGHT = 'processQc_decide';
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const qtyText = (n: number) => q3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });

export interface QcRequestRow { id: string; number: string; status: string; quantity: number; unit: string; rowNo: number; sourceOpcId: string; createdAt: Date }

/**
 * IPQC Requests (owner 2026-12-14, the final flow): a step's Complete raises one for its output batch, when its process's
 * QC is required. QC decides it whole (accepted + rejected + rework + on hold = its quantity) on an in-process check;
 * that check cancelled, it is pending again; its entry reversed, it is cancelled (refused once inspected). Nothing else
 * makes or closes one
 */
@Injectable()
export class QcRequestService {
  constructor(private readonly docs: DocumentService, private readonly outbox: OutboxService, private readonly opTypes: OperationTypesService) {}

  /** Raised by an entry: its batch (in the step's unit in) waits for QC; QC's people are told */
  async raise(ctx: Ctx, a: { opcId: string; cardId: string; sourceOpcId: string; rowId: string; quantity: number; unit: string; companyId: string; plantId: string; what: string }) {
    if (!(a.quantity > 0)) return null;
    const id = crypto.randomUUID();
    await this.docs.register(ctx, { id, docType: IPQC, companyId: a.companyId, plantId: a.plantId, from: { id: a.sourceOpcId, relation: 'qc_requested_as' } });
    await ctx.tx.insert(processQcRequests).values({
      id, tenantId: ctx.tenantId, companyId: a.companyId, plantId: a.plantId, opcId: a.opcId, cardId: a.cardId, sourceOpcId: a.sourceOpcId, rowId: a.rowId,
      quantity: String(q3(a.quantity)), unit: a.unit, createdBy: ctx.userId,
    });
    const doc = await this.docs.get(ctx, id);
    await this.outbox.publish(ctx, { type: 'IPQC.raised', docType: IPQC, docId: id, payload: { right: QC_DECIDE_RIGHT, message: `${doc.label}: ${qtyText(a.quantity)} ${a.unit} of ${a.what} wait for in-process QC` } });
    return id;
  }

  /** An entry reversed: its pending request is cancelled; once inspected, the reversal waits for its check to be cancelled */
  async cancelForRow(ctx: Ctx, rowId: string, reason: string) {
    const [r] = await ctx.tx.select({ id: processQcRequests.id, number: documents.number, status: documents.status }).from(processQcRequests)
      .innerJoin(documents, eq(documents.id, processQcRequests.id)).where(eq(processQcRequests.rowId, rowId)).limit(1);
    if (!r || r.status === 'cancelled') return;
    if (r.status !== 'pending') {
      const [check] = (await ctx.tx.execute<{ number: string }>(sql`
        select d.number from process_quality_checks q join documents d on d.id = q.id where q.request_id = ${r.id} and d.status <> 'cancelled' limit 1`)).rows;
      throw new DomainError(`This entry's output was inspected on ${check?.number ?? r.number}: cancel that check first`, 409);
    }
    await this.docs.transition(ctx, { id: r.id, action: 'cancel', reason: reason.length >= MIN_REASON ? reason : `Its entry was reversed: ${reason}` });
  }

  /** A step's requests (pending only: `pending`), oldest first */
  async ofStep(ctx: Ctx, opcId: string, opts: { pending?: boolean } = {}): Promise<QcRequestRow[]> {
    const rows = await ctx.tx.select({ id: processQcRequests.id, number: documents.number, status: documents.status, quantity: processQcRequests.quantity, unit: processQcRequests.unit,
      rowNo: operationCardRows.rowNo, sourceOpcId: processQcRequests.sourceOpcId, createdAt: processQcRequests.createdAt })
      .from(processQcRequests).innerJoin(documents, eq(documents.id, processQcRequests.id)).innerJoin(operationCardRows, eq(operationCardRows.id, processQcRequests.rowId))
      .where(and(eq(processQcRequests.opcId, opcId), opts.pending ? eq(documents.status, 'pending') : undefined)).orderBy(asc(processQcRequests.createdAt));
    return rows.map((r) => ({ ...r, number: r.number as string, quantity: Number(r.quantity) }));
  }

  /** Each step's pending requests summed (the steps' QC status) */
  async pendingByStep(ctx: Ctx, opcIds: string[]) {
    if (!opcIds.length) return new Map<string, number>();
    const rows = await ctx.tx.select({ opcId: processQcRequests.opcId, q: sql<string>`sum(${processQcRequests.quantity})` }).from(processQcRequests)
      .innerJoin(documents, eq(documents.id, processQcRequests.id)).where(and(inArray(processQcRequests.opcId, opcIds), eq(documents.status, 'pending'))).groupBy(processQcRequests.opcId);
    return new Map(rows.map((r) => [r.opcId, Number(r.q)]));
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ r: processQcRequests, number: documents.number, status: documents.status }).from(processQcRequests)
      .innerJoin(documents, eq(documents.id, processQcRequests.id)).where(eq(processQcRequests.id, id)).limit(1);
    if (!r) throw new DomainError('IPQC Request not found', 404);
    return { ...r.r, number: r.number as string, status: r.status, quantity: Number(r.r.quantity) };
  }

  /**
   * The IPQC Requests list (QC's to-do): the plants', by status (none: pending and inspected), a request, job or card
   * number searched; the oldest pending first, then newest
   */
  async list(ctx: Ctx, input: { plantIds: string[]; statuses?: string[] | null; q?: string | null; page?: number; limit?: number }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const asked = (input.statuses ?? []).filter((x) => ['pending', 'inspected', 'cancelled'].includes(x));
    const statuses = asked.length ? asked : ['pending', 'inspected'];
    const like = input.q?.trim() ? likeText(input.q.trim()) : null;
    const where = and(
      input.plantIds.length ? inArray(processQcRequests.plantId, input.plantIds) : sql`false`, inArray(documents.status, statuses),
      like ? sql`(${documents.number} ilike ${like} or exists (select 1 from documents x where x.id in (${qualified(processQcRequests.cardId)}, ${qualified(processQcRequests.opcId)}) and x.number ilike ${like}))` : undefined,
    );
    const page_ = await ctx.tx.select({ id: processQcRequests.id }).from(processQcRequests).innerJoin(documents, eq(documents.id, processQcRequests.id)).where(where)
      .orderBy(sql`(${documents.status} = 'pending') desc`, sql`case when ${documents.status} = 'pending' then ${processQcRequests.createdAt} end asc`, desc(processQcRequests.createdAt))
      .limit(limit).offset((page - 1) * limit);
    const pageIds = page_.map((r) => r.id);
    const found = pageIds.length ? (await ctx.tx.execute<{ id: string; number: string; status: string; quantity: string; unit: string; created_at: Date; opc_id: string; opc_number: string; operation: string; side: string | null; card_id: string; job_number: string; row_no: number; check_id: string | null; check_number: string | null }>(sql`
      select r.id, d.number, d.status, r.quantity, r.unit, r.created_at, r.opc_id, od.number as opc_number, o.operation, o.side, r.card_id, jd.number as job_number, cr.row_no,
        q.id as check_id, qd.number as check_number
      from process_qc_requests r join documents d on d.id = r.id join operation_cards o on o.id = r.opc_id join documents od on od.id = o.id
        join documents jd on jd.id = r.card_id join operation_card_rows cr on cr.id = r.row_id
        left join lateral (select q.id from process_quality_checks q join documents x on x.id = q.id where q.request_id = r.id and x.status <> 'cancelled' limit 1) q on true
        left join documents qd on qd.id = q.id
      where r.id in ${pageIds}`)).rows : [];
    const rows = pageIds.map((pid) => found.find((r) => r.id === pid)).filter((r): r is (typeof found)[number] => !!r);
    const kinds = await this.opTypes.catalogue(ctx);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(processQcRequests).innerJoin(documents, eq(documents.id, processQcRequests.id)).where(where);
    const counts = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(processQcRequests).innerJoin(documents, eq(documents.id, processQcRequests.id))
      .where(input.plantIds.length ? inArray(processQcRequests.plantId, input.plantIds) : sql`false`).groupBy(documents.status);
    return {
      data: rows.map((r) => ({ id: r.id, number: r.number, status: r.status, quantity: Number(r.quantity), unit: r.unit, createdAt: r.created_at, rowNo: r.row_no,
        opc: { id: r.opc_id, number: r.opc_number, operation: kinds.has(r.operation) ? kinds.label(r.operation) : r.operation, side: r.side }, job: { id: r.card_id, number: r.job_number }, check: r.check_id ? { id: r.check_id, number: r.check_number } : null })),
      pagination: { page, limit, total: Number(total) }, counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    };
  }

  /** Its check decided all of it */
  async inspected(ctx: Ctx, id: string) { await this.docs.transition(ctx, { id, action: 'inspect' }); }

  /** Its check cancelled: pending again */
  async reopen(ctx: Ctx, id: string) {
    const r = await this.get(ctx, id);
    if (r.status === 'inspected') await this.docs.transition(ctx, { id, action: 'reopen' });
  }
}
