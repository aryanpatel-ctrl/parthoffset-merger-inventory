import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, getTableName, ilike, ne, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { departments, designations, users } from '../../db/schema';
import { idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';

export interface NamedMasterInput {
  name?: unknown;
  reason?: unknown;
}

// Departments and designations have the same columns: one implementation for both
type Table = typeof departments;

/**
 * A tenant-wide list of names people are filed under (departments, designations): one per name (spaces and case
 * aside; the current app does not check), active or inactive. An inactive one stays on its users but can't be
 * chosen for a user again.
 */
class NamedMasters {
  constructor(
    private readonly audit: AuditService,
    private readonly t: Table,
    private readonly what: { label: string; docType: string; userColumn: typeof users.departmentId },
  ) {}

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ name: this.t.name, status: this.t.status }).from(this.t)
      .where(and(sql`lower(${this.t.name}) = lower(${name})`, exceptId ? ne(this.t.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`${this.what.label} ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  async create(ctx: Ctx, input: NamedMasterInput) {
    const name = masterName(input.name, `A ${this.what.label.toLowerCase()}`);
    await this.assertNameFree(ctx, name);
    const [row] = await ctx.tx.insert(this.t).values({ tenantId: ctx.tenantId, name, createdBy: ctx.userId }).returning({ id: this.t.id });
    await this.audit.record(ctx, { docType: this.what.docType, docId: row.id, action: 'create', changes: [{ field: 'name', from: null, to: name }] });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: NamedMasterInput) {
    const before = await this.get(ctx, id);
    if (input.name === undefined) return before;
    const name = masterName(input.name, `A ${this.what.label.toLowerCase()}`);
    if (name === before.name) return before;
    if (name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, name, id);
    await ctx.tx.update(this.t).set({ name, updatedAt: new Date() }).where(eq(this.t.id, id));
    await this.audit.record(ctx, { docType: this.what.docType, docId: id, action: 'update', changes: [{ field: 'name', from: before.name, to: name }], reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(this.t).set({ status: to, updatedAt: new Date() }).where(eq(this.t.id, id));
    await this.audit.record(ctx, { docType: this.what.docType, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(this.t).where(eq(this.t.id, id)).limit(1);
    if (!row) throw new DomainError(`${this.what.label} not found`, 404);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(users).where(and(eq(this.what.userColumn, id), eq(users.status, 1)));
    return { id: row.id, name: row.name, status: row.status, activeUsers: n, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  /** One to give a user: of this tenant (another's is not found) and active */
  async usable(ctx: Ctx, value: unknown): Promise<{ id: string; name: string }> {
    const id = idOf(value, this.what.label.toLowerCase());
    const [row] = await ctx.tx.select({ id: this.t.id, name: this.t.name, status: this.t.status }).from(this.t).where(eq(this.t.id, id)).limit(1);
    if (!row) throw new DomainError(`${this.what.label} not found`, 404);
    if (row.status !== 1) throw new DomainError(`${this.what.label} ${row.name} is inactive`, 422);
    return { id: row.id, name: row.name };
  }

  async list(ctx: Ctx, query: { q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(this.t.status, query.status === '0' ? 0 : 1),
      q ? ilike(this.t.name, likeText(q)) : undefined,
    );
    // The table named in full: in a select from one table drizzle leaves its columns unqualified (u.id would be compared)
    const activeUsers = sql<number>`(select count(*)::int from users u where u.${sql.identifier(this.what.userColumn.name)} = ${sql.identifier(getTableName(this.t))}.id and u.status = 1)`;
    const rows = await ctx.tx.select({ id: this.t.id, name: this.t.name, status: this.t.status, activeUsers, createdAt: this.t.createdAt, updatedAt: this.t.updatedAt })
      .from(this.t).where(where).orderBy(asc(this.t.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(this.t).where(where);
    return paged(rows, total, paging);
  }
}

/** Departments (the current app's department master; rights department_*) */
@Injectable()
export class DepartmentsService extends NamedMasters {
  constructor(audit: AuditService) {
    super(audit, departments, { label: 'Department', docType: 'DEPARTMENT', userColumn: users.departmentId });
  }
}

/** Designations (the current app's designation master; rights designation_*) */
@Injectable()
export class DesignationsService extends NamedMasters {
  constructor(audit: AuditService) {
    super(audit, designations as unknown as Table, { label: 'Designation', docType: 'DESIGNATION', userColumn: users.designationId as unknown as typeof users.departmentId });
  }
}
