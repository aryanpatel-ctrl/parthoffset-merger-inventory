import { qualified } from '../../db/sql-helpers';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { paged } from '../../common/paging';
import { companyToday } from '../../common/company-today';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { documents, floorPeople, ordersReceived, products, users, workOrderInspections, workOrderOutputs, workOrderQcDecisions, workOrderRuns, workOrders } from '../../db/schema';
import { OperationTypesService } from '../masters/operation-types.service';
import { QcInstrumentsService } from '../masters/qc-instruments.service';
import { QcCheckListService } from '../masters/qc-check-list.service';
import { decisionWhy, LotDecision, LotRecord, LotStanding, lotStanding, markPoints, piecesShort, QcKind, qcFinishWhy, RECHECK_FROM, RecheckFrom, splitWhy, TemplatePoint } from './domain/in-process-qc-rules';
import { NO_SHEETS, totalOf } from './domain/sheet-flow-rules';
import { GivesOn, QcOp } from './shop-floor-reads';
import { BLANKING } from './domain/job-plan-rules';
import { customerOkOf } from './domain/customer-ok';
import { QC_EVERY_PROCESS, USE_AS_IS_CUSTOMER_OK, WORK_ORDER } from './manufacturing-types';
import { SettingsService } from '../../core/settings/settings.service';

/** What QC a process asks (Process Master): the first sheet of each run, each lot; and whether QC may send to rework */
export interface QcGate { firstSheet: boolean; lots: boolean; reworkAllowed: boolean }
export interface QcTemplate { id: string; name: string; version: number; points: TemplatePoint[] }

/** One operation's QC as it stands: its gate, template, the run's first sheet and each lot (output entry) */
export interface OpQc extends GivesOn {
  gate: QcGate;
  firstSheet: 'not_needed' | 'waiting' | 'approved' | 'rejected';
  /** Its lots: every entry under lot QC; a receipt from a job worker always (PDF page 13 step 04) */
  lots: { outputId: string; entryNo: number; operatorId: string | null; jobWorkId: string | null; standing: LotStanding }[];
  /** What goes on to the operations after it: accepted (under lot QC) or good */
  forward: number;
  accepted: number; held: number; rework: number; rejected: number; pending: number;
  /** What QC's decisions on rejected sheets made (owner 2026-12-26): found good on sorting, used as is, scrapped */
  sorted: number; useAsIs: number; scrapped: number;
  /** Its Sorting still to check, and what of it QC rejected (owner 2026-12-31) */
  sortingPending: number; sortingRejected: number;
  /** What QC rejects is this process's scrap at once, nothing to decide (owner 2026-12-31): in house, not a run from before */
  rejectsToScrap: boolean;
  /** Its own scrap, kept apart for a later setup: as counted, and what QC rejected */
  scrapMade: number;
}

/** QC's decision on a lot's rejected sheets (owner 2026-12-26): how many, split; the cause (QC rejection cause reason code) */
export interface DecideInput { entryNo?: unknown; quantity?: unknown; sorted?: unknown; useAsIs?: unknown; rework?: unknown; scrap?: unknown; /** Of the scrap, how many are final scrap (the rest is reusable waste) */ scrapFinal?: unknown; cause?: unknown; concession?: unknown; /** Who at the customer agreed to what is used as is, and when */ customerBy?: unknown; customerOn?: unknown; note?: unknown }

export interface InspectInput {
  kind?: unknown; entryNo?: unknown; from?: unknown; quantity?: unknown; inspectorId?: string | null;
  points?: { parameter?: unknown; value?: unknown }[]; accepted?: unknown; held?: unknown; rework?: unknown; rejected?: unknown; holdReason?: unknown; note?: unknown;
  /** A lot's Sorting QC rejects (the rest stays Sorting); the cause of its rejected good, scrap at once (owner 2026-12-31) */
  sortingRejected?: unknown; cause?: unknown;
  /** Of what is scrapped, how many are final scrap (the rest is reusable waste): of the Sorting rejected at a check, of the scrap at a decision */
  sortingFinal?: unknown; scrapFinal?: unknown;
  /** Its evidence (0368): the photos taken at the check, kept as files of the work order already; at most 4 */
  photoFileIds?: string[];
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
  constructor(private readonly opTypes: OperationTypesService, private readonly lists: QcCheckListService, private readonly instruments: QcInstrumentsService, private readonly audit: AuditService, private readonly settings: SettingsService) {}

  /** What QC an operation's process asks */
  async gateOf(ctx: Ctx, operation: string, catalogue?: Awaited<ReturnType<OperationTypesService['catalogue']>>): Promise<QcGate> {
    const kinds = catalogue ?? await this.opTypes.catalogue(ctx);
    // Every process checked (setting, owner 2026-12-25): the first sheet in house and each lot, whatever the Process Master says
    // (Blanking only parts the pieces: its Sorting pieces are checked an order each instead)
    const every = operation !== BLANKING && (await this.settings.get<boolean>(ctx, QC_EVERY_PROCESS)).value === true;
    if (!kinds.has(operation)) return { firstSheet: every, lots: every, reworkAllowed: true };
    const d = kinds.def(operation);
    return { firstSheet: every || !!d.firstPieceCheck, lots: every || !!d.inProcessCheck, reworkAllowed: d.reworkAllowed !== false };
  }

  /** Whether QC passes the first sheet the operator checked on the phone (Process Master), or their own check is enough */
  async firstSheetByQc(ctx: Ctx, operation: string): Promise<boolean> {
    const kinds = await this.opTypes.catalogue(ctx);
    return kinds.has(operation) && kinds.def(operation).firstPieceByQc;
  }

  /** The product category of a work order's order (the check list for that category comes first) */
  private async categoryOf(ctx: Ctx, woId: string): Promise<string | null> {
    const [r] = await ctx.tx.select({ categoryId: products.categoryId }).from(workOrders).innerJoin(ordersReceived, eq(ordersReceived.id, workOrders.orderId))
      .leftJoin(products, eq(products.id, ordersReceived.productId)).where(eq(workOrders.id, woId)).limit(1);
    return r?.categoryId ?? null;
  }

  /** The products a work order makes (each sales order of its Job Sheet) and its customer */
  private async madeFor(ctx: Ctx, woId: string): Promise<{ productIds: string[]; clientId: string | null }> {
    const rows = (await ctx.tx.execute<{ product_id: string | null; client_id: string | null }>(sql`
      select o.product_id, o.client_id from work_orders w join job_sheet_rows jr on jr.sheet_id = w.job_sheet_id join orders_received o on o.id = jr.order_id where w.id = ${woId}`)).rows;
    return { productIds: [...new Set(rows.map((r) => r.product_id).filter(Boolean) as string[])], clientId: rows.find((r) => r.client_id)?.client_id ?? null };
  }

  /**
   * The form QC fills for an operation: the process's QC template (Process Master; in use), else the operation's
   * in-process check list for the product's category, else its one for any category. Its points asked only of a job with
   * one of their steps are left out when the job has none. Null: no template (a process asking QC can't be released)
   */
  async templateFor(ctx: Ctx, woId: string, operation: string, woOperations: string[]): Promise<QcTemplate | null> {
    const kinds = await this.opTypes.catalogue(ctx);
    const chosen = kinds.has(operation) ? kinds.def(operation).qcTemplateId : null;
    // The product's own list first, else its customer's (0368: the product QC mapping)
    let list = await this.lists.listForProduct(ctx, { operation, ...(await this.madeFor(ctx, woId)) });
    if (!list && chosen) {
      const l = await this.lists.get(ctx, chosen).catch(() => null);
      if (l && l.active && l.stage === 'in_process') list = l;
    }
    list ??= await this.lists.listFor(ctx, { stage: 'in_process', categoryIds: [await this.categoryOf(ctx, woId)], operation });
    if (!list) return null;
    const points = list.parameters
      .filter((p) => !p.whenOperations?.length || p.whenOperations.some((w) => woOperations.includes(w)))
      .map((p) => ({ parameter: p.parameter, numeric: p.numeric, min: p.min ?? null, max: p.max ?? null, expected: p.expected ?? null, unit: p.unit ?? null,
        ...(p.target != null ? { target: p.target } : {}), ...(p.instrument ? { instrument: p.instrument } : {}), ...(p.instrumentId ? { instrumentId: p.instrumentId } : {}), ...((p.samples ?? 1) > 1 ? { samples: p.samples } : {}) }));
    return { id: list.id, name: list.name, version: list.version, points };
  }

  /** Each operation's QC of a work order (key: its seq), for the operations given (seq, operation, its run, its good count) */
  async figures(ctx: Ctx, woId: string, ops: QcOp[]): Promise<Map<number, OpQc>> {
    const out = new Map<number, OpQc>();
    const recs = await ctx.tx.select().from(workOrderInspections).where(and(eq(workOrderInspections.woId, woId), isNull(workOrderInspections.cancelledAt))).orderBy(asc(workOrderInspections.createdAt));
    const outputs = await ctx.tx.select({ id: workOrderOutputs.id, seq: workOrderOutputs.seq, entryNo: workOrderOutputs.entryNo, good: workOrderOutputs.goodQty, operatorId: workOrderOutputs.operatorId, jobWorkId: workOrderOutputs.jobWorkId,
      sorting: workOrderOutputs.sortingQty, scrap: workOrderOutputs.scrapQty, sortingQc: workOrderOutputs.sortingQc, orderId: workOrderOutputs.orderId, sortingGood: workOrderOutputs.sortingGood })
      .from(workOrderOutputs).where(and(eq(workOrderOutputs.woId, woId), isNull(workOrderOutputs.cancelledAt))).orderBy(asc(workOrderOutputs.entryNo));
    const decided = await ctx.tx.select({ outputId: workOrderQcDecisions.outputId, quantity: workOrderQcDecisions.quantity, sorted: workOrderQcDecisions.sortedQty, useAsIs: workOrderQcDecisions.useAsIsQty, rework: workOrderQcDecisions.reworkQty, scrap: workOrderQcDecisions.scrapQty })
      .from(workOrderQcDecisions).where(and(eq(workOrderQcDecisions.woId, woId), isNull(workOrderQcDecisions.cancelledAt)));
    const kinds = await this.opTypes.catalogue(ctx);
    // A started run keeps the QC it was started with (a later change of the Process Master leaves it)
    const runIds = ops.map((o) => o.runId).filter((x): x is string => !!x);
    const keptRows = runIds.length ? await ctx.tx.select({ id: workOrderRuns.id, firstSheet: workOrderRuns.qcFirstSheet, lots: workOrderRuns.qcLots, rework: workOrderRuns.qcRework, since: workOrderRuns.firstSheetSince, phase: workOrderRuns.phase, scrapApart: workOrderRuns.scrapApart }).from(workOrderRuns).where(inArray(workOrderRuns.id, runIds)) : [];
    const kept = new Map(keptRows.map((r) => [r.id, { firstSheet: r.firstSheet, lots: r.lots, reworkAllowed: r.rework }]));
    // A machine released after a breakdown asks the first sheet again (step 11): only a sheet from then on counts
    const since = new Map(keptRows.map((r) => [r.id, r.since]));
    const apart = new Set(keptRows.filter((r) => r.phase && r.scrapApart).map((r) => r.id));
    for (const o of ops) {
      const gate = (o.runId ? kept.get(o.runId) : undefined) ?? await this.gateOf(ctx, o.operation, kinds);
      const mine = recs.filter((r) => r.seq === o.seq);
      const from = o.runId ? since.get(o.runId) ?? null : null;
      const sheets = mine.filter((r) => r.kind === 'first_sheet' && r.runId === o.runId && (!from || r.createdAt >= from));
      const firstSheet = !gate.firstSheet ? 'not_needed' : sheets.some((r) => r.result === 'approved') ? 'approved' : sheets.length ? 'rejected' : 'waiting';
      const lots = outputs.filter((x) => x.seq === o.seq && (gate.lots || x.jobWorkId)).map((x) => ({
        outputId: x.id, entryNo: x.entryNo, operatorId: x.operatorId, jobWorkId: x.jobWorkId,
        standing: lotStanding(x.good, mine.filter((r) => r.outputId === x.id && r.kind !== 'first_sheet').map((r): LotRecord => ({
          kind: r.kind as 'lot' | 'recheck', fromBucket: r.fromBucket as RecheckFrom | null, quantity: r.quantity, accepted: r.acceptedQty, held: r.heldQty, rework: r.reworkQty, rejected: r.rejectedQty, sorting: r.sortingQty, sortingRejected: r.sortingRejectedQty,
        })), decided.filter((d) => d.outputId === x.id) as LotDecision[], x.sortingQc ? x.sorting : 0),
      }));
      const sum = (k: 'accepted' | 'held' | 'rework' | 'rejected' | 'pending' | 'sorted' | 'useAsIs' | 'scrapped' | 'sortingPending' | 'sortingRejected') => lots.reduce((t, l) => t + l.standing[k], 0);
      // What goes on: every good piece, less what of its lots QC has not accepted (yet)
      const notAccepted = lots.reduce((t, l) => t + l.standing.good - l.standing.accepted, 0);
      const good = Math.max(0, o.good - notAccepted);
      // Beside the good (owner 2026-12-28): Sorting goes on, once QC checked it; Scrap stays with this process (owner
      // 2026-12-31), but for one after it that ran before then and took it with its input
      const mineOut = outputs.filter((x) => x.seq === o.seq);
      const beside = (k: 'sorting' | 'scrap') => mineOut.filter((x) => !x.orderId).reduce((t, x) => t + x[k], 0);
      const goes = { ...NO_SHEETS, good, sorting: o.next ? beside('sorting') - sum('sortingPending') - sum('sortingRejected') : 0, scrap: o.scrapGoes && !o.piecesNext ? beside('scrap') : 0 };
      // At Blanking an entry a sales order: its good pieces, and of its Sorting ones those found good
      const named = mineOut.filter((x) => x.orderId);
      const byOrder = named.length ? new Map<string, { good: number; sorting: number; passed: number; waiting: number }>() : null;
      for (const x of named) {
        const b = byOrder!.get(x.orderId as string) ?? { good: 0, sorting: 0, passed: 0, waiting: 0 };
        const s = lots.find((l) => l.outputId === x.id)?.standing;
        b.good += s ? s.accepted : x.good;
        b.sorting += x.sorting;
        b.passed += x.sortingGood ?? 0;
        b.waiting += x.sorting > 0 && x.sortingGood === null ? x.sorting : 0;
        byOrder!.set(x.orderId as string, b);
      }
      const passed = byOrder ? [...byOrder.values()].reduce((t, b) => t + b.passed, 0) : 0;
      out.set(o.seq, { gate, firstSheet, lots, goes, byOrder, forward: totalOf(goes) + passed, accepted: sum('accepted'), held: sum('held'), rework: sum('rework'), rejected: sum('rejected'), pending: sum('pending'),
        sorted: sum('sorted'), useAsIs: sum('useAsIs'), scrapped: sum('scrapped'),
        sortingPending: sum('sortingPending'), sortingRejected: sum('sortingRejected'), rejectsToScrap: !!o.runId && apart.has(o.runId), scrapMade: beside('scrap') - goes.scrap + sum('scrapped') + sum('sortingRejected') });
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
  async inspect(ctx: Ctx, wo: { id: string; number: string; plantId: string; status: string; operations: string[] }, op: { seq: number; operation: string; label: string }, qc: OpQc, input: InspectInput, opts: { selfCheck?: boolean } = {}) {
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
    // The inspector: not the one who ran it (PDF page 12 QC rule); the first sheet alone may be the operator's own check on
    // the phone (owner 2026-12-26: "that happen to the operator side"), the lots after it stay QC's
    const self = opts.selfCheck === true && kind === 'first_sheet';
    if (!input.inspectorId) throw new DomainError('Who inspects it? Choose the inspector', 422);
    const [person] = await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name, plantId: floorPeople.plantId, status: floorPeople.status }).from(floorPeople).where(eq(floorPeople.id, input.inspectorId)).limit(1);
    if (!person) throw new DomainError('Inspector not found', 404);
    if (person.plantId !== wo.plantId) throw new DomainError(`${person.name} works at another plant`, 422);
    if (person.status !== 1) throw new DomainError(`${person.name} is inactive (Master › Employees)`, 422);
    if (!self && (person.id === run.operatorId || person.id === lot?.operatorId)) throw new DomainError(`${person.name} ran ${op.label}: another person inspects it`, 422);
    const template = await this.templateFor(ctx, wo.id, op.operation, wo.operations);
    if (!template) throw new DomainError(`${op.label} has no QC template: set one on the Process Master or make an in-process check list for it (Master › QC Check Lists)`, 409);
    const [company] = await ctx.tx.select({ id: workOrders.companyId }).from(workOrders).where(eq(workOrders.id, wo.id)).limit(1);
    const late = await this.instruments.overdueWhy(ctx, template.points, await companyToday(ctx, company.id), { plantId: wo.plantId });
    if (late) throw new DomainError(late, 409);
    const { marks, missing, result } = markPoints(template.points, Array.isArray(input.points) ? input.points : []);
    if (missing.length) throw new DomainError(`Mark every check point: ${missing.join(', ')}${template.points.some((p) => !p.numeric) ? ' (Pass or Fail; a number for a measured one)' : ''}`, 422);
    const split = kind === 'first_sheet' ? { quantity: 0, accepted: 0, held: 0, rework: 0, rejected: 0 } : {
      quantity: intOf(input.quantity) || (kind === 'lot' ? (lot as NonNullable<typeof lot>).standing.pending : from === 'held' ? (lot as NonNullable<typeof lot>).standing.held : (lot as NonNullable<typeof lot>).standing.rework),
      accepted: intOf(input.accepted), held: intOf(input.held), rework: intOf(input.rework), rejected: intOf(input.rejected),
    };
    const holdReason = textOf(input.holdReason);
    const available = kind === 'lot' ? lot!.standing.pending : kind === 'recheck' ? (from === 'held' ? lot!.standing.held : lot!.standing.rework) : 0;
    // Its Sorting goes with its first check, whole: what is bad is scrap, the rest stays Sorting (owner 2026-12-31)
    const sorting = kind === 'lot' ? lot!.standing.sortingPending : 0;
    const sortingRejected = intOf(input.sortingRejected);
    if (!Number.isInteger(sortingRejected) || sortingRejected < 0) throw new DomainError('The Sorting rejected is a whole number, 0 or more', 422);
    if (sortingRejected > sorting) throw new DomainError(sorting ? `Only ${sorting} Sorting are waiting for this check (${sortingRejected} given)` : 'No Sorting of it waits for QC', 422);
    // Of the Sorting it rejects, what is final scrap (owner 2027-01-01): the rest is reusable waste
    const sortingFinal = intOf(input.sortingFinal);
    if (!Number.isInteger(sortingFinal) || sortingFinal < 0 || sortingFinal > sortingRejected) throw new DomainError(`The final scrap of the Sorting rejected is a whole number from 0 to ${sortingRejected}`, 422);
    const onlySorting = sorting > 0 && available === 0 && split.quantity + split.accepted + split.held + split.rework + split.rejected === 0;
    const why = onlySorting ? null : splitWhy({ kind, result, available, ...split, holdReason, reworkAllowed: qc.gate.reworkAllowed });
    if (why) throw new DomainError(why, 422);
    const [rec] = await ctx.tx.insert(workOrderInspections).values({
      tenantId: ctx.tenantId, runId: run.id, woId: wo.id, seq: op.seq, kind, outputId: lot?.outputId ?? null, fromBucket: from,
      templateId: template.id, templateName: template.name, templateVersion: template.version, points: marks, result,
      quantity: split.quantity, acceptedQty: split.accepted, heldQty: split.held, reworkQty: split.rework, rejectedQty: split.rejected,
      sortingQty: sorting, sortingRejectedQty: sortingRejected, sortingFinalQty: sortingFinal,
      photoFileIds: (input.photoFileIds ?? []).slice(0, 4),
      holdReason: split.held > 0 ? holdReason : null, inspectorId: person.id, note: textOf(input.note), createdBy: ctx.userId,
    }).returning({ id: workOrderInspections.id });
    const what = kind === 'first_sheet' ? 'first sheet' : kind === 'lot' ? `entry ${lot!.entryNo}` : `entry ${lot!.entryNo} ${from} recheck`;
    const words = kind === 'first_sheet' ? (result === 'approved' ? 'Approved' : 'Rejected')
      : [split.accepted && `${split.accepted} accepted`, split.held && `${split.held} held`, split.rework && `${split.rework} rework`, split.rejected && `${split.rejected} rejected`, sorting && `${sorting - sortingRejected} sorting`, sortingRejected && `${sortingRejected} of the sorting rejected${sortingFinal ? ` (${sortingFinal} final scrap)` : ''}`].filter(Boolean).join(', ');
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: wo.id, action: 'update', changes: [{ field: `operation ${op.seq} QC ${what}`, from: null, to: words }],
      reason: `${template.name} v${template.version} by ${person.name}: ${result}${holdReason && split.held ? `; held: ${holdReason}` : ''}` });
    return { id: rec.id, kind, result, words, entryNo: lot?.entryNo ?? null, rejected: split.rejected, reusable: sortingRejected - sortingFinal };
  }

  /** The records of an operation, newest first, as the page lists them */
  async recordsOf(ctx: Ctx, woId: string, seq: number) {
    const rows = await ctx.tx.select({
      id: workOrderInspections.id, kind: workOrderInspections.kind, fromBucket: workOrderInspections.fromBucket, result: workOrderInspections.result, points: workOrderInspections.points,
      templateName: workOrderInspections.templateName, templateVersion: workOrderInspections.templateVersion, quantity: workOrderInspections.quantity,
      accepted: workOrderInspections.acceptedQty, held: workOrderInspections.heldQty, rework: workOrderInspections.reworkQty, rejected: workOrderInspections.rejectedQty, sorting: workOrderInspections.sortingQty, sortingRejected: workOrderInspections.sortingRejectedQty, sortingFinal: workOrderInspections.sortingFinalQty,
      holdReason: workOrderInspections.holdReason, note: workOrderInspections.note, photoFileIds: workOrderInspections.photoFileIds, inspectorName: floorPeople.name, createdAt: workOrderInspections.createdAt, cancelledAt: workOrderInspections.cancelledAt,
      entryNo: sql<number | null>`(select o.entry_no from work_order_outputs o where o.id = ${qualified(workOrderInspections.outputId)})`,
    }).from(workOrderInspections).innerJoin(floorPeople, eq(floorPeople.id, workOrderInspections.inspectorId))
      .where(and(eq(workOrderInspections.woId, woId), eq(workOrderInspections.seq, seq))).orderBy(sql`${workOrderInspections.createdAt} desc`);
    // Each photo by its path, as the screens read every file
    return rows.map(({ photoFileIds, ...r }) => ({ ...r, photos: photoFileIds.map((f) => `files/${f}`) }));
  }

  /** An output entry cancelled: its QC records and decisions go with it (a decision whose scrap is settled keeps the entry) */
  async cancelWithEntry(ctx: Ctx, outputId: string) {
    const [settled] = await ctx.tx.select({ id: workOrderQcDecisions.id }).from(workOrderQcDecisions)
      .where(and(eq(workOrderQcDecisions.outputId, outputId), isNull(workOrderQcDecisions.cancelledAt), sql`${workOrderQcDecisions.shortage} is not null`)).limit(1);
    if (settled) throw new DomainError('Its scrap is settled already (made up or closed short): the entry stays', 409);
    await ctx.tx.update(workOrderInspections).set({ cancelledAt: new Date() }).where(and(eq(workOrderInspections.outputId, outputId), isNull(workOrderInspections.cancelledAt)));
    await ctx.tx.update(workOrderQcDecisions).set({ cancelledAt: new Date(), cancelledBy: ctx.userId, cancelReason: 'Its output entry was cancelled' })
      .where(and(eq(workOrderQcDecisions.outputId, outputId), isNull(workOrderQcDecisions.cancelledAt)));
  }

  // ------------------------------------------------------------------ rejected sheets: QC's decision (owner 2026-12-26)

  /**
   * QC's decision on a lot's rejected sheets (at its first check or a recheck): how many of the rejected not decided yet,
   * split into sorted good (accepted: found good on sorting), use as is (accepted under a concession, with why), rework
   * (back to rework, checked again) and scrap, with the cause (Master › Reasons › QC rejection cause). No settings: QC
   * decides each time. Scrap leaves the job short: made up or closed short (the work order can't complete before)
   */
  async decide(ctx: Ctx, wo: { id: string; number: string; status: string; plantId: string; companyId: string }, op: { seq: number; label: string }, qc: OpQc, input: DecideInput, cause: { id: string; label: string }) {
    if (!['released', 'running'].includes(wo.status)) throw new DomainError(`${wo.number} is ${wo.status.replace(/_/g, ' ')}: rejected sheets are decided while it runs`, 409);
    const no = Number(input.entryNo);
    const lot = qc.lots.find((l) => l.entryNo === no);
    if (!lot) throw new DomainError(`${op.label} has no entry ${input.entryNo ?? ''} under QC`, 404);
    const [run] = await ctx.tx.select({ id: workOrderRuns.id }).from(workOrderRuns).where(and(eq(workOrderRuns.woId, wo.id), eq(workOrderRuns.seq, op.seq))).limit(1);
    if (!run) throw new DomainError(`${op.label} is not started`, 409);
    const split = {
      quantity: intOf(input.quantity) || lot.standing.rejected,
      sorted: intOf(input.sorted), useAsIs: intOf(input.useAsIs), rework: intOf(input.rework), scrap: intOf(input.scrap),
    };
    // Of its scrap, what is final scrap (owner 2027-01-01): the rest is reusable waste
    const scrapFinal = intOf(input.scrapFinal);
    if (!Number.isInteger(scrapFinal) || scrapFinal < 0 || scrapFinal > split.scrap) throw new DomainError(`The final scrap is a whole number from 0 to ${split.scrap}`, 422);
    const concession = textOf(input.concession);
    const why = decisionWhy({ available: lot.standing.rejected, ...split, concession, reworkAllowed: qc.gate.reworkAllowed });
    if (why) throw new DomainError(why, 422);
    const ok = split.useAsIs > 0 ? customerOkOf(input, split.useAsIs, (await this.settings.get<boolean>(ctx, USE_AS_IS_CUSTOMER_OK, { plantId: wo.plantId })).value !== false, await companyToday(ctx, wo.companyId)) : { customerBy: null, customerOn: null };
    const [rec] = await ctx.tx.insert(workOrderQcDecisions).values({
      tenantId: ctx.tenantId, runId: run.id, woId: wo.id, seq: op.seq, outputId: lot.outputId, quantity: split.quantity,
      sortedQty: split.sorted, useAsIsQty: split.useAsIs, reworkQty: split.rework, scrapQty: split.scrap, scrapFinalQty: scrapFinal, causeId: cause.id,
      concession: split.useAsIs > 0 ? concession : null, ...ok, note: textOf(input.note), createdBy: ctx.userId,
    }).returning({ id: workOrderQcDecisions.id });
    const words = decisionWords(split);
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: wo.id, action: 'update', changes: [{ field: `operation ${op.seq} entry ${lot.entryNo} rejected`, from: String(split.quantity), to: words }],
      reason: `Cause: ${cause.label}${split.useAsIs && concession ? `; used as is: ${concession}${ok.customerBy ? ` (${ok.customerBy} at the customer agreed on ${ok.customerOn})` : ''}` : ''}${textOf(input.note) ? `; ${textOf(input.note)}` : ''}` });
    return { id: rec.id, words: `${words}${split.scrap && input.scrapFinal !== undefined && input.scrapFinal !== null && input.scrapFinal !== '' ? ` (${split.scrap - scrapFinal} reusable waste, ${scrapFinal} final scrap)` : ''}`, reusable: split.scrap - scrapFinal };
  }

  /** A decision as it stands (not cancelled), for its cancel */
  async decisionOf(ctx: Ctx, woId: string, id: string) {
    const [d] = await ctx.tx.select().from(workOrderQcDecisions).where(and(eq(workOrderQcDecisions.id, id), eq(workOrderQcDecisions.woId, woId))).limit(1);
    if (!d) throw new DomainError('Decision not found', 404);
    if (d.cancelledAt) throw new DomainError('The decision is cancelled already', 409);
    return d;
  }

  /** A decision cancelled with why (its rejected wait for a decision again); the caller checks nothing rests on it */
  async cancelDecision(ctx: Ctx, woId: string, d: typeof workOrderQcDecisions.$inferSelect, entryNo: number, reason: string) {
    if (d.shortage) throw new DomainError(`Its scrap is ${d.shortage === 'make_up' ? 'made up' : 'closed short'} already: the decision stays`, 409);
    await ctx.tx.update(workOrderQcDecisions).set({ cancelledAt: new Date(), cancelledBy: ctx.userId, cancelReason: reason }).where(eq(workOrderQcDecisions.id, d.id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${d.seq} entry ${entryNo} rejected`, from: decisionWords({ sorted: d.sortedQty, useAsIs: d.useAsIsQty, rework: d.reworkQty, scrap: d.scrapQty }), to: 'decision cancelled' }], reason });
  }

  /** The decisions of a work order (an operation's when seq is given), newest first, with their cause and how their scrap was settled */
  async decisionsOf(ctx: Ctx, woId: string, seq?: number) {
    const cause = sql<string>`(select r.label from reasons r where r.id = ${qualified(workOrderQcDecisions.causeId)})`;
    const shortWhy = sql<string | null>`(select r.label from reasons r where r.id = ${qualified(workOrderQcDecisions.shortReasonId)})`;
    const makeUp = sql<string | null>`(select d.number from documents d where d.id = ${qualified(workOrderQcDecisions.makeUpWoId)})`;
    const entryNo = sql<number>`(select o.entry_no from work_order_outputs o where o.id = ${qualified(workOrderQcDecisions.outputId)})`;
    return ctx.tx.select({
      id: workOrderQcDecisions.id, seq: workOrderQcDecisions.seq, entryNo, quantity: workOrderQcDecisions.quantity, sorted: workOrderQcDecisions.sortedQty, useAsIs: workOrderQcDecisions.useAsIsQty,
      rework: workOrderQcDecisions.reworkQty, scrap: workOrderQcDecisions.scrapQty, scrapFinal: workOrderQcDecisions.scrapFinalQty, cause, concession: workOrderQcDecisions.concession, customerBy: workOrderQcDecisions.customerBy, customerOn: workOrderQcDecisions.customerOn, note: workOrderQcDecisions.note,
      shortage: workOrderQcDecisions.shortage, shortReason: shortWhy, shortNote: workOrderQcDecisions.shortNote, makeUpWoId: workOrderQcDecisions.makeUpWoId, makeUpNumber: makeUp,
      byName: users.name, createdAt: workOrderQcDecisions.createdAt, cancelledAt: workOrderQcDecisions.cancelledAt, cancelReason: workOrderQcDecisions.cancelReason,
    }).from(workOrderQcDecisions).leftJoin(users, eq(users.id, workOrderQcDecisions.createdBy))
      .where(and(eq(workOrderQcDecisions.woId, woId), seq === undefined ? undefined : eq(workOrderQcDecisions.seq, seq))).orderBy(sql`${workOrderQcDecisions.createdAt} desc`);
  }

  /**
   * The job short by QC's scrap, not settled yet (owner 2026-12-26): each decision with scrap neither made up nor closed
   * short, and the finished pieces it leaves the job short (its sheets at the operation as the last operation's output)
   */
  async shortageOf(ctx: Ctx, woId: string, ops: { seq: number; label: string; outQty: number; outUnit: string; after: number[]; orderId: string | null }[]) {
    const rows = await ctx.tx.select({ id: workOrderQcDecisions.id, seq: workOrderQcDecisions.seq, scrap: workOrderQcDecisions.scrapQty }).from(workOrderQcDecisions)
      .where(and(eq(workOrderQcDecisions.woId, woId), isNull(workOrderQcDecisions.cancelledAt), isNull(workOrderQcDecisions.shortage), sql`${workOrderQcDecisions.scrapQty} > 0`))
      .orderBy(asc(workOrderQcDecisions.createdAt));
    const last = ops.at(-1);
    // The finished pieces at the end: a sales order's own after Blanking, every order's before it
    const ends = ops.filter((o) => !ops.some((x) => x.after.includes(o.seq)));
    const several = ends.some((o) => o.orderId);
    const lastOut = (orderId: string | null) => (several ? ends.filter((o) => !orderId || o.orderId === orderId).reduce((t, o) => t + o.outQty, 0) : last?.outQty ?? 0);
    const lines = rows.map((r) => {
      const op = ops.find((o) => o.seq === r.seq);
      return { id: r.id, seq: r.seq, label: op?.label ?? String(r.seq), scrap: r.scrap, unit: op?.outUnit ?? '', pieces: piecesShort(r.scrap, op?.outQty ?? 0, lastOut(op?.orderId ?? null)) };
    });
    return { lines, pieces: lines.reduce((t, l) => t + l.pieces, 0), unit: last?.outUnit ?? 'pcs' };
  }

  /** Scrap settled: closed short with a reason, or made up by a make-up work order */
  async settle(ctx: Ctx, ids: string[], how: { shortage: 'make_up'; makeUpWoId: string } | { shortage: 'close_short'; reasonId: string; note: string | null }) {
    if (!ids.length) return;
    await ctx.tx.update(workOrderQcDecisions).set({
      shortage: how.shortage, settledAt: new Date(), settledBy: ctx.userId,
      makeUpWoId: how.shortage === 'make_up' ? how.makeUpWoId : null,
      shortReasonId: how.shortage === 'close_short' ? how.reasonId : null, shortNote: how.shortage === 'close_short' ? how.note : null,
    }).where(and(inArray(workOrderQcDecisions.id, ids), isNull(workOrderQcDecisions.shortage), isNull(workOrderQcDecisions.cancelledAt)));
  }

  /**
   * The In-process QC page (QC's queue): across the released and running work orders, each run's first sheet waiting,
   * and each lot waiting, held, in rework or rejected waiting for a decision; done: accounted for. ?tab= waiting / held /
   * rework / rejected / done; ?q= a word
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
    return (await ctx.tx.select({ id: workOrders.id }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(and(inArray(documents.status, ['released', 'running']), inPlants(ctx, workOrders.plantId)))).map((r) => r.id);
  }
}

/** A decision in words: "12 sorted good, 3 used as is, 5 rework, 10 scrap" */
export const decisionWords = (d: { sorted: number; useAsIs: number; rework: number; scrap: number }) =>
  [d.sorted && `${d.sorted} sorted good`, d.useAsIs && `${d.useAsIs} used as is`, d.rework && `${d.rework} rework`, d.scrap && `${d.scrap} scrap`].filter(Boolean).join(', ');

export const QUEUE_TABS = ['waiting', 'held', 'rework', 'rejected', 'done'] as const;
export type QueueTab = (typeof QUEUE_TABS)[number];
export interface QueueRow {
  id: string; woId: string; woNumber: string; productName: string | null; priority: string; dueDate: string;
  seq: number; label: string; what: string; entryNo: number | null; good: number; pending: number; accepted: number; held: number; rework: number; rejected: number;
  scrapped: number; word: string; tab: QueueTab;
}
