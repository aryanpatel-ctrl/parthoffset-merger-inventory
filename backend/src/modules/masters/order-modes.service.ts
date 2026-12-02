import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { orderModes } from '../../db/schema';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { STANDARD_ORDER_MODES } from './domain/order-modes';

/** How an order reaches the factory (Courier, EMail, Physical, Whatsapp …): one per name */
@Injectable()
export class OrderModesService {
  constructor(private readonly audit: AuditService) {}

  private async findByName(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: orderModes.id, name: orderModes.name, status: orderModes.status }).from(orderModes)
      .where(and(sql`lower(${orderModes.name}) = lower(${name})`, exceptId ? ne(orderModes.id, exceptId) : undefined)).limit(1);
    return other;
  }

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const other = await this.findByName(ctx, name, exceptId);
    if (other) throw new DomainError(`Order mode ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  async create(ctx: Ctx, input: { name?: string }) {
    const name = masterName(input.name, 'An order mode');
    await this.assertNameFree(ctx, name);
    const [row] = await ctx.tx.insert(orderModes).values({ tenantId: ctx.tenantId, name, createdBy: ctx.userId }).returning({ id: orderModes.id });
    await this.audit.record(ctx, { docType: 'ORDER_MODE', docId: row.id, action: 'create', changes: [{ field: 'name', from: null, to: name }] });
    return this.get(ctx, row.id);
  }

  /**
   * The standard order modes a tenant starts with, added where missing (a mode of the same name, active or not, is
   * left as it is): run when a tenant is set up, and by test mode
   */
  async addStandard(ctx: Ctx) {
    for (const name of STANDARD_ORDER_MODES) {
      if (!(await this.findByName(ctx, name))) await this.create(ctx, { name });
    }
    return this.list(ctx, { status: 'all', limit: '200' });
  }

  async update(ctx: Ctx, id: string, input: { name?: string; reason?: string }) {
    const before = await this.get(ctx, id);
    const name = input.name === undefined ? before.name : masterName(input.name, 'An order mode');
    if (name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, name, id);
    const changes = diff(before, { ...before, name }, ['name']);
    if (!changes.length) return before;
    await ctx.tx.update(orderModes).set({ name, updatedAt: new Date() }).where(eq(orderModes.id, id));
    await this.audit.record(ctx, { docType: 'ORDER_MODE', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(orderModes).set({ status: to, updatedAt: new Date() }).where(eq(orderModes.id, id));
    await this.audit.record(ctx, { docType: 'ORDER_MODE', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(orderModes).where(eq(orderModes.id, id)).limit(1);
    if (!row) throw new DomainError('Order mode not found', 404);
    return { id: row.id, name: row.name, status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  /** Several order modes by id, in one read (one that is gone is left out) */
  async getMany(ctx: Ctx, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const rows = await ctx.tx.select().from(orderModes).where(inArray(orderModes.id, unique));
    return rows.map((row) => ({ id: row.id, name: row.name, status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt }));
  }

  async list(ctx: Ctx, query: { q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(orderModes.status, query.status === '0' ? 0 : 1),
      q ? ilike(orderModes.name, likeText(q)) : undefined,
    );
    const rows = await ctx.tx.select({ id: orderModes.id, name: orderModes.name, status: orderModes.status })
      .from(orderModes).where(where).orderBy(asc(orderModes.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(orderModes).where(where);
    return paged(rows, total, paging);
  }
}
