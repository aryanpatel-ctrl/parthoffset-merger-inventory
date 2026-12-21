import { qualified } from '../../db/sql-helpers';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { likeText } from '../../common/like';
import { OutboxService } from '../../core/events/outbox.service';
import type { Ctx } from '../../db/db.service';
import { documents, operationCards, users, wipTransfers } from '../../db/schema';
import { unitsOf } from '../masters/unit-views';
import { OperationTypesService } from '../masters/operation-types.service';
import { JobCardService } from '../production/job-card.service';
import { fedBy, givenBy, minTransferRefusal, transferableFrom } from './domain/step-flow';
import { OperationCardService } from './operation-card.service';

/** The WIP Transfer's document type (owner 2026-12-14, the final flow) */
export const WTR = 'WTR';
/** Who is told a transfer waits to be received: whoever enters the next step's work */
const RECEIVE_RIGHT = 'jobcardgenerate_update';
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const qtyText = (n: number) => q3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });
export const WTR_WORDS: Record<string, string> = { in_transit: 'In Transit', received: 'Received', cancelled: 'Cancelled' };

/**
 * WIP Transfers (owner 2026-12-14, the final flow: "production, QC approval and material transfer are separate events"):
 * a step's accepted output sent to the next step (Transfer: In Transit), and taken in there (Receive: Received); only
 * what it received may be worked at the next step. What may be sent: what the step gave (its accepted, and what its
 * corrective cards reworked) less what it sent before, worked out with the step's card locked so two transfers never
 * send the same pieces; with part batches off (the Process Master) only once the step is completed. A step at a job
 * worker takes its work on its challan (no transfer into it). Cancelled while in transit
 */
@Injectable()
export class WipTransferService {
  constructor(private readonly docs: DocumentService, private readonly outbox: OutboxService, private readonly opcs: OperationCardService, private readonly cards: JobCardService, private readonly opTypes: OperationTypesService) {}

  private async headOf(ctx: Ctx, opcId: string) {
    const [o] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(eq(operationCards.id, opcId)).limit(1);
    if (!o) throw new DomainError('Operation Card not found', 404);
    return { ...o.op, number: o.number as string, status: o.status };
  }

  /**
   * What a step may send on now: its next steps (an outside one takes its work on a challan), how much (its unit out),
   * and why nothing when nothing
   */
  async form(ctx: Ctx, fromOpcId: string) {
    const from = await this.headOf(ctx, fromOpcId);
    const kinds = await this.opTypes.catalogue(ctx);
    const label = (o: { operation: string; side?: string | null }) => `${kinds.label(o.operation)}${o.side ? ` (${o.side})` : ''}`;
    const flow = await this.opcs.flowOn(ctx, { companyId: from.companyId, plantId: from.plantId });
    const steps = await this.opcs.stepsOf(ctx, from.submissionId);
    const me = steps.find((s) => s.id === fromOpcId);
    const nextIds = me ? fedBy(steps, me).map((s) => s.id) : [];
    const heads = nextIds.length ? await ctx.tx.select({ id: operationCards.id, number: documents.number, operation: operationCards.operation, side: operationCards.side, outside: operationCards.outside, unitIn: operationCards.unitIn })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).where(inArray(operationCards.id, nextIds)) : [];
    const partialTransfer = kinds.has(from.operation) ? kinds.def(from.operation).partialTransfer : true;
    const minTransfer = partialTransfer && kinds.has(from.operation) ? kinds.def(from.operation).minTransfer : null;
    const can = me ? transferableFrom(me, { partialTransfer, minTransfer }) : 0;
    // Accepted but short of the minimum transfer quantity (owner 2026-12-21): it waits for more
    const short = me && can <= 0 ? transferableFrom(me, { partialTransfer }) : 0;
    const inside = heads.filter((h) => !h.outside);
    const why = !flow ? 'WIP Transfers are off (System Settings › Production): the next step takes accepted output straight away'
      : from.kind !== 'step' ? `${from.number} is a ${from.kind} card: its pieces count for its step`
      : !me ? `${from.number} is not a step of its job's plan`
      : !nextIds.length ? `${from.number} is the job's last step: its pieces go to the Production Receipt`
      : !inside.length ? `${heads.map((h) => label(h)).join(', ')} runs at a job worker: its challan sends the work there`
      : !partialTransfer && !me.final ? `${label(from)} sends its output on only once completed (Process Master: Transfer in part batches is off)`
      : short > 0 && minTransfer ? `${qtyText(short)} ${from.unitOut} accepted to send: it goes on once ${qtyText(minTransfer)} ${from.unitOut} are (Process Master: minimum transfer quantity), or all of it once ${from.number} is completed`
      : can <= 0 ? (me.check === 'pending' ? `Nothing accepted to send: ${qtyText(me.toInspect)} ${from.unitIn} wait for QC` : me.check === 'on_hold' ? 'Nothing accepted to send: what is left is on quality hold'
        : me.check === 'rejected' ? 'Nothing accepted to send: the rejected wait for a Rejection Note' : givenBy(me) > 0 ? 'All its accepted output is sent already' : 'Nothing made yet')
      : null;
    return {
      from: { id: fromOpcId, number: from.number, label: label(from), unit: from.unitOut, status: from.status },
      to: inside.map((h) => ({ id: h.id, number: h.number as string, label: label(h) })),
      // What it gave (accepted), sent before, and may send now (its unit out)
      given: me ? givenBy(me) : 0, sent: me?.transferredOut ?? 0, available: why ? 0 : can, partialTransfer, minTransfer, final: !!me?.final, why,
    };
  }

  /** Transfer: In Transit to the next step (`toOpcId`: one of its next steps; one only: that one); `quantity` none: all it may send */
  async transfer(ctx: Ctx, fromOpcId: string, input: { toOpcId?: string | null; quantity?: unknown; note?: string | null }) {
    const from = await this.headOf(ctx, fromOpcId);
    const job = await this.cards.locked(ctx, from.cardId);
    await ctx.tx.execute(sql`select id from operation_cards where id = ${fromOpcId} for update`);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${String(job.status).replace(/_/g, ' ')}: its work moves while it is in process`, 409);
    const form = await this.form(ctx, fromOpcId);
    if (form.why) throw new DomainError(`${from.number} can't send anything on: ${form.why}`, 409);
    const to = input.toOpcId ? form.to.find((t) => t.id === input.toOpcId) : form.to.length === 1 ? form.to[0] : null;
    if (!to) throw new DomainError(input.toOpcId ? 'That step does not take its work from this one' : `Choose the step it goes to: ${form.to.map((t) => t.label).join(' or ')}`, 422);
    const asked = input.quantity === undefined || input.quantity === null || input.quantity === '' ? form.available : Number(input.quantity);
    if (!Number.isFinite(asked) || asked <= 0) throw new DomainError('The quantity to transfer is more than 0', 422);
    (await unitsOf(ctx)).assertQuantity(asked, form.from.unit, 'The quantity to transfer');
    if (q3(asked - form.available) > 0) throw new DomainError(`${from.number} may send at most ${qtyText(form.available)} ${form.from.unit} now (${qtyText(form.given)} accepted, ${qtyText(form.sent)} sent before)`, 422);
    const tooFew = minTransferRefusal({ final: form.final }, asked, form.available, { minTransfer: form.minTransfer, label: form.from.label, unit: form.from.unit });
    if (tooFew) throw new DomainError(tooFew, 422);
    const note = String(input.note ?? '').trim() || null;
    if (note && note.length > 1000) throw new DomainError('The note is at most 1,000 characters', 422);
    // Its QC reference: the step's latest accepted check
    const [check] = (await ctx.tx.execute<{ id: string }>(sql`
      select q.id from process_quality_checks q join documents d on d.id = q.id where q.opc_id = ${fromOpcId} and d.status <> 'cancelled' and coalesce(q.accepted, 0) > 0 order by q.created_at desc limit 1`)).rows;
    const id = crypto.randomUUID();
    await this.docs.register(ctx, { id, docType: WTR, companyId: from.companyId, plantId: from.plantId, from: { id: fromOpcId, relation: 'transferred_as' } });
    await ctx.tx.insert(wipTransfers).values({
      id, tenantId: ctx.tenantId, companyId: from.companyId, plantId: from.plantId, cardId: from.cardId, fromOpcId, toOpcId: to.id,
      quantity: String(q3(asked)), unit: form.from.unit, checkId: check?.id ?? null, note, createdBy: ctx.userId,
    });
    const doc = await this.docs.get(ctx, id);
    await this.outbox.publish(ctx, { type: 'WTR.sent', docType: WTR, docId: id, payload: { right: RECEIVE_RIGHT, message: `${doc.label}: ${qtyText(asked)} ${form.from.unit} of ${job.number} from ${form.from.label} wait to be received at ${to.label}` } });
    return this.get(ctx, id);
  }

  /** Receive: taken in at the next step, all of it; from now it may be worked there */
  async receive(ctx: Ctx, id: string) {
    const t = await this.locked(ctx, id);
    if (t.status !== 'in_transit') throw new DomainError(`${t.number} is ${WTR_WORDS[t.status] ?? t.status}: only one in transit is received`, 409);
    await this.docs.transition(ctx, { id, action: 'receive' });
    await ctx.tx.update(wipTransfers).set({ receivedBy: ctx.userId, receivedAt: new Date() }).where(eq(wipTransfers.id, id));
    return this.get(ctx, id);
  }

  /** Cancelled while in transit (the pieces stay with the step that sent them) */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the transfer is cancelled (at least ${MIN_REASON} characters)`, 422);
    const t = await this.locked(ctx, id);
    if (t.status !== 'in_transit') throw new DomainError(`${t.number} is ${WTR_WORDS[t.status] ?? t.status}: only one in transit is cancelled`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from wip_transfers where id = ${id} for update`);
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ t: wipTransfers, number: documents.number, status: documents.status, at: documents.createdAt, receiver: users.name }).from(wipTransfers)
      .innerJoin(documents, eq(documents.id, wipTransfers.id)).leftJoin(users, eq(users.id, wipTransfers.receivedBy)).where(eq(wipTransfers.id, id)).limit(1);
    if (!r) throw new DomainError('WIP Transfer not found', 404);
    const kinds = await this.opTypes.catalogue(ctx);
    const ends = await ctx.tx.select({ id: operationCards.id, number: documents.number, operation: operationCards.operation, side: operationCards.side }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).where(inArray(operationCards.id, [r.t.fromOpcId, r.t.toOpcId]));
    const end = (opcId: string) => {
      const e = ends.find((x) => x.id === opcId);
      return e ? { id: e.id, number: e.number as string, label: `${kinds.label(e.operation)}${e.side ? ` (${e.side})` : ''}` } : null;
    };
    const job = await this.docs.get(ctx, r.t.cardId);
    const [check] = r.t.checkId ? (await ctx.tx.execute<{ id: string; number: string }>(sql`select id, number from documents where id = ${r.t.checkId}`)).rows : [];
    return {
      id, number: r.number as string, status: r.status, statusLabel: WTR_WORDS[r.status] ?? r.status, quantity: Number(r.t.quantity), unit: r.t.unit, note: r.t.note,
      from: end(r.t.fromOpcId), to: end(r.t.toOpcId), job: { id: r.t.cardId, number: job.label }, check: check ? { id: check.id, number: check.number } : null,
      createdAt: r.at, receivedAt: r.t.receivedAt, receivedBy: r.receiver, companyId: r.t.companyId, plantId: r.t.plantId,
    };
  }

  /** A step's transfers, in and out, newest first */
  async ofStep(ctx: Ctx, opcId: string) {
    const rows = await ctx.tx.select({ id: wipTransfers.id }).from(wipTransfers).where(or(eq(wipTransfers.fromOpcId, opcId), eq(wipTransfers.toOpcId, opcId))).orderBy(desc(wipTransfers.createdAt));
    return Promise.all(rows.map((r) => this.get(ctx, r.id)));
  }

  /** The WIP Transfers list: the plants', by status (none: every one), a job or card number searched; newest first */
  async list(ctx: Ctx, input: { plantIds: string[]; statuses?: string[] | null; q?: string | null; page?: number; limit?: number }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const statuses = (input.statuses ?? []).filter((x) => x in WTR_WORDS);
    const like = input.q?.trim() ? likeText(input.q.trim()) : null;
    const where = and(
      input.plantIds.length ? inArray(wipTransfers.plantId, input.plantIds) : sql`false`,
      statuses.length ? inArray(documents.status, statuses) : undefined,
      like ? sql`(${documents.number} ilike ${like} or exists (select 1 from documents x where x.id in (${qualified(wipTransfers.cardId)}, ${qualified(wipTransfers.fromOpcId)}, ${qualified(wipTransfers.toOpcId)}) and x.number ilike ${like}))` : undefined,
    );
    const rows = await ctx.tx.select({ id: wipTransfers.id }).from(wipTransfers).innerJoin(documents, eq(documents.id, wipTransfers.id)).where(where)
      .orderBy(desc(wipTransfers.createdAt)).limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(wipTransfers).innerJoin(documents, eq(documents.id, wipTransfers.id)).where(where);
    const counts = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(wipTransfers).innerJoin(documents, eq(documents.id, wipTransfers.id))
      .where(input.plantIds.length ? inArray(wipTransfers.plantId, input.plantIds) : sql`false`).groupBy(documents.status);
    return { data: await Promise.all(rows.map((r) => this.get(ctx, r.id))), pagination: { page, limit, total: Number(total) }, counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
  }
}
