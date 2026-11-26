import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, ne, or } from 'drizzle-orm';
import { sortOf } from '../../common/list-sort';
import { likeText } from '../../common/like';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { reasons } from '../../db/schema';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { GRN_REJECT_BUILT_IN, REASON_KINDS, reasonCodeOf, reasonKindOf } from './domain/floor';
import { LISTED_REASONS } from './domain/standard-values';

export interface ReasonInput { kind?: string; code?: string; label?: string; needsNote?: boolean; needsPerson?: boolean; appliesTo?: unknown; reason?: string }

/** The documents a reason is offered on: words (an order's, a PO's …, "default"); none: every one */
const appliesToOf = (value: unknown): string[] => {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value)) throw new DomainError('The documents a reason is for are a list', 422);
  return [...new Set(value.map((v) => String(v).trim()).filter(Boolean))].slice(0, 30);
};

/**
 * Reasons an entry gives (spec, masters): per kind (waste, downtime, QC reject, close short, reprint) a code, its
 * words, and whether the entry must add a note ("Other" needs one). Kept by the production head for the whole company;
 * a code once per kind, never changed (entries keep it); made inactive, never deleted.
 */
@Injectable()
export class ReasonsService {
  constructor(private readonly audit: AuditService) {}

  private async assertFree(ctx: Ctx, kind: string, code: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: reasons.id }).from(reasons).where(and(eq(reasons.kind, kind), eq(reasons.code, code), exceptId ? ne(reasons.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`${REASON_KINDS[kind as keyof typeof REASON_KINDS]} reason ${code} already exists`, 409);
  }

  async create(ctx: Ctx, input: ReasonInput) {
    const kind = reasonKindOf(input.kind);
    const code = reasonCodeOf(input.code);
    const label = masterName(input.label, 'A reason');
    if (input.needsNote !== undefined && typeof input.needsNote !== 'boolean') throw new DomainError('needsNote is true or false', 422);
    if (input.needsPerson !== undefined && typeof input.needsPerson !== 'boolean') throw new DomainError('needsPerson is true or false', 422);
    await this.assertFree(ctx, kind, code);
    // A kind that was a list in the code: a company still on its starting list gets it as its own first (owner 2026-11-21)
    const listed = LISTED_REASONS.some((r) => r.kind === kind) && await this.seedListed(ctx, kind);
    // The GRN QC's reasons: a company still on the ten built in gets them as its own first, so adding one keeps them
    if (listed || (kind === 'grn_reject' && await this.seedGrnReasons(ctx))) {
      // It was one of the ten: brought in just now, with its words and note as given
      const [seeded] = await ctx.tx.select({ id: reasons.id, needsNote: reasons.needsNote }).from(reasons).where(and(eq(reasons.kind, kind), eq(reasons.code, code))).limit(1);
      if (seeded) {
        // Its note as ticked now, else as it came (owner 2026-11-22: an "OTHER" code no longer forces one)
        await ctx.tx.update(reasons).set({ label, needsNote: input.needsNote ?? seeded.needsNote, ...(input.needsPerson !== undefined ? { needsPerson: input.needsPerson } : {}), ...(input.appliesTo !== undefined ? { appliesTo: appliesToOf(input.appliesTo) } : {}), updatedAt: new Date() }).where(eq(reasons.id, seeded.id));
        return this.get(ctx, seeded.id);
      }
    }
    const [row] = await ctx.tx.insert(reasons).values({ tenantId: ctx.tenantId, kind, code, label, needsNote: input.needsNote === true, needsPerson: input.needsPerson === true, appliesTo: appliesToOf(input.appliesTo), createdBy: ctx.userId }).returning({ id: reasons.id });
    await this.audit.record(ctx, { docType: 'REASON', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: `${kind} ${code}` }, { field: 'label', from: null, to: label }] });
    return this.get(ctx, row.id);
  }

  /** Its words and whether a note is needed; its kind and code stay (entries keep the code) */
  async update(ctx: Ctx, id: string, input: ReasonInput) {
    const before = await this.get(ctx, id);
    if ((input.kind !== undefined && reasonKindOf(input.kind) !== before.kind) || (input.code !== undefined && reasonCodeOf(input.code) !== before.code)) {
      throw new DomainError('A reason\'s kind and code stay: make a new reason, and make this one inactive', 422);
    }
    if (input.needsNote !== undefined && typeof input.needsNote !== 'boolean') throw new DomainError('needsNote is true or false', 422);
    if (input.needsPerson !== undefined && typeof input.needsPerson !== 'boolean') throw new DomainError('needsPerson is true or false', 422);
    const after = {
      label: input.label === undefined ? before.label : masterName(input.label, 'A reason'), needsNote: input.needsNote ?? before.needsNote,
      needsPerson: input.needsPerson ?? before.needsPerson,
      appliesTo: input.appliesTo === undefined ? before.appliesTo : appliesToOf(input.appliesTo),
    };
    const changes = diff(before, { ...before, ...after }, ['label', 'needsNote', 'needsPerson', 'appliesTo']);
    if (!changes.length) return before;
    await ctx.tx.update(reasons).set({ ...after, updatedAt: new Date() }).where(eq(reasons.id, id));
    await this.audit.record(ctx, { docType: 'REASON', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(reasons).set({ status: to, updatedAt: new Date() }).where(eq(reasons.id, id));
    await this.audit.record(ctx, { docType: 'REASON', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** A listed kind's starting reasons, as the company's own: true when brought in now */
  private async seedListed(ctx: Ctx, kind: string): Promise<boolean> {
    const [any] = await ctx.tx.select({ id: reasons.id }).from(reasons).where(eq(reasons.kind, kind)).limit(1);
    if (any) return false;
    await ctx.tx.insert(reasons).values(LISTED_REASONS.filter((r) => r.kind === kind).map((r) => ({
      tenantId: ctx.tenantId, kind, code: r.code, label: r.label, needsNote: r.needsNote, needsPerson: r.needsPerson === true, appliesTo: r.appliesTo, createdBy: ctx.userId,
    }))).onConflictDoNothing();
    return true;
  }

  /** The ten built in, as the company's own: true when brought in now */
  private async seedGrnReasons(ctx: Ctx): Promise<boolean> {
    const [any] = await ctx.tx.select({ id: reasons.id }).from(reasons).where(eq(reasons.kind, 'grn_reject')).limit(1);
    if (any) return false;
    const rows = await ctx.tx.insert(reasons).values(Object.entries(GRN_REJECT_BUILT_IN).map(([code, label]) => ({
      tenantId: ctx.tenantId, kind: 'grn_reject', code: code.toUpperCase(), label, needsNote: code === 'other', createdBy: ctx.userId,
    }))).onConflictDoNothing().returning({ id: reasons.id, code: reasons.code, label: reasons.label });
    for (const r of rows) {
      await this.audit.record(ctx, { docType: 'REASON', docId: r.id, action: 'create', changes: [{ field: 'code', from: null, to: `grn_reject ${r.code}` }, { field: 'label', from: null, to: r.label }], reason: 'The GRN QC\'s ten built-in reasons, brought in with the first own one' });
    }
    return true;
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(reasons).where(eq(reasons.id, id)).limit(1);
    if (!r) throw new DomainError('Reason not found', 404);
    const { tenantId: _t, createdBy: _c, ...rest } = r;
    return { ...rest, kindLabel: REASON_KINDS[r.kind as keyof typeof REASON_KINDS] };
  }

  /**
   * ?kind=waste: one kind's (active unless ?status=all), by code. `statuses` (the list's tab: 1, 0) in place of ?status=;
   * `q` a code or its words; `sort` one of the list's columns
   */
  async list(ctx: Ctx, query: { kind?: string; status?: string; statuses?: number[]; q?: string | null; sort?: string | null }) {
    const q = textOf(query.q);
    const rows = await ctx.tx.select({ id: reasons.id, kind: reasons.kind, code: reasons.code, label: reasons.label, needsNote: reasons.needsNote, needsPerson: reasons.needsPerson, appliesTo: reasons.appliesTo, status: reasons.status })
      .from(reasons).where(and(
        query.statuses?.length ? inArray(reasons.status, query.statuses) : query.status === 'all' ? undefined : eq(reasons.status, query.status === '0' ? 0 : 1),
        textOf(query.kind) ? eq(reasons.kind, reasonKindOf(query.kind)) : undefined,
        q ? or(ilike(reasons.code, likeText(q)), ilike(reasons.label, likeText(q))) : undefined,
      )).orderBy(...sortOf(query.sort, { kind: reasons.kind, kindLabel: reasons.kind, code: reasons.code, label: reasons.label, needsNote: reasons.needsNote, status: reasons.status }, [asc(reasons.kind), asc(reasons.code)]));
    return rows.map((r) => ({ ...r, kindLabel: REASON_KINDS[r.kind as keyof typeof REASON_KINDS] }));
  }
}
