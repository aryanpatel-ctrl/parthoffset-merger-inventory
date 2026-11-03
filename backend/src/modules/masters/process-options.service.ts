import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { processOptions } from '../../db/schema';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';

export const PROCESS_OPTION_KINDS = { coating: 'Coating', lamination: 'Lamination', binding: 'Binding', pesting: 'Pesting' } as const;
export type ProcessOptionKind = keyof typeof PROCESS_OPTION_KINDS;
/** Every option kind's read right (coating_read, lamination_read …): the readers of production options */
export const OPTION_READ_RIGHTS: string[] = Object.keys(PROCESS_OPTION_KINDS).map((k) => `${k}_read`);

export interface ProcessOptionInput { kind?: string; name?: string; needsPlate?: boolean; reason?: string }

const kindOf = (value: unknown): ProcessOptionKind => {
  if (typeof value !== 'string' || !(value in PROCESS_OPTION_KINDS)) throw new DomainError(`The kind is one of: ${Object.keys(PROCESS_OPTION_KINDS).join(', ')}`, 422);
  return value as ProcessOptionKind;
};

/**
 * The production options an SOB's process is chosen from: coatings, laminations, bindings, pestings (the current
 * app's four small masters, one list here). One per name within its kind. A coating may need its own coating plate
 * (the current app decided it from the name "Drip Off"; here it is said on the coating, and "Drip Off" says yes).
 */
@Injectable()
export class ProcessOptionsService {
  constructor(private readonly audit: AuditService) {}

  private async assertNameFree(ctx: Ctx, kind: ProcessOptionKind, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ name: processOptions.name, status: processOptions.status }).from(processOptions)
      .where(and(eq(processOptions.kind, kind), sql`lower(${processOptions.name}) = lower(${name})`, exceptId ? ne(processOptions.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`${PROCESS_OPTION_KINDS[kind]} ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  async create(ctx: Ctx, input: ProcessOptionInput) {
    const kind = kindOf(input.kind);
    const name = masterName(input.name, `A ${PROCESS_OPTION_KINDS[kind].toLowerCase()}`);
    await this.assertNameFree(ctx, kind, name);
    if (input.needsPlate !== undefined && kind !== 'coating') throw new DomainError('Only a coating may need its own plate', 422);
    const needsPlate = kind === 'coating' && (input.needsPlate ?? /drip\s*off/i.test(name));
    const [row] = await ctx.tx.insert(processOptions).values({ tenantId: ctx.tenantId, kind, name, needsPlate, createdBy: ctx.userId }).returning({ id: processOptions.id });
    await this.audit.record(ctx, { docType: 'PROCESS_OPTION', docId: row.id, action: 'create', changes: [{ field: 'kind', from: null, to: kind }, { field: 'name', from: null, to: name }] });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: ProcessOptionInput) {
    const before = await this.get(ctx, id);
    if (input.kind !== undefined && input.kind !== before.kind) throw new DomainError('An option\'s kind can\'t change: make a new one', 422);
    const name = input.name === undefined ? before.name : masterName(input.name, `A ${PROCESS_OPTION_KINDS[before.kind].toLowerCase()}`);
    if (name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, before.kind, name, id);
    if (input.needsPlate !== undefined && before.kind !== 'coating') throw new DomainError('Only a coating may need its own plate', 422);
    const after = { ...before, name, needsPlate: input.needsPlate ?? before.needsPlate };
    const changes = diff(before, after, ['name', 'needsPlate']);
    if (!changes.length) return before;
    await ctx.tx.update(processOptions).set({ name, needsPlate: after.needsPlate, updatedAt: new Date() }).where(eq(processOptions.id, id));
    await this.audit.record(ctx, { docType: 'PROCESS_OPTION', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (to === 1) await this.assertNameFree(ctx, before.kind, before.name, id);
    await ctx.tx.update(processOptions).set({ status: to, updatedAt: new Date() }).where(eq(processOptions.id, id));
    await this.audit.record(ctx, { docType: 'PROCESS_OPTION', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(processOptions).where(eq(processOptions.id, id)).limit(1);
    if (!row) throw new DomainError('Process option not found', 404);
    return { id: row.id, kind: row.kind as ProcessOptionKind, name: row.name, needsPlate: row.needsPlate, status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }

  /** Active options of a kind by id, for a document choosing them: every id must be one (refused with what is wrong) */
  async activeOfKind(ctx: Ctx, kind: ProcessOptionKind, ids: string[], what: string) {
    if (!ids.length) return [];
    const rows = await ctx.tx.select().from(processOptions).where(inArray(processOptions.id, ids));
    for (const id of ids) {
      const row = rows.find((r) => r.id === id);
      if (!row || row.kind !== kind) throw new DomainError(`${what}: ${id} is not a ${PROCESS_OPTION_KINDS[kind].toLowerCase()}`, 422);
      if (row.status !== 1) throw new DomainError(`${what}: ${row.name} is inactive`, 422);
    }
    return ids.map((id) => rows.find((r) => r.id === id) as (typeof rows)[number]);
  }

  /** Which of these coatings need their own plate (inactive ones too: an SOB keeps what it chose) */
  async needingPlate(ctx: Ctx, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await ctx.tx.select({ id: processOptions.id }).from(processOptions)
      .where(and(inArray(processOptions.id, [...new Set(ids)]), eq(processOptions.kind, 'coating'), eq(processOptions.needsPlate, true)));
    return new Set(rows.map((r) => r.id));
  }

  async list(ctx: Ctx, query: { kind?: string; q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.kind ? eq(processOptions.kind, kindOf(query.kind)) : undefined,
      query.status === 'all' ? undefined : eq(processOptions.status, query.status === '0' ? 0 : 1),
      q ? ilike(processOptions.name, likeText(q)) : undefined,
    );
    const rows = await ctx.tx.select({ id: processOptions.id, kind: processOptions.kind, name: processOptions.name, needsPlate: processOptions.needsPlate, status: processOptions.status })
      .from(processOptions).where(where).orderBy(asc(processOptions.kind), asc(processOptions.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(processOptions).where(where);
    return paged(rows, total, paging);
  }
}
