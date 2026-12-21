import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { companies, floorPeople, floorPersonWorkCentres, items, jobCards, machines, ordersReceived } from '../../db/schema';
import { toLocalDateTime } from '../../common/local-dates';
import { MachinePlanningService } from './machine-planning.service';
import { isKeptTool, neededMaterialLabel, neededToolLabel, NeededTool, OperationCatalogue, OperationKind, operationKindOf } from '../masters/domain/operations';
import { TOOL_KINDS, ToolKind } from '../masters/domain/production-masters';
import { floorRoleCodeSql, floorRoleLabelSql } from '../masters/floor-people.service';
import { typeNameSql } from '../masters/machines.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { ToolsService } from '../masters/tools.service';
import { STEP_KINDS } from '../process-steps/domain/process-step-rules';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { PlannedOperation } from '../production/domain/operations-plan';
import { backwardPlan, extraSheetsFor } from '../production/domain/backward-plan';
import { CardStep, checkOrder, materialStepOf, reordered } from '../production/domain/plan-steps';
import { JobCardService } from '../production/job-card.service';
import { JobPlanService } from '../production/job-plan.service';
import { paperSheetsOf } from '../production/domain/production-rules';
import { JC } from '../production/production-types';
import { FloorPeopleService } from '../masters/floor-people.service';

type Card = Awaited<ReturnType<JobCardService['get']>>;
/** A plate, die or block step that is finished or reused */
const CLOSED_STEP = ['done', 'approved', 'reused'];
const words = (s: string) => s.replace(/_/g, ' ');

/** The tool kind a needed tool is (the plates are their own; a die is the die drawing's offset die) */
export const toolKindOfNeed = (need: NeededTool): ToolKind => (need in STEP_KINDS ? STEP_KINDS[need as keyof typeof STEP_KINDS].tool : null) ?? (need as ToolKind);

/** One step the planner sends: an existing one by its id (the view's), or a new process (operation, and its product) */
/** The Job Card's own figures saved with its plan (Production Planning, owner 2026-11-23) */
export interface PlanJobInput { paperItemId?: string; paperCut?: number; wastage?: number; jobSize?: string | null; notes?: string | null; pressId?: string | null; plannedStartDate?: string | null }
export interface PlanStepInput { id?: string | null; operation?: unknown; sobId?: string | null; machineId?: string | null; machineTypeId?: string | null; operatorId?: string | null; toolIds?: string[] }

/**
 * Production Planning (owner 2026-11-19: Job Card Scheduling becomes Production Planning, a stage of Manufacturing):
 * the job's operations as the planner arranges them before it goes to production. Each operation shows what it needs
 * before it can start (the Process Master: material types and tools) against what the job has, the machines that do
 * it and the operators who run the chosen one. The planner orders the steps (within the floor's order), adds a
 * process, chooses machine, operator and tools; the Operation Cards keep it when the job is submitted (then locked).
 */
@Injectable()
export class ProductionPlanService {
  constructor(
    private readonly audit: AuditService,
    private readonly cards: JobCardService,
    private readonly plans: JobPlanService,
    private readonly opTypes: OperationTypesService,
    private readonly steps: ProcessStepsService,
    private readonly toolsSvc: ToolsService,
    private readonly planning: MachinePlanningService,
    private readonly floor: FloorPeopleService,
  ) {}

  /**
   * The job's own figures and process as the Job Card page showed them (owner 2026-11-23: that page merged into
   * Production Planning): what may change (paper, cut, extra sheets, job size, notes; the press) and why not while its MR
   * is open; its products and artworks
   */
  private async jobOf(ctx: Ctx, card: Card) {
    const open = card.status === 'open' ? await this.cards.openMrsOf(ctx, card.id as string) : [];
    // Its paper's size: the cut's picture divides it into the printing sheet (the job size)
    const [paper] = await ctx.tx.select({ attributes: items.attributes }).from(items).where(eq(items.id, card.paperItemId)).limit(1);
    const size = (paper?.attributes ?? {}) as { widthIn?: number | string; lengthIn?: number | string };
    return {
      paperItemId: card.paperItemId, paperName: card.paperName, paperWidthIn: Number(size.widthIn) || null, paperLengthIn: Number(size.lengthIn) || null, paperSheets: card.paperSheets, paperCut: card.paperCut, sheets: card.sheetQuantity, wastage: card.wastage,
      jobSize: card.jobSize, notes: card.notes ?? null, sheetNumber: card.sheetNumber, sheetId: card.sheetId,
      // Its paper, cut, extra sheets and job size give its MR's paper: they change only while no MR of it is open
      fixedBy: open.length ? `${open.map((o) => `${o.label} (${o.status.replace(/_/g, ' ')})`).join(', ')} ${open.length > 1 ? 'are' : 'is'} open: only the notes change` : null,
      products: card.rows.map((r) => ({ sobId: r.sobId, sobNumber: r.sobNumber, orderNumber: r.orderNumber, artworkNumber: r.artworkNumber, clientName: r.clientName, productName: r.productName, ups: r.ups, orderQuantity: r.orderQuantity, pieces: r.productionQty })),
    };
  }

  /** The steps the planner starts from, a copied one with an id the view and the save share (new:1 …) */
  private async starting(ctx: Ctx, card: Card) {
    const { steps, own } = await this.plans.startingSteps(ctx, card);
    return { own, steps: own ? steps : steps.map((s, i) => ({ ...s, id: `new:${i + 1}` })) };
  }

  private async placesOf(ctx: Ctx, plantId: string) {
    return ctx.tx.select({ id: machines.id, name: machines.name, operationKinds: machines.operationKinds, outside: machines.outside, machineType: typeNameSql, machineTypeId: machines.machineTypeId })
      .from(machines).where(and(eq(machines.plantId, plantId), eq(machines.status, 1))).orderBy(asc(machines.name));
  }

  private async peopleOf(ctx: Ctx, plantId: string) {
    const people = await ctx.tx.select({ id: floorPeople.id, code: floorPeople.code, name: floorPeople.name, role: floorRoleCodeSql, roleLabel: floorRoleLabelSql })
      .from(floorPeople).where(and(eq(floorPeople.plantId, plantId), eq(floorPeople.status, 1))).orderBy(asc(floorPeople.name));
    const runs = people.length ? await ctx.tx.select().from(floorPersonWorkCentres).where(inArray(floorPersonWorkCentres.personId, people.map((p) => p.id))) : [];
    // Their role in the Reasons master's words (Employee role)
    return people.map((p) => ({ ...p, roleLabel: p.roleLabel ?? p.role, machineIds: runs.filter((r) => r.personId === p.id).map((r) => r.machineId) }));
  }

  /** The products and design numbers of the card's rows: what its tools in the master are for */
  private async heldTools(ctx: Ctx, card: Card) {
    const orderIds = [...new Set(card.rows.map((r) => r.orderId))];
    const orders = orderIds.length ? await ctx.tx.select({ productId: ordersReceived.productId }).from(ordersReceived).where(inArray(ordersReceived.id, orderIds)) : [];
    return this.toolsSvc.heldFor(ctx, { productIds: orders.map((o) => o.productId).filter((x): x is string => !!x), artworkNumbers: card.rows.map((r) => r.artworkNumber) });
  }

  /**
   * The products the steps give fewer pieces of than the job makes, with its extra sheets now, and about how many extra
   * sheets would give them all (up to the sheets printed again: beyond that, none said); null when none falls short
   */
  private async shortOutput(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>, steps: CardStep[], ops: PlannedOperation[]) {
    const givesOf = (operations: PlannedOperation[]) => [...new Set(card.rows.map((r) => r.sobId))].flatMap((sobId) => {
      const last = operations.filter((o) => o.sobId === sobId || o.sobId === null).at(-1);
      const rows = card.rows.filter((r) => r.sobId === sobId);
      return last ? [{ sobNumber: rows[0].sobNumber, gives: Math.floor(last.plannedOut), asks: rows.reduce((t, r) => t + r.productionQty, 0) }] : [];
    });
    const short = givesOf(ops).filter((o) => o.gives < o.asks);
    if (!short.length) return null;
    const fallsShort = async (wastage: number) => givesOf((await this.plans.of(ctx, { ...card, wastage, paperSheets: paperSheetsOf({ ...card, wastage }) }, steps)).operations as PlannedOperation[])
      .some((o) => o.gives < o.asks);
    let lo = card.wastage;
    let hi = card.wastage + Math.max(card.sheetQuantity, 1);
    let enough: number | null = null;
    if (!(await fallsShort(hi))) {
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (await fallsShort(mid)) lo = mid; else hi = mid;
      }
      enough = hi;
    }
    const n = (x: number) => x.toLocaleString('en-IN');
    return `${short.map((o) => `${o.sobNumber}: the steps give ${n(o.gives)} of ${n(o.asks)} pieces`).join(', ')} with ${n(card.wastage)} extra sheets${enough !== null ? `. About ${n(enough)} extra sheets would give them all` : ''}`;
  }

  /** Its planned dates in the plant's time (local 'YYYY-MM-DDTHH:mm'): Planned Start Date (none set: now), Planned End Date, Expected Delivery Date */
  private async datesOf(ctx: Ctx, card: Card) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone, start: jobCards.plannedStartDate, end: jobCards.plannedEndDate }).from(jobCards)
      .innerJoin(companies, eq(companies.id, jobCards.companyId)).where(eq(jobCards.id, card.id as string)).limit(1);
    const local = (d: Date | null) => (d && c ? toLocalDateTime(d, c.timeZone) : null);
    return {
      plannedStartDate: local(c?.start ?? null), plannedStartDefault: local(new Date()), plannedEndDate: local(c?.end ?? null),
      expectedDeliveryDate: (await this.cards.deliveryOf(ctx, [card.id as string])).get(card.id as string) ?? null,
    };
  }

  /** The job's plan as the Production Planning page shows it */
  async view(ctx: Ctx, cardId: string) {
    const card = await this.cards.get(ctx, cardId);
    const kinds = await this.opTypes.catalogue(ctx);
    const { steps, own } = await this.starting(ctx, card);
    const plan = await this.plans.of(ctx, card, steps);
    const places = await this.placesOf(ctx, card.plantId);
    const people = await this.peopleOf(ctx, card.plantId);
    const held = await this.heldTools(ctx, card);
    const sheet = await this.steps.ofSheet(ctx, card.sheetId);
    const materials = await this.cards.materialList(ctx, cardId);
    const ops = plan.operations as PlannedOperation[];
    const running = [...steps].sort((a, b) => a.seq - b.seq).filter((s) => ops.some((o) => o.planStepId === s.id));
    const sobLabel = (sobId: string | null) => {
      if (!sobId) return 'The sheet';
      const row = card.rows.find((r) => r.sobId === sobId);
      return row ? `${row.productName} (${row.sobNumber})` : 'A product';
    };
    // Each material line goes to its process as readiness gives it (materialStepOf): chosen, else the first step that
    // takes its type (a typed line skips printing's calculated inks: glue goes to pasting); that process's first step
    const operations = running.map((s) => s.operation as OperationKind);
    const stepOfOperation = (op: OperationKind | null) => (op ? running.find((s) => s.operation === op)?.id ?? null : null);
    const lineStep = (l: (typeof materials.lines)[number]) => stepOfOperation(materialStepOf(l, operations, kinds));
    const paperStep = stepOfOperation(materialStepOf({ itemType: 'paper', operation: null, from: 'calculated' }, operations, kinds));
    const warnings = [...plan.blocks];

    // The Workstation Types whose active machines (ours, not a job worker's) do an operation
    const typesOf = (operation: string) => [...new Map(places.filter((m) => m.machineTypeId && !m.outside && m.operationKinds.includes(operation))
      .map((m) => [m.machineTypeId as string, { id: m.machineTypeId as string, name: m.machineType as string }])).values()];
    const rows = running.map((s) => {
      const def = kinds.def(s.operation);
      const mine = ops.filter((o) => o.planStepId === s.id);
      const machineId = s.operation === 'printing' ? card.machineId : mine[0]?.workCentreId ?? s.machineId;
      const machine = places.find((m) => m.id === machineId);
      const label = kinds.label(s.operation);
      const needMaterials = def.materials.map((type) => {
        const lines = materials.lines.filter((l) => l.itemType === type && lineStep(l) === s.id);
        // Paper the step before gave: it comes from that step, not the store
        const fromBefore = !lines.length && type === 'paper' && paperStep !== s.id;
        // At a job worker (owner 2026-11-26): the job worker brings what it works with (the laminator's film): not asked
        if (!lines.length && !fromBefore && !machine?.outside) warnings.push(`${label} needs ${neededMaterialLabel(type)}: add it in Material for this job`);
        return { type, label: neededMaterialLabel(type), fromBefore, lines: lines.map((l) => ({ itemName: l.itemName, quantity: l.quantity, uom: l.uom, from: l.from })) };
      });
      // A line chosen for this step whose type it doesn't list (glue kept as Other): shown with it all the same
      const otherMaterials = materials.lines.filter((l) => !def.materials.includes(l.itemType as never) && l.operation === s.operation)
        .map((l) => ({ itemName: l.itemName, quantity: l.quantity, uom: l.uom, type: neededMaterialLabel(l.itemType) }));
      const needTools = def.tools.map((need) => {
        const kind = toolKindOfNeed(need);
        const asked = sheet.needs.find((n) => n.kind === need);
        const made = sheet.steps.filter((x) => x.kind === need && x.status !== 'cancelled');
        const closed = made.filter((x) => CLOSED_STEP.includes(x.status));
        const options = held.filter((t) => t.kind === kind).map((t) => ({ id: t.id, code: t.code, name: t.name, ups: t.ups }));
        const chosen = s.toolIds.filter((id) => held.some((t) => t.id === id && t.kind === kind));
        // A kept tool (owner 2026-11-26: Spot UV's film): no step makes it; ready once one of the Tool master is chosen here
        const kept = isKeptTool(need);
        const state = kept ? (chosen.length ? 'ready' : options.length ? 'not_chosen' : 'none_in_master')
          : !asked?.needed ? 'not_needed' : closed.length ? 'ready' : made.length ? 'being_made' : 'not_started';
        if (kept && !chosen.length) warnings.push(`${label} needs a ${neededToolLabel(need).toLowerCase()}: ${options.length ? 'choose it on this step' : `add this product's in the Tool master (${TOOL_KINDS[kind].label}), then choose it here`}`);
        return {
          need, kind, label: neededToolLabel(need), state, kept,
          steps: made.map((x) => ({ number: x.number, status: words(x.status) })),
          options, chosen,
        };
      });
      return {
        id: s.id, seq: s.seq, operation: s.operation, label, stage: def.stage, group: s.sobId ?? 'sheet', groupLabel: sobLabel(s.sobId), sobId: s.sobId,
        required: s.required, added: s.added, removable: s.added,
        runs: mine.map((o) => ({ side: o.side, pass: o.pass, colours: o.colours, plannedIn: o.plannedIn, unitIn: o.unitIn, plannedOut: o.plannedOut, unitOut: o.unitOut, minutes: (o.setupMinutes ?? 0) + (o.runMinutes ?? 0) })),
        machine: machine ? { id: machine.id, name: machine.name, outside: machine.outside } : null,
        machineChosen: s.operation === 'printing' ? !!card.machineId : !!s.machineId,
        // Our own machines only (owner 2026-12-03: In house or Outward is asked on the card when it is opened Ready); a job
        // worker's place chosen before stays shown
        machineOptions: places.filter((m) => m.operationKinds.includes(s.operation) && (!m.outside || m.id === s.machineId)).map((m) => ({ id: m.id, name: m.name, outside: m.outside, machineTypeId: m.machineTypeId })),
        // ERPNext: the operation's Workstation Type: the booking takes the free machine of the type that finishes it first
        machineType: s.machineTypeId ? typesOf(s.operation).find((t) => t.id === s.machineTypeId) ?? { id: s.machineTypeId, name: 'Inactive type' } : null,
        machineTypeOptions: s.operation === 'printing' ? [] : typesOf(s.operation),
        operator: people.find((p) => p.id === s.operatorId) ?? null,
        operatorOptions: machine ? people.filter((p) => p.machineIds.includes(machine.id)).map((p) => ({ id: p.id, code: p.code, name: p.name, role: p.roleLabel })) : [],
        needs: { materials: needMaterials, tools: needTools, otherMaterials },
      };
    });

    // Each product's pieces against its order, said here where Extra Sheet still changes (owner 2026-11-26: the Job
    // Sheet said it at its completion; the Work Order said it once the MR had fixed the paper, too late)
    const short = await this.shortOutput(ctx, card, steps, ops);
    if (short) warnings.push(short);
    const backward = this.backwardOf(card, ops, kinds);

    const groups = [{ key: 'sheet', label: 'The sheet', sobId: null }, ...[...new Map(card.rows.map((r) => [r.sobId, r])).values()].map((r) => ({ key: r.sobId, label: sobLabel(r.sobId), sobId: r.sobId }))];
    const active = kinds.list({ activeOnly: true });
    return {
      jobCardId: card.id, number: card.number, status: card.status, editable: card.status === 'open', own,
      // Its Time (ERPNext: Planned Start Date, now when none is set; the booking starts from it)
      ...await this.datesOf(ctx, card),
      press: card.machineId ? { id: card.machineId, name: card.machineName } : null,
      // The plant's printing machines: the job's Press (the Job Card page's)
      presses: places.filter((m) => m.operationKinds.includes('printing') && !m.outside).map((m) => ({ id: m.id, name: m.name })),
      job: await this.jobOf(ctx, card),
      // Who runs which machine: the page offers a machine's operators as soon as the machine is chosen
      people: people.map((p) => ({ id: p.id, code: p.code, name: p.name, role: p.roleLabel, machineIds: p.machineIds })),
      steps: rows, groups,
      // Every process on the Process Master's list may be added (owner 2026-12-02: "show all the processes"): the
      // sheet's (cutting, printing … the cut into pieces) to the sheet, the pieces' and packing to a product
      addable: {
        sheet: active.filter((d) => ['cut', 'sheet', 'convert'].includes(d.stage)).map((d) => ({ code: d.code, label: d.label, stage: d.stage })),
        pieces: active.filter((d) => ['piece', 'pack'].includes(d.stage)).map((d) => ({ code: d.code, label: d.label, stage: d.stage })),
      },
      materials, warnings: [...new Set(warnings)],
      backward,
    };
  }

  /**
   * The plan worked backwards from the packing target (owner 2026-12-13, the workflow PDF): what each step must take in
   * for the product's pieces, beside what the plan gives it, and the Extra Sheet that makes it so (the planner enters it:
   * nothing changes by itself). One product a Job Sheet: an old ganged card has none
   */
  private backwardOf(card: Awaited<ReturnType<JobCardService['get']>>, ops: PlannedOperation[], kinds: Awaited<ReturnType<OperationTypesService['catalogue']>>) {
    const sobIds = [...new Set(card.rows.map((r) => r.sobId))];
    if (sobIds.length !== 1 || !ops.length) return null;
    const target = card.rows.reduce((t, r) => t + r.productionQty, 0);
    const ups = card.rows.reduce((t, r) => t + r.ups, 0);
    const plan = backwardPlan(ops.map((o) => ({ seq: o.seq, unitIn: o.unitIn, unitOut: o.unitOut, plannedIn: o.plannedIn, plannedOut: o.plannedOut, wasteFixed: o.wasteFixed ?? 0, wastePct: o.wastePct ?? 0, perGood: o.perGood ?? 1 })), target, ups);
    if (!plan) return null;
    const cutAt = ops.findIndex((o) => kinds.def(o.operation).stage === 'cut');
    const printingNeeded = cutAt >= 0 ? plan.rows[cutAt].needOut : plan.rows[0].needIn;
    const paperNeeded = cutAt >= 0 ? plan.rows[cutAt].needIn : Math.ceil(printingNeeded / Math.max(1, card.paperCut));
    const extraSheets = extraSheetsFor({ sheetQuantity: card.sheetQuantity, paperCut: card.paperCut, printingNeeded, paperNeeded });
    return {
      target, unit: ops.at(-1)?.unitOut ?? null, printingSheets: printingNeeded, paperSheets: paperNeeded, extraSheets, wastage: card.wastage,
      enough: card.wastage >= extraSheets,
      rows: ops.map((o, i) => ({
        planStepId: o.planStepId, operation: o.operation, label: `${kinds.label(o.operation)}${o.side ? ` (${o.side})` : ''}${o.pass > 1 ? ` pass ${o.pass}` : ''}`,
        needIn: plan.rows[i].needIn, unitIn: o.unitIn, needOut: plan.rows[i].needOut, unitOut: o.unitOut, plannedIn: o.plannedIn, plannedOut: Math.floor(o.plannedOut), short: plan.rows[i].short,
      })),
    };
  }

  /**
   * The planner's plan saved: its steps in its order (each existing one by its id, a new process by its operation and
   * product), each with its machine, operator and tools. A step the routing requires or the SOB asks stays (it is
   * moved, never removed); the floor's order holds; the machine does the process; the operator runs that machine; a
   * tool is one of the job's of the kind the process needs. Only while the job is open
   */
  async save(ctx: Ctx, cardId: string, input: { steps?: PlanStepInput[]; job?: PlanJobInput; reason?: string }) {
    const locked = await this.cards.locked(ctx, cardId);
    if (locked.status !== 'open') throw new DomainError(`${locked.number} is ${words(locked.status)}: its plan is locked once it goes to production (its Operation Cards keep it)`, 409);
    // The steps the page showed (the plan before this Save's figures): only those can be left out by the planner. A
    // step the new figures bring in (Cutting once Paper Cut is 2 or more) was never on the page: it is kept, not refused
    const shown = await (async () => {
      const was = await this.cards.get(ctx, cardId);
      const { steps } = await this.starting(ctx, was);
      return new Set(((await this.plans.of(ctx, was, steps)).operations as PlannedOperation[]).map((o) => o.planStepId));
    })();
    // The Job Card's own figures with the plan, one Save (owner 2026-11-23): its paper, cut, extra sheets, job size, notes
    const jobGiven = !!input.job && Object.keys(input.job).length > 0;
    const { pressId: chosenPress, plannedStartDate, ...figures } = input.job ?? {};
    // Its Planned Start Date (ERPNext: the Work Order's): its steps are booked from it when it goes to production
    if (plannedStartDate !== undefined) await this.planning.setPlannedStart(ctx, cardId, { plannedStartDate });
    // Its press (the Job Card page's Press): chosen any time while open, an open MR doesn't stop it
    if (chosenPress && chosenPress !== locked.machineId) await this.cards.setPress(ctx, cardId, chosenPress);
    if (Object.keys(figures).length) await this.cards.update(ctx, cardId, { ...figures, ...(input.reason ? { reason: input.reason } : {}) });
    // Only the job's figures changed: its steps stay as they are (one following its routing keeps following it)
    if (jobGiven && input.steps === undefined) return this.view(ctx, cardId);
    if (!Array.isArray(input.steps) || !input.steps.length) throw new DomainError('The plan is a list of its steps, in order', 422);
    let card = await this.cards.get(ctx, cardId);
    const kinds = await this.opTypes.catalogue(ctx);
    const { steps: before, own } = await this.starting(ctx, card);
    const beforePlan = await this.plans.of(ctx, card, before);
    const runningBefore = before.filter((s) => shown.has(s.id) && (beforePlan.operations as PlannedOperation[]).some((o) => o.planStepId === s.id));
    const places = await this.placesOf(ctx, card.plantId);
    const people = await this.peopleOf(ctx, card.plantId);
    const held = await this.heldTools(ctx, card);
    const sobs = [...new Map(card.rows.map((r) => [r.sobId, r])).values()].map((r) => ({ sobId: r.sobId, label: `${r.productName} (${r.sobNumber})` }));

    const seen = new Set<string>();
    let pressId: string | null = null;
    const listed: CardStep[] = input.steps.map((given, i) => {
      const at = `Step ${i + 1}`;
      let step: CardStep;
      if (given.id) {
        const found = before.find((s) => s.id === given.id);
        if (!found) throw new DomainError(`${at}: that step is not on ${card.number} (reload the page)`, 422);
        if (seen.has(found.id as string)) throw new DomainError(`${at}: ${kinds.label(found.operation)} is listed twice`, 422);
        seen.add(found.id as string);
        step = { ...found };
      } else {
        const operation = operationKindOf(given.operation, kinds);
        const stage = kinds.def(operation).stage;
        const perProduct = stage === 'piece' || stage === 'pack';
        const sobId = perProduct ? given.sobId ?? (sobs.length === 1 ? sobs[0].sobId : null) : null;
        if (perProduct && !sobs.some((x) => x.sobId === sobId)) throw new DomainError(`${at}: ${kinds.label(operation)} runs on the pieces: say which product it is for`, 422);
        // Any process may be added (owner 2026-12-02). One the job has already: running, it is not added twice; kept
        // behind (its routing's, not asked now: Cutting at Paper Cut 1), it is switched on in the planner's place
        const same = before.filter((s) => s.operation === operation && s.sobId === sobId);
        const runs = same.some((x) => (beforePlan.operations as PlannedOperation[]).some((o) => o.planStepId === x.id));
        const there = runs ? undefined : same.find((x) => !seen.has(x.id as string));
        const whose = sobId && sobs.length > 1 ? ` for ${sobs.find((x) => x.sobId === sobId)?.label}` : '';
        if (runs) throw new DomainError(`${at}: ${kinds.label(operation)} is already in the plan${whose}: move it instead of adding it again`, 422);
        if (there) {
          seen.add(there.id as string);
          step = { ...there, added: true };
        } else {
          step = { id: `add:${i}`, seq: 0, operation, sobId, required: false, added: true, mayRunOutside: false, machineId: null, machineTypeId: null, operatorId: null, toolIds: [] };
        }
      }
      const label = kinds.label(step.operation);
      // The machine: one of the plant's that does the process; printing's is the job's press
      const machineId = given.machineId === undefined ? step.machineId : given.machineId || null;
      if (machineId) {
        const m = places.find((x) => x.id === machineId);
        if (!m) throw new DomainError(`${at}: that machine is not an active machine of this plant`, 422);
        if (!m.operationKinds.includes(step.operation)) throw new DomainError(`${at}: ${m.name} does not do ${label} (its Processes It Does, on the Machine master)`, 422);
        if (m.outside && m.id !== step.machineId) throw new DomainError(`${at}: ${m.name} is a job worker: plan our own machine; Outward is chosen on its Operation Card when it is Ready`, 422);
      }
      // Its Workstation Type (ERPNext: the operation's): a type of the plant's machines that do it; a machine chosen with
      // it is of that type. Printing runs on the job's Press
      const machineTypeId = given.machineTypeId === undefined ? step.machineTypeId ?? null : given.machineTypeId || null;
      if (machineTypeId) {
        if (step.operation === 'printing') throw new DomainError(`${at}: Printing runs on the job's Press: choose the Press, not a Workstation Type`, 422);
        const ofType = places.filter((m) => m.machineTypeId === machineTypeId && !m.outside && m.operationKinds.includes(step.operation));
        if (!ofType.length) throw new DomainError(`${at}: no active machine of that Workstation Type does ${label}`, 422);
        if (machineId && !ofType.some((m) => m.id === machineId)) throw new DomainError(`${at}: ${places.find((m) => m.id === machineId)?.name} is not of the Workstation Type ${ofType[0].machineType}`, 422);
      }
      step.machineTypeId = machineTypeId;
      if (step.operation === 'printing') {
        if (machineId) pressId = machineId;
        step.machineId = null;
      } else {
        step.machineId = machineId;
      }
      const operatorId = given.operatorId === undefined ? step.operatorId : given.operatorId || null;
      if (operatorId && !people.some((p) => p.id === operatorId)) throw new DomainError(`${at}: that operator is not an active employee of this plant`, 422);
      step.operatorId = operatorId;
      const toolIds = given.toolIds === undefined ? step.toolIds : [...new Set(given.toolIds)];
      if (!Array.isArray(toolIds)) throw new DomainError(`${at}: the tools are a list`, 422);
      const kindsNeeded = kinds.def(step.operation).tools.map(toolKindOfNeed);
      for (const id of toolIds) {
        const t = held.find((x) => x.id === id);
        if (!t) throw new DomainError(`${at}: that tool is not an active tool of this job's products (the Tool master)`, 422);
        if (!kindsNeeded.includes(t.kind)) throw new DomainError(`${at}: ${label} needs no ${TOOL_KINDS[t.kind].label.toLowerCase()} (${t.code})`, 422);
      }
      step.toolIds = toolIds;
      return step;
    });
    // A step the routing requires or the SOBs ask stays: moved, never removed (to drop it, change the SOB)
    const dropped = runningBefore.filter((s) => !s.added && !seen.has(s.id as string));
    if (dropped.length) throw new DomainError(`${dropped.map((s) => kinds.label(s.operation)).join(', ')} can't be removed: the routing requires it or the SOB asks it (change the SOB to drop it)`, 422);

    const next = reordered(before, listed);
    checkOrder(next, sobs, kinds);
    const rows = next.map((s) => ({ ...s, id: s.id && !s.id.startsWith('new:') && !s.id.startsWith('add:') ? s.id : randomUUID() }));

    if (pressId && pressId !== card.machineId) card = await this.cards.setPress(ctx, cardId, pressId);
    await this.plans.saveCardSteps(ctx, cardId, rows as (CardStep & { id: string })[]);

    // The operator runs the step's machine (the one chosen, or where the process normally runs)
    const after = (await this.plans.of(ctx, card)).operations as PlannedOperation[];
    for (const s of rows.filter((x) => x.operatorId)) {
      const machineId = s.operation === 'printing' ? card.machineId : after.find((o) => o.planStepId === s.id)?.workCentreId ?? null;
      const person = people.find((p) => p.id === s.operatorId) as (typeof people)[number];
      const machine = places.find((m) => m.id === machineId);
      if (!machine) throw new DomainError(`${kinds.label(s.operation)}: choose its machine before its operator`, 422);
      if (!person.machineIds.includes(machine.id)) throw new DomainError(`${kinds.label(s.operation)}: ${person.name} doesn't run ${machine.name} (the machines they run, on Employees)`, 422);
      // Authorised operator (owner 2026-12-21): a skill for the process, not run out
      const why = await this.floor.refusal(ctx, person.id, { machineId: machine.id, operation: s.operation });
      if (why) throw new DomainError(`${kinds.label(s.operation)}: ${why}`, 422);
    }

    await this.audit.record(ctx, {
      docType: JC, docId: cardId, action: 'update', reason: input.reason?.trim() || null,
      changes: [{ field: 'Production plan', from: own ? orderWords(runningBefore, kinds) : 'as its routing', to: orderWords(rows.filter((s) => after.some((o) => o.planStepId === s.id)), kinds) }],
    });
    await this.cards.replan(ctx, cardId);
    return this.view(ctx, cardId);
  }
}

const orderWords = (steps: CardStep[], kinds: OperationCatalogue) => [...steps].sort((a, b) => a.seq - b.seq).map((s) => kinds.label(s.operation as OperationKind)).join(' → ');
