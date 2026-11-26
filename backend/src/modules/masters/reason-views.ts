import { asc, eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { reasons } from '../../db/schema';
import { ReasonKind } from './domain/floor';
import { LISTED_REASONS } from './domain/standard-values';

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
