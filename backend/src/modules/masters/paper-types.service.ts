import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { paperTypes } from '../../db/schema';
import { paperTypeCode } from './domain/categories';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';

export interface PaperTypeInput {
  code?: string | null;
  name?: string;
}

/** Paper types an order is printed on (Art Paper, Maplitho, FBB …): one per name */
@Injectable()
export class PaperTypesService {
  constructor(private readonly audit: AuditService) {}

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ name: paperTypes.name, status: paperTypes.status }).from(paperTypes)
      .where(and(sql`lower(${paperTypes.name}) = lower(${name})`, exceptId ? ne(paperTypes.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Paper type ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  async create(ctx: Ctx, input: PaperTypeInput) {
    const name = masterName(input.name, 'A paper type');
    const code = paperTypeCode(textOf(input.code) || null, name);
    await this.assertNameFree(ctx, name);
    const [row] = await ctx.tx.insert(paperTypes).values({ tenantId: ctx.tenantId, code, name, createdBy: ctx.userId }).returning({ id: paperTypes.id });
    await this.audit.record(ctx, { docType: 'PAPER_TYPE', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: name }] });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: PaperTypeInput & { reason?: string }) {
    const before = await this.get(ctx, id);
    const name = input.name === undefined ? before.name : masterName(input.name, 'A paper type');
    // A new name brings its own code unless one is given (as the current app); otherwise the code stays
    const code = input.code !== undefined ? paperTypeCode(textOf(input.code) || null, name) : (name !== before.name ? paperTypeCode(null, name) : before.code);
    if (name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, name, id);
    const changes = diff(before, { ...before, name, code }, ['name', 'code']);
    if (!changes.length) return before;
    await ctx.tx.update(paperTypes).set({ name, code, updatedAt: new Date() }).where(eq(paperTypes.id, id));
    await this.audit.record(ctx, { docType: 'PAPER_TYPE', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** Active (1) or inactive (0): an inactive paper type stays on its categories and old orders but can't be chosen on new ones */
  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(paperTypes).set({ status: to, updatedAt: new Date() }).where(eq(paperTypes.id, id));
    await this.audit.record(ctx, { docType: 'PAPER_TYPE', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(paperTypes).where(eq(paperTypes.id, id)).limit(1);
    if (!row) throw new DomainError('Paper type not found', 404);
    return { id: row.id, code: row.code, name: row.name, status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  /** Several paper types by id (those of this tenant only: another's are simply not found) */
  async getMany(ctx: Ctx, ids: string[]) {
    if (!ids.length) return [];
    return ctx.tx.select({ id: paperTypes.id, code: paperTypes.code, name: paperTypes.name, status: paperTypes.status }).from(paperTypes).where(inArray(paperTypes.id, ids));
  }

  async list(ctx: Ctx, query: { q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(paperTypes.status, query.status === '0' ? 0 : 1),
      q ? or(ilike(paperTypes.name, likeText(q)), ilike(paperTypes.code, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select({ id: paperTypes.id, code: paperTypes.code, name: paperTypes.name, status: paperTypes.status })
      .from(paperTypes).where(where).orderBy(asc(paperTypes.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(paperTypes).where(where);
    return paged(rows, total, paging);
  }
}
