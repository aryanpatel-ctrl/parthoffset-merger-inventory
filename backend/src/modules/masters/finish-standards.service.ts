import { Injectable } from '@nestjs/common';
import { and, arrayOverlaps, asc, eq, ilike, inArray, ne, sql } from 'drizzle-orm';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { likeText } from '../../common/like';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { coatingStandards, items, laminationFilmStandards, processOptions } from '../../db/schema';
import { checkCoatingFigures, checkFilmFigures, CoatingCovers, CoatingStandard, FilmStandard } from '../production/domain/finish-rules';

/**
 * The coating and lamination film masters of the owner's coating and lamination document (owner 2026-12-12,
 * "everything from the PDF"; Master › Coating & Lamination): each row the document's figures, the stock item the MR
 * asks, and the Coating or Lamination options (Master › Process Options) whose jobs take it
 */
export const FINISH_STANDARDS = {
  coating: { label: 'Coating', docType: 'COATING_STANDARD', optionKind: 'coating' },
  film: { label: 'Lamination film', docType: 'FILM_STANDARD', optionKind: 'lamination' },
} as const;
export type FinishStandardKind = keyof typeof FINISH_STANDARDS;

export interface FinishStandardInput {
  name?: unknown;
  optionIds?: string[];
  itemId?: string | null;
  filmItemId?: string | null;
  glueItemId?: string | null;
  covers?: unknown; coatedGsm?: unknown; uncoatedGsm?: unknown; wastagePct?: unknown; deadLoadKg?: unknown;
  microns?: unknown; density?: unknown; spoilagePct?: unknown; setupKg?: unknown; wetGlueGsm?: unknown;
  /** The PDF's rest (0320): a coating's drain recovery %, a film's stocked roll widths (mm) */
  drainRecoveryPct?: unknown; rollWidthsMm?: unknown;
  reason?: string;
}

const num = (v: string | number) => Number(v);
const coatingOf = (r: typeof coatingStandards.$inferSelect) => ({
  id: r.id, name: r.name, covers: r.covers as CoatingCovers, coatedGsm: num(r.coatedGsm), uncoatedGsm: num(r.uncoatedGsm),
  wastagePct: num(r.wastagePct), deadLoadKg: num(r.deadLoadKg), drainRecoveryPct: num(r.drainRecoveryPct), itemId: r.itemId, optionIds: r.optionIds, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
});
const filmOf = (r: typeof laminationFilmStandards.$inferSelect) => ({
  id: r.id, name: r.name, microns: num(r.microns), density: num(r.density), spoilagePct: num(r.spoilagePct), setupKg: num(r.setupKg),
  wetGlueGsm: num(r.wetGlueGsm), rollWidthsMm: r.rollWidthsMm ?? [], filmItemId: r.filmItemId, glueItemId: r.glueItemId, optionIds: r.optionIds, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
});
export type CoatingStandardRow = ReturnType<typeof coatingOf>;
export type FilmStandardRow = ReturnType<typeof filmOf>;

@Injectable()
export class FinishStandardsService {
  constructor(private readonly audit: AuditService) {}

  private table(kind: FinishStandardKind) {
    return kind === 'coating' ? coatingStandards : laminationFilmStandards;
  }

  async get(ctx: Ctx, kind: FinishStandardKind, id: string): Promise<CoatingStandardRow | FilmStandardRow> {
    if (kind === 'coating') {
      const [row] = await ctx.tx.select().from(coatingStandards).where(eq(coatingStandards.id, id)).limit(1);
      if (!row) throw new DomainError('Coating not found', 404);
      return coatingOf(row);
    }
    const [row] = await ctx.tx.select().from(laminationFilmStandards).where(eq(laminationFilmStandards.id, id)).limit(1);
    if (!row) throw new DomainError('Lamination film not found', 404);
    return filmOf(row);
  }

  async list(ctx: Ctx, kind: FinishStandardKind, query: { q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const t = this.table(kind);
    const where = and(query.status === 'all' ? undefined : eq(t.status, query.status === '0' ? 0 : 1), q ? ilike(t.name, likeText(q)) : undefined);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(t).where(where);
    if (kind === 'coating') {
      const rows = await ctx.tx.select().from(coatingStandards).where(where).orderBy(asc(coatingStandards.createdAt), asc(coatingStandards.name)).limit(paging.limit).offset(paging.offset);
      return paged(rows.map(coatingOf), total, paging);
    }
    const rows = await ctx.tx.select().from(laminationFilmStandards).where(where).orderBy(asc(laminationFilmStandards.createdAt), asc(laminationFilmStandards.name)).limit(paging.limit).offset(paging.offset);
    return paged(rows.map(filmOf), total, paging);
  }

  /** The active rows for these options, for working out a job (CoatingStandard / FilmStandard of finish-rules) */
  async forOptions(ctx: Ctx, optionIds: string[]): Promise<{ coats: (CoatingStandard & { optionIds: string[] })[]; films: (FilmStandard & { optionIds: string[] })[] }> {
    if (!optionIds.length) return { coats: [], films: [] };
    const coats = await ctx.tx.select().from(coatingStandards).where(and(eq(coatingStandards.status, 1), arrayOverlaps(coatingStandards.optionIds, optionIds))).orderBy(asc(coatingStandards.createdAt), asc(coatingStandards.name));
    const films = await ctx.tx.select().from(laminationFilmStandards).where(and(eq(laminationFilmStandards.status, 1), arrayOverlaps(laminationFilmStandards.optionIds, optionIds))).orderBy(asc(laminationFilmStandards.createdAt), asc(laminationFilmStandards.name));
    return { coats: coats.map(coatingOf), films: films.map(filmOf) };
  }

  private async assertNameFree(ctx: Ctx, kind: FinishStandardKind, name: string, exceptId?: string) {
    const t = this.table(kind);
    const [other] = await ctx.tx.select({ name: t.name, status: t.status }).from(t).where(and(sql`lower(${t.name}) = lower(${name})`, exceptId ? ne(t.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`${FINISH_STANDARDS[kind].label} ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  /** The stock item a row asks: a material of the Item master (not paper or a finished good), active unless the row had it */
  private async itemOf(ctx: Ctx, raw: unknown, before: string | null): Promise<string | null> {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw !== 'string') throw new DomainError('An item is an id', 422);
    const [item] = await ctx.tx.select({ id: items.id, name: items.name, itemType: items.itemType, status: items.status, stockUom: items.stockUom }).from(items).where(eq(items.id, raw)).limit(1);
    if (!item) throw new DomainError('The item is not in the Item master', 404);
    if (item.itemType === 'paper' || item.itemType === 'finished') throw new DomainError(`${item.name} is ${item.itemType === 'paper' ? 'paper' : 'a finished good'}: a coating or film doesn't use it`, 422);
    // What a row works out is Kg (run 2026-12-25: a film kept in Nos was asked as "8.957 Nos" on the MR)
    if (item.id !== before && item.stockUom !== 'Kg') throw new DomainError(`${item.name} is kept in ${item.stockUom}: a coating or film is worked out in Kg, so its item is kept in Kg`, 422);
    if (item.status !== 1 && item.id !== before) throw new DomainError(`${item.name} is inactive`, 422);
    return item.id;
  }

  /** The Coating (or Lamination) options of Master › Process Options a row is for */
  private async optionsOf(ctx: Ctx, kind: FinishStandardKind, raw: unknown): Promise<string[]> {
    if (raw === null || raw === undefined) return [];
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) throw new DomainError('The process options are a list of ids', 422);
    const wanted = [...new Set(raw as string[])];
    if (!wanted.length) return [];
    const optionKind = FINISH_STANDARDS[kind].optionKind;
    const found = await ctx.tx.select({ id: processOptions.id }).from(processOptions).where(and(inArray(processOptions.id, wanted), eq(processOptions.kind, optionKind)));
    if (found.length !== wanted.length) throw new DomainError(`A process option is not a ${optionKind} of Master › Process Options`, 422);
    return wanted;
  }

  private async valuesOf(ctx: Ctx, kind: FinishStandardKind, input: FinishStandardInput, before: CoatingStandardRow | FilmStandardRow | null) {
    const name = input.name === undefined && before ? before.name : masterName(input.name, `A ${FINISH_STANDARDS[kind].label.toLowerCase()}`);
    const merged = { ...(before ?? {}), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) } as Record<string, unknown>;
    const optionIds = input.optionIds === undefined && before ? before.optionIds : await this.optionsOf(ctx, kind, input.optionIds);
    if (kind === 'coating') {
      const b = before as CoatingStandardRow | null;
      return { name, optionIds, ...checkCoatingFigures(merged), itemId: input.itemId === undefined && b ? b.itemId : await this.itemOf(ctx, input.itemId, b?.itemId ?? null) };
    }
    const b = before as FilmStandardRow | null;
    return {
      name, optionIds, ...checkFilmFigures(merged),
      filmItemId: input.filmItemId === undefined && b ? b.filmItemId : await this.itemOf(ctx, input.filmItemId, b?.filmItemId ?? null),
      glueItemId: input.glueItemId === undefined && b ? b.glueItemId : await this.itemOf(ctx, input.glueItemId, b?.glueItemId ?? null),
    };
  }

  private toDb(v: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'number' ? String(x) : x]));
  }

  async create(ctx: Ctx, kind: FinishStandardKind, input: FinishStandardInput) {
    const values = await this.valuesOf(ctx, kind, input, null);
    await this.assertNameFree(ctx, kind, values.name);
    const t = this.table(kind);
    const [row] = await ctx.tx.insert(t).values({ ...this.toDb(values), tenantId: ctx.tenantId, createdBy: ctx.userId } as never).returning({ id: t.id });
    await this.audit.record(ctx, { docType: FINISH_STANDARDS[kind].docType, docId: row.id, action: 'create', changes: [{ field: 'name', from: null, to: values.name }] });
    return this.get(ctx, kind, row.id);
  }

  async update(ctx: Ctx, kind: FinishStandardKind, id: string, input: FinishStandardInput) {
    const before = await this.get(ctx, kind, id);
    const values = await this.valuesOf(ctx, kind, input, before);
    if (values.name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, kind, values.name, id);
    const after = { ...before, ...values };
    const changes = diff(before as never, after as never, Object.keys(values) as never);
    if (!changes.length) return before;
    const t = this.table(kind);
    await ctx.tx.update(t).set({ ...this.toDb(values), updatedAt: new Date() } as never).where(eq(t.id, id));
    await this.audit.record(ctx, { docType: FINISH_STANDARDS[kind].docType, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, kind, id);
  }

  async setStatus(ctx: Ctx, kind: FinishStandardKind, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, kind, id);
    if (before.status === to) return before;
    if (to === 1) await this.assertNameFree(ctx, kind, before.name, id);
    const t = this.table(kind);
    await ctx.tx.update(t).set({ status: to, updatedAt: new Date() }).where(eq(t.id, id));
    await this.audit.record(ctx, { docType: FINISH_STANDARDS[kind].docType, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, kind, id);
  }
}
