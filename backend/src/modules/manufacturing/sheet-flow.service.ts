import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { RunPhase, workOrderMakeReadyUses, workOrderOutputs, workOrderRuns } from '../../db/schema';
import { reasonByCode } from '../masters/reason-views';
import { Category, CATEGORIES, CATEGORY_WORDS, countWhy } from './domain/sheet-flow-rules';
import { PHASE_WORDS } from './domain/shop-floor-rules';
import { WORK_ORDER } from './manufacturing-types';
import { assertOrdersNotHeld } from './order-holds';
import { openJobWorkOf } from './shop-floor-reads';
import { ReusableWasteService } from './reusable-waste.service';
import { EntryInput, ShopFloorService } from './shop-floor.service';
import { ISSUING, WorkOrderService } from './work-order.service';

/** Sheets a Make Ready used: of which category; scrap: of which process before it (its seq) */
export interface UseInput { category?: unknown; quantity?: unknown; fromSeq?: unknown; /** Another job's reusable waste: its work order */ fromWoId?: unknown }
export interface CountedInput {
  scanId?: unknown; good?: unknown; sorting?: unknown; waste?: unknown; note?: unknown; materials?: EntryInput['materials'];
  /** Its scrap as two counts (owner 2027-01-01): reusable waste (good for a setting) and final scrap, each with its why (Master › Reasons › Waste) */
  reusable?: unknown; finalScrap?: unknown; reusableReason?: unknown; scrapReason?: unknown;
  /** As it was asked before: all of it reusable */
  scrap?: unknown;
  /** Blanking: each sales order's pieces (its waste is what is missing of its UPS) */
  orders?: { orderId?: unknown; good?: unknown; sorting?: unknown; waste?: unknown }[];
}
export interface SortingInput { orderId?: unknown; good?: unknown; reason?: unknown; note?: unknown }

type Console = Awaited<ReturnType<ShopFloorService['console']>>;
type Flow = NonNullable<Console['flow']>;
type Run = typeof workOrderRuns.$inferSelect;

const wholeOf = (v: unknown, what: string): number => {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100_000_000) throw new DomainError(`${what} is a whole number, 0 or more`, 422);
  return n;
};
const noteOf = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > 500) throw new DomainError('The note is at most 500 characters', 422);
  return t || null;
};

/**
 * An operation's own steps on the shop floor (owner 2026-12-28), one after the other, for the page and the operator's
 * phone: its Make Ready (the sheets it uses, its die or plate and its first sheet checked), stopped; its Production,
 * started and stopped; then its count as Good, Sorting and Scrap, which must make what went in. The count finishes it, or
 * sends it to QC. Blanking counts the pieces of every sales order, and each order's Sorting pieces are checked there
 */
@Injectable()
export class SheetFlowService {
  constructor(private readonly floor: ShopFloorService, private readonly workOrders: WorkOrderService, private readonly audit: AuditService, private readonly reusable: ReusableWasteService) {}

  /** The operation, locked, with its run in the phase asked */
  private async at(ctx: Ctx, woId: string, seq: number, phase: RunPhase, what: string): Promise<{ c: Console; flow: Flow; run: Run }> {
    await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
    const c = await this.floor.console(ctx, woId, seq);
    if (!ISSUING.includes(c.wo.status)) throw new DomainError(`${c.wo.number} is ${c.wo.status.replace(/_/g, ' ')}`, 409);
    const [run] = await ctx.tx.select().from(workOrderRuns).where(and(eq(workOrderRuns.woId, woId), eq(workOrderRuns.seq, seq))).limit(1);
    if (!run) throw new DomainError(`${c.op.label} is not started`, 409);
    if (!c.flow || !run.phase) throw new DomainError(`${c.op.label} was started the way before Make Ready and Production: record its output as before`, 409);
    if (run.status === 'done') throw new DomainError(`${c.op.label} is finished`, 409);
    if (run.phase !== phase) throw new DomainError(`${c.op.label} is at "${PHASE_WORDS[run.phase]}": ${what}`, 409);
    if (run.status === 'paused') throw new DomainError(`${c.op.label} is paused: resume it first`, 409);
    return { c, flow: c.flow, run };
  }

  private async noted(ctx: Ctx, woId: string, seq: number, from: string | null, to: string, reason: string) {
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from, to }], reason });
  }

  /** Sheets the Make Ready used, thrown away: of its own Good or Sorting, or an earlier process's scrap where it may (owner 2026-12-31) */
  async use(ctx: Ctx, woId: string, seq: number, input: UseInput) {
    // One at a time takes reusable waste: what is there is read under the lock (the work order's first, as everywhere)
    await this.floor.lock(ctx, woId);
    await this.reusable.lock(ctx);
    const { c, flow, run } = await this.at(ctx, woId, seq, 'make_ready', 'sheets are used in its Make Ready');
    const category = (input.category ? CATEGORIES.find((x) => x === input.category) : flow.takesFirst) as Category | undefined;
    if (!category) throw new DomainError('Which sheets: Good, Sorting or Reusable waste?', 422);
    const quantity = wholeOf(input.quantity, 'The sheets used');
    if (quantity <= 0) throw new DomainError('How many sheets were used?', 422);
    if (category === 'scrap') {
      if (!flow.canScrap) throw new DomainError(`${c.op.label} can't use reusable waste: its Make Ready is not ticked for it (Master › Processes)`, 409);
      const named = !(input.fromSeq === undefined || input.fromSeq === null || input.fromSeq === '');
      const fromSeq = named ? Number(input.fromSeq) : input.category ? null : flow.scrapFirst;
      // Another job's: its work order, as the screens name it (its id, whole or its first 24 characters)
      const given = named && typeof input.fromWoId === 'string' ? input.fromWoId.trim().toLowerCase() : '';
      const other = (id: string | null) => (given ? id !== null && id !== woId && (id === given || id.replace(/-/g, '').slice(0, 24) === given) : id === (named || input.category ? null : flow.scrapFirstWoId));
      const s = flow.scraps.find((x) => x.seq === fromSeq && other(x.woId));
      if (!s) throw new DomainError('Which process\'s reusable waste?', 422);
      if (quantity > s.there) throw new DomainError(`Only ${s.there} ${s.label} reusable ${flow.unit} ${s.there === 1 ? 'is' : 'are'} there (${quantity} given)`, 422);
      await ctx.tx.insert(workOrderMakeReadyUses).values({ tenantId: ctx.tenantId, runId: run.id, category, quantity, fromSeq: s.seq, fromWoId: s.woId, createdBy: ctx.userId });
      await this.noted(ctx, woId, seq, null, `Make Ready used ${quantity} ${s.label} reusable waste`, c.op.label);
      return this.floor.console(ctx, woId, seq);
    }
    if (quantity > flow.left[category]) throw new DomainError(`Only ${flow.left[category]} ${CATEGORY_WORDS[category]} ${flow.unit} ${flow.left[category] === 1 ? 'is' : 'are'} there (${quantity} given)`, 422);
    await ctx.tx.insert(workOrderMakeReadyUses).values({ tenantId: ctx.tenantId, runId: run.id, category, quantity, createdBy: ctx.userId });
    await this.noted(ctx, woId, seq, null, `Make Ready used ${quantity} ${CATEGORY_WORDS[category]}`, c.op.label);
    return this.floor.console(ctx, woId, seq);
  }

  /** Sheets given wrong taken off again, while the Make Ready goes on */
  async unuse(ctx: Ctx, woId: string, seq: number, id: string) {
    const { flow, run } = await this.at(ctx, woId, seq, 'make_ready', 'its Make Ready is stopped');
    const u = flow.uses.find((x) => x.id === id);
    if (!u) throw new DomainError('Those sheets are not on this Make Ready', 404);
    await ctx.tx.delete(workOrderMakeReadyUses).where(and(eq(workOrderMakeReadyUses.id, id), eq(workOrderMakeReadyUses.runId, run.id)));
    await this.noted(ctx, woId, seq, `Make Ready used ${u.quantity} ${CATEGORY_WORDS[u.category]}`, 'taken off', 'Given wrong');
    return this.floor.console(ctx, woId, seq);
  }

  /** Its plate, die or block checked OK in the Make Ready (not OK: it is told as a problem, and it pauses) */
  async toolsOk(ctx: Ctx, woId: string, seq: number) {
    const { c, flow, run } = await this.at(ctx, woId, seq, 'make_ready', 'it is checked in the Make Ready');
    if (!flow.tools.length) throw new DomainError(`${c.op.label} uses no plate or die`, 409);
    if (!run.toolsOkAt) {
      await ctx.tx.update(workOrderRuns).set({ toolsOkAt: new Date() }).where(eq(workOrderRuns.id, run.id));
      await this.noted(ctx, woId, seq, null, `${flow.tools.map((t) => t.label).join(', ')} OK`, 'Checked in the Make Ready');
    }
    return this.floor.console(ctx, woId, seq);
  }

  private async move(ctx: Ctx, woId: string, seq: number, run: Run, to: RunPhase, reason: string) {
    await this.floor.closePhase(ctx, run.id);
    if (to === 'production' || to === 'make_ready') await this.floor.openPhase(ctx, run.id, to, run.operatorId);
    await ctx.tx.update(workOrderRuns).set({ phase: to }).where(eq(workOrderRuns.id, run.id));
    await this.noted(ctx, woId, seq, PHASE_WORDS[run.phase as RunPhase], PHASE_WORDS[to], reason);
    return this.floor.console(ctx, woId, seq);
  }

  /** Stopped, with the sheets it used when they are given (owner 2026-12-31: asked at the stop): they are then all it used */
  async stopMakeReady(ctx: Ctx, woId: string, seq: number, input: { uses?: unknown } = {}) {
    if (Array.isArray(input.uses)) {
      const at = await this.at(ctx, woId, seq, 'make_ready', 'its Make Ready is stopped');
      if (at.flow.stopMakeReadyWhy) throw new DomainError(`${at.c.op.label}: ${at.flow.stopMakeReadyWhy}`, 409);
      await ctx.tx.delete(workOrderMakeReadyUses).where(eq(workOrderMakeReadyUses.runId, at.run.id));
      for (const u of input.uses as UseInput[]) if (wholeOf(u?.quantity, 'The sheets used') > 0) await this.use(ctx, woId, seq, { category: u.category ?? 'none', quantity: u.quantity, fromSeq: u.fromSeq, fromWoId: u.fromWoId });
    }
    const { c, flow, run } = await this.at(ctx, woId, seq, 'make_ready', 'its Make Ready is stopped');
    if (flow.stopMakeReadyWhy) throw new DomainError(`${c.op.label}: ${flow.stopMakeReadyWhy}`, 409);
    if (!(flow.left.total > 0)) throw new DomainError(`The Make Ready used every one of the ${flow.unit}: nothing is left for Production`, 409);
    return this.move(ctx, woId, seq, run, 'ready', `${c.op.label}: Make Ready stopped, ${flow.usedTotal} ${flow.unit} used`);
  }

  async startProduction(ctx: Ctx, woId: string, seq: number) {
    const { c, run } = await this.at(ctx, woId, seq, 'ready', 'Production starts once the Make Ready is stopped');
    // Not while its order is on hold (owner 2027-01-02)
    await assertOrdersNotHeld(ctx, woId, `start the Production of ${c.op.label}`, c.op.orderId);
    return this.move(ctx, woId, seq, run, 'production', `${c.op.label}: Production started`);
  }

  async stopProduction(ctx: Ctx, woId: string, seq: number) {
    const { c, run } = await this.at(ctx, woId, seq, 'production', 'Production is not running');
    const open = c.op.after.filter((a) => a.state !== 'Done');
    if (open.length) throw new DomainError(`Finish ${open.map((a) => `${a.seq} ${a.label}`).join(', ')} first: more may still come from it`, 409);
    return this.move(ctx, woId, seq, run, 'count', `${c.op.label}: Production stopped`);
  }

  /**
   * What came out, once: Good, Sorting and Scrap, that make what went in less the Make Ready's waste; on pieces (and at
   * the end of a route) Good and Waste; at Blanking the same for each sales order. Posted as its output with the material
   * it used, then finished, or With QC until QC has checked it
   */
  async count(ctx: Ctx, woId: string, seq: number, input: CountedInput) {
    const scanId = typeof input.scanId === 'string' && input.scanId.trim() ? input.scanId.trim().slice(0, 78) : null;
    if (scanId) {
      await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
      const [was] = await ctx.tx.select({ id: workOrderOutputs.id }).from(workOrderOutputs).where(and(eq(workOrderOutputs.woId, woId), eq(workOrderOutputs.seq, seq), eq(workOrderOutputs.scanId, scanId), isNull(workOrderOutputs.cancelledAt))).limit(1);
      if (was) return this.floor.console(ctx, woId, seq);
    }
    const { c, flow, run } = await this.at(ctx, woId, seq, 'count', 'it is counted once its Production is stopped');
    const { op } = c;
    const f = flow.count;
    const rows: { orderId: string | null; good: number; sorting: number; scrap: number; final: number; waste: number; input: number; setup: number }[] = [];
    const setupPieces = Math.floor(flow.wasted * flow.perUnit);
    if (f.orders) {
      const given = Array.isArray(input.orders) ? input.orders : [];
      for (const g of given) if (!f.orders.some((o) => o.orderId === g?.orderId)) throw new DomainError('A sales order given is not on this job', 422);
      const allUps = f.orders.reduce((t, o) => t + o.ups, 0);
      let rest = Number(flow.opening.total);
      for (const [i, o] of f.orders.entries()) {
        const g = given.find((x) => x?.orderId === o.orderId);
        const name = o.sobNumber ?? o.productName ?? 'A sales order';
        if (!g) throw new DomainError(`${name}: its pieces are not counted yet`, 422);
        const row = { good: wholeOf(g.good, `${name}: good`), sorting: wholeOf(g.sorting, `${name}: sorting`), scrap: 0, final: 0, waste: wholeOf(g.waste, `${name}: waste`) };
        const why = countWhy(row, o.must, op.outUnit, name);
        if (why) throw new DomainError(why, 422);
        // The sheets it used: its part by UPS, the last one the rest, so they add up to what went in
        const part = i === f.orders.length - 1 ? rest : Math.round((Number(flow.opening.total) * o.ups * 1000) / allUps) / 1000;
        rest = Math.round((rest - part) * 1000) / 1000;
        const setup = Math.floor((setupPieces * o.ups) / allUps);
        if (o.must + setup > 0) rows.push({ ...row, waste: row.waste + setup, setup, orderId: o.orderId, input: part });
      }
    } else {
      // Its scrap as two counts: reusable waste and final scrap (as it was asked before, "scrap": all of it reusable)
      const keeps = !f.scrap ? 0 : input.reusable === undefined || input.reusable === null || input.reusable === '' ? wholeOf(input.scrap, 'Reusable waste') : wholeOf(input.reusable, 'Reusable waste');
      const final = f.scrap ? wholeOf(input.finalScrap, 'Final scrap') : 0;
      const row = { good: wholeOf(input.good, 'Good'), sorting: f.sorting ? wholeOf(input.sorting, 'Sorting') : 0, scrap: keeps + final, final, waste: f.waste ? wholeOf(input.waste, 'Waste') : 0 };
      const why = countWhy(row, f.must, op.outUnit);
      if (why) throw new DomainError(why, 422);
      rows.push({ ...row, waste: row.waste + setupPieces, setup: setupPieces, orderId: null, input: Number(flow.opening.total) });
    }
    const waste = async (code: string) => {
      const r = await reasonByCode(ctx, 'waste', code);
      if (!r) throw new DomainError('No waste reason is set up (Master › Reasons › Waste)', 422);
      return r.id;
    };
    // Why it is reusable waste, why final scrap: the one chosen (Master › Reasons › Waste), else the process's own
    const whyOf = async (given: unknown, what: string) => {
      if (typeof given !== 'string' || !given.trim()) return waste('PROCESS');
      const r = await reasonByCode(ctx, 'waste', given);
      if (!r) throw new DomainError(`${what}: its reason is not one of Master › Reasons › Waste`, 422);
      if (!r.active) throw new DomainError(`"${r.label}" is turned off (Master › Reasons)`, 422);
      if (r.needsNote && !noteOf(input.note)) throw new DomainError(`"${r.label}" needs a note: say what is wrong`, 422);
      return r.id;
    };
    const view = await this.workOrders.get(ctx, woId);
    const mine = view.operations.find((o) => o.seq === seq) as (typeof view.operations)[number];
    const [{ n }] = await ctx.tx.select({ n: sql<number>`coalesce(max(${workOrderOutputs.entryNo}), 0)::int` }).from(workOrderOutputs).where(eq(workOrderOutputs.runId, run.id));
    const note = noteOf(input.note);
    const said: string[] = [];
    let first: { id: string; entryNo: number } | null = null;
    for (const [i, r] of rows.entries()) {
      const [out] = await ctx.tx.insert(workOrderOutputs).values({
        tenantId: ctx.tenantId, runId: run.id, woId, seq, entryNo: n + 1 + i, goodQty: r.good, sortingQty: r.sorting, scrapQty: r.scrap, scrapFinalQty: r.final, wasteQty: r.waste,
        reusableReasonId: r.scrap - r.final > 0 ? await whyOf(input.reusableReason, 'Reusable waste') : null, scrapReasonId: r.final > 0 ? await whyOf(input.scrapReason, 'Final scrap') : null, orderId: r.orderId, sortingQc: r.sorting > 0 && !r.orderId && run.qcLots,
        wasteReasonId: r.waste > 0 ? await waste(r.waste > r.setup ? 'PROCESS' : 'MAKE_READY') : null, inputQty: String(r.input), operatorId: run.operatorId, shiftId: run.shiftId, note,
        scanId: scanId ? (i ? `${scanId}.${i}` : scanId) : null, createdBy: ctx.userId,
      }).returning({ id: workOrderOutputs.id });
      first ??= { id: out.id, entryNo: n + 1 };
      const who = r.orderId ? `${view.orders.find((o) => o.orderId === r.orderId)?.sobNumber ?? ''} ` : '';
      said.push(`${who}${r.good} good${r.sorting ? `, ${r.sorting} sorting` : ''}${r.scrap - r.final ? `, ${r.scrap - r.final} reusable waste` : ''}${r.final ? `, ${r.final} final scrap` : ''}${r.waste ? `, ${r.waste} waste` : ''}`);
    }
    if (!first) throw new DomainError('Nothing came out: there is nothing to count', 422);
    // The whole count's material on its first entry (it is posted once, with it)
    await this.floor.useMaterials(ctx, view, mine, { outputId: first.id, entryNo: first.entryNo, used: Number(flow.opening.total), materials: input.materials });
    // Its reusable waste is a lot from now on: what it is (its sheet and board) is written once
    if (rows.some((r) => r.scrap - r.final > 0)) await this.reusable.keep(ctx, view, seq, op.outUnit);
    await ctx.tx.update(workOrderRuns).set({ phase: 'counted' }).where(eq(workOrderRuns.id, run.id));
    await this.noted(ctx, woId, seq, PHASE_WORDS.count, `${said.join('; ')} ${op.outUnit}`.slice(0, 900), `${op.label} counted`);
    // Counted whole, it is finished, or QC checks it; a job work order still open is closed first
    const jobWork = await openJobWorkOf(ctx, woId, seq);
    if (!jobWork.length && !c.op.after.some((a) => a.state !== 'Done')) return this.floor.operatorDone(ctx, woId, seq, {});
    return this.floor.console(ctx, woId, seq);
  }

  /** Blanking's Sorting pieces of one sales order, checked before it goes on: the good ones join it, the bad ones are out, with why */
  async sorted(ctx: Ctx, woId: string, seq: number, input: SortingInput) {
    await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
    const c = await this.floor.console(ctx, woId, seq);
    if (!ISSUING.includes(c.wo.status)) throw new DomainError(`${c.wo.number} is ${c.wo.status.replace(/_/g, ' ')}`, 409);
    const o = c.wo.orders.find((x) => x.orderId === input.orderId);
    if (!o) throw new DomainError('Which sales order?', 422);
    const [e] = await ctx.tx.select().from(workOrderOutputs).where(and(eq(workOrderOutputs.woId, woId), eq(workOrderOutputs.seq, seq), eq(workOrderOutputs.orderId, o.orderId), isNull(workOrderOutputs.cancelledAt), sql`${workOrderOutputs.sortingQty} > 0`)).orderBy(asc(workOrderOutputs.entryNo)).limit(1);
    if (!e) throw new DomainError(`${o.sobNumber ?? 'It'} has no Sorting pieces`, 409);
    if (e.sortingAt) throw new DomainError(`${o.sobNumber ?? 'It'}'s Sorting pieces are checked already (${e.sortingGood} good, ${e.sortingBad} bad)`, 409);
    if (input.good === undefined || input.good === null || input.good === '') throw new DomainError(`How many of the ${e.sortingQty} are good?`, 422);
    const good = wholeOf(input.good, 'Good');
    if (good > e.sortingQty) throw new DomainError(`Only ${e.sortingQty} Sorting pieces are there (${good} given)`, 422);
    const bad = e.sortingQty - good;
    const note = noteOf(input.note);
    const r = bad > 0 ? await reasonByCode(ctx, 'qc_reject', typeof input.reason === 'string' ? input.reason : null) : null;
    if (bad > 0 && !r) throw new DomainError(`Why are ${bad} bad? Choose a reason (Master › Reasons › QC reject)`, 422);
    if (r && !r.active) throw new DomainError(`"${r.label}" is turned off (Master › Reasons)`, 422);
    if (r?.needsNote && !note) throw new DomainError(`"${r.label}" needs a note: say what is wrong`, 422);
    await ctx.tx.update(workOrderOutputs).set({ sortingGood: good, sortingBad: bad, sortingReasonId: r?.id ?? null, sortingNote: note, sortingBy: ctx.userId, sortingAt: new Date() }).where(eq(workOrderOutputs.id, e.id));
    await this.noted(ctx, woId, seq, `${o.sobNumber ?? ''}: ${e.sortingQty} Sorting`, `${good} good, ${bad} bad`, r ? `${r.label}${note ? `: ${note}` : ''}` : 'Sorting pieces checked');
    return this.floor.console(ctx, woId, seq);
  }
}
