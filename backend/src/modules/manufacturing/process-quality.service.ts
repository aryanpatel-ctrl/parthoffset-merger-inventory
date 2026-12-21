import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, documents, ordersReceived, processQualityChecks, users } from '../../db/schema';
import { JobCardService } from '../production/job-card.service';
import { QcParameter, QcReading, QC_COUNTS_ONLY, failedOf, judgeAll, markAll } from './domain/qc-readings';
import { OperationTypesService } from '../masters/operation-types.service';
import { QcRequestService } from './qc-request.service';
import { SettingsService } from '../../core/settings/settings.service';
import { OperationCardService } from './operation-card.service';
import { QcCheckListService } from './qc-check-list.service';
import { givenBy, sourceOf, takenBy } from './domain/step-flow';

const q3 = (n: number) => Math.round(n * 1000) / 1000;
const qtyText = (n: number) => q3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** The in-process quality check's document type (ERPNext: Quality Inspection, Inspection Type In Process) */
export const PQC = 'PQC';

/**
 * In-process quality checks (backend/docs/erpnext-gap-review.md J5; ERPNext: a Quality Inspection of type In Process
 * against a Job Card, its template from the Operation): an Operation Card's readings on its operation's check list for
 * its product's category (the first-piece or OK-sheet check at printing, the die-cut sample, the glue test); accepted
 * when every reading passes, else rejected. No stock moves; a rejected check says so on the card. Cancelled with a reason
 */
@Injectable()
export class ProcessQualityService {
  constructor(private readonly docs: DocumentService, private readonly opcs: OperationCardService, private readonly cards: JobCardService, private readonly lists: QcCheckListService, private readonly settings: SettingsService,
    private readonly opTypes: OperationTypesService, private readonly requests: QcRequestService) {}

  /** The categories its card's work is for: its product's, or every product of the job for a sheet-level step */
  private async categoriesOf(ctx: Ctx, cardId: string, sobId: string | null) {
    const job = await this.cards.get(ctx, cardId);
    const orderIds = job.rows.filter((r) => !sobId || r.sobId === sobId).map((r) => r.orderId).filter(Boolean) as string[];
    if (!orderIds.length) return [];
    return (await ctx.tx.select({ c: ordersReceived.categoryId }).from(ordersReceived).where(inArray(ordersReceived.id, orderIds))).map((r) => r.c);
  }

  /**
   * What the check asks on this card: its process's QC template (the Process Master, owner 2026-12-14), else the check
   * list that fits its product; with counts only each parameter is marked Pass or Defect, else read. The final flow: the
   * IPQC Requests waiting (the oldest first), each decided whole
   */
  async form(ctx: Ctx, opcId: string) {
    const card = await this.opcs.get(ctx, opcId);
    const [op] = (await ctx.tx.execute<{ sob_id: string | null; card_id: string; outside: boolean }>(sql`select sob_id, card_id, outside from operation_cards where id = ${opcId}`)).rows;
    // Counts only (owner 2026-12-14, the setting): how many passed and failed, no readings or sample size
    const countsOnly = (await this.settings.get<boolean>(ctx, QC_COUNTS_ONLY, { companyId: card.companyId, plantId: card.plantId })).value !== false;
    const kinds = await this.opTypes.catalogue(ctx);
    const def = kinds.has(card.operation) ? kinds.def(card.operation) : null;
    const template = def?.qcTemplateId ? await this.lists.get(ctx, def.qcTemplateId) : null;
    const list = template ?? (countsOnly ? null : await this.lists.listFor(ctx, { stage: 'in_process', operation: card.operation, categoryIds: await this.categoriesOf(ctx, op.card_id, op.sob_id) }));
    // The template marked Pass or Defect (counts only); read as before otherwise
    const marks = countsOnly && !!list;
    const flow = await this.opcs.flowOn(ctx, { companyId: card.companyId, plantId: card.plantId });
    const requests = flow ? await this.requests.ofStep(ctx, opcId, { pending: true }) : [];
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, card.companyId));
    const step = await this.stepOf(ctx, opcId);
    return {
      today: localToday(company.timeZone), card: { id: opcId, number: card.number, label: card.label, status: card.status, unit: (card as { unitIn?: string }).unitIn ?? null },
      // QC by quantity (owner 2026-12-13): what it made, what its checks inspected, what is still to inspect; whole: none asked
      countsOnly, byQuantity: step.by === 'quantity', made: step.made, accepted: step.accepted, rejected: step.rejected, toInspect: step.toInspect, onHold: step.onHold,
      // Quality Hold (owner 2026-12-14): its checks' holds no later check decided yet, each decided on its own
      holds: step.by === 'quantity' ? await this.openHolds(ctx, opcId) : [],
      checkList: list ? { id: list.id, name: list.name, template: !!template } : null, marks,
      checks: (list?.parameters ?? []).map((p) => (marks ? { ...p, readings: null, value: null, manual: true, result: undefined as 'pass' | undefined }
        : { ...p, readings: p.numeric ? [] : null, value: null, // A check by hand starts unmarked (owner 2026-11-26: an untouched one was saved as Pass)
          manual: !p.numeric && !p.expected, result: (!p.numeric && !p.expected ? undefined : 'pass') as 'pass' | undefined })),
      hint: list || countsOnly ? null : `No in-process check list for ${card.label}: set one up under Masters › QC Templates`,
      // The final flow: its waiting IPQC Requests (each decided whole), whether QC may send pieces to rework, the check's name
      flow, requests: requests.map((r) => ({ id: r.id, number: r.number, quantity: r.quantity, unit: r.unit, rowNo: r.rowNo, at: r.createdAt })),
      reworkAllowed: def?.reworkAllowed ?? true, qcType: op.outside ? 'Return QC' : 'IPQC',
    };
  }

  /**
   * The step's check as the flow reads it: counted by quantity when its process holds its output for the check and its
   * way (the setting, or its latest check's) is by quantity; what it made, inspected and still has to inspect
   */
  private async stepOf(ctx: Ctx, opcId: string) {
    const [op] = (await ctx.tx.execute<{ submission_id: string; kind: string }>(sql`select submission_id, kind from operation_cards where id = ${opcId}`)).rows;
    const me = op?.kind === 'step' ? (await this.opcs.stepsOf(ctx, op.submission_id)).find((s) => s.id === opcId) : undefined;
    if (!me?.checkRequired || me.checkBy !== 'quantity') return { by: 'whole' as const, made: me?.good ?? 0, accepted: 0, rejected: 0, toInspect: 0, onHold: 0 };
    return { by: 'quantity' as const, made: me.made, accepted: me.inspected.accepted, rejected: me.inspected.rejected, toInspect: me.toInspect, onHold: me.onHold ?? 0 };
  }

  /** A card's checks whose hold no live later check decided yet */
  private async openHolds(ctx: Ctx, opcId: string) {
    const rows = (await ctx.tx.execute<{ id: string; number: string; on_hold: string; hold_reason: string; inspection_date: string }>(sql`
      select q.id, d.number, q.on_hold, q.hold_reason, q.inspection_date from process_quality_checks q join documents d on d.id = q.id
      where q.opc_id = ${opcId} and q.on_hold is not null and d.status <> 'cancelled'
        and not exists (select 1 from process_quality_checks h join documents hd on hd.id = h.id where h.hold_of = q.id and hd.status <> 'cancelled')
      order by q.created_at`)).rows;
    return rows.map((r) => ({ id: r.id, number: r.number, onHold: Number(r.on_hold), reason: r.hold_reason, inspectionDate: r.inspection_date }));
  }

  async decide(ctx: Ctx, opcId: string, input: { result?: string | null; inspectionDate?: string | null; sampleSize?: number | null; checks?: Partial<QcReading>[]; note?: string | null; accepted?: number | string | null; rejected?: number | string | null; onHold?: number | string | null; holdReason?: string | null; rework?: number | string | null; requestId?: string | null }) {
    await ctx.tx.execute(sql`select id from operation_cards where id = ${opcId} for update`);
    const form = await this.form(ctx, opcId);
    if (form.card.status === 'cancelled') throw new DomainError(`${form.card.number} is cancelled`, 409);
    if (!form.checkList && !form.countsOnly) throw new DomainError(form.hint as string, 409);
    const inspectionDate = String(input.inspectionDate || form.today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inspectionDate) || inspectionDate > form.today) throw new DomainError(`The inspection date is a date like ${form.today}, not in the future`, 422);
    const sampleSize = input.sampleSize === undefined || input.sampleSize === null ? 1 : Number(input.sampleSize);
    if (!(Number.isInteger(sampleSize) && sampleSize >= 1)) throw new DomainError('The sample size is a whole number, 1 or more', 422);
    const params: QcParameter[] = form.checks.map(({ parameter, numeric, min, max, expected, unit }) => ({ parameter, numeric, min, max, expected, unit }));
    // The template marked Pass or Defect (counts only), or read; counts only with no template: no rows
    const judged = form.marks ? markAll(params, input.checks ?? []) : form.countsOnly ? { rows: [] as QcReading[], error: null } : judgeAll(params, input.checks?.length ? input.checks : form.checks);
    if (judged.error) throw new DomainError(judged.error, 422);
    // Counts only: a whole card is passed or failed as said; by quantity, the counts decide below
    if (form.countsOnly && !form.byQuantity && !['accepted', 'rejected', 'pass', 'fail'].includes(String(input.result ?? ''))) throw new DomainError('Pass or fail?', 422);
    let result: 'accepted' | 'rejected' = form.countsOnly ? (['rejected', 'fail'].includes(String(input.result ?? '')) ? 'rejected' : 'accepted') : failedOf(judged.rows).length ? 'rejected' : 'accepted';
    // QC by quantity (owner 2026-12-13): of what is still to inspect, how many it accepted and rejected (none given: all
    // of it, as the readings judged); some may be left for a later check. A failed reading with nothing rejected says why
    let quantities: { accepted: number; rejected: number; onHold: number; holdReason: string | null; rework: number } | null = null;
    // The final flow: the IPQC Request it decides (asked, else the oldest waiting); none waiting: what is still to inspect
    const request = form.requests.length ? (input.requestId ? form.requests.find((r) => r.id === input.requestId) : form.requests[0]) : null;
    if (input.requestId && !request) throw new DomainError('That IPQC Request is not waiting for QC on this card', 409);
    if (!form.byQuantity && Number(input.onHold ?? 0) > 0) throw new DomainError(`${form.card.number} is checked as a whole card: put it on hold by counting (System Settings › Production: QC by quantity)`, 422);
    if (form.byQuantity) {
      const n = (v: unknown, what: string) => {
        if (v === undefined || v === null || v === '') return null;
        const x = Number(v);
        if (!Number.isFinite(x) || x < 0) throw new DomainError(`${what} is 0 or more`, 422);
        return q3(x);
      };
      const givenA = n(input.accepted, 'Accepted');
      const givenR = n(input.rejected, 'Rejected');
      // Rework (owner 2026-12-14, the final flow's fourth bucket): only where the Process Master allows it
      const rework = n(input.rework, 'Rework') ?? 0;
      if (rework > 0 && !form.reworkAllowed) throw new DomainError(`${form.card.label} allows no rework (Process Master): put them in Rejected`, 422);
      // Quality Hold (owner 2026-12-14): a count put aside with a reason, decided by a later check (Decide hold)
      const onHold = n(input.onHold, 'On hold') ?? 0;
      const holdReason = String(input.holdReason ?? '').trim();
      if (onHold > 0 && holdReason.length < MIN_REASON) throw new DomainError(`Say why ${qtyText(onHold)} ${form.card.unit ?? ''} are on hold (at least ${MIN_REASON} characters)`, 422);
      // A request is decided whole: its quantity is what this check inspects
      const inspect = request ? Math.min(request.quantity, form.toInspect) : form.toInspect;
      const open = q3(Math.max(0, inspect - onHold - rework));
      const accepted = givenA ?? (givenR !== null ? q3(Math.max(0, open - givenR)) : result === 'accepted' ? open : 0);
      const rejected = givenR ?? (givenA !== null ? 0 : result === 'rejected' ? open : 0);
      const unit = form.card.unit ?? '';
      if (request && q3(accepted + rejected + rework + onHold - inspect) !== 0) {
        throw new DomainError(`Accepted, rejected, rework and on hold make ${qtyText(accepted + rejected + rework + onHold)} ${unit}: ${request.number} is ${qtyText(inspect)} ${unit}, all of it decided at once`, 422);
      }
      if (q3(accepted + rejected + rework + onHold - form.toInspect) > 0) {
        throw new DomainError(`Accepted${onHold > 0 ? ', rejected and on hold' : ' and rejected'} make ${qtyText(accepted + rejected + onHold)} ${unit}: more than the ${qtyText(form.toInspect)} ${unit} still to inspect (${qtyText(form.made)} made, ${qtyText(form.accepted + form.rejected)} inspected before${form.onHold > 0 ? `, ${qtyText(form.onHold)} on hold` : ''})`, 422);
      }
      if (result === 'rejected' && rejected === 0 && accepted > 0 && !input.note?.trim()) {
        throw new DomainError(`${failedOf(judged.rows).map((r) => r.parameter).join(', ')} failed, and nothing is rejected: say why it is accepted`, 422);
      }
      quantities = { accepted, rejected, onHold, holdReason: onHold > 0 ? holdReason : null, rework };
      // Counts only: rejected when nothing of it passed (or is held), else accepted with its count of fails
      if (form.countsOnly) result = rejected + rework > 0 && accepted + onHold === 0 ? 'rejected' : 'accepted';
    }
    const card = await this.opcs.get(ctx, opcId);
    const id = crypto.randomUUID();
    await this.docs.register(ctx, { id, docType: PQC, companyId: card.companyId, plantId: card.plantId, from: { id: opcId, relation: 'inspected_as' } });
    await ctx.tx.insert(processQualityChecks).values({
      id, tenantId: ctx.tenantId, companyId: card.companyId, plantId: card.plantId, opcId, cardId: card.job.id, checkListId: form.checkList?.id ?? null, inspectionDate,
      inspectorId: ctx.userId, sampleSize, checks: judged.rows, result, note: input.note?.trim() || null, createdBy: ctx.userId,
      accepted: quantities ? String(quantities.accepted) : null, rejected: quantities ? String(quantities.rejected) : null,
      onHold: quantities && quantities.onHold > 0 ? String(quantities.onHold) : null, holdReason: quantities?.holdReason ?? null,
      rework: quantities && (request || quantities.rework > 0) ? String(quantities.rework) : null, requestId: quantities && request ? request.id : null,
    });
    if (quantities && request) await this.requests.inspected(ctx, request.id);
    return this.get(ctx, id);
  }

  /**
   * Decide hold (owner 2026-12-14, the flowchart's Quality Hold → back to QC): a check of the pieces a check put on hold,
   * all of them accepted or rejected, with a note; its rejected wait for a Rejection Note as any check's. Its readings are
   * the held check's. Cancelled, the hold is open again
   */
  async decideHold(ctx: Ctx, checkId: string, input: { accepted?: number | string | null; rejected?: number | string | null; note?: string | null; inspectionDate?: string | null }) {
    const opcId = await this.opcOf(ctx, checkId);
    await ctx.tx.execute(sql`select id from operation_cards where id = ${opcId} for update`);
    const held = await this.get(ctx, checkId);
    if (held.status === 'cancelled') throw new DomainError(`${held.number} is cancelled`, 409);
    if (!(held.onHold && held.onHold > 0)) throw new DomainError(`${held.number} put nothing on hold`, 409);
    if (held.holdDecidedOn) throw new DomainError(`${held.number}'s hold is decided on ${held.holdDecidedOn.number} already`, 409);
    const form = await this.form(ctx, opcId);
    if (form.card.status === 'cancelled') throw new DomainError(`${form.card.number} is cancelled`, 409);
    const unit = form.card.unit ?? '';
    const n = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
    const givenA = n(input.accepted);
    const givenR = n(input.rejected);
    for (const [v, what] of [[givenA, 'Accepted'], [givenR, 'Rejected']] as const) if (v !== null && !(Number.isFinite(v) && v >= 0)) throw new DomainError(`${what} is 0 or more`, 422);
    const accepted = q3(givenA ?? Math.max(0, held.onHold - (givenR ?? 0)));
    const rejected = q3(givenR ?? Math.max(0, held.onHold - accepted));
    if (q3(accepted + rejected - held.onHold) !== 0) throw new DomainError(`Accepted and rejected make ${qtyText(accepted + rejected)} ${unit}: the hold is ${qtyText(held.onHold)} ${unit}, all of it decided at once`, 422);
    const note = String(input.note ?? '').trim();
    if (note.length < MIN_REASON) throw new DomainError(`Say what the second look found (at least ${MIN_REASON} characters)`, 422);
    const inspectionDate = String(input.inspectionDate || form.today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inspectionDate) || inspectionDate > form.today) throw new DomainError(`The inspection date is a date like ${form.today}, not in the future`, 422);
    const [src] = await ctx.tx.select({ checks: processQualityChecks.checks, checkListId: processQualityChecks.checkListId, sampleSize: processQualityChecks.sampleSize })
      .from(processQualityChecks).where(eq(processQualityChecks.id, checkId)).limit(1);
    const card = await this.opcs.get(ctx, opcId);
    const id = crypto.randomUUID();
    await this.docs.register(ctx, { id, docType: PQC, companyId: card.companyId, plantId: card.plantId, from: { id: checkId, relation: 'hold_decided_as' } });
    await ctx.tx.insert(processQualityChecks).values({
      id, tenantId: ctx.tenantId, companyId: card.companyId, plantId: card.plantId, opcId, cardId: card.job.id, checkListId: src.checkListId, inspectionDate,
      inspectorId: ctx.userId, sampleSize: src.sampleSize, checks: src.checks, result: rejected > 0 && accepted === 0 ? 'rejected' : 'accepted', note, createdBy: ctx.userId,
      accepted: String(accepted), rejected: String(rejected), holdOf: checkId,
    });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [c] = await ctx.tx.select({ c: processQualityChecks, number: documents.number, status: documents.status, inspector: users.name }).from(processQualityChecks)
      .innerJoin(documents, eq(documents.id, processQualityChecks.id)).leftJoin(users, eq(users.id, processQualityChecks.inspectorId)).where(eq(processQualityChecks.id, id)).limit(1);
    if (!c) throw new DomainError('In-process check not found', 404);
    const [opc, job] = await Promise.all([this.docs.get(ctx, c.c.opcId), this.docs.get(ctx, c.c.cardId)]);
    const [list] = c.c.checkListId ? (await ctx.tx.execute<{ name: string }>(sql`select name from qc_check_lists where id = ${c.c.checkListId}`)).rows : [];
    const [{ unit_in: opcUnit }] = (await ctx.tx.execute<{ unit_in: string }>(sql`select unit_in from operation_cards where id = ${c.c.opcId}`)).rows;
    const [note] = (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`
      select n.id, d.number, d.status from rejection_notes n join documents d on d.id = n.id where n.check_id = ${id} and d.status <> 'cancelled' limit 1`)).rows;
    // Quality Hold: the live check that decided its hold, and the check whose hold it decides
    const [decider] = (await ctx.tx.execute<{ id: string; number: string }>(sql`
      select h.id, d.number from process_quality_checks h join documents d on d.id = h.id where h.hold_of = ${id} and d.status <> 'cancelled' limit 1`)).rows;
    const [of] = c.c.holdOf ? (await ctx.tx.execute<{ id: string; number: string }>(sql`select id, number from documents where id = ${c.c.holdOf}`)).rows : [];
    return {
      id, number: c.number, status: c.status, result: c.c.result, inspectionDate: c.c.inspectionDate, inspector: c.inspector, sampleSize: c.c.sampleSize, checks: c.c.checks, note: c.c.note, at: c.c.createdAt,
      accepted: c.c.accepted === null ? null : Number(c.c.accepted), rejected: c.c.rejected === null ? null : Number(c.c.rejected), unit: opcUnit,
      onHold: c.c.onHold === null ? null : Number(c.c.onHold), holdReason: c.c.holdReason,
      rework: c.c.rework === null ? null : Number(c.c.rework),
      request: c.c.requestId ? await (async () => { const r = await this.requests.get(ctx, c.c.requestId as string); return { id: r.id, number: r.number, quantity: r.quantity, unit: r.unit }; })() : null,
      holdDecidedOn: decider ? { id: decider.id, number: decider.number } : null, decidesHoldOf: of ? { id: of.id, number: of.number } : null,
      // Its rejected pieces' Rejection Note (owner 2026-12-13: QC judges, a note decides), if any
      rejectionNote: note ? { id: note.id, number: note.number, status: note.status } : null,
      opc: { id: c.c.opcId, number: opc.label }, job: { id: c.c.cardId, number: job.label }, checkListName: list?.name ?? null,
    };
  }

  /** A card's checks, newest first */
  async ofCard(ctx: Ctx, opcId: string) {
    return ctx.tx.select({ id: processQualityChecks.id, number: documents.number, status: documents.status, result: processQualityChecks.result, inspectionDate: processQualityChecks.inspectionDate,
      accepted: sql<number | null>`${processQualityChecks.accepted}::float8`, rejected: sql<number | null>`${processQualityChecks.rejected}::float8`, onHold: sql<number | null>`${processQualityChecks.onHold}::float8`,
      rework: sql<number | null>`${processQualityChecks.rework}::float8` })
      .from(processQualityChecks).innerJoin(documents, eq(documents.id, processQualityChecks.id)).where(eq(processQualityChecks.opcId, opcId)).orderBy(desc(processQualityChecks.createdAt));
  }

  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the check is cancelled (at least ${MIN_REASON} characters)`, 422);
    const doc = await this.docs.get(ctx, id);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.label} is already cancelled`, 409);
    // Its rejected pieces decided (or being decided) on a Rejection Note: that note goes first
    const [note] = (await ctx.tx.execute<{ number: string }>(sql`select d.number from rejection_notes n join documents d on d.id = n.id where n.check_id = ${id} and d.status <> 'cancelled' limit 1`)).rows;
    if (note) throw new DomainError(`${doc.label} can't be cancelled: its rejected pieces are on ${note.number}. Cancel that first`, 409);
    // Its hold decided on a later check: that check goes first
    const [decider] = (await ctx.tx.execute<{ number: string }>(sql`select d.number from process_quality_checks h join documents d on d.id = h.id where h.hold_of = ${id} and d.status <> 'cancelled' limit 1`)).rows;
    if (decider) throw new DomainError(`${doc.label} can't be cancelled: its hold is decided on ${decider.number}. Cancel that first`, 409);
    // Not once what it let go on was used (owner 2026-11-22, the ERPNext check): the job completed or closed, the next
    // step took from the step it checked, or (the last step) pieces of it were received
    const opcId = await this.opcOf(ctx, id);
    const [opc] = (await ctx.tx.execute<{ submission_id: string; card_id: string; number: string; job_status: string; job_number: string }>(sql`
      select o.submission_id, o.card_id, d.number, jd.status as job_status, jd.number as job_number
      from operation_cards o join documents d on d.id = o.id join documents jd on jd.id = o.card_id where o.id = ${opcId}`)).rows;
    if (opc && ['completed', 'closed'].includes(opc.job_status)) throw new DomainError(`${doc.label} can't be cancelled: ${opc.job_number} is ${opc.job_status}`, 409);
    if (opc) {
      const steps = await this.opcs.stepsOf(ctx, opc.submission_id);
      const next = steps.filter((st) => sourceOf(steps, st)?.id === opcId);
      const used = next.filter((st) => takenBy(st) > 0);
      if (used.length) {
        const numbers = (await ctx.tx.select({ number: documents.number }).from(documents).where(inArray(documents.id, used.map((st) => st.id)))).map((r) => r.number);
        throw new DomainError(`${doc.label} can't be cancelled: ${numbers.join(', ')} already took what ${opc.number} gave after it`, 409);
      }
      // The final flow: never below what its WIP Transfers sent on
      const me = steps.find((st) => st.id === opcId);
      const [mine] = await ctx.tx.select({ accepted: processQualityChecks.accepted, requestId: processQualityChecks.requestId }).from(processQualityChecks).where(eq(processQualityChecks.id, id)).limit(1);
      if (me && (me.transferredOut ?? 0) > 0 && Number(mine?.accepted ?? 0) > 0) {
        const after = givenBy({ ...me, passed: Math.max(0, (me.passed ?? me.good) - Number(mine?.accepted ?? 0)) });
        if (q3((me.transferredOut ?? 0) - after) > 0) throw new DomainError(`${doc.label} can't be cancelled: ${opc.number} sent ${qtyText(me.transferredOut ?? 0)} of its accepted output on WIP Transfers. Cancel those first`, 409);
      }
      if (!next.length) {
        const [received] = (await ctx.tx.execute<{ number: string }>(sql`
          select d.number from production_receipts r join documents d on d.id = r.id where r.card_id = ${opc.card_id} and d.status <> 'cancelled' limit 1`)).rows;
        if (received && steps.some((st) => st.id === opcId)) throw new DomainError(`${doc.label} can't be cancelled: pieces of ${opc.number} were received on ${received.number}`, 409);
      }
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    // Its IPQC Request waits for QC again
    const [req] = await ctx.tx.select({ requestId: processQualityChecks.requestId }).from(processQualityChecks).where(eq(processQualityChecks.id, id)).limit(1);
    if (req?.requestId) await this.requests.reopen(ctx, req.requestId);
    return this.get(ctx, id);
  }

  /** The card a check is of (for the rights) */
  async opcOf(ctx: Ctx, id: string) {
    const [c] = await ctx.tx.select({ opcId: processQualityChecks.opcId }).from(processQualityChecks).where(and(eq(processQualityChecks.id, id))).limit(1);
    if (!c) throw new DomainError('In-process check not found', 404);
    return c.opcId;
  }
}
