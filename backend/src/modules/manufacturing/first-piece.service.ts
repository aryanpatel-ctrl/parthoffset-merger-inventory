import { Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import type { Ctx } from '../../db/db.service';
import { firstPieceChecks } from '../../db/schema';
import { OperationTypesService } from '../masters/operation-types.service';
import { QcReading, markAll } from './domain/qc-readings';
import { OperationCardService } from './operation-card.service';
import { QcCheckListService } from './qc-check-list.service';
import { QC_DECIDE_RIGHT } from './qc-request.service';

const OPC = 'OPC';

/**
 * First-piece QC (owner 2026-12-20, plan.txt rule 6: "first-piece approval before the full run"): a step of a process
 * with the Process Master's First-piece QC tick makes no good output until QC passed a first piece of it. The operator
 * asks (Request first piece QC; QC's people are told); QC marks the process's QC template Pass or Defect (none: passes or
 * fails it whole). Failed: set it right and ask again. Setup waste may be entered before it passes
 */
@Injectable()
export class FirstPieceService {
  constructor(private readonly opcs: OperationCardService, private readonly opTypes: OperationTypesService, private readonly lists: QcCheckListService,
    private readonly outbox: OutboxService, private readonly audit: AuditService) {}

  private async card(ctx: Ctx, opcId: string) {
    await ctx.tx.execute(sql`select id from operation_cards where id = ${opcId} for update`);
    const card = await this.opcs.get(ctx, opcId);
    if (!card.firstPiece.required) throw new DomainError(`${card.number}: ${card.label} asks no first-piece QC (Process Master: First-piece QC)`, 409);
    return card;
  }

  /** What QC marks: its process's QC template's parameters (none: a pass or fail of the whole piece) */
  async form(ctx: Ctx, opcId: string) {
    const card = await this.opcs.get(ctx, opcId);
    const kinds = await this.opTypes.catalogue(ctx);
    const def = kinds.has(card.operation) ? kinds.def(card.operation as never) : null;
    const template = def?.qcTemplateId ? await this.lists.get(ctx, def.qcTemplateId) : null;
    const history = await ctx.tx.select().from(firstPieceChecks).where(eq(firstPieceChecks.opcId, opcId)).orderBy(desc(firstPieceChecks.createdAt));
    return {
      card: { id: opcId, number: card.number, label: card.label, status: card.status }, firstPiece: card.firstPiece,
      checkList: template ? { id: template.id, name: template.name } : null,
      checks: (template?.parameters ?? []).map((p) => ({ parameter: p.parameter, numeric: p.numeric, min: p.min, max: p.max, expected: p.expected, unit: p.unit })),
      history: history.map((h) => ({ id: h.id, status: h.status, note: h.note, checks: h.checks, requestedAt: h.requestedAt, decidedAt: h.decidedAt })),
    };
  }

  /** The operator asks QC to check the first piece; QC's people are told */
  async request(ctx: Ctx, opcId: string) {
    const card = await this.card(ctx, opcId);
    if (card.status === 'completed' || card.status === 'cancelled') throw new DomainError(`${card.number} is ${card.status}`, 409);
    if (card.job.status !== 'in_process') throw new DomainError(`${card.job.number} is not in process`, 409);
    if (card.firstPiece.status === 'requested') throw new DomainError(`${card.number}: its first piece already waits for QC`, 409);
    if (card.firstPiece.status === 'passed') throw new DomainError(`${card.number}: its first piece is already passed`, 409);
    const [row] = await ctx.tx.insert(firstPieceChecks).values({
      tenantId: ctx.tenantId, companyId: card.companyId, plantId: card.plantId, opcId, cardId: card.job.id, status: 'requested', requestedBy: ctx.userId, requestedAt: new Date(),
    }).returning({ id: firstPieceChecks.id });
    await this.audit.event(ctx, { docType: OPC, docId: opcId, kind: 'first_piece_requested', text: 'First piece QC requested' });
    await this.outbox.publish(ctx, { type: 'FirstPiece.requested', docType: OPC, docId: opcId, payload: { right: QC_DECIDE_RIGHT, message: `${card.number} (${card.label}, ${card.job.number}): its first piece waits for QC` } });
    return { id: row.id };
  }

  /** QC decides it: the template marked (any Defect fails it), or passed / failed whole; a note says why */
  async decide(ctx: Ctx, opcId: string, input: { result?: string | null; checks?: Partial<QcReading>[]; note?: string | null }) {
    const card = await this.card(ctx, opcId);
    if (card.firstPiece.status !== 'requested') throw new DomainError(`${card.number}: no first piece waits for QC (the operator asks: Request first piece QC)`, 409);
    const form = await this.form(ctx, opcId);
    const note = String(input.note ?? '').trim().slice(0, 500) || null;
    let checks: QcReading[] | null = null;
    let passed: boolean;
    if (form.checks.length) {
      const judged = markAll(form.checks, input.checks ?? []);
      if (judged.error) throw new DomainError(judged.error, 422);
      checks = judged.rows;
      passed = checks.every((c) => c.result === 'pass');
    } else {
      if (!['pass', 'fail'].includes(String(input.result ?? ''))) throw new DomainError('Pass or fail?', 422);
      passed = input.result === 'pass';
    }
    if (!passed && !note && !checks) throw new DomainError('Say what is wrong with it (the note), so the operator can set it right', 422);
    await ctx.tx.update(firstPieceChecks).set({ status: passed ? 'passed' : 'failed', checks, note, decidedBy: ctx.userId, decidedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(firstPieceChecks.id, card.firstPiece.id as string), eq(firstPieceChecks.status, 'requested')));
    const defects = (checks ?? []).filter((c) => c.result === 'fail').map((c) => c.parameter);
    await this.audit.event(ctx, { docType: OPC, docId: opcId, kind: passed ? 'first_piece_passed' : 'first_piece_failed', reason: note ?? undefined,
      text: passed ? 'First piece passed QC: the run may go on' : `First piece failed QC${defects.length ? `: ${defects.join(', ')}` : ''}` });
    return { status: passed ? 'passed' : 'failed' };
  }
}
