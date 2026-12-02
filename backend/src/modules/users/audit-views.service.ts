import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { idOf, textOf } from '../../common/fields';
import { actionFilter, AuditScope, dayRange, docTypeFilter, RECORD_NAMES } from './domain/audit-views';

export interface ChangeQuery {
  docType?: string;
  docId?: string;
  userId?: string;
  /** One action, or several ("update,transition", a list) */
  action?: string | string[];
  from?: string;
  to?: string;
  q?: string;
  page?: string;
  limit?: string;
}

type ChangeRow = {
  id: string;
  at: Date;
  action: string;
  doc_type: string;
  doc_id: string;
  is_document: boolean;
  number: string | null;
  record_name: string | null;
  changes: { field: string; from: unknown; to: unknown }[];
  reason: string | null;
  user_id: string | null;
  user_name: string | null;
  user_login: string | null;
  impersonated_by: string | null;
  imp_name: string | null;
  imp_login: string | null;
};

/** The name of a record that is not a business document (users, roles, masters …), from its own table */
const recordName = sql.join([
  sql`case c.doc_type`,
  ...Object.entries(RECORD_NAMES).map(([type, r]) => sql`when ${type} then (select x.${sql.identifier(r.column)}::text from ${sql.identifier(r.table)} x where x.id = c.doc_id)`),
  sql`end`,
], sql` `);

const FROM = sql`from change_log c
  left join documents d on d.id = c.doc_id
  left join users u on u.id = c.user_id
  left join users iu on iu.id = c.impersonated_by`;

/**
 * "Who changed what": the change documents (change_log, written by the core in each change's own transaction) read by
 * document type, document, user, action, local days and words, a page at a time, newest first; one change; the
 * document types in the log; counts for a period. Dates are the tenant's local days (setting masters.time_zone).
 * Only reads: nothing here writes. Whose changes are read is the caller's scope (domain/audit-views): 'own' adds
 * "made by me" to every query, so no filter widens it. (The current app's audit-log list, its detail, document
 * history, user and module activity, module list and statistics, from the platform's change documents.)
 */
@Injectable()
export class AuditViewsService {
  constructor(
    private readonly settings: SettingsService,
    private readonly types: DocumentTypeRegistry,
  ) {}

  private async conditions(ctx: Ctx, scope: AuditScope, query: ChangeQuery & { id?: string }): Promise<SQL[]> {
    const out: SQL[] = [];
    if (scope === 'own') out.push(ctx.userId ? sql`c.user_id = ${ctx.userId}` : sql`false`);
    if (query.id) out.push(sql`c.id = ${idOf(query.id, 'change')}`);
    const docType = docTypeFilter(query.docType);
    if (docType) out.push(sql`c.doc_type = ${docType}`);
    if (query.docId) out.push(sql`c.doc_id = ${idOf(query.docId, 'document')}`);
    if (query.userId) out.push(sql`c.user_id = ${idOf(query.userId, 'user')}`);
    const actions = actionFilter(query.action);
    if (actions) out.push(sql`c.action in ${actions}`);
    const { from, to } = dayRange(query.from, query.to);
    if (from || to) {
      const tz = (await this.settings.get<string>(ctx, 'masters.time_zone')).value;
      if (from) out.push(sql`c.at >= (${from}::date)::timestamp at time zone ${tz}`);
      if (to) out.push(sql`c.at < ((${to}::date + 1)::timestamp) at time zone ${tz}`);
    }
    const q = textOf(query.q);
    if (q) {
      const like = `%${q.slice(0, 100).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      out.push(sql`(c.reason ilike ${like} or d.number ilike ${like} or c.doc_type ilike ${like} or u.name ilike ${like} or u.user_name ilike ${like})`);
    }
    return out;
  }

  private where(conds: SQL[]): SQL {
    return conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``;
  }

  /** A business document without its number yet (a draft PO): "Draft PO" */
  private draftLabel(docType: string): string | null {
    return this.types.has(docType) ? `Draft ${this.types.get(docType).label}` : null;
  }

  private shape(r: ChangeRow) {
    return {
      id: r.id,
      at: new Date(r.at),
      action: r.action,
      docType: r.doc_type,
      docId: r.doc_id,
      number: r.number,
      // What the record is called: its number, else its name, else "Draft <type>"
      label: r.number ?? r.record_name ?? (r.is_document ? this.draftLabel(r.doc_type) : null),
      changes: r.changes,
      changedFields: r.changes.map((c) => c.field),
      reason: r.reason,
      user: r.user_id ? { id: r.user_id, name: r.user_name, userName: r.user_login } : null,
      impersonatedBy: r.impersonated_by ? { id: r.impersonated_by, name: r.imp_name, userName: r.imp_login } : null,
    };
  }

  private rows(ctx: Ctx, where: SQL, page: { limit: number; offset: number }) {
    return ctx.tx.execute<ChangeRow>(sql`
      select c.id, c.at, c.action, c.doc_type, c.doc_id, d.id is not null as is_document, d.number, ${recordName} as record_name,
        c.changes, c.reason, c.user_id, u.name as user_name, u.user_name as user_login,
        c.impersonated_by, iu.name as imp_name, iu.user_name as imp_login
      ${FROM} ${where}
      order by c.seq desc
      limit ${page.limit} offset ${page.offset}`);
  }

  /** The change documents matching, newest first, a page at a time (the answer shape of every list) */
  async list(ctx: Ctx, scope: AuditScope, query: ChangeQuery) {
    const paging = parsePaging(query);
    const where = this.where(await this.conditions(ctx, scope, query));
    const res = await this.rows(ctx, where, paging);
    const count = await ctx.tx.execute<{ total: number }>(sql`select count(*)::int as total ${FROM} ${where}`);
    return paged(res.rows.map((r) => this.shape(r)), count.rows[0].total, paging);
  }

  /** One change document (the current app's audit-log detail); one outside the caller's scope is not found */
  async one(ctx: Ctx, scope: AuditScope, id: string) {
    const res = await this.rows(ctx, this.where(await this.conditions(ctx, scope, { id })), { limit: 1, offset: 0 });
    if (!res.rows.length) throw new DomainError('Change not found', 404);
    return this.shape(res.rows[0]);
  }

  /** Counts for a period: in all, by action, the ten document types and the ten users with the most changes */
  async statistics(ctx: Ctx, query: { from?: string; to?: string }) {
    const where = this.where(await this.conditions(ctx, 'all', { from: query.from, to: query.to }));
    const from = sql`from change_log c left join users u on u.id = c.user_id`;
    // One after the other: the queries share the request's transaction (one connection)
    const total = await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n ${from} ${where}`);
    const byAction = await ctx.tx.execute<{ action: string; n: number }>(sql`select c.action, count(*)::int as n ${from} ${where} group by c.action order by n desc, c.action`);
    const byDocType = await ctx.tx.execute<{ doc_type: string; n: number }>(sql`
      select c.doc_type, count(*)::int as n ${from} ${where} group by c.doc_type order by n desc, c.doc_type limit 10`);
    const byUser = await ctx.tx.execute<{ user_id: string | null; name: string | null; user_name: string | null; n: number }>(sql`
      select c.user_id, u.name, u.user_name, count(*)::int as n ${from} ${where} group by c.user_id, u.name, u.user_name order by n desc, u.name nulls last limit 10`);
    return {
      total: total.rows[0].n,
      byAction: Object.fromEntries(byAction.rows.map((r) => [r.action, r.n])),
      byDocType: byDocType.rows.map((r) => ({ docType: r.doc_type, count: r.n })),
      // A change with no user was made by the system (an event handler, a migration)
      byUser: byUser.rows.map((r) => ({ userId: r.user_id, name: r.user_id ? r.name : 'The system', userName: r.user_name, count: r.n })),
    };
  }

  /** The document types that have change documents in the caller's scope (for the filter), with how many and the latest */
  async docTypes(ctx: Ctx, scope: AuditScope) {
    const where = this.where(await this.conditions(ctx, scope, {}));
    const res = await ctx.tx.execute<{ doc_type: string; n: number; last_at: Date }>(sql`
      select c.doc_type, count(*)::int as n, max(c.at) as last_at from change_log c ${where} group by c.doc_type order by c.doc_type`);
    return res.rows.map((r) => ({
      docType: r.doc_type, label: this.types.has(r.doc_type) ? this.types.get(r.doc_type).label : null, count: r.n, lastAt: new Date(r.last_at),
    }));
  }
}
