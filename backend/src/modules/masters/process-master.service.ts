import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { mainPlant } from '../../core/org/main-plant';
import { Ctx } from '../../db/db.service';
import { machines, operationTypes, qcCheckLists, routings, routingSteps, suppliers } from '../../db/schema';
import { EXECUTION_LABELS, EXECUTIONS, ALWAYS_ON, CUSTOM_STAGES, NEEDED_MATERIALS, NEEDED_TOOLS, neededMaterialLabel, OPERATION_KINDS, OperationCatalogue, OperationKind, operationKindOf, STAGE_LABELS } from './domain/operations';
import { BASELINE_WORK_AREAS, JOB_WORKER_TYPE, standardRoutingSteps, WORK_AREA_TYPE } from './domain/standard-values';
import { MachinesService } from './machines.service';
import { SuppliersService } from './suppliers.service';
import { OperationTypesService } from './operation-types.service';

/** Where a process normally runs: a machine, a job worker, the factory with no machine, or the job's own press */
export type NormallyAt = { kind: 'machine' | 'jobWorker'; id: string } | { kind: 'factory' | 'job'; id?: null };

export interface ProcessInput {
  /** What it needs before it can start: material types and tools (not sent: they stay) */
  needsMaterials?: unknown;
  needsTools?: unknown;
  /** Its output waits for an accepted in-process quality check (owner 2026-11-21) */
  inProcessCheck?: unknown;
  /** It takes nothing until the step before it has its final entry (owner 2026-12-13) */
  waitsForPrevious?: unknown;
  /** The press, and the step that reworks rejected finished goods by default (not sent: they stay) */
  isPress?: unknown;
  defaultRework?: unknown;
  /** Its QC (owner 2026-12-14, the final flow): template, rework allowed, where it runs, part batches */
  qcTemplateId?: unknown;
  reworkAllowed?: unknown;
  execution?: unknown;
  partialTransfer?: unknown;
  /** First-piece QC before the run (owner 2026-12-20) */
  firstPieceCheck?: unknown;
  firstPieceByQc?: unknown;
  minTransfer?: unknown;
  machineIds?: string[];
  jobWorkerIds?: string[];
  normallyAt?: { kind?: string; id?: string | null };
}

type Place = typeof machines.$inferSelect;

/** The step whose machine each job chooses (the Job Card's Press field, Production Planning): it keeps no machine here */
const CHOSEN_PER_JOB = 'printing';

/**
 * The Process Master (owner 2026-11-05; SAP: an operation's control key, internal or external processing; D365: a route
 * operation's resource or subcontractor): one row per process of the plant, the one place that says which machines run
 * it, whether it is outsourced and to which job workers, and where it normally runs. Behind it a job worker has its
 * line on the schedule and a process with no machine a plain place of the factory, kept here and never shown as machines
 */
@Injectable()
export class ProcessMasterService {
  constructor(private readonly machinesSvc: MachinesService, private readonly suppliersSvc: SuppliersService, private readonly audit: AuditService, private readonly opTypes: OperationTypesService) {}

  private async plantId(ctx: Ctx) {
    const main = await mainPlant(ctx);
    if (!main) throw new DomainError('No plant is set up yet', 422);
    return main.plantId;
  }

  private async placesOf(ctx: Ctx, plantId: string): Promise<Place[]> {
    return ctx.tx.select().from(machines).where(eq(machines.plantId, plantId)).orderBy(asc(machines.name));
  }

  private async stepsOf(ctx: Ctx, plantId: string) {
    const [routing] = await ctx.tx.select({ id: routings.id }).from(routings)
      .where(and(eq(routings.plantId, plantId), isNull(routings.categoryId), isNull(routings.productId), eq(routings.status, 1))).limit(1);
    if (!routing) return { routingId: null, steps: [] as (typeof routingSteps.$inferSelect)[] };
    return { routingId: routing.id, steps: await ctx.tx.select().from(routingSteps).where(eq(routingSteps.routingId, routing.id)) };
  }

  /** The plant's standard routing, made the first time it is needed: every process, packing always */
  private async routed(ctx: Ctx, plantId: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const have = await this.stepsOf(ctx, plantId);
    if (have.routingId) return this.withEveryProcess(ctx, have as { routingId: string; steps: typeof have.steps }, kinds);
    const places = (await this.placesOf(ctx, plantId)).filter((m) => m.status === 1);
    const [made] = await ctx.tx.insert(routings).values({ tenantId: ctx.tenantId, plantId, notes: 'Standard routing, kept by the Process Master', createdBy: ctx.userId }).returning({ id: routings.id });
    await ctx.tx.insert(routingSteps).values(standardRoutingSteps(places, kinds).map((s, i) => ({ tenantId: ctx.tenantId, routingId: made.id, seq: i + 1, operation: s.operation as string, required: s.required as boolean, workCentreId: s.workCentreId as string | null, mayRunOutside: s.mayRunOutside as boolean })));
    await this.audit.record(ctx, { docType: 'ROUTING', docId: made.id, action: 'create', changes: [{ field: 'steps', from: null, to: kinds.codes({ activeOnly: true }) }] });
    return this.stepsOf(ctx, plantId) as Promise<{ routingId: string; steps: typeof have.steps }>;
  }

  /**
   * A process added to the ERP after the routing was made (Gang separation; a process type of the factory's own, owner
   * 2026-11-17) gets its step here, only when the job asks it, in the floor's order: the Process Master keeps every
   * active process. Other steps keep their order; jobs released earlier keep the steps they froze
   */
  private async withEveryProcess(ctx: Ctx, have: { routingId: string; steps: (typeof routingSteps.$inferSelect)[] }, kinds: OperationCatalogue) {
    const missing = kinds.codes({ activeOnly: true }).filter((k) => !have.steps.some((s) => s.operation === k));
    if (!missing.length) return have;
    const order = kinds.codes();
    const placeOf = (k: string) => order.indexOf(k);
    const ordered = [...have.steps].sort((a, b) => a.seq - b.seq).map((s) => ({ id: s.id as string | null, operation: s.operation }));
    for (const op of missing) {
      const after = ordered.reduce((at, s, i) => (placeOf(s.operation) < placeOf(op) ? i + 1 : at), 0);
      ordered.splice(after, 0, { id: null, operation: op });
    }
    // Out of the way first: the sequence is unique, row by row
    await ctx.tx.update(routingSteps).set({ seq: sql`${routingSteps.seq} + 10000` }).where(eq(routingSteps.routingId, have.routingId));
    for (const [i, s] of ordered.entries()) {
      if (s.id) await ctx.tx.update(routingSteps).set({ seq: i + 1 }).where(eq(routingSteps.id, s.id));
      else await ctx.tx.insert(routingSteps).values({ tenantId: ctx.tenantId, routingId: have.routingId, seq: i + 1, operation: s.operation, required: false, mayRunOutside: !kinds.def(s.operation).builtIn });
    }
    await this.audit.record(ctx, { docType: 'ROUTING', docId: have.routingId, action: 'update', changes: [{ field: 'steps', from: null, to: missing }] });
    return { routingId: have.routingId, steps: await ctx.tx.select().from(routingSteps).where(eq(routingSteps.routingId, have.routingId)) };
  }

  private rowOf(op: OperationKind, places: Place[], workCentreId: string | null | undefined, workers: Map<string, string>, kinds: OperationCatalogue) {
    // A job worker's place counts only while its supplier is active (one deactivated since is left off the row)
    const runs = places.filter((m) => m.status === 1 && m.operationKinds.includes(op) && (!m.outside || !m.supplierId || workers.has(m.supplierId)));
    const own = runs.filter((m) => !m.outside && m.placeKind !== 'work_area');
    const outside = runs.filter((m) => m.outside);
    const area = runs.find((m) => m.placeKind === 'work_area');
    const chosen = runs.find((m) => m.id === workCentreId) ?? own[0] ?? area ?? outside[0];
    const normallyAt: NormallyAt = op === CHOSEN_PER_JOB ? { kind: 'job' }
      : !chosen || chosen.placeKind === 'work_area' ? { kind: 'factory' }
        : chosen.outside ? { kind: 'jobWorker', id: chosen.supplierId as string } : { kind: 'machine', id: chosen.id };
    const def = kinds.def(op);
    return {
      code: op, label: kinds.label(op), builtIn: def.builtIn,
      // Its basics (one Process Master, owner 2026-11-19: Process Types folded in): where it runs, per side, active
      stage: def.stage, stageLabel: STAGE_LABELS[def.stage], perSide: def.perSide, askedWhen: def.askedWhen, status: def.active ? 1 : 0,
      // A built-in one may be renamed and, unless the flow needs it, taken off the list (owner 2026-11-26)
      platformLabel: def.builtIn ? OPERATION_KINDS[op as keyof typeof OPERATION_KINDS].label : null,
      staysOn: def.builtIn ? (ALWAYS_ON as Record<string, string>)[op] ?? null : null,
      needsMaterials: [...def.materials], needsTools: [...def.tools], inProcessCheck: def.inProcessCheck, waitsForPrevious: def.waitsForPrevious, isPress: def.isPress, defaultRework: def.defaultRework,
      qcTemplateId: def.qcTemplateId, reworkAllowed: def.reworkAllowed, execution: def.execution, partialTransfer: def.partialTransfer, firstPieceCheck: def.firstPieceCheck, firstPieceByQc: def.firstPieceByQc, minTransfer: def.minTransfer,
      machines: own.map((m) => ({ id: m.id, name: m.name })),
      outsource: outside.length > 0,
      jobWorkers: outside.map((m) => ({ id: m.supplierId as string, name: workers.get(m.supplierId as string) ?? m.name })),
      normallyAt,
    };
  }

  /** Every process (`all`: the inactive ones of the factory's own too), with its row */
  async list(ctx: Ctx, opts: { all?: boolean } = {}) {
    const kinds = await this.opTypes.catalogue(ctx);
    const plantId = await this.plantId(ctx);
    const [places, { steps }] = [await this.placesOf(ctx, plantId), await this.stepsOf(ctx, plantId)];
    const vendors = await ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers)
      .where(and(eq(suppliers.status, 1), sql`${suppliers.roles} && array['tooling', 'job_work']::text[]`)).orderBy(asc(suppliers.name));
    const names = new Map(vendors.map((v) => [v.id, v.name]));
    // ERPNext Operation's description and Default Workstation (the plant's standard routing step's work centre)
    const master = new Map((await ctx.tx.select({ code: operationTypes.code, id: operationTypes.id, description: operationTypes.description, isCorrectiveOperation: operationTypes.isCorrectiveOperation }).from(operationTypes)).map((r) => [r.code, r]));
    // ERPNext Operation › Sub Operations and Total Operation Time (their minutes together)
    const subs = await this.opTypes.subOperationsByCode(ctx);
    // Its QC template's choices (owner 2026-12-14): the in-process check lists made for each process (Master › QC Templates)
    const templates = await ctx.tx.select({ id: qcCheckLists.id, name: qcCheckLists.name, operation: qcCheckLists.operation, status: qcCheckLists.status }).from(qcCheckLists)
      .where(eq(qcCheckLists.stage, 'in_process')).orderBy(asc(qcCheckLists.name));
    return {
      // Every active process type, the factory's own too (owner 2026-11-17)
      rows: kinds.codes({ activeOnly: !opts.all }).map((op) => {
        const workCentreId = steps.find((s) => s.operation === op)?.workCentreId;
        const row = this.rowOf(op, places, workCentreId, names, kinds);
        const at = places.find((m) => m.id === workCentreId);
        const subOperations = subs.get(op) ?? [];
        return {
          ...row, qcTemplate: (() => { const t = templates.find((x) => x.id === row.qcTemplateId); return t ? { id: t.id, name: t.name, active: t.status === 1 } : null; })(),
          operationId: master.get(op)?.id ?? null, description: master.get(op)?.description ?? null, isCorrectiveOperation: master.get(op)?.isCorrectiveOperation ?? false, workstation: at ? { id: at.id, name: at.name } : null,
          subOperations, totalOperationTime: Math.round(subOperations.reduce((t, x) => t + x.timeInMins, 0) * 100) / 100,
        };
      }),
      options: {
        machines: places.filter((m) => m.status === 1 && !m.outside && m.placeKind !== 'work_area').map((m) => ({ id: m.id, name: m.name })),
        vendors,
        materialTypes: NEEDED_MATERIALS.map((t) => ({ value: t, label: neededMaterialLabel(t) })),
        toolTypes: Object.entries(NEEDED_TOOLS).map(([value, label]) => ({ value, label })),
        // Where a process of the factory's own may run (the Add process form)
        stages: CUSTOM_STAGES.map((value) => ({ value, label: STAGE_LABELS[value] })),
        // The QC part (owner 2026-12-14): each process's active templates, and where a process may run
        qcTemplates: templates.filter((t) => t.status === 1).map((t) => ({ id: t.id, name: t.name, operation: t.operation })),
        executions: EXECUTIONS.map((value) => ({ value, label: EXECUTION_LABELS[value] })),
      },
    };
  }

  /** The process as the row says: each machine and job worker in or out, the plain place only when it is needed */
  async set(ctx: Ctx, code: string, input: ProcessInput) {
    const kinds = await this.opTypes.catalogue(ctx);
    const op = operationKindOf(code, kinds);
    if ([input.needsMaterials, input.needsTools, input.inProcessCheck, input.waitsForPrevious, input.isPress, input.defaultRework, input.qcTemplateId, input.reworkAllowed, input.execution, input.partialTransfer, input.firstPieceCheck, input.firstPieceByQc, input.minTransfer].some((v) => v !== undefined)) {
      await this.opTypes.setNeeds(ctx, op, { materials: input.needsMaterials, tools: input.needsTools, inProcessCheck: input.inProcessCheck, waitsForPrevious: input.waitsForPrevious, isPress: input.isPress, defaultRework: input.defaultRework,
        qcTemplateId: input.qcTemplateId, reworkAllowed: input.reworkAllowed, execution: input.execution, partialTransfer: input.partialTransfer, firstPieceCheck: input.firstPieceCheck, firstPieceByQc: input.firstPieceByQc, minTransfer: input.minTransfer });
    }
    const plantId = await this.plantId(ctx);
    const { routingId, steps } = await this.routed(ctx, plantId);
    const step = steps.find((s) => s.operation === op);
    if (!step) throw new DomainError(`${kinds.label(op)} is not on the plant's standard routing`, 422);
    const machineIds = [...new Set(input.machineIds ?? [])];
    const jobWorkerIds = [...new Set(input.jobWorkerIds ?? [])];
    const at = input.normallyAt ?? { kind: 'factory' };
    if (at.kind === 'machine' && !machineIds.includes(at.id as string)) throw new DomainError(`${kinds.label(op)}: it normally runs on a machine of this process`, 422);
    if (at.kind === 'jobWorker' && !jobWorkerIds.includes(at.id as string)) throw new DomainError(`${kinds.label(op)}: it normally goes to a job worker of this process`, 422);

    const places = await this.placesOf(ctx, plantId);
    const unknown = machineIds.find((id) => !places.some((m) => m.id === id && m.status === 1 && !m.outside && m.placeKind !== 'work_area'));
    if (unknown) throw new DomainError('That machine is not an active machine of this plant', 422);
    const withOp = (m: Place) => this.machinesSvc.update(ctx, m.id, { operationKinds: [...m.operationKinds, op] });
    const withoutOp = async (m: Place, retire: boolean) => {
      const left = m.operationKinds.filter((k) => k !== op);
      await this.machinesSvc.update(ctx, m.id, { operationKinds: left });
      if (retire && !left.length) await this.machinesSvc.setStatus(ctx, m.id, 0, `No process runs on ${m.name} any more`);
    };

    for (const m of places.filter((x) => !x.outside && x.placeKind !== 'work_area')) {
      const has = m.operationKinds.includes(op);
      if (machineIds.includes(m.id) && !has) await withOp(m);
      if (!machineIds.includes(m.id) && has) await withoutOp(m, false);
    }

    const defaultId = { value: null as string | null };
    for (const supplierId of jobWorkerIds) {
      const supplier = await this.suppliersSvc.get(ctx, supplierId);
      let place = places.find((m) => m.outside && m.supplierId === supplierId);
      if (supplier.status !== 1) {
        // One already on this process stays as it is (an older screen may send it back); a new one is refused
        if (place && place.status === 1 && place.operationKinds.includes(op)) continue;
        throw new DomainError(`${supplier.name} is inactive`, 422);
      }
      await this.suppliersSvc.addRole(ctx, supplierId, 'job_work');
      if (place) {
        if (place.status !== 1) await this.machinesSvc.setStatus(ctx, place.id, 1, 'A process goes to this job worker again');
        if (!place.operationKinds.includes(op)) await withOp(place);
      } else {
        // A vendor may carry a machine's name (Art Effect, Midas Print): its line on the schedule says it is outside
        const taken = places.some((m) => m.name.toLowerCase() === supplier.name.toLowerCase());
        const made = await this.machinesSvc.create(ctx, { name: taken ? `${supplier.name} (outside)` : supplier.name, machineType: JOB_WORKER_TYPE, placeKind: 'job_worker', operationKinds: [op], supplierId, plantId }, { platformType: true });
        place = made as unknown as Place;
      }
      if (at.kind === 'jobWorker' && at.id === supplierId) defaultId.value = place.id;
    }
    for (const m of places.filter((x) => x.outside && x.operationKinds.includes(op) && !jobWorkerIds.includes(x.supplierId as string))) await withoutOp(m, true);

    const needsArea = op !== CHOSEN_PER_JOB && (at.kind === 'factory' || (!machineIds.length && !jobWorkerIds.length));
    const areas = places.filter((m) => m.placeKind === 'work_area');
    if (needsArea) {
      const named = BASELINE_WORK_AREAS.find((a) => (a.operations as string[]).includes(op))?.name ?? kinds.label(op);
      let area = areas.find((m) => m.operationKinds.includes(op)) ?? areas.find((m) => m.name.toLowerCase() === named.toLowerCase());
      if (area) {
        if (area.status !== 1) await this.machinesSvc.setStatus(ctx, area.id, 1, 'A process runs here again');
        if (!area.operationKinds.includes(op)) await withOp(area);
      } else {
        area = await this.machinesSvc.create(ctx, { name: named, machineType: WORK_AREA_TYPE, placeKind: 'work_area', operationKinds: [op], plantId }, { platformType: true }) as unknown as Place;
      }
      defaultId.value = area.id;
    } else {
      for (const m of areas.filter((x) => x.operationKinds.includes(op))) await withoutOp(m, true);
    }
    if (at.kind === 'machine') defaultId.value = at.id as string;

    const workCentreId = op === CHOSEN_PER_JOB ? null : defaultId.value;
    const mayRunOutside = jobWorkerIds.length > 0;
    if (step.workCentreId !== workCentreId || step.mayRunOutside !== mayRunOutside) {
      await ctx.tx.update(routingSteps).set({ workCentreId, mayRunOutside }).where(eq(routingSteps.id, step.id));
      await this.audit.record(ctx, { docType: 'ROUTING', docId: routingId, action: 'update', changes: [{ field: kinds.label(op), from: { workCentreId: step.workCentreId, outsource: step.mayRunOutside }, to: { workCentreId, outsource: mayRunOutside } }] });
    }
    return (await this.list(ctx)).rows.find((r) => r.code === op);
  }
}
