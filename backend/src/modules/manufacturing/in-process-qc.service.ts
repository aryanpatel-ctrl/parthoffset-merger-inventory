import { qualified } from '../../db/sql-helpers';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { paged } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { documents, floorPeople, ordersReceived, products, workOrderInspections, workOrderOutputs, workOrderRuns, workOrders } from '../../db/schema';
import { OperationTypesService } from '../masters/operation-types.service';
import { QcCheckListService } from '../masters/qc-check-list.service';
import { LotRecord, LotStanding, lotStanding, markPoints, QcKind, qcFinishWhy, RECHECK_FROM, RecheckFrom, splitWhy, TemplatePoint } from './domain/in-process-qc-rules';
import { QC_EVERY_PROCESS, WORK_ORDER } from './manufacturing-types';
import { SettingsService } from '../../core/settings/settings.service';

/** What QC a process asks (Process Master): the first sheet of each run, each lot; and whether QC may send to rework */
export interface QcGate { firstSheet: boolean; lots: boolean; reworkAllowed: boolean }
export interface QcTemplate { id: string; name: string; version: number; points: TemplatePoint[] }

/** One operation's QC as it stands: its gate, template, the run's first sheet and each lot (output entry) */
export interface OpQc {
  gate: QcGate;
  firstSheet: 'not_needed' | 'waiting' | 'approved' | 'rejected';
  /** Its lots: every entry under lot QC; a receipt from a job worker always (PDF page 13 step 04) */
  lots: { outputId: string; entryNo: number; operatorId: string | null; jobWorkId: string | null; standing: LotStanding }[];
  /** What goes on to the operations after it: accepted (under lot QC) or good */
  forward: number;
  accepted: number; held: number; rework: number; rejected: number; pending: number;
}

export interface InspectInput {
  kind?: unknown; entryNo?: unknown; from?: unknown; quantity?: unknown; inspectorId?: string | null;
  points?: { parameter?: unknown; value?: unknown }[]; accepted?: unknown; held?: unknown; rework?: unknown; rejected?: unknown; holdReason?: unknown; note?: unknown;
}

const intOf = (v: unknown) => (v === undefined || v === null || v === '' ? 0 : Number(v));
const textOf = (v: unknown, max = 500) => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > max) throw new DomainError(`At most ${max} characters`, 422);
  return t || null;
};

/**
 * In-process QC (manufacturing step 9; the 40-page PDF pages 11-12, 25, 32). A process asks it on the Process Master:
 * First-piece QC (the run's first sheet passes before any output is recorded) and "Its output waits for an accepted
 * in-process quality check" (each lot: an output entry, split into accepted, held, rework and rejected). Its form is the
 * process's QC template (Process Master), else the in-process check list of the operation for the product's category
 * (none: for any category). Only the accepted count goes on to the next operation. The inspector is never the operator
 * who ran it. A template changed later leaves the records as they were marked (its version is kept)
 */
@Injectable()
export class InProcessQcService {
  constructor(private readonly opTypes: OperationTypesService, private readonly lists: QcCheckListService, private readonly audit: AuditService, private readonly settings: SettingsService) {}

  /** What QC an operation's process asks */
  async gateOf(ctx: Ctx, operation: string, catalogue?: Awaited<ReturnType<OperationTypesService['catalogue']>>): Promise<QcGate> {
    const kinds = catalogue ?? await this.opTypes.catalogue(ctx);
    // Every process checked (setting, owner 2026-12-25): the first sheet in house and each lot, whatever the Process Master says
    const every = (await this.settings.get<boolean>(ctx, QC_EVERY_PROCESS)).value === true;
    if (!kinds.has(operation)) return { firstSheet: every, lots: every, reworkAllowed: true };
    const d = kinds.def(operation);
    return { firstSheet: every || !!d.firstPieceCheck, lots: every || !!d.inProcessCheck, reworkAllowed: d.reworkAllowed !== false };
  }

  /** The product category of a work order's order (the check list for that category comes first) */
  private async categoryOf(ctx: Ctx, woId: string): Promise<string | null> {
    const [r] = await ctx.tx.select({ categoryId: products.categoryId }).from(workOrders).innerJoin(ordersReceived, eq(ordersReceived.id, workOrders.orderId))
      .leftJoin(products, eq(products.id, ordersReceived.productId)).where(eq(workOrders.id, woId)).limit(1);
    return r?.categoryId ?? null;
  }

  /**
   * The form QC fills for an operation: the process's QC template (Process Master; in use), else the operation's
   * in-process check list for the product's category, else its one for any category. Its points asked only of a job with
   * one of their steps are left out when the job has none. Null: no template (a process asking QC can't be released)
   */
  async templateFor(ctx: Ctx, woId: string, operation: string, woOperations: string[]): Promise<QcTemplate | null> {
    const kinds = await this.opTypes.catalogue(ctx);
    const chosen = kinds.has(operation) ? kinds.def(operation).qcTemplateId : null;
    let list = null;
    if (chosen) {
      const l = await this.lists.get(ctx, chosen).catch(() => null);
      if (l && l.active && l.stage === 'in_process') list = l;
    }
    list ??= await this.lists.listFor(ctx, { stage: 'in_process', categoryIds: [await this.categoryOf(ctx, woId)], operation });
    if (!list) return null;
    const points = list.parameters
      .filter((p) => !p.whenOperations?.length || p.whenOperations.some((w) => woOperations.includes(w)))
      .map((p) => ({ parameter: p.parameter, numeric: p.numeric, min: p.min ?? null, max: p.max ?? null, expected: p.expected ?? null, unit: p.unit ?? null }));
    return { id: list.id, name: list.name, version: list.version, points };
  }

  /** Each operation's QC of a work order (key: its seq), for the operations given (seq, operation, its run, its good count) */
  async figures(ctx: Ctx, woId: string, ops: { seq: number; operation: string; runId: string | null; good: number }[]): Promise<Map<number, OpQc>> {
    const out = new Map<number, OpQc>();
    const recs = await ctx.tx.select().from(workOrderInspections).where(and(eq(workOrderInspections.woId, woId), isNull(workOrderInspections.cancelledAt))).orderBy(asc(workOrderInspections.createdAt));
    const outputs = await ctx.tx.select({ id: workOrderOutputs.id, seq: workOrderOutputs.seq, entryNo: workOrderOutputs.entryNo, good: workOrderOutputs.goodQty, operatorId: workOrderOutputs.operatorId, jobWorkId: workOrderOutputs.jobWorkId })
      .from(workOrderOutputs).where(and(eq(workOrderOutputs.woId, woId), isNull(workOrderOutputs.cancelledAt))).orderBy(asc(workOrderOutputs.entryNo));
    const kinds = await this.opTypes.catalogue(ctx);
    // A started run keeps the QC it was started with (a later change of the Process Master leaves it)
    const runIds = ops.map((o) => o.runId).filter((x): x is string => !!x);
    const keptRows = runIds.length ? await ctx.tx.select({ id: workOrderRuns.id, firstSheet: workOrderRuns.qcFirstSheet, lots: workOrderRuns.qcLots, rework: workOrderRuns.qcRework, since: workOrderRuns.firstSheetSince }).from(workOrderRuns).where(inArray(workOrderRuns.id, runIds)) : [];
    const kept = new Map(keptRows.map((r) => [r.id, { firstSheet: r.firstSheet, lots: r.lots, reworkAllowed: r.rework }]));
    // A machine released after a breakdown asks the first sheet again (step 11): only a sheet from then on counts
    const since = new Map(keptRows.map((r) => [r.id, r.since]));
    for (const o of ops) {
      const gate = (o.runId ? kept.get(o.runId) : undefined) ?? await this.gateOf(ctx, o.operation, kinds);
      const mine = recs.filter((r) => r.seq === o.seq);
      const from = o.runId ? since.get(o.runId) ?? null : null;
      const sheets = mine.filter((r) => r.kind === 'first_sheet' && r.runId === o.runId && (!from || r.createdAt >= from));
      const firstSheet = !gate.firstSheet ? 'not_needed' : sheets.some((r) => r.result === 'approved') ? 'approved' : sheets.length ? 'rejected' : 'waiting';
      const lots = outputs.filter((x) => x.seq === o.seq && (gate.lots || x.jobWorkId)).map((x) => ({
        outputId: x.id, entryNo: x.entryNo, operatorId: x.operatorId, jobWorkId: x.jobWorkId,
        standing: lotStanding(x.good, mine.filter((r) => r.outputId === x.id && r.kind !== 'first_sheet').map((r): LotRecord => ({
          kind: r.kind as 'lot' | 'recheck', fromBucket: r.fromBucket as RecheckFrom | null, quantity: r.quantity, accepted: r.acceptedQty, held: r.heldQty, rework: r.reworkQty, rejected: r.rejectedQty,
        }))),
      }));
      const sum = (k: 'accepted' | 'held' | 'rework' | 'rejected' | 'pending') => lots.reduce((t, l) => t + l.standing[k], 0);
      // What goes on: every good piece, less what of its lots QC has not accepted (yet)
      const notAccepted = lots.reduce((t, l) => t + l.standing.good - l.standing.accepted, 0);
      out.set(o.seq, { gate, firstSheet, lots, forward: Math.max(0, o.good - notAccepted), accepted: sum('accepted'), held: sum('held'), rework: sum('rework'), rejected: sum('rejected'), pending: sum('pending') });
    }
    return out;
  }

  /** Why output can't be recorded yet: the first sheet has not passed QC (PDF page 25 First sheet); null: it may */
  recordWhy(qc: OpQc | undefined): string | null {
    if (!qc || qc.firstSheet === 'not_needed' || qc.firstSheet === 'approved') return null;
    return qc.firstSheet === 'rejected' ? 'The first sheet failed QC: adjust the setup and send a new first sheet to QC' : 'The first sheet waits for QC: no output is recorded until a first sheet passes (In-process QC)';
  }

  /** Why the operation can't be finished yet for QC; null: QC has accounted for every lot */
  finishWhy(qc: OpQc | undefined): string | null {
    if (!qc) return null;
    if (qc.firstSheet === 'waiting' || qc.firstSheet === 'rejected') return null;
    return qc.lots.length ? qcFinishWhy(qc.lots) : null;
  }

  /** The inspectors to choose from: active floor people of the plant; the operator who ran it is not one (PDF page 12) */
  async inspectors(ctx: Ctx, plantId: string, operatorIds: string[]) {
    const rows = await ctx.tx.select({ id: floorPeople.id, code: floorPeople.code, name: floorPeople.name }).from(floorPeople)
      .where(and(eq(floorPeople.plantId, plantId), eq(floorPeople.status, 1))).orderBy(asc(floorPeople.name));
    return rows.map((p) => ({ ...p, why: operatorIds.includes(p.id) ? 'Ran this operation: another person inspects it' : null })).sort((a, b) => Number(!!a.why) - Number(!!b.why));
  }

  /**
   * A QC record (PDF pages 12 and 32): every point of the template marked (the result from them); a first sheet; a lot's
   * good count split into accepted, held (with why), rework (if the process allows it) and rejected; or a recheck of
   * what a lot held or sent to rework. The inspector is an active floor person of the plant who did not run it
   */
  async inspect(ctx: Ctx, wo: { id: string; number: string; plantId: string; status: string; operations: string[] }, op: { seq: number; operation: string; label: string }, qc: OpQc, input: InspectInput) {
    const kind = (['first_sheet', 'lot', 'recheck'] as const).find((k) => k === input.kind) as QcKind | undefined;
    if (!kind) throw new DomainError('What is checked: the first sheet, a lot or a recheck?', 422);
    if (!['released', 'running'].includes(wo.status)) throw new DomainError(`${wo.number} is ${wo.status.replace(/_/g, ' ')}: QC is recorded while it runs`, 409);
    const [run] = await ctx.tx.select().from(workOrderRuns).where(and(eq(workOrderRuns.woId, wo.id), eq(workOrderRuns.seq, op.seq))).limit(1);
    if (!run) throw new DomainError(`${op.label} is not started: QC checks what it makes`, 409);
    if (kind === 'first_sheet') {
      if (!qc.gate.firstSheet) throw new DomainError(`${op.label} asks no first-sheet QC (Process Master)`, 409);
      if (qc.firstSheet === 'approved') throw new DomainError(`${op.label}'s first sheet passed QC already`, 409);
      if (run.status === 'done') throw new DomainError(`${op.label} is finished`, 409);
    } else if (!qc.gate.lots && !qc.lots.length) throw new DomainError(`${op.label} asks no lot QC (Process Master)`, 409);
    let lot: OpQc['lots'][number] | undefined;
    let from: RecheckFrom | null = null;
    if (kind !== 'first_sheet') {
      const no = Number(input.entryNo);
      lot = qc.lots.find((l) => l.entryNo === no);
      if (!lot) throw new DomainError(`${op.label} has no entry ${input.entryNo ?? ''} to check`, 404);
      if (kind === 'recheck') {
        from = RECHECK_FROM.find((f) => f === input.from) ?? null;
        if (!from) throw new DomainError('A recheck takes up what was held or what was reworked', 422);
      }
    }
    // The inspector: not the one who ran it (PDF page 12 QC rule)
    if (!input.inspectorId) throw new DomainError('Who inspects it? Choose the inspector', 422);
    const [person] = await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name, plantId: floorPeople.plantId, status: floorPeople.status }).from(floorPeople).where(eq(floorPeople.id, input.inspectorId)).limit(1);
    if (!person) throw new DomainError('Inspector not found', 404);
    if (person.plantId !== wo.plantId) throw new DomainError(`${person.name} works at another plant`, 422);
    if (person.status !== 1) throw new DomainError(`${person.name} is inactive (Master › Employees)`, 422);
    if (person.id === run.operatorId || person.id === lot?.operatorId) throw new DomainError(`${person.name} ran ${op.label}: another person inspects it`, 422);
    const template = await this.templateFor(ctx, wo.id, op.operation, wo.operations);
    if (!template) throw new DomainError(`${op.label} has no QC template: set one on the Process Master or make an in-process check list for it (Master › QC Check Lists)`, 409);
    const { marks, missing, result } = markPoints(template.points, Array.isArray(input.points) ? input.points : []);
    if (missing.length) throw new DomainError(`Mark every check point: ${missing.join(', ')}${template.points.some((p) => !p.numeric) ? ' (Pass or Fail; a number for a measured one)' : ''}`, 422);
    const split = kind === 'first_sheet' ? { quantity: 0, accepted: 0, held: 0, rework: 0, rejected: 0 } : {
      quantity: intOf(input.quantity) || (kind === 'lot' ? (lot as NonNullable<typeof lot>).standing.pending : from === 'held' ? (lot as NonNullable<typeof lot>).standing.held : (lot as NonNullable<typeof lot>).standing.rework),
      accepted: intOf(input.accepted), held: intOf(input.held), rework: intOf(input.rework), rejected: intOf(input.rejected),
    };
    const holdReason = textOf(input.holdReason);
    const available = kind === 'lot' ? lot!.standing.pending : kind === 'recheck' ? (from === 'held' ? lot!.standing.held : lot!.standing.rework) : 0;
    const why = splitWhy({ kind, result, available, ...split, holdReason, reworkAllowed: qc.gate.reworkAllowed });
    if (why) throw new DomainError(why, 422);
    const [rec] = await ctx.tx.insert(workOrderInspections).values({
      tenantId: ctx.tenantId, runId: run.id, woId: wo.id, seq: op.seq, kind, outputId: lot?.outputId ?? null, fromBucket: from,
      templateId: template.id, templateName: template.name, templateVersion: template.version, points: marks, result,
      quantity: split.quantity, acceptedQty: split.accepted, heldQty: split.held, reworkQty: split.rework, rejectedQty: split.rejected,
      holdReason: split.held > 0 ? holdReason : null, inspectorId: person.id, note: textOf(input.note), createdBy: ctx.userId,
    }).returning({ id: workOrderInspections.id });
    const what = kind === 'first_sheet' ? 'first sheet' : kind === 'lot' ? `entry ${lot!.entryNo}` : `entry ${lot!.entryNo} ${from} recheck`;
    const words = kind === 'first_sheet' ? (result === 'approved' ? 'Approved' : 'Rejected')
      : [split.accepted && `${split.accepted} accepted`, split.held && `${split.held} held`, split.rework && `${split.rework} rework`, split.rejected && `${split.rejected} rejected`].filter(Boolean).join(', ');
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: wo.id, action: 'update', changes: [{ field: `operation ${op.seq} QC ${what}`, from: null, to: words }],
      reason: `${template.name} v${template.version} by ${person.name}: ${result}${holdReason && split.held ? `; held: ${holdReason}` : ''}` });
    return { id: rec.id, kind, result, words };
  }

  /** The records of an operation, newest first, as the page lists them */
  async recordsOf(ctx: Ctx, woId: string, seq: number) {
    const rows = await ctx.tx.select({
      id: workOrderInspections.id, kind: workOrderInspections.kind, fromBucket: workOrderInspections.fromBucket, result: workOrderInspections.result, points: workOrderInspections.points,
      templateName: workOrderInspections.templateName, templateVersion: workOrderInspections.templateVersion, quantity: workOrderInspections.quantity,
      accepted: workOrderInspections.acceptedQty, held: workOrderInspections.heldQty, rework: workOrderInspections.reworkQty, rejected: workOrderInspections.rejectedQty,
      holdReason: workOrderInspections.holdReason, note: workOrderInspections.note, inspectorName: floorPeople.name, createdAt: workOrderInspections.createdAt, cancelledAt: workOrderInspections.cancelledAt,
      entryNo: sql<number | null>`(select o.entry_no from work_order_outputs o where o.id = ${qualified(workOrderInspections.outputId)})`,
    }).from(workOrderInspections).innerJoin(floorPeople, eq(floorPeople.id, workOrderInspections.inspectorId))
      .where(and(eq(workOrderInspections.woId, woId), eq(workOrderInspections.seq, seq))).orderBy(sql`${workOrderInspections.createdAt} desc`);
    return rows;
  }

  /** An output entry cancelled: its QC records go with it */
  async cancelWithEntry(ctx: Ctx, outputId: string) {
    await ctx.tx.update(workOrderInspections).set({ cancelledAt: new Date() }).where(and(eq(workOrderInspections.outputId, outputId), isNull(workOrderInspections.cancelledAt)));
  }

  /**
   * The In-process QC page (QC's queue): across the released and running work orders, each run's first sheet waiting,
   * and each lot waiting, held or in rework; done: accounted for. ?tab= waiting / held / rework / done; ?q= a word
   */
  async queue(ctx: Ctx, rowsOf: () => Promise<QueueRow[]>, query: { tab?: string | null; q?: string | null; page?: number; limit?: number }) {
    const all = await rowsOf();
    const word = query.q?.trim().toLowerCase();
    const rows = all.filter((r) => (!query.tab || !QUEUE_TABS.includes(query.tab as QueueTab) || r.tab === query.tab) && (!word || [r.woNumber, r.productName, r.label, r.what].some((x) => String(x ?? '').toLowerCase().includes(word))));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const counts: Record<string, number> = { all: all.length };
    for (const t of QUEUE_TABS) counts[t] = all.filter((r) => r.tab === t).length;
    return { ...paged(rows.slice((page - 1) * limit, page * limit), rows.length, { page, limit }), counts };
  }

  /** The work orders on the floor now (released or running), for the queue */
  async liveWorkOrders(ctx: Ctx): Promise<string[]> {
    return (await ctx.tx.select({ id: workOrders.id }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(inArray(documents.status, ['released', 'running']))).map((r) => r.id);
  }
}

export const QUEUE_TABS = ['waiting', 'held', 'rework', 'done'] as const;
export type QueueTab = (typeof QUEUE_TABS)[number];
export interface QueueRow {
  id: string; woId: string; woNumber: string; productName: string | null; priority: string; dueDate: string;
  seq: number; label: string; what: string; entryNo: number | null; good: number; pending: number; accepted: number; held: number; rework: number; rejected: number;
  word: string; tab: QueueTab;
}
