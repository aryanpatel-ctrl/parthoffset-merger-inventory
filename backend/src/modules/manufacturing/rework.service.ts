import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import type { Ctx } from '../../db/db.service';
import {
  documents, fgQualityCheckLines, fgQualityChecks, jobCardSubmissions, jobProductStops, jobReprints, machines, operationCards, operationCardSubOperations, operationTypes, reasons, stockBalances, storageLocations,
} from '../../db/schema';
import { JobCardService } from '../production/job-card.service';
import { JOB_CARD } from '../sales/order-flow-hooks';
import { OperationTypesService } from '../masters/operation-types.service';
import { FloorUnit, STANDING_UNIT } from '../masters/domain/units';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { FQC } from './fg-quality.service';

/** The Operation Card's document type (as production-job.service's OPC: kept here so this service needs no job service) */
const OPC = 'OPC';
const words = (s: string) => s.replace(/_/g, ' ');
const why = (text: unknown, what: string) => {
  const t = String(text ?? '').trim();
  if (t.length < MIN_REASON) throw new DomainError(`Say why ${what} (at least ${MIN_REASON} characters)`, 422);
  return t;
};

/**
 * Rework, reprint and cancelled products (backend/docs/manufacturing-erp-flow.md F11; ERPNext: Corrective Job Card).
 * A corrective Operation Card reworks pieces at a step; a rework card takes rejected finished goods back out of
 * quarantine into the job's work in process, to come in again (ProductionReceiptService.receiveRework) and be inspected
 * again; a product of a ganged job is stopped (its untouched steps cancelled, its pieces no longer asked); a reprint asks
 * extra sheets on a supplementary MR and opens the job's finished steps for their second pass
 */
@Injectable()
export class ReworkService {
  constructor(
    private readonly docs: DocumentService,
    private readonly org: OrgService,
    private readonly cards: JobCardService,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditService,
    private readonly opTypes: OperationTypesService,
  ) {}

  private async openSubmission(ctx: Ctx, cardId: string) {
    const [s] = await ctx.tx.select().from(jobCardSubmissions).where(and(eq(jobCardSubmissions.cardId, cardId), isNull(jobCardSubmissions.withdrawnAt))).limit(1);
    if (!s) throw new DomainError('The job is not submitted to production', 409);
    return s;
  }

  /** A new card outside the job's chain (corrective or rework), the next in its order */
  private async newCard(ctx: Ctx, job: { id: string; companyId: string; plantId: string }, card: {
    kind: 'corrective' | 'rework'; operation: string; machineId: string | null; sobId: string | null; unit: FloorUnit; quantity: number; correctsId?: string | null; forOperation?: string | null; reworksWaste?: boolean; reworkOf?: typeof operationCards.$inferInsert['reworkOf']; note: string;
  }) {
    const kinds = await this.opTypes.catalogue(ctx);
    const submission = await this.openSubmission(ctx, job.id);
    if (!kinds.has(card.operation)) throw new DomainError(`"${card.operation}" is not an operation`, 422);
    if (card.machineId) {
      const [m] = await ctx.tx.select({ plantId: machines.plantId, kinds: machines.operationKinds, name: machines.name }).from(machines).where(eq(machines.id, card.machineId)).limit(1);
      if (!m || m.plantId !== job.plantId) throw new DomainError('That machine is not at the job\'s plant', 422);
      if (!m.kinds.includes(card.operation)) throw new DomainError(`${m.name} does not run ${kinds.label(card.operation)}`, 422);
    }
    const [{ next }] = (await ctx.tx.execute<{ next: number }>(sql`select coalesce(max(seq), 0) + 1 as next from operation_cards where submission_id = ${submission.id}`)).rows;
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: OPC, companyId: job.companyId, plantId: job.plantId, from: { id: job.id, relation: 'operation_card' } });
    if (card.correctsId) await this.docs.link(ctx, { fromId: card.correctsId, toId: id, relation: 'corrected_by' });
    await ctx.tx.insert(operationCards).values({
      id, tenantId: ctx.tenantId, companyId: job.companyId, plantId: job.plantId, cardId: job.id, submissionId: submission.id, seq: Number(next),
      operation: card.operation, sobId: card.sobId, required: false, routingStepSeq: 0, machineId: card.machineId, unitIn: card.unit, unitOut: card.unit,
      plannedIn: String(card.quantity), allowance: '0', plannedOut: String(card.quantity), kind: card.kind, correctsId: card.correctsId ?? null, forOperation: card.forOperation ?? null, reworksWaste: !!card.reworksWaste, reworkOf: card.reworkOf ?? null, note: card.note,
    });
    return id;
  }

  /**
   * A corrective Operation Card (ERPNext: Corrective Job Card) for rework at a step of a job in process: `quantity` of
   * what that step gives, at that step's operation (or another) and machine. Its time is in the job's cost (and its
   * finished goods' value when the plant says so). Reworking the step's waste (`reworksWaste`, owner 2026-12-12): its
   * good goes on to the next step as the step's, never more than the step wasted; else (pieces already counted good) it
   * feeds no step
   */
  async corrective(ctx: Ctx, forOpcId: string, input: { quantity?: number; operation?: string | null; forOperation?: string | null; machineId?: string | null; note?: string | null; reworksWaste?: boolean }) {
    const [op] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(eq(operationCards.id, forOpcId)).limit(1);
    if (!op) throw new DomainError('Operation Card not found', 404);
    if (op.op.kind !== 'step') throw new DomainError(`${op.number} is itself a ${op.op.kind} card: correct the step it came from`, 422);
    if (op.status === 'cancelled') throw new DomainError(`${op.number} is cancelled`, 409);
    const job = await this.cards.locked(ctx, op.op.cardId);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${words(job.status)}: rework is entered while the job is in process`, 409);
    const quantity = Number(input.quantity);
    if (!(quantity > 0)) throw new DomainError(`How many ${op.op.unitOut} are reworked?`, 422);
    if (!Number.isInteger(quantity)) throw new DomainError(`${op.op.unitOut} are reworked in whole numbers (${quantity})`, 422);
    const note = why(input.note, 'they are reworked');
    if (input.reworksWaste) {
      // What the step wasted, in what it gives, less what its other waste reworks already plan
      const [w] = (await ctx.tx.execute<{ waste: string; planned_in: string; allowance: string; planned_out: string; planned: string }>(sql`
        select (select coalesce(sum(waste), 0) from operation_card_rows where card_id = ${forOpcId} and reversed_at is null) as waste, o.planned_in, o.allowance, o.planned_out,
          (select coalesce(sum(c.planned_in), 0) from operation_cards c join documents d on d.id = c.id and d.status <> 'cancelled' where c.corrects_id = ${forOpcId} and c.reworks_waste) as planned
        from operation_cards o where o.id = ${forOpcId}`)).rows;
      const good = Number(w.planned_in) - Number(w.allowance);
      const conversion = good > 0 && Number(w.planned_out) > 0 ? Number(w.planned_out) / good : 1;
      const room = Math.max(0, Math.floor(Number(w.waste) * conversion - Number(w.planned) + 1e-9));
      if (quantity > room) throw new DomainError(`${op.number} wasted ${Math.floor(Number(w.waste) * conversion)} ${op.op.unitOut}${Number(w.planned) ? `, ${Number(w.planned)} already being reworked` : ''}: at most ${room} of its waste can be reworked`, 422);
    }
    // ERPNext's Corrective Operation: a process ticked Is Corrective Operation (the step's own process always may), and
    // For Operation: the step's process or one of its sub operations
    const { operation, forOperation } = await this.correctiveChoice(ctx, forOpcId, op.op.operation, input.operation, input.forOperation);
    const id = await this.newCard(ctx, job, {
      // Another process's card runs on none of the step's machines unless one is chosen
      kind: 'corrective', operation, forOperation, machineId: input.machineId === undefined ? (operation === op.op.operation ? op.op.machineId : null) : input.machineId || null,
      sobId: op.op.sobId, unit: op.op.unitOut as FloorUnit, quantity, correctsId: forOpcId, note, reworksWaste: !!input.reworksWaste,
    });
    return { id };
  }

  /** What a step's corrective card may be (ERPNext's Corrective Job Card dialog): its Corrective Operations and For Operations */
  async correctiveOptions(ctx: Ctx, forOpcId: string, stepOperation: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const flagged = await ctx.tx.select({ code: operationTypes.code }).from(operationTypes).where(and(eq(operationTypes.isCorrectiveOperation, true), eq(operationTypes.status, 1)));
    const subs = await ctx.tx.select({ code: operationCardSubOperations.subOperation }).from(operationCardSubOperations).where(eq(operationCardSubOperations.cardId, forOpcId)).orderBy(asc(operationCardSubOperations.lineNo));
    const named = (c: string) => ({ code: c, label: kinds.has(c) ? kinds.label(c) : c });
    return {
      operations: [stepOperation, ...flagged.map((f) => f.code).filter((c) => c !== stepOperation)].map(named),
      forOperations: [stepOperation, ...subs.map((x) => x.code)].map(named),
    };
  }

  private async correctiveChoice(ctx: Ctx, forOpcId: string, stepOperation: string, operation?: string | null, forOperation?: string | null) {
    const kinds = await this.opTypes.catalogue(ctx);
    const options = await this.correctiveOptions(ctx, forOpcId, stepOperation);
    const op = operation || stepOperation;
    if (!options.operations.some((o) => o.code === op)) {
      throw new DomainError(`${kinds.has(op) ? kinds.label(op) : op} is not a Corrective Operation: tick Is Corrective Operation on its Process Master, or rework at the step's own process`, 422);
    }
    const forOp = forOperation || stepOperation;
    if (!options.forOperations.some((o) => o.code === forOp)) throw new DomainError(`For Operation is the step's process or one of its sub operations (${options.forOperations.map((o) => o.label).join(', ')})`, 422);
    return { operation: op, forOperation: forOp };
  }

  /**
   * Rejected finished goods reworked (F11): `quantity` of a QC check's rejected line, out of quarantine into the job's
   * work in process, on a rework card at `operation` (default: the job's last step). A completed job is in process again
   * until they come in again; a closed one is re-opened first
   */
  async fgRework(ctx: Ctx, checkId: string, input: { lineNo?: number; quantity?: number; operation?: string | null; machineId?: string | null; note?: string | null }) {
    const [c] = await ctx.tx.select({ c: fgQualityChecks, number: documents.number, status: documents.status }).from(fgQualityChecks).innerJoin(documents, eq(documents.id, fgQualityChecks.id))
      .where(eq(fgQualityChecks.id, checkId)).limit(1);
    if (!c) throw new DomainError('FG Quality Check not found', 404);
    if (c.status !== 'decided') throw new DomainError(`${c.number} is ${c.status}`, 409);
    const [line] = await ctx.tx.select().from(fgQualityCheckLines).where(and(eq(fgQualityCheckLines.checkId, checkId), eq(fgQualityCheckLines.lineNo, Number(input.lineNo ?? 1)))).limit(1);
    if (!line || Number(line.rejected) + Number(line.rework) <= 0) throw new DomainError(`${c.number} rejected nothing on that line`, 422);
    const job = await this.cards.locked(ctx, c.c.cardId);
    if (job.status === 'closed') throw new DomainError(`${job.number} is closed: re-open it first to rework its pieces`, 409);
    if (!['in_process', 'completed'].includes(job.status)) throw new DomainError(`${job.number} is ${words(job.status)}: its pieces are reworked while it is in process or completed`, 409);
    const quantity = Number(input.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) throw new DomainError('How many rejected pieces are reworked? (whole pieces)', 422);
    const note = why(input.note, 'they are reworked');
    const lots = await ctx.tx.select({ locationId: stockBalances.storageLocationId, quantity: stockBalances.quantity }).from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .where(and(eq(storageLocations.kind, 'quarantine'), eq(storageLocations.plantId, job.plantId), eq(stockBalances.itemId, line.itemId), eq(stockBalances.batch, line.batch),
        eq(stockBalances.stockType, 'blocked'), eq(stockBalances.specialStock, 'order'), eq(stockBalances.specialRef, line.orderId), sql`${stockBalances.quantity} > 0`))
      .orderBy(asc(storageLocations.code));
    const there = lots.reduce((t, l) => t + Number(l.quantity), 0);
    if (quantity > there) throw new DomainError(`Only ${there} of ${c.number}'s rejected pieces are still in quarantine`, 409);
    if (job.status === 'completed') await this.docs.transition(ctx, { id: job.id, action: 'resume', reason: `Rework of ${c.number}'s rejected pieces: ${note}` });
    const wip = (await this.org.manufacturingPlaces(ctx, job.plantId)).wip;
    const legs = [];
    let left = quantity;
    for (const l of lots) {
      if (left <= 0) break;
      const take = Math.min(left, Number(l.quantity));
      legs.push({ movementType: 'to_rework', itemId: line.itemId, storageLocationId: l.locationId, batch: line.batch, stockType: 'blocked' as const, specialStock: 'order' as const, specialRef: line.orderId, quantity: take,
        toStorageLocationId: wip.id, toStockType: 'unrestricted' as const, toSpecialStock: 'job' as const, toSpecialRef: job.id, source: { docType: FQC, lineId: line.id } });
      left -= take;
    }
    const doc = await this.ledger.post(ctx, { reference: { docId: checkId }, reason: `${c.number}: ${quantity} rejected pieces to rework on ${job.number}: ${note}`, lines: legs }, { fromDocument: true });
    const submission = await this.openSubmission(ctx, job.id);
    const [last] = await ctx.tx.select({ operation: operationCards.operation, machineId: operationCards.machineId }).from(operationCards)
      .where(and(eq(operationCards.submissionId, submission.id), eq(operationCards.kind, 'step'))).orderBy(sql`${operationCards.seq} desc`).limit(1);
    const sob = job.rows.find((r) => r.orderId === line.orderId);
    // The operation asked, else the job's last step's; a job with no step (the move brought it): the Process Master's
    // rework step (Packing unless the factory says otherwise), else it is asked
    const operation = input.operation || last?.operation || (await this.opTypes.catalogue(ctx)).reworkDefault();
    if (!operation) throw new DomainError('Which operation reworks the pieces? (choose one from the Process Master)', 422);
    // Its machine: the one asked; else the job's last step's when it is that operation; else the plant's machine for it
    // (its time is costed at that machine's rate: a rework is the cost of poor quality, never free)
    let machineId: string | null = input.machineId === undefined ? null : input.machineId || null;
    if (input.machineId === undefined) {
      if (last && last.operation === operation) machineId = last.machineId;
      else {
        const [m] = await ctx.tx.select({ id: machines.id }).from(machines)
          .where(and(eq(machines.plantId, job.plantId), eq(machines.status, 1), sql`${operation} = any(${machines.operationKinds})`)).orderBy(asc(machines.name)).limit(1);
        machineId = m?.id ?? null;
      }
    }
    const id = await this.newCard(ctx, job, {
      kind: 'rework', operation, machineId,
      // Finished goods come back as pieces
      sobId: sob?.sobId ?? null, unit: STANDING_UNIT.pcs, quantity, note,
      reworkOf: { checkId, checkNumber: c.number as string, orderId: line.orderId, itemId: line.itemId, batch: line.batch, quantity, materialDocId: doc.id },
    });
    return { id };
  }

  /** The products stopped on the job now, by SOB */
  async stoppedOf(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select().from(jobProductStops).where(and(eq(jobProductStops.cardId, cardId), isNull(jobProductStops.resumedAt)));
    return new Map(rows.map((r) => [r.sobId, r]));
  }

  /**
   * A product of a ganged job stopped (F11: its order cancelled or held): its own untouched steps are cancelled (one with
   * entries is finished or reversed first), its pieces are no longer asked of the job, nor its close
   */
  async stopProduct(ctx: Ctx, cardId: string, sobId: string, input: { reason?: string | null }) {
    const job = await this.cards.locked(ctx, cardId);
    if (!['not_started', 'in_process', 'stopped'].includes(job.status)) throw new DomainError(`${job.number} is ${words(job.status)}: a product is stopped on a job in production`, 409);
    const reason = why(input.reason, 'the product is stopped');
    const sobs = [...new Set(job.rows.map((r) => r.sobId))];
    if (!sobs.includes(sobId)) throw new DomainError('That product is not one this job makes', 422);
    const stopped = await this.stoppedOf(ctx, cardId);
    if (stopped.has(sobId)) throw new DomainError('That product is stopped already', 409);
    if (sobs.filter((s) => s !== sobId && !stopped.has(s)).length === 0) throw new DomainError(`${job.number} makes nothing else: stop or close the job instead`, 409);
    const submission = await this.openSubmission(ctx, cardId);
    const own = await ctx.tx.select({ id: operationCards.id, number: documents.number, status: documents.status }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(eq(operationCards.submissionId, submission.id), eq(operationCards.sobId, sobId)));
    const running = own.filter((o) => o.status === 'work_in_progress' || o.status === 'on_hold');
    if (running.length) throw new DomainError(`${running.map((o) => o.number).join(', ')} of that product ${running.length === 1 ? 'is' : 'are'} in progress: finish ${running.length === 1 ? 'it' : 'them'} with a final entry, or reverse ${running.length === 1 ? 'its' : 'their'} entries`, 409);
    const cancelled: string[] = [];
    for (const o of own.filter((x) => x.status === 'open')) {
      await this.docs.transition(ctx, { id: o.id, action: 'cancel', reason: `Product stopped: ${reason}` });
      cancelled.push(o.id);
    }
    await ctx.tx.insert(jobProductStops).values({ tenantId: ctx.tenantId, cardId, sobId, reason, cancelledOpcIds: cancelled, stoppedBy: ctx.userId });
    await this.audit.event(ctx, { docType: JOB_CARD, docId: cardId, kind: 'product_stop', reason, meta: { sobId }, text: `stopped one of its products${cancelled.length ? ` (${cancelled.length} open ${cancelled.length === 1 ? 'step' : 'steps'} cancelled)` : ''}` });
    return { cancelled: cancelled.length };
  }

  /** A stopped product resumed: its cancelled steps are open again */
  async resumeProduct(ctx: Ctx, cardId: string, sobId: string, input: { reason?: string | null }) {
    const job = await this.cards.locked(ctx, cardId);
    if (!['not_started', 'in_process', 'stopped'].includes(job.status)) throw new DomainError(`${job.number} is ${words(job.status)}: a product is resumed on a job in production`, 409);
    const reason = why(input.reason, 'the product is resumed');
    const stop = (await this.stoppedOf(ctx, cardId)).get(sobId);
    if (!stop) throw new DomainError('That product is not stopped', 409);
    for (const opcId of stop.cancelledOpcIds) await this.docs.transition(ctx, { id: opcId, action: 'restore', reason: `Product resumed: ${reason}` });
    await ctx.tx.update(jobProductStops).set({ resumedBy: ctx.userId, resumedAt: new Date() }).where(eq(jobProductStops.id, stop.id));
    await this.audit.event(ctx, { docType: JOB_CARD, docId: cardId, kind: 'product_resume', reason, meta: { sobId }, text: `resumed a stopped product${stop.cancelledOpcIds.length ? ` (${stop.cancelledOpcIds.length} ${stop.cancelledOpcIds.length === 1 ? 'step' : 'steps'} open again)` : ''}` });
    return { restored: stop.cancelledOpcIds.length };
  }

  /**
   * A reprint (F11): `sheets` printing sheets more, why (a reason of kind reprint): their paper and inks on a
   * supplementary MR (a draft for the store's review), and the job's finished steps opened again for their second pass,
   * keeping what they counted. Once that paper is issued the job's first step may take it, and each step after. The MR
   * is the job's own (raised with the job's right, as its order increase's)
   */
  async reprint(ctx: Ctx, cardId: string, input: { sheets?: number; reasonId?: string | null; note?: string | null }) {
    const job = await this.cards.locked(ctx, cardId);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${words(job.status)}: a reprint is asked while the job is in process`, 409);
    const sheets = Number(input.sheets);
    if (!Number.isInteger(sheets) || sheets <= 0) throw new DomainError('How many sheets are reprinted? (whole sheets)', 422);
    const [reason] = input.reasonId ? await ctx.tx.select({ id: reasons.id, label: reasons.label, kind: reasons.kind, status: reasons.status, needsNote: reasons.needsNote }).from(reasons).where(eq(reasons.id, input.reasonId)).limit(1) : [];
    if (!reason || reason.kind !== 'reprint' || reason.status !== 1) throw new DomainError('Choose why it is reprinted (a reprint reason)', 422);
    const note = input.note?.trim() || null;
    if (reason.needsNote && !note) throw new DomainError(`"${reason.label}" needs a note: say what happened`, 422);
    const { mr, paper } = await this.cards.reprintMr(ctx, cardId, sheets, `Reprint of ${sheets} sheets on ${job.number}: ${reason.label}${note ? ` (${note})` : ''}`);
    const submission = await this.openSubmission(ctx, cardId);
    const finished = await ctx.tx.select({ id: operationCards.id }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(eq(operationCards.submissionId, submission.id), eq(operationCards.kind, 'step'), eq(documents.status, 'completed')));
    for (const o of finished) {
      // Its second pass: its final entry is final no more (what it counted stays)
      await ctx.tx.execute(sql`update operation_card_rows set final = false where card_id = ${o.id} and final and reversed_at is null`);
      await this.docs.transition(ctx, { id: o.id, action: 'reopen', reason: `Reprint of ${sheets} sheets: ${reason.label}` });
    }
    await ctx.tx.insert(jobReprints).values({ tenantId: ctx.tenantId, cardId, sheets, reasonId: reason.id, note, mrId: mr.id, reopenedOpcIds: finished.map((o) => o.id), createdBy: ctx.userId });
    await this.audit.event(ctx, { docType: JOB_CARD, docId: cardId, kind: 'reprint', reason: note, meta: { mrId: mr.id }, text: `asked a reprint of ${sheets} sheets (${reason.label}) on ${mr.number}` });
    return { mrId: mr.id, mrNumber: mr.number, paper, reopened: finished.length };
  }

  /** The job's reprints, newest first (its page) */
  async reprintsOf(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select({ r: jobReprints, reason: reasons.label, mrNumber: documents.number, mrStatus: documents.status }).from(jobReprints).innerJoin(reasons, eq(reasons.id, jobReprints.reasonId))
      .leftJoin(documents, eq(documents.id, jobReprints.mrId)).where(eq(jobReprints.cardId, cardId)).orderBy(sql`${jobReprints.createdAt} desc`);
    return rows.map((x) => ({ id: x.r.id, sheets: x.r.sheets, reason: x.reason, note: x.r.note, mrId: x.r.mrId, mrNumber: x.mrNumber, mrStatus: x.mrStatus, at: x.r.createdAt }));
  }

  /** The reasons a reprint gives (its form) */
  async reprintReasons(ctx: Ctx) {
    return ctx.tx.select({ id: reasons.id, label: reasons.label, needsNote: reasons.needsNote }).from(reasons).where(and(eq(reasons.kind, 'reprint'), eq(reasons.status, 1))).orderBy(asc(reasons.label));
  }
}
