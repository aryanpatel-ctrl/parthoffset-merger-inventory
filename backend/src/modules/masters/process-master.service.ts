import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { mainPlant } from '../../core/org/main-plant';
import { Ctx } from '../../db/db.service';
import { machines, routings, routingSteps, suppliers } from '../../db/schema';
import { OPERATION_KIND_LIST, OPERATION_KINDS, OperationKind, operationKindOf } from './domain/operations';
import { BASELINE_WORK_AREAS, JOB_WORKER_TYPE, standardRoutingSteps, WORK_AREA_TYPE } from './domain/standard-values';
import { MachinesService } from './machines.service';
import { SuppliersService } from './suppliers.service';

/** Where a process normally runs: a machine, a job worker, the factory with no machine, or the job's own press */
export type NormallyAt = { kind: 'machine' | 'jobWorker'; id: string } | { kind: 'factory' | 'job'; id?: null };

export interface ProcessInput {
  machineIds?: string[];
  jobWorkerIds?: string[];
  normallyAt?: { kind?: string; id?: string | null };
}

type Place = typeof machines.$inferSelect;

/**
 * The Process Master (owner 2026-11-05; SAP: an operation's control key, internal or external processing; D365: a route
 * operation's resource or subcontractor): one row per process of the plant, the one place that says which machines run
 * it, whether it is outsourced and to which job workers, and where it normally runs. Behind it a job worker has its
 * line on the schedule and a process with no machine a plain place of the factory, kept here and never shown as machines
 */
@Injectable()
export class ProcessMasterService {
  constructor(private readonly machinesSvc: MachinesService, private readonly suppliersSvc: SuppliersService, private readonly audit: AuditService) {}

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
    const have = await this.stepsOf(ctx, plantId);
    if (have.routingId) return this.withEveryProcess(ctx, have as { routingId: string; steps: typeof have.steps });
    const places = (await this.placesOf(ctx, plantId)).filter((m) => m.status === 1);
    const [made] = await ctx.tx.insert(routings).values({ tenantId: ctx.tenantId, plantId, notes: 'Standard routing, kept by the Process Master', createdBy: ctx.userId }).returning({ id: routings.id });
    await ctx.tx.insert(routingSteps).values(standardRoutingSteps(places).map((s, i) => ({ tenantId: ctx.tenantId, routingId: made.id, seq: i + 1, operation: s.operation as string, required: s.required as boolean, workCentreId: s.workCentreId as string | null, mayRunOutside: s.mayRunOutside as boolean })));
    await this.audit.record(ctx, { docType: 'ROUTING', docId: made.id, action: 'create', changes: [{ field: 'steps', from: null, to: OPERATION_KIND_LIST }] });
    return this.stepsOf(ctx, plantId) as Promise<{ routingId: string; steps: typeof have.steps }>;
  }

  /**
   * A process added to the ERP after the routing was made (Gang separation) gets its step here, only when the job asks it,
   * in the floor's order: the Process Master keeps every process. Other steps keep their order; jobs released earlier
   * keep the steps they froze
   */
  private async withEveryProcess(ctx: Ctx, have: { routingId: string; steps: (typeof routingSteps.$inferSelect)[] }) {
    const missing = OPERATION_KIND_LIST.filter((k) => !have.steps.some((s) => s.operation === k));
    if (!missing.length) return have;
    const placeOf = (k: string) => OPERATION_KIND_LIST.indexOf(k as OperationKind);
    const ordered = [...have.steps].sort((a, b) => a.seq - b.seq).map((s) => ({ id: s.id as string | null, operation: s.operation }));
    for (const op of missing) {
      const after = ordered.reduce((at, s, i) => (placeOf(s.operation) < placeOf(op) ? i + 1 : at), 0);
      ordered.splice(after, 0, { id: null, operation: op });
    }
    // Out of the way first: the sequence is unique, row by row
    await ctx.tx.update(routingSteps).set({ seq: sql`${routingSteps.seq} + 10000` }).where(eq(routingSteps.routingId, have.routingId));
    for (const [i, s] of ordered.entries()) {
      if (s.id) await ctx.tx.update(routingSteps).set({ seq: i + 1 }).where(eq(routingSteps.id, s.id));
      else await ctx.tx.insert(routingSteps).values({ tenantId: ctx.tenantId, routingId: have.routingId, seq: i + 1, operation: s.operation, required: false, mayRunOutside: false });
    }
    await this.audit.record(ctx, { docType: 'ROUTING', docId: have.routingId, action: 'update', changes: [{ field: 'steps', from: null, to: missing }] });
    return { routingId: have.routingId, steps: await ctx.tx.select().from(routingSteps).where(eq(routingSteps.routingId, have.routingId)) };
  }

  private rowOf(op: OperationKind, places: Place[], workCentreId: string | null | undefined, workers: Map<string, string>) {
    const runs = places.filter((m) => m.status === 1 && m.operationKinds.includes(op));
    const own = runs.filter((m) => !m.outside && m.machineType !== WORK_AREA_TYPE);
    const outside = runs.filter((m) => m.outside);
    const area = runs.find((m) => m.machineType === WORK_AREA_TYPE);
    const chosen = runs.find((m) => m.id === workCentreId) ?? own[0] ?? area ?? outside[0];
    const normallyAt: NormallyAt = op === 'printing' ? { kind: 'job' }
      : !chosen || chosen.machineType === WORK_AREA_TYPE ? { kind: 'factory' }
        : chosen.outside ? { kind: 'jobWorker', id: chosen.supplierId as string } : { kind: 'machine', id: chosen.id };
    return {
      code: op, label: OPERATION_KINDS[op].label,
      machines: own.map((m) => ({ id: m.id, name: m.name })),
      outsource: outside.length > 0,
      jobWorkers: outside.map((m) => ({ id: m.supplierId as string, name: workers.get(m.supplierId as string) ?? m.name })),
      normallyAt,
    };
  }

  async list(ctx: Ctx) {
    const plantId = await this.plantId(ctx);
    const [places, { steps }] = [await this.placesOf(ctx, plantId), await this.stepsOf(ctx, plantId)];
    const vendors = await ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers)
      .where(and(eq(suppliers.status, 1), sql`${suppliers.roles} && array['tooling', 'job_work']::text[]`)).orderBy(asc(suppliers.name));
    const names = new Map(vendors.map((v) => [v.id, v.name]));
    return {
      rows: OPERATION_KIND_LIST.map((op) => this.rowOf(op, places, steps.find((s) => s.operation === op)?.workCentreId, names)),
      options: {
        machines: places.filter((m) => m.status === 1 && !m.outside && m.machineType !== WORK_AREA_TYPE).map((m) => ({ id: m.id, name: m.name })),
        vendors,
      },
    };
  }

  /** The process as the row says: each machine and job worker in or out, the plain place only when it is needed */
  async set(ctx: Ctx, code: string, input: ProcessInput) {
    const op = operationKindOf(code);
    const plantId = await this.plantId(ctx);
    const { routingId, steps } = await this.routed(ctx, plantId);
    const step = steps.find((s) => s.operation === op);
    if (!step) throw new DomainError(`${OPERATION_KINDS[op].label} is not on the plant's standard routing`, 422);
    const machineIds = [...new Set(input.machineIds ?? [])];
    const jobWorkerIds = [...new Set(input.jobWorkerIds ?? [])];
    const at = input.normallyAt ?? { kind: 'factory' };
    if (at.kind === 'machine' && !machineIds.includes(at.id as string)) throw new DomainError(`${OPERATION_KINDS[op].label}: it normally runs on a machine of this process`, 422);
    if (at.kind === 'jobWorker' && !jobWorkerIds.includes(at.id as string)) throw new DomainError(`${OPERATION_KINDS[op].label}: it normally goes to a job worker of this process`, 422);

    const places = await this.placesOf(ctx, plantId);
    const unknown = machineIds.find((id) => !places.some((m) => m.id === id && m.status === 1 && !m.outside && m.machineType !== WORK_AREA_TYPE));
    if (unknown) throw new DomainError('That machine is not an active machine of this plant', 422);
    const withOp = (m: Place) => this.machinesSvc.update(ctx, m.id, { operationKinds: [...m.operationKinds, op] });
    const withoutOp = async (m: Place, retire: boolean) => {
      const left = m.operationKinds.filter((k) => k !== op);
      await this.machinesSvc.update(ctx, m.id, { operationKinds: left });
      if (retire && !left.length) await this.machinesSvc.setStatus(ctx, m.id, 0, `No process runs on ${m.name} any more`);
    };

    for (const m of places.filter((x) => !x.outside && x.machineType !== WORK_AREA_TYPE)) {
      const has = m.operationKinds.includes(op);
      if (machineIds.includes(m.id) && !has) await withOp(m);
      if (!machineIds.includes(m.id) && has) await withoutOp(m, false);
    }

    const defaultId = { value: null as string | null };
    for (const supplierId of jobWorkerIds) {
      const supplier = await this.suppliersSvc.get(ctx, supplierId);
      if (supplier.status !== 1) throw new DomainError(`${supplier.name} is inactive`, 422);
      await this.suppliersSvc.addRole(ctx, supplierId, 'job_work');
      let place = places.find((m) => m.outside && m.supplierId === supplierId);
      if (place) {
        if (place.status !== 1) await this.machinesSvc.setStatus(ctx, place.id, 1, 'A process goes to this job worker again');
        if (!place.operationKinds.includes(op)) await withOp(place);
      } else {
        // A vendor may carry a machine's name (Art Effect, Midas Print): its line on the schedule says it is outside
        const taken = places.some((m) => m.name.toLowerCase() === supplier.name.toLowerCase());
        const made = await this.machinesSvc.create(ctx, { name: taken ? `${supplier.name} (outside)` : supplier.name, machineType: JOB_WORKER_TYPE, operationKinds: [op], supplierId, plantId });
        place = made as unknown as Place;
      }
      if (at.kind === 'jobWorker' && at.id === supplierId) defaultId.value = place.id;
    }
    for (const m of places.filter((x) => x.outside && x.operationKinds.includes(op) && !jobWorkerIds.includes(x.supplierId as string))) await withoutOp(m, true);

    const needsArea = op !== 'printing' && (at.kind === 'factory' || (!machineIds.length && !jobWorkerIds.length));
    const areas = places.filter((m) => m.machineType === WORK_AREA_TYPE);
    if (needsArea) {
      const named = BASELINE_WORK_AREAS.find((a) => a.operations.includes(op))?.name ?? OPERATION_KINDS[op].label;
      let area = areas.find((m) => m.operationKinds.includes(op)) ?? areas.find((m) => m.name.toLowerCase() === named.toLowerCase());
      if (area) {
        if (area.status !== 1) await this.machinesSvc.setStatus(ctx, area.id, 1, 'A process runs here again');
        if (!area.operationKinds.includes(op)) await withOp(area);
      } else {
        area = await this.machinesSvc.create(ctx, { name: named, machineType: WORK_AREA_TYPE, operationKinds: [op], plantId }) as unknown as Place;
      }
      defaultId.value = area.id;
    } else {
      for (const m of areas.filter((x) => x.operationKinds.includes(op))) await withoutOp(m, true);
    }
    if (at.kind === 'machine') defaultId.value = at.id as string;

    const workCentreId = op === 'printing' ? null : defaultId.value;
    const mayRunOutside = jobWorkerIds.length > 0;
    if (step.workCentreId !== workCentreId || step.mayRunOutside !== mayRunOutside) {
      await ctx.tx.update(routingSteps).set({ workCentreId, mayRunOutside }).where(eq(routingSteps.id, step.id));
      await this.audit.record(ctx, { docType: 'ROUTING', docId: routingId, action: 'update', changes: [{ field: OPERATION_KINDS[op].label, from: { workCentreId: step.workCentreId, outsource: step.mayRunOutside }, to: { workCentreId, outsource: mayRunOutside } }] });
    }
    return (await this.list(ctx)).rows.find((r) => r.code === op);
  }
}
