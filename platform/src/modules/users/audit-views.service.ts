import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { idOf, textOf } from '../masters/domain/fields';

export interface ChangeQuery {
  docType?: string;
  docId?: string;
  userId?: string;
  action?: string;
  from?: string;
  to?: string;
  q?: string;
  page?: string;
  limit?: string;
}

const ACTIONS = ['create', 'update', 'transition', 'cancel', 'delete', 'impersonate'];

/** A date of a range, YYYY-MM-DD, a real day */
const dayOf = (value: unknown, what: string): string | null => {
  const text = textOf(value);
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) !== text) throw new DomainError(`${what} is a date YYYY-MM-DD ("${text}")`, 422);
  return text;
};

type ChangeRow = {
  id: string;
  seq: number;
  at: Date;
  action: string;
  doc_type: string;
  doc_id: string;
  number: string | null;
  label: string | null;
  changes: { field: string; from: unknown; to: unknown }[];
  reason: string | null;
  user_id: string | null;
  user_name: string | null;
  user_login: string | null;
  impersonated_by: string | null;
  imp_name: string | null;
  imp_login: string | null;
};

/**
 * "Who changed what": reading the change documents (change_log) by document, by user, by document type and dates, a
 * page at a time, newest first; and counts for a period. Dates are the tenant's local days (setting masters.time_zone).
 * Only reads: nothing here writes. (The current app's audit-log list, document history, user activity and
 * statistics, from the platform's change documents.)
 */
@Injectable()
export class AuditViewsService {
  constructor(private readonly settings: SettingsService) {}

  private async conditions(ctx: Ctx, query: ChangeQuery): Promise<SQL[]> {
    const out: SQL[] = [];
    const docType = textOf(query.docType);
    if (docType) out.push(sql`c.doc_type = ${docType.toUpperCase()}`);
    if (query.docId) out.push(sql`c.doc_id = ${idOf(query.docId, 'document')}`);
    if (query.userId) out.push(sql`c.user_id = ${idOf(query.userId, 'user')}`);
    const action = textOf(query.action).toLowerCase();
    if (action) {
      if (!ACTIONS.includes(action)) throw new DomainError(`The action is one of: ${ACTIONS.join(', ')}`, 422);
      out.push(sql`c.action = ${action}`);
    }
    const from = dayOf(query.from, 'From');
    const to = dayOf(query.to, 'To');
    if (from && to && from > to) throw new DomainError(`From (${from}) is after To (${to})`, 422);
    if (from || to) {
      const tz = (await this.settings.get<string>(ctx, 'masters.time_zone')).value;
      if (from) out.push(sql`c.at >= (${from}::date)::timestamp at time zone ${tz}`);
      if (to) out.push(sql`c.at < ((${to}::date + 1)::timestamp) at time zone ${tz}`);
    }
    const q = textOf(query.q);
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      out.push(sql`(c.reason ilike ${like} or d.number ilike ${like} or u.name ilike ${like} or u.user_name ilike ${like})`);
    }
    return out;
  }

  private where(conds: SQL[]): SQL {
    return conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``;
  }

  /** The change documents matching, newest first, a page at a time (the answer shape of every list) */
  async list(ctx: Ctx, query: ChangeQuery) {
    const paging = parsePaging(query);
    const where = this.where(await this.conditions(ctx, query));
    const from = sql`from change_log c
      left join documents d on d.id = c.doc_id
      left join users u on u.id = c.user_id
      left join users iu on iu.id = c.impersonated_by`;
    const res = await ctx.tx.execute<ChangeRow>(sql`
      select c.id, c.seq, c.at, c.action, c.doc_type, c.doc_id, d.number, c.changes, c.reason,
        case c.doc_type
          when 'USER' then (select x.user_name from users x where x.id = c.doc_id)
          when 'ROLE' then (select x.name from roles x where x.id = c.doc_id)
          when 'DEPARTMENT' then (select x.name from departments x where x.id = c.doc_id)
          when 'DESIGNATION' then (select x.name from designations x where x.id = c.doc_id)
        end as label,
        c.user_id, u.name as user_name, u.user_name as user_login, c.impersonated_by, iu.name as imp_name, iu.user_name as imp_login
      ${from} ${where}
      order by c.seq desc
      limit ${paging.limit} offset ${paging.offset}`);
    const count = await ctx.tx.execute<{ total: number }>(sql`select count(*)::int as total ${from} ${where}`);
    return paged(res.rows.map((r) => ({
      id: r.id,
      at: new Date(r.at),
      action: r.action,
      docType: r.doc_type,
      docId: r.doc_id,
      number: r.number ?? r.label ?? null,
      changes: r.changes,
      changedFields: r.changes.map((c) => c.field),
      reason: r.reason,
      user: r.user_id ? { id: r.user_id, name: r.user_name, userName: r.user_login } : null,
      impersonatedBy: r.impersonated_by ? { id: r.impersonated_by, name: r.imp_name, userName: r.imp_login } : null,
    })), count.rows[0].total, paging);
  }

  /** Counts for a period: in all, by action, the ten document types and the ten users with the most changes */
  async statistics(ctx: Ctx, query: { from?: string; to?: string }) {
    const where = this.where(await this.conditions(ctx, { from: query.from, to: query.to }));
    const from = sql`from change_log c left join users u on u.id = c.user_id left join documents d on d.id = c.doc_id`;
    const [total, byAction, byDocType, byUser] = await Promise.all([
      ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n ${from} ${where}`),
      ctx.tx.execute<{ action: string; n: number }>(sql`select c.action, count(*)::int as n ${from} ${where} group by c.action order by n desc, c.action`),
      ctx.tx.execute<{ doc_type: string; n: number }>(sql`select c.doc_type, count(*)::int as n ${from} ${where} group by c.doc_type order by n desc, c.doc_type limit 10`),
      ctx.tx.execute<{ user_id: string | null; name: string | null; user_name: string | null; n: number }>(sql`
        select c.user_id, u.name, u.user_name, count(*)::int as n ${from} ${where} group by c.user_id, u.name, u.user_name order by n desc, u.name limit 10`),
    ]);
    return {
      total: total.rows[0].n,
      byAction: Object.fromEntries(byAction.rows.map((r) => [r.action, r.n])),
      byDocType: byDocType.rows.map((r) => ({ docType: r.doc_type, count: r.n })),
      byUser: byUser.rows.map((r) => ({ userId: r.user_id, name: r.user_id ? r.name : 'The system', userName: r.user_name, count: r.n })),
    };
  }

  /** The document types that have change documents (for the filter), with how many and the latest */
  async docTypes(ctx: Ctx) {
    const res = await ctx.tx.execute<{ doc_type: string; n: number; last_at: Date }>(sql`
      select doc_type, count(*)::int as n, max(at) as last_at from change_log group by doc_type order by doc_type`);
    return res.rows.map((r) => ({ docType: r.doc_type, count: r.n, lastAt: new Date(r.last_at) }));
  }
}
