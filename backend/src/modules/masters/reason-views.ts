import { and, AnyColumn, asc, eq, SQL, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { Ctx } from '../../db/db.service';
import { reasons } from '../../db/schema';
import type { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { REASON_KINDS, ReasonKind } from './domain/floor';
import { BASELINE_REASONS, LISTED_REASONS } from './domain/standard-values';
import { fixedReasonKindOf } from './domain/fixed-reasons';

/** One reason as a rule reads it: its code (lower case: what a document keeps), its words, a note needed, the documents it is for */
export interface ReasonView { code: string; label: string; needsNote: boolean; needsPerson: boolean; appliesTo: string[]; active: boolean }

/**
 * A kind's reasons from the Reasons master (owner 2026-11-21: "all the thing from the master"), the inactive ones too
 * (a document keeps the reason it was given); a company with none of the kind yet: its starting list (the one the code
 * had), as the GRN QC's reasons do. Any module reads them here (no service to inject)
 */
export const reasonsOf = async (ctx: Ctx, kind: ReasonKind): Promise<ReasonView[]> => {
  const found = await ctx.tx.select({ code: reasons.code, label: reasons.label, needsNote: reasons.needsNote, needsPerson: reasons.needsPerson, appliesTo: reasons.appliesTo, status: reasons.status, at: reasons.createdAt })
    .from(reasons).where(eq(reasons.kind, kind)).orderBy(asc(reasons.createdAt), asc(reasons.code));
  // In the starting list's order (the forms' own order), then the company's own in the order they were added
  const listed = LISTED_REASONS.filter((r) => r.kind === kind).map((r) => r.code);
  const place = (code: string) => (listed.includes(code) ? listed.indexOf(code) : listed.length);
  const rows = found.map((r, i) => ({ r, i })).sort((a, b) => place(a.r.code) - place(b.r.code) || a.i - b.i).map(({ r }) => r);
  if (!rows.length) return LISTED_REASONS.filter((r) => r.kind === kind).map((r) => ({ code: r.code.toLowerCase(), label: r.label, needsNote: r.needsNote, needsPerson: r.needsPerson === true, appliesTo: r.appliesTo, active: true }));
  return rows.map((r) => ({ code: r.code.toLowerCase(), label: r.label, needsNote: r.needsNote, needsPerson: r.needsPerson, appliesTo: r.appliesTo, active: r.status === 1 }));
};

/** The active ones */
export const activeReasonsOf = async (ctx: Ctx, kind: ReasonKind) => (await reasonsOf(ctx, kind)).filter((r) => r.active);

/**
 * A fixed kind's choices (FIXED_REASON_KINDS) as a form reads them: every platform code in its order, with the
 * factory's words and whether it is offered (active; a result the platform works out always is)
 */
export const fixedOptionsOf = async (ctx: Ctx, kind: ReasonKind): Promise<{ value: string; label: string; active: boolean }[]> => {
  const fixed = fixedReasonKindOf(kind);
  if (!fixed) throw new Error(`${kind} is not a fixed reason kind`);
  const rows = await reasonsOf(ctx, kind);
  return fixed.codes.map((code) => {
    const r = rows.find((x) => x.code === code);
    return { value: code, label: r?.label ?? code, active: !fixed.offered || (r?.active ?? true) };
  });
};

/** A fixed kind's code a person picked: refused when the factory turned it off in Master › Reasons */
export const assertOffered = async (ctx: Ctx, kind: ReasonKind, code: string) => {
  const r = (await reasonsOf(ctx, kind)).find((x) => x.code === code.toLowerCase());
  if (r && !r.active) throw new DomainError(`"${r.label}" is turned off (Master › Reasons › ${REASON_KINDS[kind]})`, 422);
};

/** A kind's starting reasons: the list the code had (the floor's baseline, the GRN QC's ten, the listed kinds) */
export const startingReasonsOf = (kind: string):{ code: string; label: string; needsNote: boolean; needsPerson?: boolean; appliesTo?: string[] }[] =>
  [...BASELINE_REASONS, ...LISTED_REASONS].filter((r) => r.kind === kind);

/**
 * A kind's starting list as the company's own when it has none of the kind yet (a document keeps its reason by id, so
 * the list it chose from must be rows): the rows brought in now (none: it had its own)
 */
export const seedStartingReasons = async (ctx: Ctx, kind: string): Promise<{ id: string; code: string; label: string }[]> => {
  const list = startingReasonsOf(kind);
  if (!list.length) return [];
  const [any] = await ctx.tx.select({ id: reasons.id }).from(reasons).where(eq(reasons.kind, kind)).limit(1);
  if (any) return [];
  return ctx.tx.insert(reasons).values(list.map((r) => ({
    tenantId: ctx.tenantId, kind, code: r.code, label: r.label, needsNote: r.needsNote, needsPerson: r.needsPerson === true, appliesTo: r.appliesTo ?? [], createdBy: ctx.userId,
  }))).onConflictDoNothing().returning({ id: reasons.id, code: reasons.code, label: reasons.label });
};

/** One reason as a document keeps it: its id, with its code (lower case) and words */
export interface ReasonRow { id: string; code: string; label: string; needsNote: boolean; active: boolean }

/**
 * A kind's reason by its code (any case), the inactive ones too, the starting list brought in first for a company with
 * none of the kind; null when it has no such code
 */
export const reasonByCode = async (ctx: Ctx, kind: ReasonKind, code: string | null | undefined): Promise<ReasonRow | null> => {
  const c = String(code ?? '').trim();
  if (!c) return null;
  await seedStartingReasons(ctx, kind);
  const [r] = await ctx.tx.select({ id: reasons.id, code: reasons.code, label: reasons.label, needsNote: reasons.needsNote, status: reasons.status }).from(reasons)
    .where(and(eq(reasons.kind, kind), sql`upper(${reasons.code}) = upper(${c})`)).limit(1);
  return r ? { id: r.id, code: r.code.toLowerCase(), label: r.label, needsNote: r.needsNote, active: r.status === 1 } : null;
};

/** A reason chosen from the kind's list (reasonsOf): its id, for the document to keep */
export const reasonIdOf = async (ctx: Ctx, kind: ReasonKind, code: string): Promise<string> => {
  const r = await reasonByCode(ctx, kind, code);
  if (!r) throw new DomainError(`${code} is not one of Master › Reasons › ${REASON_KINDS[kind]}`, 422);
  return r.id;
};

/**
 * A reason the platform itself gives (an MR's "reorder_level", an order increase's): its row, made from the starting
 * list when the company's master lacks it, so the platform's own documents always have one
 */
export const platformReason = async (ctx: Ctx, kind: ReasonKind, code: string): Promise<ReasonRow> => {
  const found = await reasonByCode(ctx, kind, code);
  if (found) return found;
  const start = startingReasonsOf(kind).find((r) => r.code.toLowerCase() === code.toLowerCase());
  await ctx.tx.insert(reasons).values({ tenantId: ctx.tenantId, kind, code: code.toUpperCase(), label: start?.label ?? code, needsNote: false, createdBy: ctx.userId }).onConflictDoNothing();
  return (await reasonByCode(ctx, kind, code)) as ReasonRow;
};

/** A reason id column read as its code (lower case, as the documents' screens and rules read it) */
export const reasonCodeSql = (column: AnyColumn | SQL) => sql<string | null>`(select lower(r.code) from reasons r where r.id = ${qualified(column)})`;
/** A reason id column read as its words */
export const reasonLabelSql = (column: AnyColumn | SQL) => sql<string | null>`(select r.label from reasons r where r.id = ${qualified(column)})`;

/**
 * A reason a master record links by id (a machine's plate type, a die's type, an employee's role; 0215): by id (a row
 * of the kind), or by its code or words (any case). An inactive one only when the record already has it (`keep`). One
 * not on the list: added when `add` allows it (setting masters.add_typed_values), else refused. Undefined: neither given
 * (the record keeps its own); null or blank: none. The kind's starting list is brought in first for a company with none
 */
export const reasonLinkOf = async (ctx: Ctx, kind: ReasonKind, given: { id?: unknown; text?: unknown }, keep: string | null, opts: { add?: boolean; audit?: AuditService; at?: string } = {})
  : Promise<{ id: string; code: string; label: string } | null | undefined> => {
  const what = REASON_KINDS[kind];
  const sure = (r: { id: string; code: string; label: string; status: number }) => {
    if (r.status !== 1 && r.id !== keep) throw new DomainError(`${what} ${r.label} is inactive in Master › Reasons: choose an active one`, 422);
    return { id: r.id, code: r.code.toLowerCase(), label: r.label };
  };
  const cols = { id: reasons.id, code: reasons.code, label: reasons.label, status: reasons.status };
  if (given.id !== undefined && given.id !== null && given.id !== '') {
    const [r] = typeof given.id === 'string' ? await ctx.tx.select(cols).from(reasons).where(and(eq(reasons.kind, kind), sql`${reasons.id}::text = ${given.id}`)).limit(1) : [];
    if (!r) throw new DomainError(`${what} not found in Master › Reasons`, 404);
    return sure(r);
  }
  if (given.text === undefined) return given.id === null || given.id === '' ? null : undefined;
  const text = typeof given.text === 'string' ? given.text.trim().replace(/\s+/g, ' ') : '';
  if (!text) return null;
  await seedStartingReasons(ctx, kind);
  const [r] = await ctx.tx.select(cols).from(reasons)
    .where(and(eq(reasons.kind, kind), sql`(lower(${reasons.label}) = lower(${text}) or upper(${reasons.code}) = upper(${text}))`))
    .orderBy(sql`lower(${reasons.label}) = lower(${text}) desc`, asc(reasons.createdAt)).limit(1);
  if (r) return sure(r);
  if (!opts.add) throw new DomainError(`${what} "${text}" is not in Master › Reasons › ${what}: add it there first, or choose one`, 422);
  const base = text.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'OTHER';
  let code = base;
  for (let n = 2; (await ctx.tx.select({ id: reasons.id }).from(reasons).where(and(eq(reasons.kind, kind), eq(reasons.code, code))).limit(1)).length; n += 1) code = `${base.slice(0, 16)}_${n}`;
  const [made] = await ctx.tx.insert(reasons).values({ tenantId: ctx.tenantId, kind, code, label: text.slice(0, 100), createdBy: ctx.userId }).returning(cols);
  await opts.audit?.record(ctx, { docType: 'REASON', docId: made.id, action: 'create', changes: [{ field: 'code', from: null, to: `${kind} ${code}` }, { field: 'label', from: null, to: made.label }], reason: `Typed on ${opts.at ?? 'a record'}` });
  return { id: made.id, code: made.code.toLowerCase(), label: made.label };
};
