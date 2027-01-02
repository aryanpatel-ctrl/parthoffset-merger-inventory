import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import { machines, operationTypes, plants, qcCheckLists, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { STANDARD_SOURCES } from '../../../modules/masters/domain/standard-values';
import { OperationStandardsService } from '../../../modules/masters/operation-standards.service';
import { OperationTypesService } from '../../../modules/masters/operation-types.service';
import { ProcessMasterService } from '../../../modules/masters/process-master.service';
import { platformId, platformIds } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { readAs, runAs } from '../orders-shared';

type Row = Record<string, unknown>;
const activePlants = (ctx: Ctx) => ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.name));
const FIGURES = ['speedPerHour', 'makeReadyMinutes', 'makeReadyWaste', 'runningWastePct'] as const;

/**
 * The Process Master (owner 2026-11-05; one page since 2026-11-19: Process Types and Operation Standards folded in, in
 * the Master menu): one row per process; a process opened shows all of it: its basics (a process of the factory's own:
 * its name and per side), what it needs before it can start, the machines and job workers that run it, and its standard
 * figures (speed, make-ready, waste) for every plant or one. Saved at once. The machines' rights; the figures are kept
 * under their own right (operationStandard_update), checked by their service
 */
@CompatController('process-master')
export class CompatProcessMasterController {
  constructor(
    private readonly db: DbService,
    private readonly processes: ProcessMasterService,
    private readonly types: OperationTypesService,
    private readonly standards: OperationStandardsService,
  ) {}

  /** Its standard figures, each process's (every plant's first, then each plant's) */
  private async figures(ctx: Ctx) {
    return (await this.standards.list(ctx, {})).map((r) => ({ id: r.id, operation: r.operation, plantId: r.plantId, plantName: r.plantName, speedUnit: r.speedUnit,
      speedPerHour: r.speedPerHour, makeReadyMinutes: r.makeReadyMinutes, makeReadyWaste: r.makeReadyWaste, runningWastePct: r.runningWastePct, source: r.source, notes: r.notes }));
  }

  private async view(ctx: Ctx, opts: { all?: boolean } = {}) {
    const { rows, options } = await this.processes.list(ctx, opts);
    const figures = await this.figures(ctx);
    const own = await ctx.tx.select({ id: operationTypes.id, code: operationTypes.code, jobWorkSends: operationTypes.jobWorkSends, makeReadyReusable: operationTypes.makeReadyReusable, reusableScope: operationTypes.reusableScope, waitMinutes: operationTypes.waitMinutes }).from(operationTypes);
    return {
      // What goes with its job work (owner 2026-12-26): a new job work draft of it starts with these on its challan
      rows: rows.map((r) => ({ ...r, typeId: own.find((o) => o.code === r.code)?.id ?? null, jobWorkSends: own.find((o) => o.code === r.code)?.jobWorkSends ?? [], makeReadyReusable: own.find((o) => o.code === r.code)?.makeReadyReusable ?? false, waitMinutes: own.find((o) => o.code === r.code)?.waitMinutes ?? 0, reusableScope: own.find((o) => o.code === r.code)?.reusableScope ?? 'any', standards: figures.filter((f) => f.operation === r.code) })),
      options: { ...options, plants: await activePlants(ctx), sources: STANDARD_SOURCES },
    };
  }

  private async one(ctx: Ctx, code: string) {
    const row = (await this.view(ctx, { all: true })).rows.find((r) => r.code === code);
    if (!row) throw new DomainError(`There is no process "${code}"`, 404);
    return row;
  }

  /** The list (?all=1: the factory's own inactive ones too), what its form chooses from */
  @Get()
  @RequirePermission('machine_read')
  async list(@Auth() who: Principal, @Query() query: Row) {
    return oldOk('Processes fetched successfully', mongoIds(await readAs(this.db, who, (ctx) => this.view(ctx, { all: query.all === '1' || query.all === 'true' }))));
  }

  @Get(':code')
  @RequirePermission('machine_read')
  async get(@Auth() who: Principal, @Param('code') code: string) {
    return oldOk('Process', mongoIds(await readAs(this.db, who, (ctx) => this.one(ctx, code))));
  }

  /** A process of the factory's own: its name, where it runs, per side (then its form for the rest) */
  @Post()
  @RequirePermission('machine_create')
  async create(@Auth() who: Principal, @Body() body: Row) {
    const made = await runAs(this.db, who, async (ctx) => {
      const t = await this.types.create(ctx, { label: body?.label, stage: body?.stage, perSide: body?.perSide });
      return this.one(ctx, t.code);
    });
    return oldOk(`${made.label} added: choose what it needs and who runs it, then tick it on the SOBs that need it`, mongoIds(made));
  }

  /**
   * Everything of one process, saved at once: its name and per side (the factory's own), its needs, its machines and
   * job workers and where it normally runs, and its standard figures (`standards`: every row kept; a plant's row left
   * out is removed). A section not sent stays
   */
  @Put(':code')
  @RequirePermission('machine_update')
  async save(@Auth() who: Principal, @Param('code') code: string, @Body() body: Row) {
    const saved = await runAs(this.db, who, async (ctx) => {
      const before = await this.one(ctx, code);
      if (!before.builtIn && (body?.label !== undefined || body?.perSide !== undefined)) {
        await this.types.update(ctx, before.typeId as string, { label: body?.label ?? before.label, perSide: body?.perSide ?? before.perSide });
      }
      // A built-in one: its name in the factory's words (owner 2026-11-26)
      if (before.builtIn && body?.label !== undefined) await this.types.setBuiltIn(ctx, code, { label: body.label });
      // ERPNext Operation's description, of any operation (0214: every operation is a row of the master)
      if (body?.description !== undefined && before.typeId) await this.types.update(ctx, before.typeId as string, { description: body.description });
      // ERPNext Operation › Sub Operations: the rows all at once (each { subOperation: a process code, timeInMins, description })
      if (body?.subOperations !== undefined) await this.types.setSubOperations(ctx, code, body.subOperations, body?.reason as string | undefined);
      // What goes with its job work (owner 2026-12-26): the rows all at once (each { description, quantity, unit, mustReturn })
      if (body?.jobWorkSends !== undefined) await this.types.setJobWorkSends(ctx, code, body.jobWorkSends, body?.reason as string | undefined);
      // Its Make Ready may use reusable waste (owner 2027-01-01)
      if (body?.makeReadyReusable !== undefined) await this.types.setMakeReadyReusable(ctx, code, body.makeReadyReusable, body?.reason as string | undefined);
      if (body?.waitMinutes !== undefined) await this.types.setWait(ctx, code, body.waitMinutes, body?.reason as string | undefined);
      if (body?.reusableScope !== undefined) await this.types.setReusableScope(ctx, code, body.reusableScope, body?.reason as string | undefined);
      // ERPNext Operation › Is Corrective Operation
      if (body?.isCorrectiveOperation !== undefined) await this.types.setCorrective(ctx, code, body.isCorrectiveOperation, body?.reason as string | undefined);
      if (['machineIds', 'jobWorkerIds', 'normallyAt', 'needsMaterials', 'needsTools', 'inProcessCheck', 'waitsForPrevious', 'isPress', 'defaultRework', 'qcTemplateId', 'reworkAllowed', 'execution', 'partialTransfer', 'firstPieceCheck', 'firstPieceByQc', 'minTransfer'].some((k) => body?.[k] !== undefined)) {
        const at = (body?.normallyAt ?? before.normallyAt ?? {}) as Row;
        await this.processes.set(ctx, code, {
          needsMaterials: body?.needsMaterials, needsTools: body?.needsTools, inProcessCheck: body?.inProcessCheck, waitsForPrevious: body?.waitsForPrevious, isPress: body?.isPress, defaultRework: body?.defaultRework,
          // Its QC (owner 2026-12-14): the template (blank: none), rework allowed, where it runs, part batches
          qcTemplateId: body?.qcTemplateId === undefined ? undefined : body.qcTemplateId ? await platformId(ctx.tx, qcCheckLists, body.qcTemplateId, 'QC template not found') : null,
          reworkAllowed: body?.reworkAllowed, execution: body?.execution, partialTransfer: body?.partialTransfer, firstPieceCheck: body?.firstPieceCheck, firstPieceByQc: body?.firstPieceByQc, minTransfer: body?.minTransfer,
          machineIds: body?.machineIds === undefined ? before.machines.map((m) => m.id) : await platformIds(ctx.tx, machines, body.machineIds, 'Machine not found'),
          jobWorkerIds: body?.jobWorkerIds === undefined ? before.jobWorkers.map((v) => v.id) : await platformIds(ctx.tx, suppliers, body.jobWorkerIds, 'Job worker not found'),
          normallyAt: {
            kind: at.kind as string,
            id: !at.id ? null : body?.normallyAt === undefined ? at.id as string : await platformId(ctx.tx, at.kind === 'machine' ? machines : suppliers, at.id, 'Not found'),
          },
        });
      }
      if (Array.isArray(body?.standards)) {
        const keep: (string | null)[] = [];
        for (const f of body.standards as Row[]) {
          const plantId = f?.plantId ? await platformId(ctx.tx, plants, f.plantId, 'Plant not found') : null;
          // A row sent with every figure blank is taken off (it is not kept with its old figures)
          if (FIGURES.every((k) => f?.[k] === null || f?.[k] === undefined || f?.[k] === '')) continue;
          keep.push(plantId);
          await this.standards.set(ctx, who, { operation: code, plantId, ...Object.fromEntries(FIGURES.map((k) => [k, f[k] === '' ? null : f[k]])), source: f.source as string | undefined, notes: f.notes as string | null | undefined });
        }
        for (const old of before.standards) if (!keep.includes(old.plantId)) await this.standards.remove(ctx, who, old.id, 'Taken off on the Process Master');
      }
      return this.one(ctx, code);
    });
    return oldOk(`${saved.label} saved`, mongoIds(saved));
  }

  /**
   * A process made inactive (not offered for new work) or active again: the factory's own, or a built-in one taken off
   * the list (owner 2026-11-26; the ones the flow needs stay on)
   */
  @Post(':code/status')
  @HttpCode(200)
  @RequirePermission('machine_update')
  async status(@Auth() who: Principal, @Param('code') code: string, @Body() body: Row) {
    const saved = await runAs(this.db, who, async (ctx) => {
      const before = await this.one(ctx, code);
      if (before.builtIn) {
        const status = Number(body?.status);
        if (status !== 0 && status !== 1) throw new DomainError('The status is 1 (active) or 0 (inactive)', 422);
        await this.types.setBuiltIn(ctx, code, { active: status === 1, reason: body?.reason as string | undefined });
      } else await this.types.setStatus(ctx, before.typeId as string, Number(body?.status), body?.reason as string | undefined);
      return this.one(ctx, code);
    });
    return oldOk(`${saved.label} ${saved.status ? 'is active' : 'is inactive'}`, mongoIds(saved));
  }
}
