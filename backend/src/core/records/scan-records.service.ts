import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, ilike, or, sql } from 'drizzle-orm';
import { paged, Paging } from '../../common/paging';
import { Ctx, DbService } from '../../db/db.service';
import { scanners, scanRecords, users } from '../../db/schema';

const cut = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/**
 * The record of scans refused and labels printed (owner 2027-01-01). A refused scan is written on its own, so it stays
 * though what was asked is undone; a label printed again says which print it is
 */
@Injectable()
export class ScanRecordsService {
  constructor(private readonly db: DbService) {}

  async refused(who: { tenantId: string; userId: string }, code: unknown, place: string, reason: string, scannedAt: Date | null = null, scannerId: string | null = null) {
    const said = cut(code, 200);
    if (!said) return;
    await this.db.inContext(who, (ctx) => ctx.tx.insert(scanRecords).values({ tenantId: ctx.tenantId, kind: 'refused', code: said, place, reason: reason.slice(0, 500), scannedAt, userId: ctx.userId, scannerId }));
  }

  /** Labels printed now: each with which print of its code it is (1: the first) */
  async printed(ctx: Ctx, codes: string[], place: unknown): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    const wanted = [...new Set(codes.map((c) => cut(c, 200)).filter((c): c is string => !!c))].slice(0, 500).sort();
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`labels:${ctx.tenantId}`}, 0))`);
    for (const code of wanted) {
      const [{ n }] = await ctx.tx.select({ n: sql<number>`coalesce(max(${scanRecords.printNo}), 0)::int` }).from(scanRecords).where(and(eq(scanRecords.kind, 'label'), sql`lower(${scanRecords.code}) = ${code.toLowerCase()}`));
      out[code] = n + 1;
      await ctx.tx.insert(scanRecords).values({ tenantId: ctx.tenantId, kind: 'label', code, place: cut(place, 100), printNo: n + 1, userId: ctx.userId });
    }
    return out;
  }

  /** kind: refused / label / again (labels printed again); q: a code or a person; the newest first */
  async list(ctx: Ctx, query: { kind: string; q?: string | null }, paging: Paging) {
    const like = query.q?.trim() ? `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = and(eq(scanRecords.kind, query.kind === 'refused' ? 'refused' : 'label'), query.kind === 'again' ? gt(scanRecords.printNo, 1) : undefined, like ? or(ilike(scanRecords.code, like), ilike(users.name, like)) : undefined);
    const rows = await ctx.tx.select({ id: scanRecords.id, code: scanRecords.code, place: scanRecords.place, reason: scanRecords.reason, printNo: scanRecords.printNo, scannedAt: scanRecords.scannedAt, by: users.name, scanner: scanners.name, at: scanRecords.createdAt })
      .from(scanRecords).leftJoin(users, eq(users.id, scanRecords.userId)).leftJoin(scanners, eq(scanners.id, scanRecords.scannerId)).where(where).orderBy(desc(scanRecords.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(scanRecords).leftJoin(users, eq(users.id, scanRecords.userId)).where(where);
    return paged(rows, n, paging);
  }
}
