import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { processOptions } from '../../db/schema';
import { NVZ_AREAS, PREPRESS_CHECKS } from '../artwork/domain/artwork-rules';
import { BOX_STYLES, LABEL_TYPES } from '../sales/domain/order-rules';
import { PROCESS_OPTION_KINDS, ProcessOptionKind } from './process-options.service';
import { saysNone } from './domain/process-option-rules';

/** The kinds that were lists in the code: the list a company starts with (as the Reasons master's listed kinds) */
export const STARTING_OPTIONS: Partial<Record<ProcessOptionKind, readonly string[]>> = { box_style: BOX_STYLES, nvz: NVZ_AREAS, label_type: LABEL_TYPES };

/** A starting kind's list, as the company's own, when it has none of the kind yet: true when brought in now */
export const seedStartingOptions = async (ctx: Ctx, kind: ProcessOptionKind): Promise<boolean> => {
  if (kind === 'prepress_check') return seedPrepressChecks(ctx);
  const names = STARTING_OPTIONS[kind];
  if (!names?.length) return false;
  const [any] = await ctx.tx.select({ id: processOptions.id }).from(processOptions).where(eq(processOptions.kind, kind)).limit(1);
  if (any) return false;
  await ctx.tx.insert(processOptions).values(names.map((name) => ({ tenantId: ctx.tenantId, kind, name, createdBy: ctx.userId }))).onConflictDoNothing();
  return true;
};

/** The prepress checks the code had, each under its key as the ArtWork keeps it, as the company's own */
const seedPrepressChecks = async (ctx: Ctx): Promise<boolean> => {
  const [any] = await ctx.tx.select({ id: processOptions.id }).from(processOptions).where(eq(processOptions.kind, 'prepress_check')).limit(1);
  if (any) return false;
  await ctx.tx.insert(processOptions).values(Object.entries(PREPRESS_CHECKS).map(([code, name]) => ({ tenantId: ctx.tenantId, kind: 'prepress_check', code, name, createdBy: ctx.userId }))).onConflictDoNothing();
  return true;
};

/**
 * The prepress checks a design is checked against (Master › Process Options › Prepress check): each one's key (what the
 * ArtWork keeps as done) and its words, active ones only; a company with none of its own: the starting list (the code's)
 */
export const prepressChecksOf = async (ctx: Ctx): Promise<{ key: string; label: string }[]> => {
  const rows = await ctx.tx.select({ code: processOptions.code, name: processOptions.name, status: processOptions.status }).from(processOptions)
    .where(eq(processOptions.kind, 'prepress_check')).orderBy(asc(processOptions.createdAt), asc(processOptions.name));
  if (!rows.length) return Object.entries(PREPRESS_CHECKS).map(([key, label]) => ({ key, label }));
  // The starting ones in the code's order, then the company's own in the order they were added
  const listed = Object.keys(PREPRESS_CHECKS);
  const place = (code: string | null) => (code && listed.includes(code) ? listed.indexOf(code) : listed.length);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => place(a.r.code) - place(b.r.code) || a.i - b.i)
    .filter(({ r }) => r.status === 1 && r.code).map(({ r }) => ({ key: r.code as string, label: r.name }));
};

/** A kind's active names on Master › Process Options, in name order (a step's emboss types). Any module reads them here (no service to inject) */
export const optionNamesOf = async (ctx: Ctx, kind: ProcessOptionKind): Promise<string[]> => (await optionsOffered(ctx, kind)).map((o) => o.name);

/**
 * A kind's option by its name (any case; the inactive ones too, so a document keeps the one it has), for a screen that
 * sends the name: its id. A company with none of a starting kind gets its starting list first
 */
export const optionIdByName = async (ctx: Ctx, kind: ProcessOptionKind, name: string): Promise<string> => {
  await seedStartingOptions(ctx, kind);
  const [row] = await ctx.tx.select({ id: processOptions.id }).from(processOptions)
    .where(and(eq(processOptions.kind, kind), sql`lower(${processOptions.name}) = lower(${name.trim()})`)).limit(1);
  const label = PROCESS_OPTION_KINDS[kind];
  if (!row) throw new DomainError(`${label} ${name.trim()} is not in Master › Process Options › ${label}: add it there first`, 422);
  return row.id;
};

/**
 * A kind's options a document may choose, in name order: the active ones, and those it already has (made inactive
 * since or not); a company with none of a starting kind gets its starting list first
 */
export const optionsOffered = async (ctx: Ctx, kind: ProcessOptionKind, kept: readonly string[] = []): Promise<{ id: string; name: string }[]> => {
  await seedStartingOptions(ctx, kind);
  const rows = await ctx.tx.select({ id: processOptions.id, name: processOptions.name, status: processOptions.status }).from(processOptions)
    .where(eq(processOptions.kind, kind)).orderBy(asc(processOptions.name));
  return rows.filter((r) => r.status === 1 || kept.includes(r.id)).map((r) => ({ id: r.id, name: r.name }));
};

/** Options' names by id, the inactive ones too (a document keeps an option by id and shows its name as the master has it now) */
export const optionNamesById = async (ctx: Ctx, ids: readonly (string | null | undefined)[]): Promise<Map<string, string>> => {
  const wanted = [...new Set(ids.filter((v): v is string => !!v))];
  if (!wanted.length) return new Map();
  const rows = await ctx.tx.select({ id: processOptions.id, name: processOptions.name }).from(processOptions).where(inArray(processOptions.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
};

interface Finishes { coatingIds?: string[] | null; laminationIds?: string[] | null }

/**
 * The same SOBs without the coatings and laminations that say there is none (the factory's list has a coating named
 * "No"): such a choice asks no process, no material and no plate. The SOB itself keeps and shows what was chosen
 */
export const withoutNoFinish = async <T extends { front?: unknown; back?: unknown }>(ctx: Ctx, sobs: T[]): Promise<T[]> => {
  const sideIds = (v: unknown) => { const s = (v ?? {}) as Finishes; return [...(s.coatingIds ?? []), ...(s.laminationIds ?? [])]; };
  const names = await optionNamesById(ctx, sobs.flatMap((s) => [...sideIds(s.front), ...sideIds(s.back)]));
  const none = new Set([...names].filter(([, name]) => saysNone(name)).map(([id]) => id));
  if (!none.size) return sobs;
  const clean = (v: unknown) => {
    if (!v) return v;
    const s = v as Finishes;
    return { ...s, coatingIds: (s.coatingIds ?? []).filter((id) => !none.has(id)), laminationIds: (s.laminationIds ?? []).filter((id) => !none.has(id)) };
  };
  return sobs.map((s) => ({ ...s, front: clean(s.front), back: clean(s.back) }));
};
