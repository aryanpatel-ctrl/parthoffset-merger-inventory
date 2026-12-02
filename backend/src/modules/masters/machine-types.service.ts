import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { machines, machineTypes } from '../../db/schema';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { ADD_TYPED_VALUES } from './domain/item-attributes';

export interface MachineTypeInput { code?: unknown; name?: unknown; workingHoursPerDay?: unknown; description?: unknown; reason?: unknown }
export type MachineTypeRow = {
  id: string; code: string; name: string; workingHoursPerDay: number | null; description: string | null; status: number; machines: number; createdAt: Date; updatedAt: Date;
};

const TYPE = 'MACHINE_TYPE';
/** A machine type's code: capitals, digits, _ or -, up to 20 (made from its name when not given: "Die cutting" → DIE_CUTTING) */
export const MACHINE_TYPE_CODE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;
export const machineTypeCodeOf = (name: string): string => name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'TYPE';
const hoursOf = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 24 || Math.round(n * 100) !== n * 100) throw new DomainError('Working hours a day are more than 0 and at most 24 (up to 2 decimals)', 422);
  return n;
};

/**
 * Master › Workstation Types (report 2026-12-01 item 10; ERPNext: Workstation Type; 0215): Printing machine, Die cutting
 * machine, Work area, Job worker … A code once per company (never changes), a name once however cased, the hours such
 * a machine usually works a day (a new machine of the type without its own starts with them) and words. No rate (owner
 * rule: no cost on manufacturing). Made inactive, never deleted: the machines that have it keep it, no new machine takes
 * it. Rights at the routes: machineType_read, _create, _update
 */
@Injectable()
export class MachineTypesService {
  constructor(private readonly audit: AuditService, private readonly settings: SettingsService) {}

  private async rows(ctx: Ctx, ids?: string[]): Promise<MachineTypeRow[]> {
    const found = await ctx.tx.select({
      id: machineTypes.id, code: machineTypes.code, name: machineTypes.name, workingHoursPerDay: machineTypes.workingHoursPerDay, description: machineTypes.description,
      status: machineTypes.status, createdAt: machineTypes.createdAt, updatedAt: machineTypes.updatedAt,
      machines: sql<number>`(select count(*)::int from machines m where m.tenant_id = ${qualified(machineTypes.tenantId)} and m.machine_type_id = ${qualified(machineTypes.id)})`,
    }).from(machineTypes).where(ids ? inArray(machineTypes.id, ids) : undefined).orderBy(asc(sql`lower(${machineTypes.name})`));
    return found.map((r) => ({ ...r, workingHoursPerDay: r.workingHoursPerDay === null ? null : Number(r.workingHoursPerDay) }));
  }

  async get(ctx: Ctx, id: string): Promise<MachineTypeRow> {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('Workstation Type not found', 404);
    return row;
  }

  async list(ctx: Ctx, query: { statuses?: number[]; q?: unknown } = {}) {
    const q = textOf(query.q).toLowerCase();
    return (await this.rows(ctx))
      .filter((r) => !query.statuses?.length || query.statuses.includes(r.status))
      .filter((r) => !q || r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q));
  }

  /** Its machines (ERPNext: a Workstation Type's Workstations), active ones first */
  async machinesOf(ctx: Ctx, id: string) {
    return ctx.tx.select({ id: machines.id, code: machines.code, name: machines.name, placeKind: machines.placeKind, status: machines.status }).from(machines)
      .where(eq(machines.machineTypeId, id)).orderBy(desc(machines.status), asc(machines.name));
  }

  /** The active ones for the Machine form's box: id, code, name, hours */
  async options(ctx: Ctx) {
    return (await this.rows(ctx)).filter((r) => r.status === 1).map((r) => ({ id: r.id, code: r.code, name: r.name, workingHoursPerDay: r.workingHoursPerDay }));
  }

  /**
   * The type a machine takes: by id (an active one, or the one it already has), or by its name or code as typed (any
   * case). A typed name the master lacks is added (setting masters.add_typed_values, on by default; `platform`: the
   * platform's own places, Work area and Job worker, always), else refused. Undefined: neither given (the machine keeps
   * its own); null or blank: none
   */
  async resolve(ctx: Ctx, given: { id?: unknown; name?: unknown }, keep: string | null, opts: { platform?: boolean } = {})
    : Promise<{ id: string; name: string; workingHoursPerDay: number | null } | null | undefined> {
    const sure = (r: { id: string; name: string; status: number; workingHoursPerDay: string | null }) => {
      if (r.status !== 1 && r.id !== keep) throw new DomainError(`Workstation Type ${r.name} is inactive in Master › Workstation Types: choose an active one`, 422);
      return { id: r.id, name: r.name, workingHoursPerDay: r.workingHoursPerDay === null ? null : Number(r.workingHoursPerDay) };
    };
    const cols = { id: machineTypes.id, name: machineTypes.name, status: machineTypes.status, workingHoursPerDay: machineTypes.workingHoursPerDay };
    if (given.id !== undefined && given.id !== null && given.id !== '') {
      const [r] = typeof given.id === 'string' ? await ctx.tx.select(cols).from(machineTypes).where(sql`${machineTypes.id}::text = ${given.id}`).limit(1) : [];
      if (!r) throw new DomainError('Workstation Type not found in Master › Workstation Types', 404);
      return sure(r);
    }
    if (given.name === undefined) return given.id === null || given.id === '' ? null : undefined;
    const name = textOf(given.name).replace(/\s+/g, ' ');
    if (!name) return null;
    const [r] = await ctx.tx.select(cols).from(machineTypes)
      .where(sql`lower(${machineTypes.name}) = lower(${name}) or ${machineTypes.code} = upper(${name})`)
      .orderBy(sql`lower(${machineTypes.name}) = lower(${name}) desc`).limit(1);
    if (r) return sure(r);
    if (!opts.platform && !(await this.settings.get<boolean>(ctx, ADD_TYPED_VALUES)).value) throw new DomainError(`Workstation Type ${name} is not in Master › Workstation Types: add it there first`, 422);
    const made = await this.create(ctx, { name, reason: 'Typed on a machine' });
    return { id: made.id, name: made.name, workingHoursPerDay: made.workingHoursPerDay };
  }

  private async assertFree(ctx: Ctx, code: string, name: string, exceptId?: string) {
    const others = await ctx.tx.select({ id: machineTypes.id, code: machineTypes.code, name: machineTypes.name, status: machineTypes.status }).from(machineTypes)
      .where(sql`${machineTypes.code} = ${code} or lower(${machineTypes.name}) = lower(${name})`);
    const other = others.find((o) => o.id !== exceptId);
    if (other) throw new DomainError(`Workstation Type ${other.name} (${other.code}) already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  /** A free code from a name: DIE_CUTTING, else DIE_CUTTING_2 … */
  private async freeCode(ctx: Ctx, name: string): Promise<string> {
    const base = machineTypeCodeOf(name);
    const taken = async (c: string) => (await ctx.tx.select({ id: machineTypes.id }).from(machineTypes).where(eq(machineTypes.code, c)).limit(1)).length > 0;
    let code = base;
    for (let n = 2; await taken(code); n += 1) code = `${base.slice(0, 16)}_${n}`;
    return code;
  }

  async create(ctx: Ctx, input: MachineTypeInput) {
    const name = masterName(input.name, 'A machine type', 60);
    const code = textOf(input.code) ? textOf(input.code).toUpperCase() : await this.freeCode(ctx, name);
    if (!MACHINE_TYPE_CODE.test(code)) throw new DomainError(`A machine type's code is capitals, digits, _ or -, up to 20 ("${code}")`, 422);
    await this.assertFree(ctx, code, name);
    const workingHoursPerDay = hoursOf(input.workingHoursPerDay);
    const [row] = await ctx.tx.insert(machineTypes).values({
      tenantId: ctx.tenantId, code, name, workingHoursPerDay: workingHoursPerDay === null ? null : String(workingHoursPerDay),
      description: optionalText(input.description, 'Description', 500), createdBy: ctx.userId,
    }).returning({ id: machineTypes.id });
    await this.audit.record(ctx, {
      docType: TYPE, docId: row.id, action: 'create', reason: optionalText(input.reason, 'Reason'),
      changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: name }, ...(workingHoursPerDay === null ? [] : [{ field: 'workingHoursPerDay', from: null, to: workingHoursPerDay }])],
    });
    return this.get(ctx, row.id);
  }

  /** Its name, hours and words; its code stays */
  async update(ctx: Ctx, id: string, input: MachineTypeInput) {
    const before = await this.get(ctx, id);
    if (input.code !== undefined && textOf(input.code).toUpperCase() !== before.code) throw new DomainError(`The code stays ${before.code}: for another type, add a new one`, 422);
    const after = {
      ...before,
      name: input.name === undefined ? before.name : masterName(input.name, 'A machine type', 60),
      workingHoursPerDay: input.workingHoursPerDay === undefined ? before.workingHoursPerDay : hoursOf(input.workingHoursPerDay),
      description: input.description === undefined ? before.description : optionalText(input.description, 'Description', 500),
    };
    if (after.name.toLowerCase() !== before.name.toLowerCase()) await this.assertFree(ctx, before.code, after.name, id);
    const changes = diff(before, after, ['name', 'workingHoursPerDay', 'description']);
    if (!changes.length) return before;
    await ctx.tx.update(machineTypes).set({
      name: after.name, workingHoursPerDay: after.workingHoursPerDay === null ? null : String(after.workingHoursPerDay), description: after.description, updatedAt: new Date(),
    }).where(eq(machineTypes.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(machineTypes).set({ status: to, updatedAt: new Date() }).where(and(eq(machineTypes.id, id)));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }
}
