import { eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { reasons } from '../../db/schema';
import { REJECTION_REASONS } from './domain/receiving-rules';

/** The reasons a GRN's QC rejects goods for, by the code a GRN line keeps (lower case: moisture_high) */
export interface GrnRejectReasons {
  /** Every reason's words, the inactive ones too (old lines keep their code) */
  labels: Record<string, string>;
  /** The codes a QC may choose now */
  active: string[];
  /** The codes whose rejection needs a note ("Other") */
  needsNote: Set<string>;
}

export const BUILT_IN_GRN_REASONS: GrnRejectReasons = {
  labels: REJECTION_REASONS, active: Object.keys(REJECTION_REASONS), needsNote: new Set(['other']),
};

/**
 * The GRN QC's reject reasons from the Reasons master (kind grn_reject, kept by the store head like the floor's
 * reasons; seeded with the ten the app had). A tenant with none uses the built-in ten
 */
export const grnRejectReasons = async (ctx: Ctx): Promise<GrnRejectReasons> => {
  const rows = await ctx.tx.select({ code: reasons.code, label: reasons.label, needsNote: reasons.needsNote, status: reasons.status })
    .from(reasons).where(eq(reasons.kind, 'grn_reject'));
  if (!rows.length) return BUILT_IN_GRN_REASONS;
  const codeOf = (c: string) => c.toLowerCase();
  return {
    labels: { ...REJECTION_REASONS, ...Object.fromEntries(rows.map((r) => [codeOf(r.code), r.label])) },
    active: rows.filter((r) => r.status === 1).map((r) => codeOf(r.code)),
    needsNote: new Set(rows.filter((r) => r.needsNote).map((r) => codeOf(r.code))),
  };
};
