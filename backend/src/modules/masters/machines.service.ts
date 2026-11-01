import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { machines } from '../../db/schema';
import { handCode } from './domain/fields';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { mmOf, plateSizeOf } from './domain/production-masters';
import { MasterCodesService } from './master-codes.service';

export interface MachineInput {
  code?: string;
  name?: string;
  machineType?: string | null;
  plateType?: string | null;
  plateLengthMm?: number | string | null;
  plateWidthMm?: number | string | null;
  gripperMm?: number | string | null;
  department?: string | null;
  reason?: string;
}

const FIELDS = ['name', 'machineType', 'plateType', 'plateLengthMm', 'plateWidthMm', 'gripperMm', 'department'] as const;
const num = (v: string | null) => (v === null ? null : Number(v));

/**
 * Machines (the current app's Machine master, the part the process steps use): code, name, type, plate type, the
 * plate size it takes (length × width) and its gripper, both in mm, and its department. One per name and per code;
 * the code by hand or the tenant's pattern (MCH001). A printing plate step takes its plate size from here.
 */
@Injectable()
export class MachinesService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
  ) {}

  private values(input: MachineInput) {
    return {
      name: masterName(input.name, 'A machine'),
      machineType: optionalText(input.machineType, 'Machine type', 50),
      plateType: optionalText(input.plateType, 'Plate type', 50),
      ...plateSizeOf(input.plateLengthMm, input.plateWidthMm),
      gripperMm: mmOf(input.gripperMm, 'The gripper', true),
      department: optionalText(input.department, 'Department', 100),
    };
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
    const v = this.values(input);
    await this.assertNameFree(ctx, v.name);
    let code: string;
    if (textOf(input.code)) {
      code = handCode(textOf(input.code), 'Machine');
      if (await this.taken(ctx, code)) throw new DomainError(`Machine code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, 'machine', (c) => this.taken(ctx, c));
    }
    const [row] = await ctx.tx.insert(machines).values({
      tenantId: ctx.tenantId, code, ...v, plateLengthMm: v.plateLengthMm?.toString() ?? null, plateWidthMm: v.plateWidthMm?.toString() ?? null,
      gripperMm: v.gripperMm?.toString() ?? null, createdBy: ctx.userId,
    }).returning({ id: machines.id });
    await this.audit.record(ctx, { docType: 'MACHINE', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: v.name }] });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: MachineInput) {
    const before = await this.get(ctx, id);
    if (input.code !== undefined && textOf(input.code).toUpperCase() !== before.code) throw new DomainError('A machine\'s code can\'t change', 422);
    const v = this.values({ ...before, ...input });
    if (v.name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, v.name, id);
    const changes = diff(before, { ...before, ...v }, [...FIELDS]);
    if (!changes.length) return before;
    await ctx.tx.update(machines).set({
      ...v, plateLengthMm: v.plateLengthMm?.toString() ?? null, plateWidthMm: v.plateWidthMm?.toString() ?? null, gripperMm: v.gripperMm?.toString() ?? null, updatedAt: new Date(),
    }).where(eq(machines.id, id));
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
    return { ...rest, plateLengthMm: num(row.plateLengthMm), plateWidthMm: num(row.plateWidthMm), gripperMm: num(row.gripperMm) };
  }

  /** The active machine of this name or code (a Job Sheet names its machine as text), or null */
  async byName(ctx: Ctx, name: string | null) {
    const n = name?.trim();
    if (!n) return null;
    const [row] = await ctx.tx.select({ id: machines.id }).from(machines)
      .where(and(eq(machines.status, 1), or(sql`lower(${machines.name}) = lower(${n})`, sql`lower(${machines.code}) = lower(${n})`))).limit(1);
    return row ? this.get(ctx, row.id) : null;
  }

  async list(ctx: Ctx, query: { q?: string; machineType?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(machines.status, query.status === '0' ? 0 : 1),
      textOf(query.machineType) ? sql`lower(${machines.machineType}) = lower(${textOf(query.machineType)})` : undefined,
      q ? or(ilike(machines.code, `%${q}%`), ilike(machines.name, `%${q}%`), ilike(machines.department, `%${q}%`)) : undefined,
    );
    const rows = await ctx.tx.select({
      id: machines.id, code: machines.code, name: machines.name, machineType: machines.machineType, plateType: machines.plateType, plateLengthMm: machines.plateLengthMm,
      plateWidthMm: machines.plateWidthMm, gripperMm: machines.gripperMm, department: machines.department, status: machines.status,
    }).from(machines).where(where).orderBy(asc(machines.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(machines).where(where);
    return paged(rows.map((r) => ({ ...r, plateLengthMm: num(r.plateLengthMm), plateWidthMm: num(r.plateWidthMm), gripperMm: num(r.gripperMm) })), total, paging);
  }
}
