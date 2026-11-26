import { Injectable } from '@nestjs/common';
import { realDate } from '../../common/versions';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { mainPlant } from '../../core/org/main-plant';
import { OrgService } from '../../core/org/org.service';
import { departments, machines, plants, suppliers } from '../../db/schema';
import { handCode } from './domain/fields';
import { idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { OperationCatalogue, operationKindOf, operationKindsOf } from './domain/operations';
import { costPerHourOf, hoursPerDayOf, minutesOf, mmOf, percentOf, plateSizeOf, rupeesPerHourOf, sheetSizesOf, speedOf, speedUnitOf, wholeOf } from './domain/production-masters';
import { MasterCodesService } from './master-codes.service';
import { OperationTypesService } from './operation-types.service';

export interface MachineInput {
  serialNumber?: string | null;
  lastCalibratedOn?: unknown;
  calibrationDueOn?: unknown;
  code?: string;
  name?: string;
  machineType?: string | null;
  plateType?: string | null;
  plateLengthMm?: number | string | null;
  plateWidthMm?: number | string | null;
  gripperMm?: number | string | null;
  department?: string | null;
  /** Its department, from the Department master (owner 2026-11-21: never a typed name) */
  departmentId?: string | null;
  /** A real machine, a factory work area, or a job worker's place (owner 2026-11-21: never told by its typed type) */
  placeKind?: 'machine' | 'work_area' | 'job_worker' | string;
  /** The plant it stands in (none given: the main plant); it can't change */
  plantId?: string;
  speedPerHour?: number | string | null;
  /** sheets or pieces (none given: by its type, a pasting machine counts pieces) */
  speedUnit?: string | null;
  makeReadyMinutes?: number | string | null;
  changeOverMinutes?: number | string | null;
  costPerHour?: number | string | null;
  minSheetLengthIn?: number | string | null;
  minSheetWidthIn?: number | string | null;
  maxSheetLengthIn?: number | string | null;
  maxSheetWidthIn?: number | string | null;
  /** The operations it runs (none given on a new machine: its type's usual ones, for the production head to check) */
  operationKinds?: unknown;
  /** A job worker's work centre: the supplier (role job work) whose works run it; none for ours */
  supplierId?: string | null;
  maxColours?: number | string | null;
  makeReadyWasteSheets?: number | string | null;
  runningWastePct?: number | string | null;
  crewSize?: number | string | null;
  labourRatePerHour?: number | string | null;
  capacityHoursPerDay?: number | string | null;
  /** The current machine form's operator, assistant and user list (its users), kept as given (KEPT_OPERATORS) */
  keptOperators?: { operator?: unknown; assistantOperator?: unknown; userList?: unknown };
  reason?: string;
}

/**
 * The current machine form's operator fields (users it picks), kept as given in the extra details so the form shows
 * them again; nothing is made from them. The platform's operators are the shop-floor people (decision 11: no login),
 * who list the work centres they may run
 */
const KEPT_OPERATORS = { operator: 'operator', assistantOperator: 'assistant operator', userList: 'user' } as const;
const keptExtras = (before: unknown, given: MachineInput['keptOperators']): Record<string, string> | null => {
  const out: Record<string, string> = { ...((before ?? {}) as Record<string, string>) };
  if (given) {
    for (const [key, label] of Object.entries(KEPT_OPERATORS)) {
      if (!(key in given)) continue;
      const v = textOf((given as Record<string, unknown>)[key]).slice(0, 100);
      if (v) out[label] = v; else delete out[label];
    }
  }
  return Object.keys(out).length ? out : null;
};

const dateOrNone = (v: unknown, what: string) => (v === undefined || v === null || v === '' ? null : realDate(v, what));
const calibrationOf = (last: unknown, due: unknown) => {
  const lastCalibratedOn = dateOrNone(last, 'The last calibration date');
  const calibrationDueOn = dateOrNone(due, 'The next calibration date');
  if (lastCalibratedOn && calibrationDueOn && calibrationDueOn < lastCalibratedOn) throw new DomainError('The next calibration can\'t be before the last one', 422);
  return { lastCalibratedOn, calibrationDueOn };
};
const FIELDS = ['name', 'machineType', 'plateType', 'plateLengthMm', 'plateWidthMm', 'gripperMm', 'department', 'departmentId', 'serialNumber', 'lastCalibratedOn', 'calibrationDueOn', 'speedPerHour', 'speedUnit',
  'makeReadyMinutes', 'changeOverMinutes', 'costPerHour', 'minSheetLengthIn', 'minSheetWidthIn', 'maxSheetLengthIn', 'maxSheetWidthIn', 'operationKinds', 'outside',
  'supplierId', 'maxColours', 'makeReadyWasteSheets', 'runningWastePct', 'crewSize', 'labourRatePerHour', 'capacityHoursPerDay', 'extraDetails'] as const;
const NUMERIC = ['plateLengthMm', 'plateWidthMm', 'gripperMm', 'makeReadyMinutes', 'changeOverMinutes', 'costPerHour', 'minSheetLengthIn', 'minSheetWidthIn',
  'maxSheetLengthIn', 'maxSheetWidthIn', 'runningWastePct', 'labourRatePerHour', 'capacityHoursPerDay'] as const;
const num = (v: string | null) => (v === null ? null : Number(v));
/** The numeric columns as numbers (the database gives them as text) */
const numbers = <T extends Record<(typeof NUMERIC)[number], string | null>>(row: T) =>
  ({ ...row, ...Object.fromEntries(NUMERIC.map((k) => [k, num(row[k])])) }) as Omit<T, (typeof NUMERIC)[number]> & Record<(typeof NUMERIC)[number], number | null>;
/** The figures as the numeric columns take them */
const asText = (v: Record<(typeof NUMERIC)[number], number | null>) => Object.fromEntries(NUMERIC.map((k) => [k, v[k] === null ? null : String(v[k])])) as Record<(typeof NUMERIC)[number], string | null>;

/**
 * Machines, the work centres of a plant (the current app's Machine master): code, name, type, plate type, the plate
 * size it takes (length × width) and its gripper, both in mm, its department, and its figures: speed per hour in
 * sheets or pieces, make-ready and change-over minutes, cost per hour, and the smallest and largest sheet in inches
 * (owner 2026-11-02). One per name and per code in the tenant; the code by hand or the tenant's pattern (MCH001). A
 * printing plate step takes its plate size from here, a Job Sheet its machine.
 */
@Injectable()
export class MachinesService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly opTypes: OperationTypesService,
  ) {}

  private values(input: MachineInput, kinds: OperationCatalogue) {
    const machineType = optionalText(input.machineType, 'Machine type', 50);
    return {
      name: masterName(input.name, 'A machine'),
      machineType,
      plateType: optionalText(input.plateType, 'Plate type', 50),
      ...plateSizeOf(input.plateLengthMm, input.plateWidthMm),
      gripperMm: mmOf(input.gripperMm, 'The gripper', true),
      department: optionalText(input.department, 'Department', 100),
      serialNumber: optionalText(input.serialNumber, 'Serial number', 100),
      ...calibrationOf(input.lastCalibratedOn, input.calibrationDueOn),
      speedPerHour: speedOf(input.speedPerHour),
      // Its processes say how it counts: one whose processes take pieces counts pieces
      speedUnit: speedUnitOf(input.speedUnit, operationKindsOf(input.operationKinds, kinds).some((k) => kinds.def(k).unitIn === 'Pcs') ? 'pieces' : 'sheets'),
      makeReadyMinutes: minutesOf(input.makeReadyMinutes, 'The make-ready time'),
      changeOverMinutes: minutesOf(input.changeOverMinutes, 'The job change-over time'),
      costPerHour: costPerHourOf(input.costPerHour),
      ...sheetSizesOf(input),
      operationKinds: operationKindsOf(input.operationKinds, kinds),
      maxColours: wholeOf(input.maxColours, 'The most colours in one pass', 1, 12),
      makeReadyWasteSheets: wholeOf(input.makeReadyWasteSheets, 'The make-ready waste (sheets at each plate change)', 0, 100000),
      runningWastePct: percentOf(input.runningWastePct, 'The running waste'),
      crewSize: wholeOf(input.crewSize, 'The crew', 0, 50),
      labourRatePerHour: rupeesPerHourOf(input.labourRatePerHour, 'The labour rate per hour'),
      capacityHoursPerDay: hoursPerDayOf(input.capacityHoursPerDay),
    };
  }

  /** A job worker's work centre: an active supplier with the job work role (none: our own machine) */
  /** Its department from the Department master: an active one (one it had stays when made inactive since); none: null */
  private async departmentOf(ctx: Ctx, given: unknown, had?: string | null): Promise<{ id: string; name: string } | null> {
    const id = typeof given === 'string' ? given.trim() : '';
    if (!id) return null;
    const [d] = await ctx.tx.select({ id: departments.id, name: departments.name, status: departments.status }).from(departments).where(eq(departments.id, id)).limit(1);
    if (!d) throw new DomainError('Department not found', 404);
    if (d.status !== 1 && d.id !== had) throw new DomainError(`Department ${d.name} is inactive`, 422);
    return { id: d.id, name: d.name };
  }

  private async jobWorkerOf(ctx: Ctx, given: unknown): Promise<{ supplierId: string | null; outside: boolean }> {
    if (given === undefined || given === null || given === '') return { supplierId: null, outside: false };
    const id = idOf(given, 'supplier');
    const [s] = await ctx.tx.select({ id: suppliers.id, name: suppliers.name, roles: suppliers.roles, status: suppliers.status }).from(suppliers).where(eq(suppliers.id, id)).limit(1);
    if (!s) throw new DomainError('Supplier not found', 404);
    if (s.status !== 1) throw new DomainError(`${s.name} is inactive`, 422);
    if (!s.roles.includes('job_work')) throw new DomainError(`${s.name} is not a job worker: give the supplier the job work role first`, 422);
    return { supplierId: s.id, outside: true };
  }

  /** A job worker's work centre has the job worker's place at its plant (M0d: what we send there is kept in it) */
  private async placeFor(ctx: Ctx, plantId: string, supplierId: string | null) {
    if (!supplierId) return;
    const [s] = await ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, supplierId));
    await this.org.vendorPlaceOf(ctx, plantId, s);
  }

  /** The plant given (an active plant of the tenant), else the main plant */
  private async plantOf(ctx: Ctx, given: unknown): Promise<string> {
    if (given !== undefined && given !== null && given !== '') {
      const id = idOf(given, 'plant');
      const [p] = await ctx.tx.select({ id: plants.id }).from(plants).where(and(eq(plants.id, id), eq(plants.status, 1))).limit(1);
      if (!p) throw new DomainError('Plant not found (or not active)', 404);
      return p.id;
    }
    const main = await mainPlant(ctx);
    if (!main) throw new DomainError('No plant is set up yet: a machine stands in a plant', 422);
    return main.plantId;
  }

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ code: machines.code, name: machines.name }).from(machines)
      .where(and(sql`lower(${machines.name}) = lower(${name})`, exceptId ? ne(machines.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Machine ${other.code} is already called ${other.name}`, 409);
  }

  private async taken(ctx: Ctx, code: string): Promise<boolean> {
    return (await ctx.tx.select({ id: machines.id }).from(machines).where(eq(machines.code, code)).limit(1)).length > 0;
  }

  async create(ctx: Ctx, input: MachineInput) {
    const kinds = await this.opTypes.catalogue(ctx);
    const v = this.values(input, kinds);
    const worker = await this.jobWorkerOf(ctx, input.supplierId);
    const placeKind = worker.supplierId ? 'job_worker' : input.placeKind === 'work_area' ? 'work_area' : 'machine';
    const dept = await this.departmentOf(ctx, input.departmentId);
    const plantId = await this.plantOf(ctx, input.plantId);
    await this.assertNameFree(ctx, v.name);
    let code: string;
    if (textOf(input.code)) {
      code = handCode(textOf(input.code), 'Machine');
      if (await this.taken(ctx, code)) throw new DomainError(`Machine code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, 'machine', (c) => this.taken(ctx, c));
    }
    const [row] = await ctx.tx.insert(machines).values({
      tenantId: ctx.tenantId, plantId, code, ...v, ...asText(v), ...worker, placeKind, ...(dept ? { departmentId: dept.id, department: dept.name } : {}), extraDetails: keptExtras(null, input.keptOperators), createdBy: ctx.userId,
    }).returning({ id: machines.id });
    await this.audit.record(ctx, { docType: 'MACHINE', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: v.name }, { field: 'plant', from: null, to: plantId }] });
    await this.placeFor(ctx, plantId, worker.supplierId);
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: MachineInput) {
    const kinds = await this.opTypes.catalogue(ctx);
    const before = await this.get(ctx, id);
    if (input.code !== undefined && textOf(input.code).toUpperCase() !== before.code) throw new DomainError('A machine\'s code can\'t change', 422);
    // A plant's Job Sheets and steps name its machines: one standing elsewhere is a new machine
    if (input.plantId !== undefined && input.plantId !== before.plantId) throw new DomainError('A machine\'s plant can\'t change: make the machine in the other plant', 422);
    // The unit follows the type until it is set (sent as it was: kept)
    // The unit follows its processes until it is set (sent as it was: kept)
    const v = this.values({ ...before, ...input, speedUnit: input.speedUnit !== undefined ? input.speedUnit : input.operationKinds !== undefined ? null : before.speedUnit }, kinds);
    const dept = input.departmentId === undefined ? undefined : await this.departmentOf(ctx, input.departmentId, before.departmentId);
    const deptFields = dept === undefined ? { departmentId: before.departmentId } : { department: dept?.name ?? null, departmentId: dept?.id ?? null };
    Object.assign(v, deptFields);
    const worker = input.supplierId === undefined ? { supplierId: before.supplierId, outside: before.outside } : await this.jobWorkerOf(ctx, input.supplierId);
    if (v.name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, v.name, id);
    const extraDetails = keptExtras(before.extraDetails, input.keptOperators);
    const changes = diff(before, { ...before, ...v, ...worker, extraDetails }, [...FIELDS]);
    if (!changes.length) return before;
    await ctx.tx.update(machines).set({ ...v, ...asText(v), ...worker, extraDetails, updatedAt: new Date() }).where(eq(machines.id, id));
    if (worker.supplierId !== before.supplierId) await this.placeFor(ctx, before.plantId, worker.supplierId);
    await this.audit.record(ctx, { docType: 'MACHINE', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** Active (1) or inactive (0): an inactive machine stays on old steps but can't be chosen on new ones */
  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(machines).set({ status: to, updatedAt: new Date() }).where(eq(machines.id, id));
    await this.audit.record(ctx, { docType: 'MACHINE', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(machines).where(eq(machines.id, id)).limit(1);
    if (!row) throw new DomainError('Machine not found', 404);
    const { tenantId: _t, createdBy: _c, ...rest } = row;
    return numbers(rest);
  }

  /**
   * The active machine of this name or code in the plant (spaces and case aside), for a Job Sheet that names its
   * machine as text; null when none is called that; refused when two are
   */
  async byName(ctx: Ctx, name: string | null | undefined, plantId: string) {
    const n = name?.trim();
    if (!n) return null;
    const rows = await ctx.tx.select({ id: machines.id, code: machines.code }).from(machines)
      .where(and(eq(machines.status, 1), eq(machines.plantId, plantId), or(sql`lower(trim(${machines.name})) = lower(${n})`, sql`lower(${machines.code}) = lower(${n})`))).limit(2);
    if (rows.length > 1) throw new DomainError(`Two machines are called ${n} (${rows.map((r) => r.code).join(', ')}): name it by its code`, 422);
    return rows[0] ? this.get(ctx, rows[0].id) : null;
  }

  /**
   * The machine a Job Sheet or Job Card is printed on: by id or by its name or code, an active machine of the
   * document's plant, its name kept as it was then; none sent keeps the document's, empty takes it off. A name no
   * machine has is refused (the data move keeps such a name as text, unlinked, and lists it)
   */
  async forDocument(ctx: Ctx, plantId: string, input: { machineId?: string | null; machineName?: string | null }, before?: { machineId: string | null; machineName: string | null }) {
    if (input.machineId === undefined && input.machineName === undefined) return { machineId: before?.machineId ?? null, machineName: before?.machineName ?? null };
    const byId = input.machineId !== undefined && input.machineId !== null && input.machineId !== '';
    const name = optionalText(input.machineName, 'Machine name', 100);
    if (!byId && !name) return { machineId: null, machineName: null };
    if (byId && before && input.machineId === before.machineId) return { machineId: before.machineId, machineName: before.machineName };
    const machine = byId ? await this.get(ctx, idOf(input.machineId, 'machine')) : await this.byName(ctx, name, plantId);
    if (!machine) throw new DomainError(`No machine is called ${name} in this plant: add it to the machine master, or leave the machine empty`, 422);
    if (machine.plantId !== plantId) throw new DomainError(`${machine.name} stands in another plant`, 422);
    if (machine.status !== 1) throw new DomainError(`${machine.name} is inactive`, 422);
    return { machineId: machine.id, machineName: machine.name };
  }

  async list(ctx: Ctx, query: { q?: string; machineType?: string; plantId?: string; operation?: string; status?: string; page?: string; limit?: string; realOnly?: boolean }) {
    const kinds = await this.opTypes.catalogue(ctx);
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(machines.status, query.status === '0' ? 0 : 1),
      textOf(query.plantId) ? eq(machines.plantId, idOf(query.plantId, 'plant')) : undefined,
      textOf(query.operation) ? sql`${operationKindOf(query.operation, kinds, { forNew: false })} = any(${machines.operationKinds})` : undefined,
      textOf(query.machineType) ? sql`lower(${machines.machineType}) = lower(${textOf(query.machineType)})` : undefined,
      // The Machine master's own list: what the Process Master keeps behind its screen is no machine
      // Real machines only: not a factory work area, not a job worker's place (its kind, never its typed type)
      query.realOnly ? eq(machines.placeKind, 'machine') : undefined,
      q ? or(ilike(machines.code, likeText(q)), ilike(machines.name, likeText(q)), ilike(machines.department, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select({
      id: machines.id, plantId: machines.plantId, code: machines.code, name: machines.name, machineType: machines.machineType, plateType: machines.plateType,
      plateLengthMm: machines.plateLengthMm, plateWidthMm: machines.plateWidthMm, gripperMm: machines.gripperMm, department: machines.department,
      speedPerHour: machines.speedPerHour, speedUnit: machines.speedUnit, makeReadyMinutes: machines.makeReadyMinutes, changeOverMinutes: machines.changeOverMinutes,
      costPerHour: machines.costPerHour, minSheetLengthIn: machines.minSheetLengthIn, minSheetWidthIn: machines.minSheetWidthIn, maxSheetLengthIn: machines.maxSheetLengthIn,
      maxSheetWidthIn: machines.maxSheetWidthIn, operationKinds: machines.operationKinds, outside: machines.outside, supplierId: machines.supplierId,
      maxColours: machines.maxColours, makeReadyWasteSheets: machines.makeReadyWasteSheets, runningWastePct: machines.runningWastePct, crewSize: machines.crewSize,
      labourRatePerHour: machines.labourRatePerHour, capacityHoursPerDay: machines.capacityHoursPerDay, status: machines.status,
    }).from(machines).where(where).orderBy(asc(machines.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(machines).where(where);
    return paged(rows.map(numbers), total, paging);
  }
}
