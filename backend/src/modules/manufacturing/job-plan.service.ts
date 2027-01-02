import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, SQL } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { paged } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { clients, documents, items, jobPlanLines, jobPlans, jobPlanSteps, jobSheetRows, jobSheets, ordersReceived, processOptions, products, salesOrderBookings } from '../../db/schema';
import type { OperationCatalogue } from '../masters/domain/operations';
import { OperationStandardsService } from '../masters/operation-standards.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { RoutingsService } from '../masters/routings.service';
import { DEFAULT_GLUE_RATES, glueOf, GlueRates, heightMmOf } from '../production/domain/glue-rules';
import { FinishCalculatorService } from '../production/finish-calculator.service';
import { InkCalculatorService } from '../production/ink-calculator.service';
import { JobSheetService } from '../production/job-sheet.service';
import { qualified } from '../../db/sql-helpers';
import { sheetQuantityOf } from '../production/domain/production-rules';
import { JS } from '../production/production-types';
import {
  addBlanking, AllowanceMode, approvalBlockers, blankingWhy, calcStatusOf, lineOf, MaterialLine, planQuantities, PlannedQuantities, PlanStep, routeProblems, shareOf, Stage, withBlanking,
  PAPER_CUTS,
} from './domain/job-plan-rules';
import { GLUE_RATES, JOB_PLAN, JOB_PLAN_ALLOWANCE, MAKER_MAY_APPROVE, PLANNED_AS, SHEET_FLOW } from './manufacturing-types';

/** A step as the planner sends it on a save (the route editor) */
export interface StepInput { seq?: unknown; operation?: unknown; after?: unknown; yieldPct?: unknown; setupLoss?: unknown }
export interface JobPlanInput { steps?: StepInput[]; notes?: unknown; trimWaste?: unknown; extraSheets?: unknown; paperCut?: unknown; paperCutPattern?: unknown }
const TRIM_WASTE_MAX = 20;

const intOf = (v: unknown, what: string, min = 0): number => {
  const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof x !== 'number' || !Number.isInteger(x) || x < min) throw new DomainError(`${what} must be a whole number${min > 0 ? ` from ${min}` : ', 0 or more'}`, 422);
  return x;
};
const numOf = (v: unknown, what: string): number => {
  const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof x !== 'number' || !Number.isFinite(x)) throw new DomainError(`${what} must be a number`, 422);
  return x;
};

/**
 * The Job Plan (manufacturing step 1; backend/docs/manufacturing-plan-2026-12-24.md): made by a button on a completed
 * Job Sheet as a draft, its route from the factory's routing (the product's, its category's, else the plant's standard)
 * and what the job's SOB asks; the planner changes the route while it is a draft (a circle or a step leading nowhere is
 * refused before anything is saved); each save works out each step's quantity and the material lines again (board from
 * the Job Sheet, ink only from its read PDFs, coating / film from Master › Coating & Lamination, glue from the pasting
 * option; no packing material: owner 2026-12-24), each Complete or Incomplete. Approved by someone other than its maker when every
 * line is Complete; then frozen. Nothing is made from it automatically
 */
@Injectable()
export class JobPlanService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly sheets: JobSheetService,
    private readonly opTypes: OperationTypesService,
    private readonly routings: RoutingsService,
    private readonly standards: OperationStandardsService,
    private readonly ink: InkCalculatorService,
    private readonly finish: FinishCalculatorService,
  ) {}

  // ------------------------------------------------------------------ made from a Job Sheet

  /** The live plan of a Job Sheet (not cancelled), if any: its button opens it instead of making a second */
  async liveOf(ctx: Ctx, jobSheetId: string): Promise<{ id: string; number: string | null } | null> {
    const [row] = await ctx.tx.select({ id: jobPlans.id, number: documents.number }).from(jobPlans).innerJoin(documents, eq(documents.id, jobPlans.id))
      .where(and(eq(jobPlans.jobSheetId, jobSheetId), isNull(jobPlans.cancelledAt))).limit(1);
    return row ?? null;
  }

  /**
   * A draft plan from a completed Job Sheet (PDF page 23 Plan source: the Job Sheet must be complete). A second press
   * for the same sheet is refused naming the live plan (open it instead)
   */
  async fromJobSheet(ctx: Ctx, jobSheetId: string) {
    const sheet = await this.sheets.get(ctx, jobSheetId);
    if (sheet.status !== 'complete') throw new DomainError(`${sheet.number} is ${sheet.status}: a Job Plan is made from a completed Job Sheet`, 409);
    // Made twice at the same moment: one after the other, so the second is told of the first
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`plan-of:${jobSheetId}`}, 0))`);
    const live = await this.liveOf(ctx, jobSheetId);
    if (live) throw new DomainError(`${sheet.number} already has its plan (${this.docs.labelOf(JOB_PLAN, live.number)}): open it`, 409);
    if (!sheet.rows.length) throw new DomainError(`${sheet.number} has no product on it`, 422);
    const target = sheet.rows.reduce((t, r) => t + r.productionQty, 0);
    // The pieces one printing sheet gives: its row's UPS (an older sheet of several products: theirs together)
    const ups = sheet.rows.reduce((t, r) => t + r.ups, 0);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: JOB_PLAN, companyId: sheet.companyId, plantId: sheet.plantId, from: { id: jobSheetId, relation: PLANNED_AS } });
    const allowance = (await this.settings.get<AllowanceMode>(ctx, JOB_PLAN_ALLOWANCE, { plantId: sheet.plantId })).value;
    await ctx.tx.insert(jobPlans).values({
      id, tenantId: ctx.tenantId, companyId: sheet.companyId, plantId: sheet.plantId, jobSheetId, sheetRevision: sheet.revision,
      targetQty: target, ups, paperCut: sheet.paperCut, grossSheets: sheet.sheetQuantity + sheet.wastage, extraSheets: sheet.wastage, allowance, createdBy: ctx.userId,
    });
    await this.saveSteps(ctx, id, await this.defaultRoute(ctx, sheet));
    await this.calculate(ctx, id);
    return this.get(ctx, id);
  }

  /**
   * The route a new plan starts with: the processes the job's SOB asks plus the routing's required ones, in the
   * routing's order (one not on it in the floor's order of stages), each after the one before; its yield and setup loss
   * from the operation standards. In house or outside, and the machine or job worker, are chosen when the step starts on
   * the floor (owner 2026-12-24)
   */
  private async defaultRoute(ctx: Ctx, sheet: Awaited<ReturnType<JobSheetService['get']>>): Promise<PlanStep[]> {
    const kinds = await this.opTypes.catalogue(ctx);
    const asked = (await this.sheets.askedOperations(ctx, sheet.id)).map((a) => a.operation);
    const [order] = await ctx.tx.select({ productId: ordersReceived.productId, categoryId: ordersReceived.categoryId }).from(ordersReceived).where(eq(ordersReceived.id, sheet.rows[0].orderId)).limit(1);
    const routing = order ? await this.routings.forJob(ctx, { plantId: sheet.plantId, categoryId: order.categoryId, productId: order.productId }) : null;
    const routed = (routing?.steps ?? []) as { seq: number; operation: string; required: boolean; workCentreId: string | null; mayRunOutside: boolean }[];
    const ops = [...new Set([...routed.filter((s) => s.required || asked.includes(s.operation)).map((s) => s.operation), ...asked])].filter((op) => kinds.has(op));
    const listIndex = (op: string) => kinds.codes().indexOf(op);
    const placeOf = (op: string) => {
      const r = routed.find((s) => s.operation === op);
      return [kinds.stageIndex(op), r ? r.seq : 1000 + listIndex(op)];
    };
    ops.sort((a, b) => { const [sa, ra] = placeOf(a); const [sb, rb] = placeOf(b); return sa - sb || ra - rb; });
    // Blanking after the die-cut, always (owner 2026-12-28)
    const route = await this.sheetFlow(ctx, sheet.plantId) ? addBlanking(ops) : ops;
    const figures = await this.standards.forPlant(ctx, sheet.plantId);
    const figureOf = (op: string) => figures.find((f) => f.operation === op && f.plantId === sheet.plantId) ?? figures.find((f) => f.operation === op && f.plantId === null);
    return withBlanking(route.map((op, i) => {
      const d = kinds.def(op);
      const f = figureOf(op) as { runningWastePct?: number | null; makeReadyWaste?: number | null } | undefined;
      const yieldPct = f?.runningWastePct != null && f.runningWastePct < 100 ? Math.round((100 - f.runningWastePct) * 100) / 100 : 100;
      return {
        seq: i + 1, operation: op, label: d.label, stage: d.stage as Stage, after: i ? [i] : [], yieldPct, setupLoss: f?.makeReadyWaste ?? 0,
      };
    }));
  }

  /** Whether the floor runs Make Ready, Production and Blanking (owner 2026-12-28; a setting) */
  async sheetFlow(ctx: Ctx, plantId: string) {
    return (await this.settings.get<boolean>(ctx, SHEET_FLOW, { plantId })).value !== false;
  }

  /**
   * The Job Sheet's rows as the plan counts them: each sales order's UPS and quantity, and the sheets that give every one
   * of them its whole quantity (owner 2026-12-28: no order may come out short)
   */
  private async ordersOn(ctx: Ctx, plan: { jobSheetId: string }) {
    const rows = await ctx.tx.select({
      orderId: jobSheetRows.orderId, sobId: jobSheetRows.sobId, ups: jobSheetRows.ups, productionQty: jobSheetRows.productionQty, productName: products.name, clientName: clients.name,
      orderNumber: sql<string | null>`(select d.number from documents d where d.id = ${qualified(jobSheetRows.orderId)})`, sobNumber: sql<string | null>`(select d.number from documents d where d.id = ${qualified(jobSheetRows.sobId)})`,
    }).from(jobSheetRows).innerJoin(ordersReceived, eq(ordersReceived.id, jobSheetRows.orderId)).leftJoin(products, eq(products.id, ordersReceived.productId)).leftJoin(clients, eq(clients.id, ordersReceived.clientId))
      .where(eq(jobSheetRows.sheetId, plan.jobSheetId)).orderBy(asc(jobSheetRows.lineNo));
    return { rows, needSheets: rows.length > 1 ? sheetQuantityOf(rows) : 0 };
  }

  /** Whether a sales order asks a process of the route, by what its SOB ticks (after Blanking only those that ask one do it) */
  async asksOf(ctx: Ctx, plan: { jobSheetId: string; orders: { orderId: string; sobId: string }[] }): Promise<(orderId: string, operation: string) => boolean> {
    const asked = new Map((await this.sheets.askedOperations(ctx, plan.jobSheetId)).map((a) => [a.operation as string, new Set(a.sobIds)]));
    return (orderId, operation) => plan.orders.some((o) => o.orderId === orderId && asked.get(operation)?.has(o.sobId));
  }

  private async saveSteps(ctx: Ctx, planId: string, steps: PlanStep[]) {
    await ctx.tx.delete(jobPlanSteps).where(eq(jobPlanSteps.planId, planId));
    if (!steps.length) return;
    await ctx.tx.insert(jobPlanSteps).values(steps.map((s) => ({
      tenantId: ctx.tenantId, planId, seq: s.seq, operation: s.operation, after: s.after, yieldPct: String(s.yieldPct), setupLoss: s.setupLoss,
    })));
  }

  // ------------------------------------------------------------------ the draft changed

  /**
   * A draft's extra sheets, paper cut and trim waste (owner 2026-12-26, as the old Job Card had them), route and notes (PDF page 18 Route editor; how losses are counted is the plant's setting, taken when the
   * plan is made). The route is checked before anything is saved: a circle, a step after one not on it, a step leading
   * nowhere, a yield
   * outside 0–100 % or a part setup loss is refused in words (test 04). Then everything is worked out again
   */
  async update(ctx: Ctx, id: string, input: JobPlanInput) {
    const plan = await this.header(ctx, id);
    await this.assertDraft(ctx, plan.id, 'changed');
    const kinds = await this.opTypes.catalogue(ctx);
    const changes: { field: string; from: unknown; to: unknown }[] = [];
    if (input.steps !== undefined) {
      if (!Array.isArray(input.steps)) throw new DomainError('The route is a list of steps', 422);
      const steps = this.stepsFrom(input.steps, kinds);
      const problems = routeProblems(steps);
      if (problems.length) throw new DomainError(problems.join('; '), 422);
      const before = await this.stepsOf(ctx, id, kinds);
      await this.saveSteps(ctx, id, steps);
      changes.push({ field: 'route', from: before.map((s) => s.label).join(' → '), to: steps.map((s) => s.label).join(' → ') });
    }
    const patch: Partial<typeof jobPlans.$inferInsert> = {};
    if (input.notes !== undefined) {
      const notes = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim() : null;
      if (notes && notes.length > 2000) throw new DomainError('Notes are at most 2,000 characters', 422);
      if (notes !== plan.notes) { patch.notes = notes; changes.push({ field: 'notes', from: plan.notes, to: notes }); }
    }
    if (input.trimWaste !== undefined) {
      const trimWaste = typeof input.trimWaste === 'string' && input.trimWaste.trim() ? input.trimWaste.trim() : null;
      if (trimWaste && trimWaste.length > TRIM_WASTE_MAX) throw new DomainError(`Trim waste is at most ${TRIM_WASTE_MAX} characters`, 422);
      if (trimWaste !== plan.trimWaste) { patch.trimWaste = trimWaste; changes.push({ field: 'trimWaste', from: plan.trimWaste, to: trimWaste }); }
    }
    if (input.extraSheets !== undefined) {
      const extraSheets = intOf(input.extraSheets, 'The extra sheets');
      if (extraSheets !== plan.extraSheets) {
        if (plan.allowance === 'steps') throw new DomainError('This plan counts losses by each step\'s yield and setup loss: change those, not the extra sheets', 422);
        patch.extraSheets = extraSheets;
        patch.grossSheets = plan.grossSheets - plan.extraSheets + extraSheets;
        changes.push({ field: 'extraSheets', from: plan.extraSheets, to: extraSheets });
      }
    }
    if (input.paperCut !== undefined) {
      const paperCut = intOf(input.paperCut, 'The paper cut', 1);
      if (paperCut !== plan.paperCut) { patch.paperCut = paperCut; changes.push({ field: 'paperCut', from: plan.paperCut, to: paperCut }); }
    }
    // The cut's picture goes with its number: another number with no picture chosen clears it
    if (input.paperCutPattern !== undefined || patch.paperCut !== undefined) {
      const cut = patch.paperCut ?? plan.paperCut;
      const given = input.paperCutPattern === undefined || input.paperCutPattern === null || input.paperCutPattern === '' ? null : String(input.paperCutPattern);
      if (given && !Object.hasOwn(PAPER_CUTS, given)) throw new DomainError('Choose one of the paper cut pictures', 422);
      if (given && PAPER_CUTS[given].pieces !== cut) throw new DomainError(`That cut gives ${PAPER_CUTS[given].pieces} pieces, not ${cut}`, 422);
      if (given !== plan.paperCutPattern) { patch.paperCutPattern = given; changes.push({ field: 'paperCutPattern', from: plan.paperCutPattern, to: given }); }
    }
    if (Object.keys(patch).length) await ctx.tx.update(jobPlans).set(patch).where(eq(jobPlans.id, id));
    await this.calculate(ctx, id);
    if (changes.length) await this.audit.record(ctx, { docType: JOB_PLAN, docId: id, action: 'update', changes });
    await this.docs.touch(ctx, id);
    return this.get(ctx, id);
  }

  private stepsFrom(given: StepInput[], kinds: OperationCatalogue): PlanStep[] {
    const out: PlanStep[] = [];
    for (const [i, g] of given.entries()) {
      const where = `Step ${i + 1}`;
      const operation = typeof g.operation === 'string' ? g.operation.trim() : '';
      if (!kinds.has(operation)) throw new DomainError(`${where}: choose a process of the Process Master`, 422);
      const d = kinds.def(operation);
      if (d.builtIn && !d.active) throw new DomainError(`${where}: ${d.label} is off the Process Master's list`, 422);
      const seq = g.seq === undefined ? i + 1 : intOf(g.seq, `${where}'s number`, 1);
      const after = g.after === undefined ? (i ? [out[i - 1].seq] : []) : Array.isArray(g.after) ? g.after.map((a) => intOf(a, `${where}: a step it comes after`, 1)) : (() => { throw new DomainError(`${where}: the steps it comes after are a list`, 422); })();
      const yieldPct = g.yieldPct === undefined ? 100 : numOf(g.yieldPct, `${where}'s yield`);
      const setupLoss = g.setupLoss === undefined ? 0 : intOf(g.setupLoss, `${where}'s setup loss`);
      out.push({ seq, operation, label: d.label, stage: d.stage as Stage, after, yieldPct, setupLoss });
    }
    return withBlanking(out);
  }

  /** Worked out again from the masters as they are now (exception 12: a rate entered, the line becomes Complete) */
  async recalculate(ctx: Ctx, id: string) {
    const plan = await this.header(ctx, id);
    await this.assertDraft(ctx, plan.id, 'worked out again');
    await this.calculate(ctx, id);
    await this.docs.touch(ctx, id);
    return this.get(ctx, id);
  }

  /** Each step's quantity and the material lines, saved on the draft; the plan's calculation status follows its lines */
  private async calculate(ctx: Ctx, id: string) {
    const plan = await this.header(ctx, id);
    const kinds = await this.opTypes.catalogue(ctx);
    const steps = await this.stepsOf(ctx, id, kinds);
    const { needSheets } = await this.ordersOn(ctx, plan);
    const q = planQuantities(steps, { target: plan.targetQty, ups: plan.ups, paperCut: plan.paperCut, allowance: plan.allowance, grossSheets: plan.grossSheets, needSheets });
    for (const s of q.steps) {
      await ctx.tx.update(jobPlanSteps).set({ inQty: s.inQty, inUnit: s.inUnit, outQty: s.outQty, outUnit: s.outUnit, how: s.how.slice(0, 500) })
        .where(and(eq(jobPlanSteps.planId, id), eq(jobPlanSteps.seq, s.seq)));
    }
    const lines = await this.linesFor(ctx, plan, steps, q);
    await ctx.tx.delete(jobPlanLines).where(eq(jobPlanLines.planId, id));
    if (lines.length) {
      await ctx.tx.insert(jobPlanLines).values(lines.map((l, i) => ({
        tenantId: ctx.tenantId, planId: id, lineNo: i + 1, kind: l.kind, stepSeq: l.stepSeq, itemId: l.itemId, itemName: l.itemName?.slice(0, 300) ?? null,
        quantity: l.quantity === null ? null : String(l.quantity), unit: l.unit.slice(0, 30), how: l.how.slice(0, 1000), status: l.status, missing: l.missing, orderId: l.orderId ?? null,
      })));
    }
    await ctx.tx.update(jobPlans).set({ calcStatus: calcStatusOf(lines) }).where(eq(jobPlans.id, id));
  }

  /** The material lines (PDF page 2 BOM), each for the step that takes it and from that step's input */
  private async linesFor(ctx: Ctx, plan: typeof jobPlans.$inferSelect, steps: PlanStep[], q: PlannedQuantities): Promise<MaterialLine[]> {
    const sheet = await this.sheets.get(ctx, plan.jobSheetId);
    const stepOf = (op: string) => steps.find((s) => s.operation === op) ?? null;
    const inOf = (s: PlanStep | null) => (s ? q.steps.find((x) => x.seq === s.seq)?.inQty ?? null : null);
    const lines: MaterialLine[] = [];
    const words = (x: number) => x.toLocaleString('en-IN');

    // Board: the Job Sheet's paper, the paper sheets the plan takes
    const firstSheetStep = steps.find((s) => s.stage === 'cut' || s.stage === 'sheet' || s.stage === 'convert') ?? null;
    lines.push(lineOf({
      kind: 'board', stepSeq: firstSheetStep?.seq ?? null, itemId: sheet.paperItemId, itemName: sheet.paperName, quantity: q.problems.length ? null : q.paperSheets, unit: 'sheets',
      how: `${words(q.printingSheets)} printing sheets${plan.paperCut > 1 ? ` ÷ ${plan.paperCut} a paper sheet, up` : ''} (net ${words(q.netSheets)} = ${words(plan.targetQty)} ÷ ${plan.ups} UPS)`,
      missing: q.problems,
    }));

    // Ink: only from the read PDFs (owner 2026-12-24), for the printing step's sheets; a printed side with no PDF is Incomplete
    const printing = stepOf('printing');
    if (printing) {
      const asked = (await this.sheets.askedOperations(ctx, sheet.id)).find((a) => a.operation === 'printing');
      const sheets = inOf(printing) ?? 0;
      const readings = { front: sheet.frontInkReadingId, back: sheet.backInkReadingId };
      const unread = (asked?.sides ?? []).filter((side) => !readings[side]);
      for (const side of unread) {
        lines.push(lineOf({ kind: 'ink', stepSeq: printing.seq, itemId: null, itemName: null, quantity: null, unit: 'Kg', how: '', missing: [`the ${side} is printed but its PDF is not read on the Job Sheet`] }));
      }
      if (readings.front || readings.back) {
        const namedPantones = await this.namedPantones(ctx, sheet.rows.map((r) => r.sobId));
        const plan2 = await this.ink.plan(ctx, { plantId: plan.plantId, sheets, paperItemId: sheet.paperItemId, readings, namedPantones });
        const names = await this.itemNames(ctx, plan2.lines.map((l) => l.itemId));
        for (const l of plan2.lines) {
          lines.push(lineOf({ kind: 'ink', stepSeq: printing.seq, itemId: l.itemId, itemName: names.get(l.itemId) ?? null, quantity: l.quantity, unit: 'Kg', how: l.specification }));
        }
        for (const row of plan2.rows.filter((r) => r.missing)) {
          lines.push(lineOf({ kind: 'ink', stepSeq: printing.seq, itemId: null, itemName: `${row.plate} (${row.side})`, quantity: null, unit: 'Kg', how: '', missing: [row.missing as string] }));
        }
      }
    }

    // Coating and film: Master › Coating & Lamination, for the sheets of the step that takes it
    const coating = stepOf('coating');
    const lamination = stepOf('lamination');
    if (coating || lamination) {
      const sobs = await ctx.tx.select({ sobId: salesOrderBookings.id, processSide: salesOrderBookings.processSide, front: salesOrderBookings.front, back: salesOrderBookings.back })
        .from(salesOrderBookings).where(inArray(salesOrderBookings.id, [...new Set(sheet.rows.map((r) => r.sobId))]));
      const sheets = inOf(lamination ?? coating) ?? inOf(coating) ?? 0;
      const done = await this.finish.plan(ctx, {
        plantId: plan.plantId, sheets, paperItemId: sheet.paperItemId, cut: plan.paperCut, withFixed: true,
        sobs: sobs.map((x) => ({ sobId: x.sobId, processSide: x.processSide, front: (x.front ?? {}) as never, back: (x.back ?? {}) as never })),
        rows: sheet.rows.map((r) => ({ sobId: r.sobId, orderNumber: r.orderNumber, productName: r.productName, separatedWidthIn: r.separatedWidthIn, separatedLengthIn: r.separatedLengthIn, separatedSheetsPerParent: r.separatedSheetsPerParent })),
        readings: { front: sheet.frontInkReadingId, back: sheet.backInkReadingId },
      });
      const names = await this.itemNames(ctx, done.lines.map((l) => l.itemId));
      const stepFor = (kind: 'coating' | 'film') => (kind === 'coating' ? coating : lamination)?.seq ?? null;
      for (const l of done.lines) {
        const kind = l.kind === 'coating' ? 'coating' : 'film';
        lines.push(lineOf({ kind, stepSeq: stepFor(kind), itemId: l.itemId, itemName: names.get(l.itemId) ?? null, quantity: l.quantity, unit: 'Kg', how: l.specification }));
      }
      // A row worked out but with no usable stock item: Incomplete, its reason named (the Kg is known, the item is not)
      for (const r of done.rows.filter((x) => !x.itemId)) {
        const kind = r.kind === 'coating' ? 'coating' : 'film';
        lines.push(lineOf({ kind, stepSeq: stepFor(kind), itemId: null, itemName: `${r.standard}${r.what === 'glue' ? ' glue' : ''} (${r.option}, ${r.side})`, quantity: null, unit: 'Kg', how: r.how, missing: [r.why ?? 'no stock item is set for it'] }));
      }
      // What could not be worked out at all (no master row for an option, no paper size …); a figure assumed is not missing
      const said = new Set(done.rows.map((r) => r.why).filter(Boolean));
      for (const note of done.notes.filter((x) => !said.has(x) && /nothing is worked out|can't be worked out|give its separated sheet size/.test(x))) {
        const kind = /laminat|film/i.test(note.replace(/Master › Coating & Lamination/g, '')) ? 'film' : 'coating';
        lines.push(lineOf({ kind, stepSeq: stepFor(kind), itemId: null, itemName: null, quantity: null, unit: 'Kg', how: '', missing: [note] }));
      }
      if (!done.lines.length && !done.rows.length && !done.notes.length) {
        for (const s of [coating, lamination].filter((x): x is PlanStep => !!x)) {
          lines.push(lineOf({ kind: s.operation === 'coating' ? 'coating' : 'film', stepSeq: s.seq, itemId: null, itemName: null, quantity: null, unit: 'Kg', how: '', missing: [`${s.label} is on the route but the SOB names none`] }));
        }
      }
    }

    // Glue: the pasting step's input pieces, by the glue seam of the SOB's pasting option (glue-rules)
    const allUps = sheet.rows.reduce((t, r) => t + r.ups, 0);
    const pasting = stepOf('pasting');
    if (pasting) {
      const rates = (await this.settings.get<GlueRates>(ctx, GLUE_RATES, { plantId: plan.plantId })).value ?? DEFAULT_GLUE_RATES;
      const pieces = inOf(pasting) ?? 0;
      const sobIds = [...new Set(sheet.rows.map((r) => r.sobId))];
      // Several sales orders: only those whose SOB asks pasting are pasted (none asks it: each is said to miss its option)
      const pasted = new Set((await this.sheets.askedOperations(ctx, plan.jobSheetId)).find((a) => a.operation === 'pasting')?.sobIds ?? []);
      // Each SOB's share of the pieces, by its rows' UPS
      for (const sobId of sobIds.some((id) => pasted.has(id)) ? sobIds.filter((id) => pasted.has(id)) : sobIds) {
        const mine = sheet.rows.filter((r) => r.sobId === sobId);
        const share = shareOf(pieces, mine.reduce((t, r) => t + r.ups, 0), allUps);
        const forWhat = sheet.rows.length > 1 ? `${mine.map((r) => r.productName).join(', ')}: ` : '';
        const [sob] = await ctx.tx.select({ size: salesOrderBookings.sizeInMm, optionId: salesOrderBookings.pestingId, factor: processOptions.glueFactor, glueItemId: processOptions.glueItemId, optionName: processOptions.name })
          .from(salesOrderBookings).leftJoin(processOptions, eq(processOptions.id, salesOrderBookings.pestingId)).where(eq(salesOrderBookings.id, sobId)).limit(1);
        const missing: string[] = [];
        const height = heightMmOf(sob?.size);
        if (!sob?.optionId) missing.push(`${forWhat}the SOB names no pasting option`);
        else {
          if (sob.factor === null) missing.push(`${forWhat}no glue factor on the pasting option ${sob.optionName}`);
          if (!sob.glueItemId) missing.push(`${forWhat}no glue item on the pasting option ${sob.optionName}`);
        }
        if (height === null) missing.push(`${forWhat}the SOB's size has no height (L x W x H in mm)`);
        const glue = !missing.length ? glueOf({ heightMm: height as number, factor: Number(sob?.factor), cartons: share }, rates) : null;
        const names = await this.itemNames(ctx, sob?.glueItemId ? [sob.glueItemId] : []);
        lines.push(lineOf({ kind: 'glue', stepSeq: pasting.seq, itemId: sob?.glueItemId ?? null, itemName: sob?.glueItemId ? names.get(sob.glueItemId) ?? null : null, quantity: glue?.kg ?? null, unit: 'Kg', how: glue ? forWhat + glue.how : '', missing, orderId: sheet.rows.length > 1 ? mine[0].orderId : null }));
      }
    }

    // No packing line: packing material is not managed in the platform (owner 2026-12-24); the Packing step stays
    return lines;
  }

  private async namedPantones(ctx: Ctx, sobIds: string[]): Promise<string[]> {
    if (!sobIds.length) return [];
    const rows = await ctx.tx.select({ front: salesOrderBookings.front, back: salesOrderBookings.back }).from(salesOrderBookings).where(inArray(salesOrderBookings.id, sobIds));
    return [...new Set(rows.flatMap((r) => [...((r.front as { pantoneInkIds?: string[] })?.pantoneInkIds ?? []), ...((r.back as { pantoneInkIds?: string[] })?.pantoneInkIds ?? [])]))];
  }

  private async itemNames(ctx: Ctx, ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return new Map();
    return new Map((await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, unique))).map((r) => [r.id, r.name]));
  }

  // ------------------------------------------------------------------ approve, cancel

  /** Approved when nothing blocks it (approvalBlockers); then frozen. The blockers are said, every one */
  async approve(ctx: Ctx, id: string) {
    const view = await this.get(ctx, id);
    if (view.blockers.length) throw new DomainError(`${view.number} cannot be approved: ${view.blockers.join('; ')}`, 409);
    await ctx.tx.update(jobPlans).set({ approvedBy: ctx.userId, approvedAt: new Date() }).where(eq(jobPlans.id, id));
    await this.docs.transition(ctx, { id, action: 'approve' });
    return this.get(ctx, id);
  }

  async cancel(ctx: Ctx, id: string, reason: unknown) {
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    await this.header(ctx, id);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(jobPlans).set({ cancelledAt: new Date() }).where(eq(jobPlans.id, id));
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ read

  private async header(ctx: Ctx, id: string) {
    const [plan] = await ctx.tx.select().from(jobPlans).where(eq(jobPlans.id, id)).limit(1);
    if (!plan) throw new DomainError('Job Plan not found', 404);
    return plan;
  }

  private async assertDraft(ctx: Ctx, id: string, what: string) {
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'draft') throw new DomainError(`${doc.label} is ${doc.status}: only a draft plan is ${what}`, 409);
  }

  private async stepsOf(ctx: Ctx, id: string, kinds: OperationCatalogue) {
    const rows = await ctx.tx.select().from(jobPlanSteps).where(eq(jobPlanSteps.planId, id)).orderBy(asc(jobPlanSteps.seq));
    return withBlanking(rows.map((r) => ({
      seq: r.seq, operation: r.operation, label: kinds.has(r.operation) ? kinds.label(r.operation) : r.operation, stage: (kinds.has(r.operation) ? kinds.def(r.operation).stage : 'sheet') as Stage,
      after: r.after, yieldPct: Number(r.yieldPct), setupLoss: r.setupLoss, inQty: r.inQty, inUnit: r.inUnit, outQty: r.outQty, outUnit: r.outUnit, how: r.how,
    })));
  }

  /** One plan with its route, quantities, lines, why it may not be approved now and the next button */
  async get(ctx: Ctx, id: string) {
    const plan = await this.header(ctx, id);
    const doc = await this.docs.get(ctx, id);
    const kinds = await this.opTypes.catalogue(ctx);
    const steps = await this.stepsOf(ctx, id, kinds);
    const lines = (await ctx.tx.select().from(jobPlanLines).where(eq(jobPlanLines.planId, id)).orderBy(asc(jobPlanLines.lineNo))).map((l) => ({
      kind: l.kind, stepSeq: l.stepSeq, itemId: l.itemId, itemName: l.itemName, quantity: l.quantity === null ? null : Number(l.quantity), unit: l.unit, how: l.how, status: l.status, missing: l.missing, orderId: l.orderId,
    })) as MaterialLine[];
    const sheetDoc = await this.docs.get(ctx, plan.jobSheetId);
    const [sheet] = await ctx.tx.select({ revision: jobSheets.revision }).from(jobSheets).where(eq(jobSheets.id, plan.jobSheetId)).limit(1);
    const { rows, needSheets } = await this.ordersOn(ctx, plan);
    const row = rows[0];
    const [order] = row ? await ctx.tx.select({ productName: products.name, clientId: ordersReceived.clientId, orderNumber: documents.number }).from(ordersReceived)
      .leftJoin(products, eq(products.id, ordersReceived.productId)).innerJoin(documents, eq(documents.id, ordersReceived.id)).where(eq(ordersReceived.id, row.orderId)).limit(1) : [];
    const quantities = planQuantities(steps, { target: plan.targetQty, ups: plan.ups, paperCut: plan.paperCut, allowance: plan.allowance, grossSheets: plan.grossSheets, needSheets });
    const makerMayApprove = (await this.settings.get<boolean>(ctx, MAKER_MAY_APPROVE, { plantId: plan.plantId })).value;
    const blockers = approvalBlockers({
      status: doc.status, revision: plan.sheetRevision, sheetRevision: sheet?.revision ?? plan.sheetRevision, steps, quantities, lines,
      madeBy: plan.createdBy, userId: ctx.userId as string, makerMayApprove,
    });
    const noBlanking = doc.status === 'draft' && await this.sheetFlow(ctx, plan.plantId) ? blankingWhy(steps) : null;
    if (noBlanking) blockers.push(noBlanking);
    // The paper cut changed on the plan (owner 2026-12-26) needs its step: without it the floor gets paper sheets uncut
    if (doc.status === 'draft' && plan.paperCut > 1 && !steps.some((x) => x.stage === 'cut')) {
      const kinds = await this.opTypes.catalogue(ctx);
      const cutter = kinds.codes().find((op) => kinds.def(op).stage === 'cut');
      if (cutter) blockers.push(`The paper is cut in ${plan.paperCut}: add ${kinds.label(cutter)} to the route`);
    }
    return {
      ...plan, number: doc.label, status: doc.status, jobSheetNumber: sheetDoc.label, jobSheetStatus: sheetDoc.status,
      productName: rows.length > 1 ? `${rows.length} products` : order?.productName ?? null, orderNumber: order?.orderNumber ?? null,
      // Every sales order on the sheet, what it asks and what the sheets give it (the extra shown)
      orders: rows.map((r) => {
        const gives = quantities.netSheets * r.ups;
        return { ...r, orderNumber: this.docs.labelOf('OR', r.orderNumber), sobNumber: this.docs.labelOf('SOB', r.sobNumber), gives, extra: Math.max(0, gives - r.productionQty) };
      }),
      netSheets: quantities.netSheets, printingSheets: quantities.printingSheets, paperSheets: quantities.paperSheets,
      steps, lines, blockers, routeProblems: routeProblems(steps),
    };
  }

  /**
   * The plans: ?q= a word of its number, its Job Sheet's, SOB's, product's or client's; ?status=; ?from= / ?to= the day it
   * was made; newest first. Each with what the old Job Card's list showed (owner 2026-12-26): new or repeat, client, SOB,
   * category, paper type and GSM
   */
  async list(ctx: Ctx, query: { q?: string | null; statuses?: string[]; jobSheetId?: string | null; from?: string | null; to?: string | null; page?: number; limit?: number; maxLimit?: number }) {
    const where: SQL[] = [inPlants(ctx, jobPlans.plantId)];
    if (query.statuses?.length) where.push(inArray(documents.status, query.statuses));
    if (query.jobSheetId) where.push(eq(jobPlans.jobSheetId, query.jobSheetId));
    const madeOn = sql`(${jobPlans.createdAt} at time zone (select co.time_zone from companies co where co.id = ${qualified(jobPlans.companyId)}))::date`;
    if (query.from) where.push(sql`${madeOn} >= ${query.from}::date`);
    if (query.to) where.push(sql`${madeOn} <= ${query.to}::date`);
    const sheetDocs = sql`(select d2.number from documents d2 where d2.id = ${qualified(jobPlans.jobSheetId)})`;
    // A field of the first product's order
    const ofOrder = (field: SQL) => sql<string | null>`(select ${field} from ${jobSheetRows} r join ${ordersReceived} o on o.id = r.order_id
      left join ${products} p on p.id = o.product_id left join clients c on c.id = o.client_id left join categories cat on cat.id = o.category_id
      left join paper_types pt on pt.id = o.paper_type_id left join documents sd on sd.id = r.sob_id left join ${salesOrderBookings} sob on sob.id = r.sob_id
      where r.sheet_id = ${qualified(jobPlans.jobSheetId)} order by r.line_no limit 1)`;
    // Several sales orders on its sheet: "13 products", every customer, every SOB
    const rowsOf = sql`${jobSheetRows} r join ${ordersReceived} o on o.id = r.order_id left join ${products} p on p.id = o.product_id left join ${clients} c on c.id = o.client_id
      left join documents sd on sd.id = r.sob_id where r.sheet_id = ${qualified(jobPlans.jobSheetId)}`;
    const productName = sql<string | null>`(select case when count(distinct r.order_id) > 1 then count(distinct r.order_id) || ' products' else max(p.name) end from ${rowsOf})`;
    const clientName = sql<string | null>`(select string_agg(distinct c.name, ', ') from ${rowsOf})`;
    const sobNumber = sql<string | null>`(select string_agg(distinct sd.number, ', ') from ${rowsOf})`;
    if (query.q) {
      const like = likeText(query.q);
      where.push(or(ilike(documents.number, like), sql`${sheetDocs} ilike ${like}`,
        sql`exists (select 1 from ${jobSheetRows} r join ${ordersReceived} o on o.id = r.order_id join ${products} p on p.id = o.product_id left join clients c on c.id = o.client_id
          left join documents sd on sd.id = r.sob_id where r.sheet_id = ${qualified(jobPlans.jobSheetId)} and (p.name ilike ${like} or c.name ilike ${like} or sd.number ilike ${like}))`) as SQL);
    }
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(query.maxLimit ?? 100, Math.max(1, query.limit ?? 25));
    const filter = where.length ? and(...where) : undefined;
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(jobPlans).innerJoin(documents, eq(documents.id, jobPlans.id)).where(filter);
    const rows = await ctx.tx.select({
      id: jobPlans.id, number: documents.number, status: documents.status, jobSheetId: jobPlans.jobSheetId, jobSheetNumber: sheetDocs, targetQty: jobPlans.targetQty,
      calcStatus: jobPlans.calcStatus, createdAt: jobPlans.createdAt, approvedAt: jobPlans.approvedAt,
      productName, clientName, jobType: ofOrder(sql`o.artwork_kind`), categoryName: ofOrder(sql`cat.name`),
      paperTypeName: ofOrder(sql`pt.name`), gsm: ofOrder(sql`o.gsm::text`), sobNumber, referenceId: ofOrder(sql`sob.reference_id`),
    }).from(jobPlans).innerJoin(documents, eq(documents.id, jobPlans.id)).where(filter).orderBy(desc(jobPlans.createdAt)).limit(limit).offset((page - 1) * limit);
    return paged(rows.map((r) => ({ ...r, number: this.docs.labelOf(JOB_PLAN, r.number), jobSheetNumber: this.docs.labelOf(JS, r.jobSheetNumber as string | null) })), total, { page, limit });
  }

  /** How many plans stand at each status, for the list's tabs */
  async counts(ctx: Ctx) {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(jobPlans).innerJoin(documents, eq(documents.id, jobPlans.id)).where(inPlants(ctx, jobPlans.plantId)).groupBy(documents.status);
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }
}
