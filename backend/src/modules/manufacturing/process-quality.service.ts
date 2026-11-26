import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, documents, ordersReceived, processQualityChecks, users } from '../../db/schema';
import { JobCardService } from '../production/job-card.service';
import { QcParameter, QcReading, failedOf, judgeAll } from './domain/qc-readings';
import { OperationCardService } from './operation-card.service';
import { QcCheckListService } from './qc-check-list.service';
import { sourceOf, takenBy } from './domain/step-flow';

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
  constructor(private readonly docs: DocumentService, private readonly opcs: OperationCardService, private readonly cards: JobCardService, private readonly lists: QcCheckListService) {}

  /** The categories its card's work is for: its product's, or every product of the job for a sheet-level step */
  private async categoriesOf(ctx: Ctx, cardId: string, sobId: string | null) {
    const job = await this.cards.get(ctx, cardId);
    const orderIds = job.rows.filter((r) => !sobId || r.sobId === sobId).map((r) => r.orderId).filter(Boolean) as string[];
    if (!orderIds.length) return [];
    return (await ctx.tx.select({ c: ordersReceived.categoryId }).from(ordersReceived).where(inArray(ordersReceived.id, orderIds))).map((r) => r.c);
  }

  /** What the check asks on this card: its check list's parameters (none set up: said, with where to set one up) */
  async form(ctx: Ctx, opcId: string) {
    const card = await this.opcs.get(ctx, opcId);
    const [op] = (await ctx.tx.execute<{ sob_id: string | null; card_id: string }>(sql`select sob_id, card_id from operation_cards where id = ${opcId}`)).rows;
    const list = await this.lists.listFor(ctx, { stage: 'in_process', operation: card.operation, categoryIds: await this.categoriesOf(ctx, op.card_id, op.sob_id) });
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, card.companyId));
    return {
      today: localToday(company.timeZone), card: { id: opcId, number: card.number, label: card.label, status: card.status },
      checkList: list ? { id: list.id, name: list.name } : null,
      checks: (list?.parameters ?? []).map((p) => ({ ...p, readings: p.numeric ? [] : null, value: null, // A check by hand starts unmarked (owner 2026-11-26: an untouched one was saved as Pass)
        manual: !p.numeric && !p.expected, result: (!p.numeric && !p.expected ? undefined : 'pass') as 'pass' | undefined })),
      hint: list ? null : `No in-process check list for ${card.label}: set one up under Masters › QC Check Lists`,
    };
  }

  async decide(ctx: Ctx, opcId: string, input: { inspectionDate?: string | null; sampleSize?: number | null; checks?: Partial<QcReading>[]; note?: string | null }) {
    const form = await this.form(ctx, opcId);
    if (form.card.status === 'cancelled') throw new DomainError(`${form.card.number} is cancelled`, 409);
    if (!form.checkList) throw new DomainError(form.hint as string, 409);
    const inspectionDate = String(input.inspectionDate || form.today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inspectionDate) || inspectionDate > form.today) throw new DomainError(`The inspection date is a date like ${form.today}, not in the future`, 422);
    const sampleSize = input.sampleSize === undefined || input.sampleSize === null ? 1 : Number(input.sampleSize);
    if (!(Number.isInteger(sampleSize) && sampleSize >= 1)) throw new DomainError('The sample size is a whole number, 1 or more', 422);
    const params: QcParameter[] = form.checks.map(({ parameter, numeric, min, max, expected, unit }) => ({ parameter, numeric, min, max, expected, unit }));
    const judged = judgeAll(params, input.checks?.length ? input.checks : form.checks);
    if (judged.error) throw new DomainError(judged.error, 422);
    const result = failedOf(judged.rows).length ? 'rejected' : 'accepted';
    const card = await this.opcs.get(ctx, opcId);
    const id = crypto.randomUUID();
    await this.docs.register(ctx, { id, docType: PQC, companyId: card.companyId, plantId: card.plantId, from: { id: opcId, relation: 'inspected_as' } });
    await ctx.tx.insert(processQualityChecks).values({
      id, tenantId: ctx.tenantId, companyId: card.companyId, plantId: card.plantId, opcId, cardId: card.job.id, checkListId: form.checkList.id, inspectionDate,
      inspectorId: ctx.userId, sampleSize, checks: judged.rows, result, note: input.note?.trim() || null, createdBy: ctx.userId,
    });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [c] = await ctx.tx.select({ c: processQualityChecks, number: documents.number, status: documents.status, inspector: users.name }).from(processQualityChecks)
      .innerJoin(documents, eq(documents.id, processQualityChecks.id)).leftJoin(users, eq(users.id, processQualityChecks.inspectorId)).where(eq(processQualityChecks.id, id)).limit(1);
    if (!c) throw new DomainError('In-process check not found', 404);
    const [opc, job] = await Promise.all([this.docs.get(ctx, c.c.opcId), this.docs.get(ctx, c.c.cardId)]);
    const [list] = c.c.checkListId ? (await ctx.tx.execute<{ name: string }>(sql`select name from qc_check_lists where id = ${c.c.checkListId}`)).rows : [];
    return {
      id, number: c.number, status: c.status, result: c.c.result, inspectionDate: c.c.inspectionDate, inspector: c.inspector, sampleSize: c.c.sampleSize, checks: c.c.checks, note: c.c.note, at: c.c.createdAt,
      opc: { id: c.c.opcId, number: opc.label }, job: { id: c.c.cardId, number: job.label }, checkListName: list?.name ?? null,
    };
  }

  /** A card's checks, newest first */
  async ofCard(ctx: Ctx, opcId: string) {
    return ctx.tx.select({ id: processQualityChecks.id, number: documents.number, status: documents.status, result: processQualityChecks.result, inspectionDate: processQualityChecks.inspectionDate })
      .from(processQualityChecks).innerJoin(documents, eq(documents.id, processQualityChecks.id)).where(eq(processQualityChecks.opcId, opcId)).orderBy(desc(processQualityChecks.createdAt));
  }

  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the check is cancelled (at least ${MIN_REASON} characters)`, 422);
    const doc = await this.docs.get(ctx, id);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.label} is already cancelled`, 409);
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
      if (!next.length) {
        const [received] = (await ctx.tx.execute<{ number: string }>(sql`
          select d.number from production_receipts r join documents d on d.id = r.id where r.card_id = ${opc.card_id} and d.status <> 'cancelled' limit 1`)).rows;
        if (received && steps.some((st) => st.id === opcId)) throw new DomainError(`${doc.label} can't be cancelled: pieces of ${opc.number} were received on ${received.number}`, 409);
      }
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  /** The card a check is of (for the rights) */
  async opcOf(ctx: Ctx, id: string) {
    const [c] = await ctx.tx.select({ opcId: processQualityChecks.opcId }).from(processQualityChecks).where(and(eq(processQualityChecks.id, id))).limit(1);
    if (!c) throw new DomainError('In-process check not found', 404);
    return c.opcId;
  }
}
