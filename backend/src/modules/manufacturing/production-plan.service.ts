import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { floorPeople, floorPersonWorkCentres, machines, ordersReceived } from '../../db/schema';
import { calculatedMaterial, neededMaterialLabel, neededToolLabel, NeededTool, OperationCatalogue, OperationKind, operationKindOf } from '../masters/domain/operations';
import { TOOL_KINDS, ToolKind } from '../masters/domain/production-masters';
import { FLOOR_ROLES } from '../masters/floor-people.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { ToolsService } from '../masters/tools.service';
import { STEP_KINDS } from '../process-steps/domain/process-step-rules';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { PlannedOperation } from '../production/domain/operations-plan';
import { CardStep, checkOrder, reordered } from '../production/domain/plan-steps';
import { JobCardService } from '../production/job-card.service';
import { JobPlanService } from '../production/job-plan.service';
import { JC } from '../production/production-types';

type Card = Awaited<ReturnType<JobCardService['get']>>;
/** A plate, die or block step that is finished or reused */
const CLOSED_STEP = ['done', 'approved', 'reused'];
const words = (s: string) => s.replace(/_/g, ' ');

/** The tool kind a needed tool is (the plates are their own; a die is the die drawing's offset die) */
export const toolKindOfNeed = (need: NeededTool): ToolKind => STEP_KINDS[need].tool ?? (need as ToolKind);

/** One step the planner sends: an existing one by its id (the view's), or a new process (operation, and its product) */
export interface PlanStepInput { id?: string | null; operation?: unknown; sobId?: string | null; machineId?: string | null; operatorId?: string | null; toolIds?: string[] }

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
  ) {}

  /** The steps the planner starts from, a copied one with an id the view and the save share (new:1 …) */
  private async starting(ctx: Ctx, card: Card) {
    const { steps, own } = await this.plans.startingSteps(ctx, card);
    return { own, steps: own ? steps : steps.map((s, i) => ({ ...s, id: `new:${i + 1}` })) };
  }

  private async placesOf(ctx: Ctx, plantId: string) {
    return ctx.tx.select({ id: machines.id, name: machines.name, operationKinds: machines.operationKinds, outside: machines.outside, machineType: machines.machineType })
      .from(machines).where(and(eq(machines.plantId, plantId), eq(machines.status, 1))).orderBy(asc(machines.name));
  }

  private async peopleOf(ctx: Ctx, plantId: string) {
    const people = await ctx.tx.select({ id: floorPeople.id, code: floorPeople.code, name: floorPeople.name, role: floorPeople.role })
      .from(floorPeople).where(and(eq(floorPeople.plantId, plantId), eq(floorPeople.status, 1))).orderBy(asc(floorPeople.name));
    const runs = people.length ? await ctx.tx.select().from(floorPersonWorkCentres).where(inArray(floorPersonWorkCentres.personId, people.map((p) => p.id))) : [];
    return people.map((p) => ({ ...p, machineIds: runs.filter((r) => r.personId === p.id).map((r) => r.machineId) }));
  }

  /** The products and design numbers of the card's rows: what its tools in the master are for */
  private async heldTools(ctx: Ctx, card: Card) {
    const orderIds = [...new Set(card.rows.map((r) => r.orderId))];
    const orders = orderIds.length ? await ctx.tx.select({ productId: ordersReceived.productId }).from(ordersReceived).where(inArray(ordersReceived.id, orderIds)) : [];
    return this.toolsSvc.heldFor(ctx, { productIds: orders.map((o) => o.productId).filter((x): x is string => !!x), artworkNumbers: card.rows.map((r) => r.artworkNumber) });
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
    // Each material line goes to the process it is for: chosen, else the first step that takes its type
    // A typed line skips a step whose material of that type is calculated (printing's inks): glue goes to pasting
    const firstTaking = (type: string, typed = false) => running.find((s) => kinds.def(s.operation).materials.includes(type as never) && !(typed && calculatedMaterial(s.operation, type)))?.id ?? null;
    const lineStep = (l: (typeof materials.lines)[number]) => (l.operation ? running.find((s) => s.operation === l.operation)?.id ?? firstTaking(l.itemType, l.from === 'entered') : firstTaking(l.itemType, l.from === 'entered'));
    const warnings = [...plan.blocks];

    const rows = running.map((s) => {
      const def = kinds.def(s.operation);
      const mine = ops.filter((o) => o.planStepId === s.id);
      const machineId = s.operation === 'printing' ? card.machineId : mine[0]?.workCentreId ?? s.machineId;
      const machine = places.find((m) => m.id === machineId);
      const label = kinds.label(s.operation);
      const needMaterials = def.materials.map((type) => {
        const lines = materials.lines.filter((l) => l.itemType === type && lineStep(l) === s.id);
        // Paper the step before gave: it comes from that step, not the store
        const fromBefore = !lines.length && type === 'paper' && firstTaking('paper') !== s.id;
        if (!lines.length && !fromBefore) warnings.push(`${label} needs ${neededMaterialLabel(type)}: add it in Material for this job`);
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
        const state = !asked?.needed ? 'not_needed' : closed.length ? 'ready' : made.length ? 'being_made' : 'not_started';
        return {
          need, kind, label: neededToolLabel(need), state,
          steps: made.map((x) => ({ number: x.number, status: words(x.status) })),
          options: held.filter((t) => t.kind === kind).map((t) => ({ id: t.id, code: t.code, name: t.name, ups: t.ups })),
          chosen: s.toolIds.filter((id) => held.some((t) => t.id === id && t.kind === kind)),
        };
      });
      return {
        id: s.id, seq: s.seq, operation: s.operation, label, stage: def.stage, group: s.sobId ?? 'sheet', groupLabel: sobLabel(s.sobId), sobId: s.sobId,
        required: s.required, added: s.added, removable: s.added,
        runs: mine.map((o) => ({ side: o.side, pass: o.pass, colours: o.colours, plannedIn: o.plannedIn, unitIn: o.unitIn, plannedOut: o.plannedOut, unitOut: o.unitOut, minutes: (o.setupMinutes ?? 0) + (o.runMinutes ?? 0) })),
        machine: machine ? { id: machine.id, name: machine.name, outside: machine.outside } : null,
        machineChosen: s.operation === 'printing' ? !!card.machineId : !!s.machineId,
        machineOptions: places.filter((m) => m.operationKinds.includes(s.operation)).map((m) => ({ id: m.id, name: m.name, outside: m.outside })),
        operator: people.find((p) => p.id === s.operatorId) ?? null,
        operatorOptions: machine ? people.filter((p) => p.machineIds.includes(machine.id)).map((p) => ({ id: p.id, code: p.code, name: p.name, role: FLOOR_ROLES[p.role as keyof typeof FLOOR_ROLES] ?? p.role })) : [],
        needs: { materials: needMaterials, tools: needTools, otherMaterials },
      };
    });

    const groups = [{ key: 'sheet', label: 'The sheet', sobId: null }, ...[...new Map(card.rows.map((r) => [r.sobId, r])).values()].map((r) => ({ key: r.sobId, label: sobLabel(r.sobId), sobId: r.sobId }))];
    const active = kinds.list({ activeOnly: true });
    return {
      jobCardId: card.id, number: card.number, status: card.status, editable: card.status === 'open', own,
      press: card.machineId ? { id: card.machineId, name: card.machineName } : null,
      job: {
        paperName: card.paperName, paperSheets: card.paperSheets, paperCut: card.paperCut, sheets: card.sheetQuantity, wastage: card.wastage, jobSize: card.jobSize,
        products: card.rows.map((r) => ({ sobId: r.sobId, sobNumber: r.sobNumber, orderNumber: r.orderNumber, clientName: r.clientName, productName: r.productName, ups: r.ups, pieces: r.productionQty })),
      },
      // Who runs which machine: the page offers a machine's operators as soon as the machine is chosen
      people: people.map((p) => ({ id: p.id, code: p.code, name: p.name, role: FLOOR_ROLES[p.role as keyof typeof FLOOR_ROLES] ?? p.role, machineIds: p.machineIds })),
      steps: rows, groups,
      // A process the planner may add: a sheet's operation to the sheet, a pieces' one to a product (each runs where its stage is)
      addable: {
        sheet: active.filter((d) => d.stage === 'sheet').map((d) => ({ code: d.code, label: d.label })),
        pieces: active.filter((d) => d.stage === 'piece').map((d) => ({ code: d.code, label: d.label })),
      },
      materials, warnings: [...new Set(warnings)],
    };
  }

  /**
   * The planner's plan saved: its steps in its order (each existing one by its id, a new process by its operation and
   * product), each with its machine, operator and tools. A step the routing requires or the SOB asks stays (it is
   * moved, never removed); the floor's order holds; the machine does the process; the operator runs that machine; a
   * tool is one of the job's of the kind the process needs. Only while the job is open
   */
  async save(ctx: Ctx, cardId: string, input: { steps?: PlanStepInput[]; reason?: string }) {
    const locked = await this.cards.locked(ctx, cardId);
    if (locked.status !== 'open') throw new DomainError(`${locked.number} is ${words(locked.status)}: its plan is locked once it goes to production (its Operation Cards keep it)`, 409);
    if (!Array.isArray(input.steps) || !input.steps.length) throw new DomainError('The plan is a list of its steps, in order', 422);
    let card = await this.cards.get(ctx, cardId);
    const kinds = await this.opTypes.catalogue(ctx);
    const { steps: before, own } = await this.starting(ctx, card);
    const beforePlan = await this.plans.of(ctx, card, before);
    const runningBefore = before.filter((s) => (beforePlan.operations as PlannedOperation[]).some((o) => o.planStepId === s.id));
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
        if (stage !== 'sheet' && stage !== 'piece') throw new DomainError(`${at}: ${kinds.label(operation)} runs once on every job: it is planned already, not added`, 422);
        const sobId = stage === 'sheet' ? null : given.sobId ?? (sobs.length === 1 ? sobs[0].sobId : null);
        if (stage === 'piece' && !sobs.some((x) => x.sobId === sobId)) throw new DomainError(`${at}: ${kinds.label(operation)} runs on the pieces: say which product it is for`, 422);
        step = { id: `add:${i}`, seq: 0, operation, sobId, required: false, added: true, mayRunOutside: false, machineId: null, operatorId: null, toolIds: [] };
      }
      const label = kinds.label(step.operation);
      // The machine: one of the plant's that does the process; printing's is the job's press
      const machineId = given.machineId === undefined ? step.machineId : given.machineId || null;
      if (machineId) {
        const m = places.find((x) => x.id === machineId);
        if (!m) throw new DomainError(`${at}: that machine is not an active machine of this plant`, 422);
        if (!m.operationKinds.includes(step.operation)) throw new DomainError(`${at}: ${m.name} does not do ${label} (its Processes It Does, on the Machine master)`, 422);
      }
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
