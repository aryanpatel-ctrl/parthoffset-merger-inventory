import { CANCEL_DISPOSITIONS, SETTLEMENTS } from '../../receiving/domain/return-rules';
import { ISSUE_RETURN_TARGETS } from '../../stock/domain/movement-types';
import type { ReasonKind } from './floor';

/**
 * Reasons kinds whose codes are steps the platform acts on (audit 2026-11-30: the return lists that were fixed words in
 * compat old-enums). The codes stay in the code; the factory keeps their words in Master › Reasons, and no other code
 * can be added. offered: a person picks one (turned off: not offered, and refused; one stays on); otherwise a result the
 * platform works out (its words only, never turned off)
 */
export interface FixedReasonKind { codes: readonly string[]; offered: boolean }

export const FIXED_REASON_KINDS: Partial<Record<ReasonKind, FixedReasonKind>> = {
  return_decision: { codes: SETTLEMENTS, offered: true },
  return_disposition: { codes: CANCEL_DISPOSITIONS, offered: true },
  issue_return_target: { codes: ISSUE_RETURN_TARGETS, offered: true },
  // A GRN line's QC result as the screens read it (compat old-receiving works it out)
  qc_status: { codes: ['pending', 'passed', 'partial', 'failed'], offered: false },
  // An issue slip: everything asked was issued, or part of it (compat works it out)
  issue_type: { codes: ['full', 'partial'], offered: false },
  // The platform's one purchase return, goods rejected at the quality check; a debit note for them, or the discount on what was kept
  return_type: { codes: ['rejection'], offered: false },
  debit_note_type: { codes: ['rejection', 'discount'], offered: false },
};

export const fixedReasonKindOf = (kind: string): FixedReasonKind | null => FIXED_REASON_KINDS[kind as ReasonKind] ?? null;
