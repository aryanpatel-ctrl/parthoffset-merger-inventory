import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { documents, stockBalances, storageLocations, workOrderExtras, workOrderHandovers, workOrderIssues, workOrderOutputs, workOrderRuns } from '../../db/schema';
import { unitsOf } from '../masters/unit-views';
import { MaterialIssueService } from '../stock/material-issue.service';
import { MrService } from '../stock/mr.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { WORK_ORDER } from './manufacturing-types';
import { HandoverCount } from './shop-floor-reads';
import { ShopFloorService } from './shop-floor.service';
import { ISSUING, WorkOrderService } from './work-order.service';

export interface ExtraInput { mrLineId?: string | null; quantity?: unknown; reason?: unknown; entryNo?: unknown }
export interface ExtraDecision { quantity?: unknown; note?: unknown }
export interface ReturnInput { returnDate?: string | null; lines?: { mrLineId?: string; quantity?: unknown; returnTo?: string; reason?: unknown }[] }
export interface HandoverInput { toOperatorId?: string | null; toShiftId?: string | null; meterReading?: unknown; note?: unknown; counts?: { mrLineId?: string; counted?: unknown }[] }
export interface ResolveInput { resolution?: unknown; note?: unknown }

type View = Awaited<ReturnType<WorkOrderService['get']>>;

const textOf = (v: unknown, what: string, max = 500): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};
const reasonOf = (v: unknown, ask: string): string => {
  const t = textOf(v, 'The reason') ?? '';
  if (t.length < MIN_REASON) throw new DomainError(`${ask} (at least ${MIN_REASON} characters)`, 422);
  return t;
};

/**
 * Material on the shop floor beyond the plan (manufacturing step 12; the 40-page PDF pages 23, 26 and 29):
 * - Extra material: the supervisor asks more of an operation's MR line with why (the press spoiled 1,000 sheets, the
 *   entry that spoiled them); one with the extra-issue right approves it (all or less) or rejects it with why. Approved,
 *   the MR line asks and holds that much more (short of stock it waits to be bought, the run stays as it is), and for a
 *   store-issued line its draft issue slip is made for the store, which issues it by lot. Never automatic.
 * - Return unused: what of an operation's store material is still unused in the job's work in process goes back on its
 *   issue slips, into the lots it left (or quarantine, damaged), with why; its MR line stops holding that much.
 * - Shift handover: the incoming operator counts the unused material against the system; counts that match hand the run
 *   over, a difference opens a discrepancy that blocks the disputed quantity until it is resolved: found (the system
 *   stands) or lost (posted as the job's consumption, apart from the output entries). Nothing is adjusted silently.
 */
@Injectable()
export class FloorMaterialService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly workOrders: WorkOrderService,
    private readonly floor: ShopFloorService,
    private readonly mrs: MrService,
    private readonly issues: MaterialIssueService,
    private readonly ledger: StockLedgerService,
  ) {}

  private async lock(ctx: Ctx, woId: string) {
    const [d] = (await ctx.tx.execute<{ id: string; doc_type: string }>(sql`select id, doc_type from documents where id = ${woId} for update`)).rows;
    if (!d || d.doc_type !== WORK_ORDER) throw new DomainError('Work order not found', 404);
  }

  private opOf(view: View, seq: number) {
    const op = view.operations.find((o) => o.seq === seq);
    if (!op) throw new DomainError(`${view.number} has no operation ${seq}`, 404);
    return op;
  }

  private async runOf(ctx: Ctx, woId: string, seq: number) {
    const [run] = await ctx.tx.select().from(workOrderRuns).where(and(eq(workOrderRuns.woId, woId), eq(workOrderRuns.seq, seq))).for('update').limit(1);
    return run ?? null;
  }

  /** The job's unused stock of an item in its work in process (its own, usable lots) */
  private async inWip(ctx: Ctx, woId: string, itemId: string) {
    const [r] = await ctx.tx.select({ q: sql<string>`coalesce(sum(${stockBalances.quantity}), 0)` }).from(stockBalances)
      .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .where(and(eq(stockBalances.itemId, itemId), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, woId), eq(stockBalances.stockType, 'unrestricted'), eq(storageLocations.kind, 'wip')));
    return roundTo(Number(r?.q ?? 0), 3);
  }

  // ------------------------------------------------------------------ extra material (PDF pages 23, 26)

  /** More of an operation's MR line asked, with why; one ask a line at a time */
  async ask(ctx: Ctx, woId: string, seq: number, input: ExtraInput) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    if (!ISSUING.includes(view.status)) throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: extra material is asked while it runs`, 409);
    const run = await this.runOf(ctx, woId, seq);
    if (!run) throw new DomainError(`${op.label} is not started: its planned material is issued first`, 409);
    if (run.status === 'done') throw new DomainError(`${op.label} is finished`, 409);
    if (run.way === 'job_work') throw new DomainError(`${op.label} runs at the job worker: what it needs goes with its job work order`, 409);
    const line = view.mr?.lines.find((l) => l.id === input.mrLineId && l.stepSeqs.includes(seq));
    if (!line) throw new DomainError(`Which material of ${op.label}? Pick one of its MR lines`, 422);
    const units = await unitsOf(ctx);
    const quantity = Number(input.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new DomainError(`"${line.itemName}": the extra is more than 0`, 422);
    units.assertQuantity(quantity, units.of(line.uom), `"${line.itemName}"`);
    // More than the whole plan again is a new work order, not an extra
    if (roundTo(quantity - line.planned, 3) > 0) throw new DomainError(`"${line.itemName}": ${quantity} ${line.uom} is more than its whole plan (${line.planned}): make another work order for that`, 422);
    const reason = reasonOf(input.reason, 'Why is more needed?');
    let entryNo: number | null = null;
    if (input.entryNo !== undefined && input.entryNo !== null && input.entryNo !== '') {
      entryNo = Number(input.entryNo);
      const [e] = Number.isInteger(entryNo) ? await ctx.tx.select({ waste: workOrderOutputs.wasteQty, cancelledAt: workOrderOutputs.cancelledAt }).from(workOrderOutputs)
        .where(and(eq(workOrderOutputs.runId, run.id), eq(workOrderOutputs.entryNo, entryNo))).limit(1) : [];
      if (!e || e.cancelledAt) throw new DomainError(`${op.label} has no entry ${input.entryNo}`, 422);
      if (e.waste <= 0) throw new DomainError(`Entry ${entryNo} has no waste: name the entry that spoiled it, or none`, 422);
    }
    const [open] = await ctx.tx.select({ id: workOrderExtras.id }).from(workOrderExtras).where(and(eq(workOrderExtras.mrLineId, line.id), eq(workOrderExtras.status, 'asked'))).limit(1);
    if (open) throw new DomainError(`More "${line.itemName}" is asked already: approve or reject that first`, 409);
    await ctx.tx.insert(workOrderExtras).values({
      tenantId: ctx.tenantId, woId, seq, mrLineId: line.id, itemId: line.itemId, quantity: String(roundTo(quantity, 3)), uom: line.uom, reason, entryNo, askedBy: ctx.userId,
    });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq} extra asked`, from: null, to: `${quantity} ${line.uom} ${line.itemName}` }], reason });
    return this.floor.console(ctx, woId, seq);
  }

  private async extraRow(ctx: Ctx, woId: string, id: string) {
    const [x] = await ctx.tx.select().from(workOrderExtras).where(eq(workOrderExtras.id, id)).limit(1);
    if (!x || x.woId !== woId) throw new DomainError('Extra material ask not found', 404);
    await this.lock(ctx, x.woId);
    const [row] = await ctx.tx.select().from(workOrderExtras).where(eq(workOrderExtras.id, id)).for('update').limit(1);
    if (row.status !== 'asked') throw new DomainError(`That ask is ${row.status} already`, 409);
    return row;
  }

  /**
   * Approved (all or less): its MR line asks and holds that much more; a store-issued line gets its draft issue slip for
   * the store (refused while the operation's last slip is still a draft: the store issues or cancels that first)
   */
  async approve(ctx: Ctx, woId: string, id: string, input: ExtraDecision) {
    const x = await this.extraRow(ctx, woId, id);
    const view = await this.workOrders.get(ctx, x.woId);
    const op = this.opOf(view, x.seq);
    if (!ISSUING.includes(view.status)) throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: nothing more is issued to it`, 409);
    const run = await this.runOf(ctx, x.woId, x.seq);
    if (!run || run.status === 'done') throw new DomainError(`${op.label} is finished: it needs nothing more (reject the ask)`, 409);
    const line = view.mr?.lines.find((l) => l.id === x.mrLineId);
    if (!line || !view.mr) throw new DomainError('Its MR line is gone', 409);
    const asked = Number(x.quantity);
    const quantity = input.quantity === undefined || input.quantity === null || input.quantity === '' ? asked : Number(input.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new DomainError('The approved extra is more than 0 (reject it otherwise)', 422);
    if (roundTo(quantity - asked, 3) > 0) throw new DomainError(`${asked} ${x.uom} was asked: no more than that is approved`, 422);
    const units = await unitsOf(ctx);
    units.assertQuantity(quantity, units.of(line.uom), `"${line.itemName}"`);
    const note = textOf(input.note, 'The note');
    const draft = !line.atFloor ? op.issueRequests.find((r) => r.status === 'draft') : undefined;
    if (draft) throw new DomainError(`${draft.number} for ${op.label} is still a draft: the store issues it (or cancels it) before the extra is approved`, 409);
    const act = `Extra ${quantity} ${x.uom} approved for ${view.number} operation ${x.seq} ${op.label}: ${x.reason}`;
    await this.mrs.addToLine(ctx, view.mr.id, line.id, roundTo(quantity, 3), act);
    let issueId: string | null = null;
    if (!line.atFloor) {
      const mi = await this.issues.create(ctx, { mrId: view.mr.id, issuedTo: ctx.userId ?? undefined, remarks: `Extra for ${view.number} operation ${x.seq} ${op.label}: ${x.reason}`.slice(0, 500), lines: [{ mrLineId: line.id, quantity: roundTo(quantity, 3), uom: line.uom }] });
      await ctx.tx.insert(workOrderIssues).values({ tenantId: ctx.tenantId, woId: x.woId, seq: x.seq, issueId: mi.id, createdBy: ctx.userId });
      issueId = mi.id;
    }
    await ctx.tx.update(workOrderExtras).set({ status: 'approved', approvedQty: String(roundTo(quantity, 3)), decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: note, issueId }).where(eq(workOrderExtras.id, id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: x.woId, action: 'update', changes: [{ field: `operation ${x.seq} extra`, from: `${asked} ${x.uom} asked`, to: `${quantity} approved` }], reason: note ?? act });
    return this.floor.console(ctx, x.woId, x.seq);
  }

  async reject(ctx: Ctx, woId: string, id: string, input: ExtraDecision) {
    const x = await this.extraRow(ctx, woId, id);
    const note = reasonOf(input.note, 'Why is it rejected?');
    await ctx.tx.update(workOrderExtras).set({ status: 'rejected', decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: note }).where(eq(workOrderExtras.id, id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: x.woId, action: 'update', changes: [{ field: `operation ${x.seq} extra`, from: `${Number(x.quantity)} ${x.uom} asked`, to: 'rejected' }], reason: note });
    return this.floor.console(ctx, x.woId, x.seq);
  }

  // ------------------------------------------------------------------ return unused (PDF page 23)

  /**
   * Unused store material of an operation back from the job's work in process: on its issue slips (the newest first),
   * into the lots it left or the plant's quarantine (damaged), with why; never more than is unused there (less what an
   * open handover disputes). Its MR line then holds that much less (it will not be needed again)
   */
  async returnUnused(ctx: Ctx, woId: string, seq: number, input: ReturnInput) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    if (!view.mr) throw new DomainError(`${view.number} has no MR`, 409);
    const given = (Array.isArray(input.lines) ? input.lines : []).filter((l) => Number(l?.quantity) > 0);
    if (!given.length) throw new DomainError('Enter what goes back', 422);
    if (new Set(given.map((l) => l.mrLineId)).size !== given.length) throw new DomainError('A material is given twice', 422);
    const slips = await ctx.tx.select({ id: workOrderIssues.issueId, seq: workOrderIssues.seq }).from(workOrderIssues).innerJoin(documents, eq(documents.id, workOrderIssues.issueId))
      .where(and(eq(workOrderIssues.woId, woId), inArray(documents.status, ['issued', 'partially_returned']))).orderBy(desc(documents.createdAt));
    const units = await unitsOf(ctx);
    for (const g of given) {
      const line = view.mr.lines.find((l) => l.id === g.mrLineId && l.stepSeqs.includes(seq));
      if (!line) throw new DomainError(`That material is not one of ${op.label}'s`, 422);
      if (line.atFloor) throw new DomainError(`"${line.itemName}" is kept on the floor: it stays there for the next job`, 422);
      const quantity = Number(g.quantity);
      if (!Number.isFinite(quantity)) throw new DomainError(`"${line.itemName}": give the quantity back`, 422);
      units.assertQuantity(quantity, units.of(line.uom), `"${line.itemName}"`);
      const reason = reasonOf(g.reason, `"${line.itemName}": why does it go back?`);
      const returnTo = g.returnTo === 'quarantine' ? 'quarantine' : 'stock';
      const unused = roundTo(Math.max(0, (await this.inWip(ctx, woId, line.itemId)) - line.disputed), 3);
      if (roundTo(quantity - unused, 3) > 0) {
        throw new DomainError(`"${line.itemName}": only ${unused} ${line.uom} ${unused === 1 ? 'is' : 'are'} unused in the job's work in process${line.disputed > 0 ? ` (${line.disputed} disputed at a handover)` : ''}: ${quantity} can't go back`, 422);
      }
      let left = roundTo(quantity, 3);
      for (const { id, seq: at } of slips) {
        if (left <= 0) break;
        if (!line.stepSeqs.includes(at)) continue;
        const mi = await this.issues.get(ctx, id);
        const sl = mi.lines.find((l) => l.mrLineId === line.id && l.outQty > 0);
        if (!sl) continue;
        // Only what of this slip is still in the job's work in process (its steps used the oldest batches first)
        const take = roundTo(Math.min(left, sl.outQty, await this.issues.canComeBack(ctx, id, sl.id)), 3);
        if (take <= 0) continue;
        await this.issues.recordReturn(ctx, id, { returnDate: input.returnDate ?? null, lines: [{ lineId: sl.id, quantity: take, uom: sl.stockUom, returnTo, reason }] });
        left = roundTo(left - take, 3);
      }
      if (left > 0) throw new DomainError(`"${line.itemName}": ${left} ${line.uom} of it came on no issue slip of ${op.label}`, 409);
      await this.mrs.releaseFromLine(ctx, view.mr.id, line.id, roundTo(quantity, 3), `${quantity} ${line.uom} back unused from ${view.number} operation ${seq} ${op.label}: ${reason}`);
      await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq} returned`, from: null, to: `${quantity} ${line.uom} ${line.itemName} to ${returnTo}` }], reason });
    }
    return this.floor.console(ctx, woId, seq);
  }

  // ------------------------------------------------------------------ shift handover (PDF page 29)

  /**
   * The run handed to the incoming operator (and shift): every store material of the operation counted against what
   * the system says is unused in the job's work in process. All match: handed over. A difference: a discrepancy opens,
   * the disputed quantity is blocked until it is resolved; the run goes on under the incoming operator either way
   */
  async handover(ctx: Ctx, woId: string, seq: number, input: HandoverInput) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const run = await this.runOf(ctx, woId, seq);
    if (!run) throw new DomainError(`${op.label} is not started`, 409);
    if (run.status === 'done') throw new DomainError(`${op.label} is finished`, 409);
    if (run.way === 'job_work') throw new DomainError(`${op.label} runs at the job worker: there is no shift to hand over here`, 409);
    const [open] = await ctx.tx.select({ id: workOrderHandovers.id }).from(workOrderHandovers).where(and(eq(workOrderHandovers.runId, run.id), eq(workOrderHandovers.status, 'open'))).limit(1);
    if (open) throw new DomainError('The last handover has a difference open: it is resolved first', 409);
    if (!input.toOperatorId) throw new DomainError('Who takes over?', 422);
    if (input.toOperatorId === run.operatorId && (!input.toShiftId || input.toShiftId === run.shiftId)) throw new DomainError('The incoming operator or shift is another than the one running it now', 422);
    const toOperatorId = await this.floor.operatorOf(ctx, view.plantId, input.toOperatorId, { machineId: run.machineId, operation: op.operation }) as string;
    const toShiftId = input.toShiftId ? await this.floor.shiftOf(ctx, view.plantId, input.toShiftId) : run.shiftId;
    const store = (view.mr?.lines ?? []).filter((l) => l.stepSeqs.includes(seq) && !l.atFloor);
    const given = new Map((Array.isArray(input.counts) ? input.counts : []).filter((c) => c?.mrLineId).map((c) => [String(c.mrLineId), c.counted]));
    for (const k of given.keys()) if (!store.some((l) => l.id === k)) throw new DomainError(`A count given is not one of ${op.label}'s store material`, 422);
    const units = await unitsOf(ctx);
    const counts: HandoverCount[] = [];
    for (const l of store) {
      const raw = given.get(l.id);
      if (raw === undefined || raw === null || raw === '') throw new DomainError(`Count "${l.itemName}" (what is unused at the machine)`, 422);
      const counted = Number(raw);
      if (!Number.isFinite(counted) || counted < 0) throw new DomainError(`"${l.itemName}": the count is 0 or more`, 422);
      units.assertQuantity(counted, units.of(l.uom), `"${l.itemName}"`);
      counts.push({ mrLineId: l.id, itemId: l.itemId, itemName: l.itemName, uom: l.uom, system: await this.inWip(ctx, woId, l.itemId), counted: roundTo(counted, 3) });
    }
    const differs = counts.some((c) => roundTo(c.counted - c.system, 3) !== 0);
    const [h] = await ctx.tx.insert(workOrderHandovers).values({
      tenantId: ctx.tenantId, runId: run.id, woId, seq, fromOperatorId: run.operatorId, toOperatorId, fromShiftId: run.shiftId, toShiftId,
      meterReading: textOf(input.meterReading, 'The meter reading', 60), note: textOf(input.note, 'The note'), counts, status: differs ? 'open' : 'matched', createdBy: ctx.userId,
    }).returning({ id: workOrderHandovers.id });
    await ctx.tx.update(workOrderRuns).set({ operatorId: toOperatorId, shiftId: toShiftId }).where(eq(workOrderRuns.id, run.id));
    // The time from now on is the incoming operator's
    if ((run.phase === 'make_ready' || run.phase === 'production') && toOperatorId !== run.operatorId) { await this.floor.closePhase(ctx, run.id); await this.floor.openPhase(ctx, run.id, run.phase, toOperatorId); }
    const words = counts.filter((c) => c.counted !== c.system).map((c) => `${c.itemName} ${c.counted} counted, ${c.system} in the system`);
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq} handover`, from: null, to: differs ? `difference: ${words.join('; ')}` : 'counts match' }], reason: `Shift handover ${h.id.slice(0, 8)}` });
    return this.floor.console(ctx, woId, seq);
  }

  /**
   * A handover difference settled by one with the extra-issue right: found (recounted, the system stands: nothing
   * posted) or lost (what was counted short is posted as the job's consumption, apart from the output entries). A count
   * above the system is only found: more stock comes in on a Stock Reconciliation, never here
   */
  async resolve(ctx: Ctx, woId: string, id: string, input: ResolveInput) {
    const [h0] = await ctx.tx.select({ woId: workOrderHandovers.woId }).from(workOrderHandovers).where(eq(workOrderHandovers.id, id)).limit(1);
    if (!h0 || h0.woId !== woId) throw new DomainError('Handover not found', 404);
    await this.lock(ctx, h0.woId);
    const [h] = await ctx.tx.select().from(workOrderHandovers).where(eq(workOrderHandovers.id, id)).for('update').limit(1);
    if (h.status !== 'open') throw new DomainError(h.status === 'matched' ? 'Its counts matched: nothing to resolve' : 'It is resolved already', 409);
    const resolution = input.resolution === 'lost' ? 'lost' : input.resolution === 'found' ? 'found' : null;
    if (!resolution) throw new DomainError('Found (the system stands) or lost (the count stands)?', 422);
    const note = reasonOf(input.note, 'How was it settled?');
    const counts = h.counts as HandoverCount[];
    let materialDocId: string | null = null;
    if (resolution === 'lost') {
      const short = counts.filter((c) => roundTo(c.system - c.counted, 3) > 0);
      if (!short.length) throw new DomainError('Nothing was counted short: more counted than the system is found, or taken in on a Stock Reconciliation', 422);
      const view = await this.workOrders.get(ctx, h.woId);
      const legs = [];
      for (const c of short) {
        let rest = roundTo(c.system - c.counted, 3);
        const lots = await ctx.tx.select({ storageLocationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
          .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
          .where(and(eq(stockBalances.itemId, c.itemId), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, h.woId), eq(stockBalances.stockType, 'unrestricted'), eq(storageLocations.kind, 'wip'), sql`${stockBalances.quantity} > 0`))
          .orderBy(desc(stockBalances.batch));
        for (const lot of lots) {
          if (rest <= 0) break;
          const take = roundTo(Math.min(rest, Number(lot.quantity)), 3);
          legs.push({ movementType: 'used_by_job', itemId: c.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, stockType: 'unrestricted', specialStock: 'job', specialRef: h.woId, quantity: take });
          rest = roundTo(rest - take, 3);
        }
        if (rest > 0) throw new DomainError(`"${c.itemName}": the job's work in process has less than the ${roundTo(c.system - c.counted, 3)} lost now (used since): record it on an output entry`, 409);
      }
      const posted = await this.ledger.post(ctx, { reference: { docId: h.woId }, idempotencyKey: `WO:${h.woId}:handover:${id}`, reason: `${view.number} operation ${h.seq}: lost at a shift handover: ${note}`, lines: legs }, { fromDocument: true });
      materialDocId = posted.id;
    }
    await ctx.tx.update(workOrderHandovers).set({ status: 'resolved', resolution, resolveNote: note, resolvedBy: ctx.userId, resolvedAt: new Date(), materialDocId }).where(eq(workOrderHandovers.id, id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: h.woId, action: 'update', changes: [{ field: `operation ${h.seq} handover difference`, from: 'open', to: resolution }], reason: note });
    return this.floor.console(ctx, h.woId, h.seq);
  }
}
