import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { can, Principal, scopesFor } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { mainPlant } from '../../core/org/main-plant';
import { OrgService } from '../../core/org/org.service';
import { Ctx } from '../../db/db.service';
import { machines, operationStandards, plants, reasons, routings, shifts, storageLocations } from '../../db/schema';
import { idOf } from '../../common/fields';
import { OPERATION_KIND_LIST, OPERATION_KINDS } from './domain/operations';
import { BASELINE_REASONS, BASELINE_SHIFTS, BASELINE_WORK_AREAS, ESTIMATED_STANDARDS, standardRoutingSteps, WORK_AREA_TYPE } from './domain/standard-values';
import { MachinesService } from './machines.service';
import { OperationStandardsService } from './operation-standards.service';
import { ReasonsService } from './reasons.service';
import { RoutingsService } from './routings.service';
import { ShiftsService } from './shifts.service';
import { OperationTypesService } from './operation-types.service';

const ESTIMATE_NOTE = 'ERP estimate (manufacturing baseline), not measured at the factory: replace it with the factory\'s figure';

/**
 * The manufacturing baseline (SAP Best Practices content; owner 2026-11-02: "take the values according to you"): the
 * starting values a plant is set up with, each through its own master's service (so each keeps its checks and change
 * document): the estimated standard values per operation for every plant (source estimate), the plant's standard
 * routing, the starting reasons, the plant's two shifts and its manufacturing places (work in process, finished goods
 * store, scrap yard: OrgService.manufacturingPlaces). It only adds what is missing, never changes a value the
 * factory has (loading it again adds nothing).
 */
@Injectable()
export class ManufacturingBaselineService {
  constructor(
    private readonly standards: OperationStandardsService,
    private readonly routings: RoutingsService,
    private readonly reasons: ReasonsService,
    private readonly shifts: ShiftsService,
    private readonly machinesSvc: MachinesService,
    private readonly org: OrgService,
    private readonly opTypes: OperationTypesService,
  ) {}

  async load(ctx: Ctx, actor: Principal, input: { plantId?: string }) {
    const kinds = await this.opTypes.catalogue(ctx);
    const plant = await this.plantOf(ctx, input.plantId);
    const org = { companyId: plant.companyId, plantId: plant.id };
    // Every right first, so nothing is half loaded
    const missing = [
      scopesFor(actor, 'operationStandard_update') === 'all' ? null : 'operationStandard_update (whole tenant)',
      can(actor, 'routing_create', org) ? null : 'routing_create',
      can(actor, 'machine_create') ? null : 'machine_create',
      can(actor, 'reason_create') ? null : 'reason_create',
      can(actor, 'shift_create', org) ? null : 'shift_create',
    ].filter((r): r is string => r !== null);
    if (missing.length) throw new DomainError(`Loading the starting values at ${plant.name} needs ${missing.join(', ')}`, 403);

    const report = {
      plant: { id: plant.id, name: plant.name },
      standards: { added: [] as string[], kept: [] as string[] },
      workAreas: { added: [] as string[], kept: [] as string[] },
      routing: { added: false, id: null as string | null, stepsWithoutMachine: [] as string[] },
      reasons: { added: [] as string[], kept: [] as string[] },
      shifts: { added: [] as string[], kept: [] as string[] },
      places: { added: [] as string[], kept: [] as string[] },
    };

    const haveStandards = new Set((await ctx.tx.select({ operation: operationStandards.operation }).from(operationStandards)
      .where(and(isNull(operationStandards.plantId), eq(operationStandards.status, 1)))).map((r) => r.operation));
    // Only the built-in processes on the list: one taken off (Gang separation since 2026-12-02, or the factory's own
    // choice) is not used for new work, so it takes no estimate (it was refused here before)
    const onList = new Set((await this.opTypes.catalogue(ctx)).codes({ activeOnly: true }));
    for (const operation of OPERATION_KIND_LIST.filter((o) => onList.has(o))) {
      const label = OPERATION_KINDS[operation].label;
      if (haveStandards.has(operation)) {
        report.standards.kept.push(label);
        continue;
      }
      await this.standards.set(ctx, actor, { operation, ...ESTIMATED_STANDARDS[operation], source: 'estimate', notes: ESTIMATE_NOTE, reason: 'Manufacturing baseline' });
      report.standards.added.push(label);
    }

    await this.addWorkAreas(ctx, plant.id, report.workAreas);

    const [standard] = await ctx.tx.select({ id: routings.id }).from(routings)
      .where(and(eq(routings.plantId, plant.id), isNull(routings.categoryId), eq(routings.status, 1))).limit(1);
    if (standard) report.routing.id = standard.id;
    else {
      const ofPlant = await ctx.tx.select({ id: machines.id, operationKinds: machines.operationKinds, outside: machines.outside }).from(machines)
        .where(and(eq(machines.plantId, plant.id), eq(machines.status, 1)));
      const made = await this.routings.create(ctx, actor, {
        plantId: plant.id, standard: true, steps: standardRoutingSteps(ofPlant, kinds),
        notes: 'Standard routing (manufacturing baseline): every operation when the job asks it, packing always; a category with its own routing takes that one',
      });
      report.routing = { added: true, id: made.id, stepsWithoutMachine: made.steps.filter((s) => !s.workCentreId).map((s) => s.label) };
    }

    const had = async () => new Set((await ctx.tx.select({ kind: reasons.kind, code: reasons.code }).from(reasons)).map((r) => `${r.kind} ${r.code}`));
    const reasonsBefore = await had();
    let haveReasons = reasonsBefore;
    for (const r of BASELINE_REASONS) {
      const key = `${r.kind} ${r.code}`;
      if (haveReasons.has(key)) {
        if (reasonsBefore.has(key)) report.reasons.kept.push(key);
        else report.reasons.added.push(key);
      } else {
        await this.reasons.create(ctx, r);
        report.reasons.added.push(key);
        // The first GRN reason brings the other nine with it
        haveReasons = await had();
      }
    }

    const haveShifts = await ctx.tx.select({ name: shifts.name }).from(shifts).where(and(eq(shifts.plantId, plant.id), eq(shifts.status, 1)));
    if (haveShifts.length) report.shifts.kept = haveShifts.map((s) => s.name);
    else {
      for (const s of BASELINE_SHIFTS) {
        await this.shifts.create(ctx, actor, { plantId: plant.id, ...s, reason: 'Manufacturing baseline' });
        report.shifts.added.push(s.name);
      }
    }

    const before = new Set((await ctx.tx.select({ id: storageLocations.id }).from(storageLocations).where(eq(storageLocations.plantId, plant.id))).map((l) => l.id));
    const places = await this.org.manufacturingPlaces(ctx, plant.id);
    for (const l of [places.wip, places.fg, places.scrap]) (before.has(l.id) ? report.places.kept : report.places.added).push(l.name);
    return report;
  }

  /** A plain place for the steps nothing at the plant runs yet; a place of that name stays as it is */
  private async addWorkAreas(ctx: Ctx, plantId: string, report: { added: string[]; kept: string[] }) {
    const all = await ctx.tx.select({ name: machines.name, plantId: machines.plantId, status: machines.status, operationKinds: machines.operationKinds }).from(machines);
    const ofPlant = all.filter((m) => m.plantId === plantId && m.status === 1);
    for (const area of BASELINE_WORK_AREAS) {
      const missing = area.operations.filter((o) => !ofPlant.some((m) => m.operationKinds.includes(o)));
      if (!missing.length || all.some((m) => m.name.toLowerCase() === area.name.toLowerCase())) {
        report.kept.push(area.name);
        continue;
      }
      await this.machinesSvc.create(ctx, { name: area.name, machineType: WORK_AREA_TYPE, placeKind: 'work_area', operationKinds: missing, plantId }, { platformType: true });
      report.added.push(area.name);
    }
  }

  private async plantOf(ctx: Ctx, given: unknown) {
    const id = given !== undefined && given !== null && given !== '' ? idOf(given, 'plant') : (await mainPlant(ctx))?.plantId;
    if (!id) throw new DomainError('No plant is set up yet', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, name: plants.name }).from(plants).where(and(eq(plants.id, id), eq(plants.status, 1))).limit(1);
    if (!p) throw new DomainError('Plant not found (or not active)', 404);
    return p;
  }
}
