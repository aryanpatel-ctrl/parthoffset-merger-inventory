import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { jobWorkInwards, operationCardRows, reasons, rejectionNotes } from '../../db/schema';
import { OperationTypesService } from '../masters/operation-types.service';
import { reasonIdOf } from '../masters/reason-views';
import { JobWorkService } from './job-work.service';
import { OperationCardService } from './operation-card.service';
import { SubcontractingService } from './subcontracting.service';
import { ReworkService } from './rework.service';
import { conversionOf } from './domain/step-flow';

/** The Rejection Note's document type */
export const RJN = 'RJN';
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const qtyText = (n: number) => q3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const RJN_WORDS: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', cancelled: 'Cancelled' };

/** reasonCode: a waste reason by its code (Master › Reasons › waste; a company with none yet: the starting list, brought in now) */
export interface RejectionNoteInput { rework?: number | null; scrap?: number | null; waste?: number | null; reasonId?: string | null; reasonCode?: string | null; note?: string | null }

/**
 * Rejection Notes (owner 2026-12-04: "QC judges, a note decides"; a non-conformance note). The pieces QC rejected on a
 * job work inward are held until one decides them, quantity by quantity:
 *   Rework  a draft rework challan of those pieces to the same job worker (on the same Subcontracting Order); they come
 *           back on a receipt and go through QC again
 *   Scrap   the step's waste: into the scrap yard by weight with the job's other waste (its Production Receipt)
 *   Waste   the step's waste, thrown away: not in the scrap yard
 * Draft → Submitted (the decision done); Cancelled (a submitted one only while its rework challan is still a draft: its
 * step entry reversed, the pieces held again). The step can't Complete while rejected pieces wait for a decision.
 *
 * In house (owner 2026-12-13, QC by quantity): the pieces an in-process check rejected at a step wait the same way.
 * Rework makes a corrective card of them at that step (what it reworks is inspected again before it goes on); Scrap and
 * Waste make no entry (those pieces were the step's good and never go on): Scrap goes into the scrap yard with the job's
 * other waste (ScrapService.estimate), and the Work Order's grid counts both as the step's loss, not completed (owner
 * 2026-12-13). Cancelled while its corrective card has no entry (the card cancelled with it)
 */
@Injectable()
export class RejectionNoteService {
  constructor(
    private readonly docs: DocumentService,
    private readonly work: JobWorkService,
    private readonly opcs: OperationCardService,
    private readonly sc: SubcontractingService,
    private readonly opTypes: OperationTypesService,
    private readonly rework: ReworkService,
  ) {}

  /** The held inward: rejected pieces waiting for a decision */
  private async held(ctx: Ctx, challanId: string, inwardNo: number) {
    const [w] = await ctx.tx.select().from(jobWorkInwards).where(and(eq(jobWorkInwards.challanId, challanId), eq(jobWorkInwards.inwardNo, inwardNo), isNull(jobWorkInwards.cancelledAt))).limit(1);
    return w ?? null;
  }

  /** The live note (draft or submitted) of an inward, if any */
  private async liveOf(ctx: Ctx, challanId: string, inwardNo: number, except?: string) {
    const [n] = (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`
      select n.id, d.number, d.status from rejection_notes n join documents d on d.id = n.id
      where n.challan_id = ${challanId} and n.inward_no = ${inwardNo} and d.status <> 'cancelled' ${except ? sql`and n.id <> ${except}` : sql``} limit 1`)).rows;
    return n ?? null;
  }

  /** Create Rejection Note (a button, nothing automatic): a draft for an inward's held rejected, all for rework to begin with */
  async create(ctx: Ctx, challanId: string, inwardNo: number) {
    await ctx.tx.execute(sql`select id from job_work_challans where id = ${challanId} for update`);
    const ch = await this.work.get(ctx, challanId);
    const w = await this.held(ctx, challanId, inwardNo);
    if (!w) throw new DomainError(`${ch.number} has no inward ${inwardNo} standing`, 404);
    if (w.qcStatus === 'pending') throw new DomainError(`Inward ${inwardNo} of ${ch.number} waits for its Quality check: QC first`, 409);
    if (w.rejectedAs !== 'hold' || !(Number(w.rejected ?? 0) > 0)) throw new DomainError(`Inward ${inwardNo} of ${ch.number} has no rejected pieces waiting for a decision`, 409);
    const live = await this.liveOf(ctx, challanId, inwardNo);
    if (live) throw new DomainError(`Inward ${inwardNo}'s rejected pieces are on ${live.number} already (${RJN_WORDS[live.status] ?? live.status})`, 409);
    const [op] = (await ctx.tx.execute<{ company_id: string; plant_id: string; card_id: string }>(sql`select company_id, plant_id, card_id from operation_cards where id = ${ch.opcId}`)).rows;
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: RJN, companyId: op.company_id, plantId: op.plant_id, from: { id: challanId, relation: 'rejected_on' } });
    const rejected = q3(Number(w.rejected));
    await ctx.tx.insert(rejectionNotes).values({
      id, tenantId: ctx.tenantId, companyId: op.company_id, plantId: op.plant_id, challanId, inwardNo, opcId: ch.opcId, cardId: op.card_id,
      scoId: ch.subcontractingOrderId ?? null, supplierId: ch.supplierId, rejected: String(rejected), qcReason: w.qcReason, rework: String(rejected), createdBy: ctx.userId,
    });
    return this.get(ctx, id);
  }

  /** Create Rejection Note of an in-process check (a button): a draft of what it rejected, all for rework to begin with */
  async createForCheck(ctx: Ctx, checkId: string) {
    const [q] = (await ctx.tx.execute<{ opc_id: string; card_id: string; company_id: string; plant_id: string; rejected: string | null; rework: string | null; number: string; status: string; note: string | null; failed: string | null }>(sql`
      select q.opc_id, q.card_id, q.company_id, q.plant_id, q.rejected, q.rework, d.number, d.status, q.note,
        (select string_agg(c->>'parameter', ', ') from jsonb_array_elements(q.checks) c where c->>'result' = 'fail') as failed
      from process_quality_checks q join documents d on d.id = q.id where q.id = ${checkId}`)).rows;
    if (!q) throw new DomainError('In-process check not found', 404);
    await ctx.tx.execute(sql`select id from operation_cards where id = ${q.opc_id} for update`);
    if (q.status === 'cancelled') throw new DomainError(`${q.number} is cancelled`, 409);
    if (!(Number(q.rejected ?? 0) + Number(q.rework ?? 0) > 0)) throw new DomainError(`${q.number} rejected nothing by count: nothing waits for a decision`, 409);
    // The final flow (owner 2026-12-15): QC's rework bucket starts its rework card by itself (Start rework); the note
    // decides only the rejected, Scrap to begin with. A check made before (no rework bucket): all of it Rework, as before
    const fromQc = q.rework !== null;
    if (fromQc && !(Number(q.rejected ?? 0) > 0)) throw new DomainError(`${q.number} rejected nothing: its rework starts with Start rework`, 409);
    const [live] = (await ctx.tx.execute<{ number: string; status: string }>(sql`
      select d.number, d.status from rejection_notes n join documents d on d.id = n.id
      where n.check_id = ${checkId} and d.status <> 'cancelled' and n.part is distinct from 'rework' limit 1`)).rows;
    if (live) throw new DomainError(`${q.number}'s rejected pieces are on ${live.number} already (${RJN_WORDS[live.status] ?? live.status})`, 409);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: RJN, companyId: q.company_id, plantId: q.plant_id, from: { id: checkId, relation: 'rejected_on' } });
    const rejected = fromQc ? q3(Number(q.rejected)) : q3(Number(q.rejected ?? 0));
    await ctx.tx.insert(rejectionNotes).values({
      id, tenantId: ctx.tenantId, companyId: q.company_id, plantId: q.plant_id, checkId, opcId: q.opc_id, cardId: q.card_id, part: fromQc ? 'rejected' : null,
      rejected: String(rejected), qcReason: (q.failed ? `${q.failed} failed` : null) ?? q.note,
      rework: String(fromQc ? 0 : rejected), scrap: String(fromQc ? rejected : 0), createdBy: ctx.userId,
    });
    return this.get(ctx, id);
  }

  /**
   * Start rework (owner 2026-12-15, the flowchart's Rework → Rework Execution): QC's rework bucket goes straight to a
   * rework card at the step, one button, no note to fill. Kept as a submitted note of the check's rework part (its record;
   * cancelled while the card has no entry, the pieces wait again). The card's Complete raises a new IPQC Request
   */
  async startRework(ctx: Ctx, checkId: string) {
    const [q] = (await ctx.tx.execute<{ opc_id: string; card_id: string; company_id: string; plant_id: string; rework: string | null; number: string; status: string; note: string | null; failed: string | null }>(sql`
      select q.opc_id, q.card_id, q.company_id, q.plant_id, q.rework, d.number, d.status, q.note,
        (select string_agg(c->>'parameter', ', ') from jsonb_array_elements(q.checks) c where c->>'result' = 'fail') as failed
      from process_quality_checks q join documents d on d.id = q.id where q.id = ${checkId}`)).rows;
    if (!q) throw new DomainError('In-process check not found', 404);
    await ctx.tx.execute(sql`select id from operation_cards where id = ${q.opc_id} for update`);
    if (q.status === 'cancelled') throw new DomainError(`${q.number} is cancelled`, 409);
    if (!(Number(q.rework ?? 0) > 0)) throw new DomainError(`${q.number} put nothing in Rework`, 409);
    const [live] = (await ctx.tx.execute<{ number: string; corrective: string | null }>(sql`
      select d.number, (select x.number from documents x where x.id = n.corrective_id) as corrective from rejection_notes n join documents d on d.id = n.id
      where n.check_id = ${checkId} and d.status <> 'cancelled' and (n.part is null or n.part = 'rework') limit 1`)).rows;
    if (live) throw new DomainError(`${q.number}'s rework is started already${live.corrective ? ` on ${live.corrective}` : ` (${live.number})`}`, 409);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: RJN, companyId: q.company_id, plantId: q.plant_id, from: { id: checkId, relation: 'rejected_on' } });
    const rework = q3(Number(q.rework));
    await ctx.tx.insert(rejectionNotes).values({
      id, tenantId: ctx.tenantId, companyId: q.company_id, plantId: q.plant_id, checkId, opcId: q.opc_id, cardId: q.card_id, part: 'rework',
      rejected: String(rework), rework: String(rework), qcReason: (q.failed ? `${q.failed} failed` : null) ?? q.note, createdBy: ctx.userId,
    });
    return this.submitOfCheck(ctx, await this.get(ctx, id));
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from rejection_notes where id = ${id} for update`);
    return this.get(ctx, id);
  }

  private num(v: unknown, what: string, was: number) {
    if (v === undefined) return was;
    if (v === null || v === '') return 0;
    const x = Number(v);
    if (!Number.isFinite(x) || x < 0) throw new DomainError(`${what} is 0 or more`, 422);
    return q3(x);
  }

  private async reasonOk(ctx: Ctx, rid: string | null) {
    if (!rid) return null;
    const [r] = await ctx.tx.select({ id: reasons.id }).from(reasons).where(and(eq(reasons.id, rid), eq(reasons.kind, 'waste'), eq(reasons.status, 1))).limit(1);
    if (!r) throw new DomainError('That is not a waste reason (Master › Reasons)', 422);
    return r.id;
  }

  /** A draft's decision changed: never more than was rejected */
  async update(ctx: Ctx, id: string, input: RejectionNoteInput) {
    const n = await this.locked(ctx, id);
    if (n.status !== 'draft') throw new DomainError(`${n.number} is ${n.statusLabel}: only a draft is changed`, 409);
    const rework = this.num(input.rework, 'Rework', n.rework);
    const scrap = this.num(input.scrap, 'Scrap', n.scrap);
    const waste = this.num(input.waste, 'Waste', n.waste);
    if (q3(rework + scrap + waste - n.rejected) > 0) throw new DomainError(`Rework, Scrap and Waste make ${qtyText(rework + scrap + waste)}: more than the ${qtyText(n.rejected)} ${n.unit} rejected`, 422);
    const reasonId = input.reasonCode ? await reasonIdOf(ctx, 'waste', input.reasonCode) : await this.reasonOk(ctx, input.reasonId === undefined ? n.reasonId : input.reasonId || null);
    const note = input.note === undefined ? n.note : String(input.note ?? '').trim() || null;
    if (note && note.length > 1000) throw new DomainError('The note is at most 1,000 characters', 422);
    await ctx.tx.update(rejectionNotes).set({ rework: String(rework), scrap: String(scrap), waste: String(waste), reasonId, note, updatedAt: new Date() }).where(eq(rejectionNotes.id, id));
    return this.get(ctx, id);
  }

  /**
   * Submitted: the decision done. Rework: a draft rework challan of those pieces to the same job worker; Scrap and Waste:
   * the step's waste (one entry, the reason given). The order and the step follow
   */
  async submit(ctx: Ctx, id: string) {
    const n = await this.locked(ctx, id);
    if (n.status !== 'draft') throw new DomainError(`Can't submit ${n.number}: it is ${n.statusLabel}`, 409);
    if (n.checkId) return this.submitOfCheck(ctx, n);
    const w = await this.held(ctx, n.challanId as string, n.inwardNo as number);
    if (!w || w.rejectedAs !== 'hold') throw new DomainError(`Inward ${n.inwardNo} of ${n.challanNumber} is not held for a decision any more (cancelled or decided): cancel ${n.number}`, 409);
    const decided = q3(n.rework + n.scrap + n.waste);
    if (Math.abs(decided - n.rejected) > 0.0005) throw new DomainError(`Decide all ${qtyText(n.rejected)} ${n.unit}: Rework, Scrap and Waste make ${qtyText(decided)}`, 422);
    const lost = q3(n.scrap + n.waste);
    if (lost > 0 && !n.reasonId) throw new DomainError('Choose the reason for the scrap and waste (Master › Reasons › waste)', 422);
    const job = await this.docs.get(ctx, n.cardId);
    if (job.status !== 'in_process') throw new DomainError(`${job.label} is ${job.status.replace(/_/g, ' ')}: its rejected pieces are decided while it is in process`, 409);
    const what = (q: number, word: string) => (q > 0 ? `${qtyText(q)} ${word}` : '');
    const said = [what(n.rework, 'for rework'), what(n.scrap, 'scrap'), what(n.waste, 'waste')].filter(Boolean).join(', ');
    let rowId: string | null = null;
    if (lost > 0) {
      await this.opcs.addEntry(ctx, n.opcId, {
        good: 0, final: false, overWasteReasonId: n.reasonId,
        waste: [...(n.scrap > 0 ? [{ phase: 'running', reasonId: n.reasonId ?? undefined, quantity: n.scrap }] : []), ...(n.waste > 0 ? [{ phase: 'running', reasonId: n.reasonId ?? undefined, quantity: n.waste }] : [])],
        note: `${n.number}: ${n.challanNumber} inward ${n.inwardNo}, rejected (${n.qcReason ?? 'QC'}): ${said}`,
      }, { wholeOperation: true, measured: true });
      const [row] = await ctx.tx.select({ id: operationCardRows.id }).from(operationCardRows).where(eq(operationCardRows.cardId, n.opcId)).orderBy(desc(operationCardRows.rowNo)).limit(1);
      rowId = row.id;
    }
    let reworkId: string | null = null;
    if (n.rework > 0) {
      const lines = await this.work.linesFor(ctx, n.opcId, n.rework, false);
      const rework = await this.work.draft(ctx, n.opcId, { pieces: n.rework, lines, note: `Rework (${n.number}) of ${n.challanNumber} inward ${n.inwardNo}: ${n.qcReason ?? 'rejected at QC'}`, rate: null }, { kind: 'rework', parentId: n.challanId, orderId: n.scoId });
      reworkId = rework.id;
      await ctx.tx.update(jobWorkInwards).set({ reworkId }).where(eq(jobWorkInwards.id, w.id));
    }
    await ctx.tx.update(rejectionNotes).set({ rowId, reworkChallanId: reworkId, submittedAt: new Date(), updatedAt: new Date() }).where(eq(rejectionNotes.id, id));
    await this.docs.transition(ctx, { id, action: 'submit' });
    if (n.scoId) await this.sc.follow(ctx, n.scoId);
    return this.get(ctx, id);
  }

  /**
   * An in-process check's note submitted: Rework makes a corrective card of those pieces at the step (in what the step
   * gives: its sheets for printing, its pieces for die-cutting); Scrap and Waste are kept on the note
   */
  private async submitOfCheck(ctx: Ctx, n: Awaited<ReturnType<RejectionNoteService['get']>>) {
    await ctx.tx.execute(sql`select id from operation_cards where id = ${n.opcId} for update`);
    const check = await this.docs.get(ctx, n.checkId as string);
    if (check.status === 'cancelled') throw new DomainError(`${check.label} is cancelled: cancel ${n.number}`, 409);
    const decided = q3(n.rework + n.scrap + n.waste);
    if (Math.abs(decided - n.rejected) > 0.0005) throw new DomainError(`Decide all ${qtyText(n.rejected)} ${n.unit}: Rework, Scrap and Waste make ${qtyText(decided)}`, 422);
    if (q3(n.scrap + n.waste) > 0 && !n.reasonId) throw new DomainError('Choose the reason for the scrap and waste (Master › Reasons › waste)', 422);
    const job = await this.docs.get(ctx, n.cardId);
    // Completed with rejected pieces still undecided (plan.txt walk 2026-12-20): its close waits for this note, so Scrap
    // and Waste are still decided (they only record the loss); Rework makes a new card, so only while it is in process
    if (job.status === 'completed' && n.rework > 0) throw new DomainError(`${job.label} is completed: its rejected pieces are only scrapped or wasted now (rework is decided while it is in process)`, 409);
    if (job.status !== 'in_process' && job.status !== 'completed') throw new DomainError(`${job.label} is ${job.status.replace(/_/g, ' ')}: its rejected pieces are decided while it is in process`, 409);
    let correctiveId: string | null = null;
    if (n.rework > 0) {
      const [op] = (await ctx.tx.execute<{ planned_in: string; allowance: string; planned_out: string; unit_out: string }>(sql`select planned_in, allowance, planned_out, unit_out from operation_cards where id = ${n.opcId}`)).rows;
      const pieces = q3(n.rework * conversionOf({ plannedIn: Number(op.planned_in), allowance: Number(op.allowance), plannedOut: Number(op.planned_out) }));
      if (!Number.isInteger(pieces)) throw new DomainError(`Rework is ${qtyText(pieces)} ${op.unit_out}: rework a quantity that makes whole ${op.unit_out}`, 422);
      correctiveId = (await this.rework.corrective(ctx, n.opcId, { quantity: pieces, note: n.part === 'rework' ? `Rework of what ${check.label} put in Rework${n.qcReason ? ` (${n.qcReason})` : ''}` : `${n.number}: rework of what ${check.label} rejected${n.qcReason ? ` (${n.qcReason})` : ''}` })).id;
    }
    await ctx.tx.update(rejectionNotes).set({ correctiveId, submittedAt: new Date(), updatedAt: new Date() }).where(eq(rejectionNotes.id, n.id));
    await this.docs.transition(ctx, { id: n.id, action: 'submit' });
    return this.get(ctx, n.id);
  }

  /**
   * Cancelled with a reason. A draft moved nothing. A submitted one: its rework challan only while a draft (cancelled
   * with it), its step entry only while it is the step's latest (reversed): the pieces are held again
   */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    const n = await this.locked(ctx, id);
    if (n.status === 'cancelled') throw new DomainError(`${n.number} is already cancelled`, 409);
    if (n.status === 'submitted' && n.correctiveId) {
      // An in-process check's: its corrective card only while nothing is entered on it (cancelled with it)
      const [c] = (await ctx.tx.execute<{ number: string; status: string; rows: number }>(sql`
        select d.number, d.status, (select count(*)::int from operation_card_rows r where r.card_id = d.id and r.reversed_at is null) as rows from documents d where d.id = ${n.correctiveId}`)).rows;
      if (c.rows > 0) throw new DomainError(`Its rework is entered on ${c.number}: reverse those entries first`, 409);
      if (c.status !== 'cancelled') await this.docs.transition(ctx, { id: n.correctiveId, action: 'cancel', reason: `${n.number} cancelled: ${why}` });
    }
    if (n.status === 'submitted' && n.challanId) {
      if (n.reworkChallanId) {
        const rw = await this.docs.get(ctx, n.reworkChallanId);
        if (!['draft', 'cancelled'].includes(rw.status)) throw new DomainError(`Its rework went to the job worker on ${rw.label}: cancel that first`, 409);
      }
      if (n.rowId) {
        const [latest] = await ctx.tx.select({ id: operationCardRows.id }).from(operationCardRows).where(and(eq(operationCardRows.cardId, n.opcId), isNull(operationCardRows.reversedAt))).orderBy(desc(operationCardRows.rowNo)).limit(1);
        if (latest?.id !== n.rowId) throw new DomainError(`Its scrap and waste entry is not ${n.opcNumber}'s latest: reverse the later one first`, 409);
      }
      if (n.reworkChallanId) {
        const rw = await this.docs.get(ctx, n.reworkChallanId);
        if (rw.status === 'draft') await this.docs.transition(ctx, { id: n.reworkChallanId, action: 'cancel', reason: `${n.number} cancelled: ${why}` });
        await ctx.tx.update(jobWorkInwards).set({ reworkId: null }).where(and(eq(jobWorkInwards.challanId, n.challanId), eq(jobWorkInwards.inwardNo, n.inwardNo as number)));
      }
      if (n.rowId) await this.opcs.reverseLast(ctx, n.opcId, `${n.number} cancelled: ${why}`);
    }
    await ctx.tx.update(rejectionNotes).set({ cancelledAt: new Date(), cancelReason: why, updatedAt: new Date() }).where(eq(rejectionNotes.id, id));
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    if (n.scoId) await this.sc.follow(ctx, n.scoId);
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [r] = await ctx.tx.select().from(rejectionNotes).where(eq(rejectionNotes.id, id)).limit(1);
    if (!r) throw new DomainError('Rejection Note not found', 404);
    const kinds = await this.opTypes.catalogue(ctx);
    const [x] = (await ctx.tx.execute<{ challan: string | null; opc: string; operation: string; unit: string; unit_out: string; job: string; sco: string | null; supplier: string | null; reason: string | null; reason_code: string | null; inward_date: string | null; qc_by: string | null; qc_at: Date | null; rework: string | null; rework_status: string | null; scr_id: string | null; scr: string | null; check_no: string | null; check_date: string | null; check_by: string | null; check_at: Date | null; corrective: string | null; corrective_status: string | null }>(sql`
      select cd.number as challan, od.number as opc, o.operation, o.unit_in as unit, o.unit_out, jd.number as job, sd.number as sco, s.name as supplier, rs.label as reason, rs.code as reason_code,
        coalesce(w.inward_date::text, q.inspection_date::text) as inward_date, coalesce(u.name, qu.name) as qc_by, coalesce(w.qc_at, q.created_at) as qc_at, rd.number as rework, rd.status as rework_status,
        qd.number as check_no, q.inspection_date::text as check_date, qu.name as check_by, q.created_at as check_at, ccd.number as corrective, ccd.status as corrective_status,
        (select i.receipt_id from subcontracting_receipt_items i where i.challan_id = ${r.challanId} and i.inward_no = ${r.inwardNo} limit 1) as scr_id,
        (select d2.number from subcontracting_receipt_items i join documents d2 on d2.id = i.receipt_id where i.challan_id = ${r.challanId} and i.inward_no = ${r.inwardNo} limit 1) as scr
      from rejection_notes n left join documents cd on cd.id = n.challan_id join operation_cards o on o.id = n.opc_id join documents od on od.id = o.id
      join documents jd on jd.id = n.card_id left join suppliers s on s.id = n.supplier_id left join documents sd on sd.id = n.sco_id
      left join process_quality_checks q on q.id = n.check_id left join documents qd on qd.id = q.id left join users qu on qu.id = q.inspector_id
      left join documents ccd on ccd.id = n.corrective_id
      left join reasons rs on rs.id = n.reason_id left join documents rd on rd.id = n.rework_challan_id
      left join job_work_inwards w on w.challan_id = n.challan_id and w.inward_no = n.inward_no and w.cancelled_at is null
      left join users u on u.id = w.qc_by
      where n.id = ${id}`)).rows;
    return {
      id, number: doc.label, status: doc.status, statusLabel: RJN_WORDS[doc.status] ?? doc.status, companyId: r.companyId, plantId: r.plantId,
      challanId: r.challanId, challanNumber: x.challan, inwardNo: r.inwardNo, inwardDate: x.inward_date, receiptId: x.scr_id, receiptNumber: x.scr,
      opcId: r.opcId, opcNumber: x.opc, operation: kinds.label(x.operation), unit: x.unit, cardId: r.cardId, jobNumber: x.job, scoId: r.scoId, scoNumber: x.sco,
      supplierId: r.supplierId, supplierName: x.supplier, rejected: Number(r.rejected), qcReason: r.qcReason, qcBy: x.qc_by, qcAt: x.qc_at,
      rework: Number(r.rework), scrap: Number(r.scrap), waste: Number(r.waste), reasonId: r.reasonId, reasonCode: x.reason_code, reasonLabel: x.reason, note: r.note,
      reworkChallanId: r.reworkChallanId, reworkChallanNumber: x.rework, reworkChallanStatus: x.rework_status, rowId: r.rowId,
      // In house (owner 2026-12-13): the in-process check it decides, and the corrective card its rework made
      checkId: r.checkId, part: r.part, checkNumber: x.check_no, correctiveId: r.correctiveId, correctiveNumber: x.corrective, correctiveStatus: x.corrective_status, unitOut: x.unit_out,
      submittedAt: r.submittedAt, cancelledAt: r.cancelledAt, cancelReason: r.cancelReason, createdAt: r.createdAt,
    };
  }

  /** The list (the Job Sheet list's look: by status, newest first) */
  async list(ctx: Ctx, input: { plantIds: string[]; statuses?: string[]; q?: string | null; page?: number; limit?: number }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.max(1, Math.floor(input.limit ?? 25));
    if (!input.plantIds.length) return { data: [], pagination: { total: 0, page, limit, totalPages: 0, hasNextPage: false, hasPrevPage: false } };
    const like = input.q?.trim() ? likeText(input.q.trim()) : null;
    const where = sql`n.plant_id in ${input.plantIds} ${input.statuses?.length ? sql`and d.status in ${input.statuses}` : sql``}
      ${like ? sql`and (d.number ilike ${like} or s.name ilike ${like} or jd.number ilike ${like} or cd.number ilike ${like} or qd.number ilike ${like})` : sql``}`;
    const from = sql`from rejection_notes n join documents d on d.id = n.id left join suppliers s on s.id = n.supplier_id join documents jd on jd.id = n.card_id left join documents cd on cd.id = n.challan_id
      left join documents qd on qd.id = n.check_id`;
    const [{ total }] = (await ctx.tx.execute<{ total: number }>(sql`select count(*)::int as total ${from} where ${where}`)).rows;
    const ids = (await ctx.tx.execute<{ id: string }>(sql`select n.id ${from} where ${where} order by d.created_at desc limit ${limit} offset ${(page - 1) * limit}`)).rows;
    const data = await Promise.all(ids.map((r) => this.get(ctx, r.id)));
    const totalPages = Math.ceil(total / limit);
    return { data, pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 } };
  }

  /** Rejected pieces waiting for a decision (owner 2026-12-04: on the Job Work QC page): no note, or a draft one */
  async waiting(ctx: Ctx, plantIds: string[]) {
    if (!plantIds.length) return [];
    const kinds = await this.opTypes.catalogue(ctx);
    const rows = (await ctx.tx.execute<{ challan_id: string; challan: string; inward_no: number; rejected: string; reason: string | null; qc_at: Date | null; supplier: string; job: string; opc_id: string; opc: string; operation: string; unit_in: string; sco_id: string | null; sco: string | null; note_id: string | null; note: string | null }>(sql`
      select c.id as challan_id, cd.number as challan, w.inward_no, w.rejected, w.qc_reason as reason, w.qc_at, s.name as supplier, jd.number as job, o.id as opc_id, od.number as opc, o.operation, o.unit_in,
        c.subcontracting_order_id as sco_id, (select number from documents x where x.id = c.subcontracting_order_id) as sco,
        (select n.id from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'draft' limit 1) as note_id,
        (select nd.number from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'draft' limit 1) as note
      from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents cd on cd.id = c.id join suppliers s on s.id = c.supplier_id
      join operation_cards o on o.id = c.opc_id join documents od on od.id = o.id join documents jd on jd.id = c.card_id
      where w.cancelled_at is null and w.rejected_as = 'hold' and c.plant_id in ${plantIds}
        and not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'submitted')
      order by w.qc_at nulls last`)).rows;
    // In house (owner 2026-12-13): what in-process checks rejected by count, with no submitted note
    const checks = (await ctx.tx.execute<{ check_id: string; check: string; rejected: string; qc_at: Date; job: string; opc_id: string; opc: string; operation: string; unit_in: string; note_id: string | null; note: string | null }>(sql`
      select q.id as check_id, qd.number as check, q.rejected, q.created_at as qc_at, jd.number as job, o.id as opc_id, od.number as opc, o.operation, o.unit_in,
        (select n.id from rejection_notes n join documents nd on nd.id = n.id where n.check_id = q.id and nd.status = 'draft' and n.part is distinct from 'rework' limit 1) as note_id,
        (select nd.number from rejection_notes n join documents nd on nd.id = n.id where n.check_id = q.id and nd.status = 'draft' and n.part is distinct from 'rework' limit 1) as note
      from process_quality_checks q join documents qd on qd.id = q.id join operation_cards o on o.id = q.opc_id join documents od on od.id = o.id join documents jd on jd.id = q.card_id
      where qd.status <> 'cancelled' and q.rejected > 0 and q.plant_id in ${plantIds} and jd.status = 'in_process'
        and not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id where n.check_id = q.id and nd.status = 'submitted' and n.part is distinct from 'rework')
      order by q.created_at`)).rows;
    return [...rows.map((r) => ({
      challanId: r.challan_id, challanNumber: r.challan, inwardNo: r.inward_no, rejected: Number(r.rejected), qcReason: r.reason, qcAt: r.qc_at, supplierName: r.supplier, jobNumber: r.job,
      opcId: r.opc_id, opcNumber: r.opc, operation: kinds.label(r.operation), unitIn: r.unit_in, scoId: r.sco_id, scoNumber: r.sco, noteId: r.note_id, noteNumber: r.note, checkId: null as string | null, checkNumber: null as string | null,
    })), ...checks.map((r) => ({
      challanId: null, challanNumber: null, inwardNo: null, rejected: Number(r.rejected), qcReason: null, qcAt: r.qc_at, supplierName: null, jobNumber: r.job,
      opcId: r.opc_id, opcNumber: r.opc, operation: kinds.label(r.operation), unitIn: r.unit_in, scoId: null, scoNumber: null, noteId: r.note_id, noteNumber: r.note, checkId: r.check_id, checkNumber: r.check,
    }))];
  }
}
