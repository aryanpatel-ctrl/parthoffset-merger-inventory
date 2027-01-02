import { DomainError } from '../../../core/domain-error';
import { roundTo } from '../../../common/numbers';

/**
 * Purchase-return rules (domain: no database), as agreed for the current app:
 *  - material review (SAP: usage decision on blocked stock / MRB) per line, before the supplier decides and before
 *    the goods leave: keep (use as is), retest (only before the return is sent), scrap; the rest is returned
 *  - "replacement counts last" (2026-10-15): deliveries on a PO line fill its normal quantity first; only what comes
 *    beyond it replaces rejected goods, oldest return first, and only returns raised before that delivery
 * Quantities in stock units.
 */
const q = (v: number) => roundTo(v, 3);

export interface ReturnLineState {
  rejected: number;
  kept: number;
  retestOpen: number;
  retestPassed: number;
  scrapped: number;
  returned: number;
  debited: number;
}

/** Still to go back to the supplier: rejected − kept − passed retest − scrapped − waiting for retest */
export const toReturn = (l: ReturnLineState): number => Math.max(0, q(l.rejected - l.kept - l.retestPassed - l.scrapped - l.retestOpen));

/** Still in blocked stock: rejected − kept − passed retest − scrapped − sent back */
export const inBlocked = (l: ReturnLineState): number => Math.max(0, q(l.rejected - l.kept - l.retestPassed - l.scrapped - l.returned));

/** What the supplier still owes for a line (replacement or debit): still to go back − debited − replaced */
export const owed = (l: ReturnLineState, replaced: number): number => Math.max(0, q(toReturn(l) - l.debited - replaced));

/** discount: what the supplier takes off for the goods kept (rupees before GST) */
export interface ReviewLineInput { lineId: string; keep?: number; retest?: number; scrap?: number; discount?: number }
export interface ReviewPart { keep: number; retest: number; scrap: number; discount: number }

/**
 * A manager's review: per line how much is kept, sent to retest, scrapped (never more than is still undecided:
 * what is still to go back less what the supplier already replaced, which must go back)
 */
export const checkReview = (
  lines: { id: string; lineNo: number; decidable: number; uom: string; decimals: number; unitValue?: number }[],
  input: ReviewLineInput[],
  { retestAllowed, retestRefusal }: { retestAllowed: boolean; retestRefusal: string },
): Map<string, ReviewPart> => {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const out = new Map<string, ReviewPart>();
  for (const r of input) {
    const line = byId.get(r.lineId);
    if (!line) throw new DomainError('A review is for a line that is not on this return', 422);
    const at = `Line ${line.lineNo}`;
    if (out.has(line.id)) throw new DomainError(`${at} is given twice`, 422);
    const part: ReviewPart = { keep: 0, retest: 0, scrap: 0, discount: 0 };
    for (const k of ['keep', 'retest', 'scrap'] as const) {
      const v = r[k];
      if (v === undefined || v === null) continue;
      if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new DomainError(`${at}: the quantity to ${k} must be 0 or more`, 422);
      if (roundTo(v, line.decimals) !== v) throw new DomainError(`${at}: ${v} is not a quantity of ${line.uom} (${line.decimals ? `at most ${line.decimals} decimals` : 'whole numbers only'})`, 422);
      part[k] = v;
    }
    const total = q(part.keep + part.retest + part.scrap);
    const off = r.discount ?? 0;
    if (!(typeof off === 'number' && Number.isFinite(off) && off >= 0)) throw new DomainError(`${at}: the supplier's discount must be 0 or more`, 422);
    part.discount = roundTo(off, 2);
    if (part.discount > 0 && !(part.keep > 0)) throw new DomainError(`${at}: a discount is for goods kept: give the quantity to keep`, 422);
    const worth = roundTo(part.keep * (line.unitValue ?? Infinity), 2);
    if (part.discount > worth) throw new DomainError(`${at}: the discount can't be more than the goods kept are worth (${worth.toFixed(2)})`, 422);
    if (total === 0) continue;
    if (part.retest > 0 && !retestAllowed) throw new DomainError(retestRefusal, 409);
    if (total > line.decidable) throw new DomainError(`${at}: ${total} ${line.uom} is more than the ${line.decidable} ${line.uom} still to decide`, 422);
    out.set(line.id, part);
  }
  if (!out.size) throw new DomainError('Give a quantity to keep, retest or scrap on at least one line', 422);
  return out;
};

/** A retest result for every line waiting for one: passed + failed = what was sent to retest */
export const checkRetest = (
  lines: { id: string; lineNo: number; retestOpen: number; uom: string; decimals: number }[],
  input: { lineId: string; passed?: number; failed?: number }[],
): Map<string, { passed: number; failed: number }> => {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const out = new Map<string, { passed: number; failed: number }>();
  for (const r of input) {
    const line = byId.get(r.lineId);
    if (!line) throw new DomainError('A retest result is for a line that is not on this return', 422);
    const at = `Line ${line.lineNo}`;
    if (out.has(line.id)) throw new DomainError(`${at} is given twice`, 422);
    if (!(line.retestOpen > 0)) throw new DomainError(`${at} is not waiting for a retest`, 422);
    const passed = r.passed ?? 0;
    const failed = r.failed ?? 0;
    for (const v of [passed, failed]) {
      if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new DomainError(`${at}: quantities must be 0 or more`, 422);
      if (roundTo(v, line.decimals) !== v) throw new DomainError(`${at}: ${v} is not a quantity of ${line.uom}`, 422);
    }
    if (q(passed + failed - line.retestOpen) !== 0) throw new DomainError(`${at}: passed (${passed}) + failed (${failed}) must be the ${line.retestOpen} ${line.uom} sent to retest`, 422);
    out.set(line.id, { passed, failed });
  }
  const missing = lines.filter((l) => l.retestOpen > 0 && !out.has(l.id));
  if (missing.length) throw new DomainError(`Give the retest result of line ${missing.map((l) => l.lineNo).join(', ')} too`, 422);
  return out;
};

export interface Delivery { seq: number; received: number; rejected: number }
export interface ReplacementClaim { key: string; raisedSeq: number; owedBefore: number }

/**
 * Replacement counts last, for one PO line. Deliveries (QC'd GRN lines) in the order they were checked: each first
 * fills the line's normal quantity (ordered − closed short by anything other than returns); only what comes beyond
 * it replaces, and of that part, rejected goods replace nothing; the good ones go to the returns raised before that
 * delivery, oldest first, each up to what it owes. When the line has everything (received + closed short ≥ ordered),
 * a return that goods came after is owed nothing more. Returns key → quantity replaced.
 */
export const allocateReplacements = (input: {
  ordered: number;
  closedByOthers: number;
  received: number;
  closedShort: number;
  deliveries: Delivery[];
  claims: ReplacementClaim[];
}): Map<string, number> => {
  const got = new Map(input.claims.map((c) => [c.key, 0]));
  const claims = [...input.claims].sort((a, b) => a.raisedSeq - b.raisedSeq);
  let normalLeft = Math.max(0, q(input.ordered - input.closedByOthers));
  const lots = [...input.deliveries].sort((a, b) => a.seq - b.seq);
  for (const lot of lots) {
    const normalPart = Math.min(lot.received, normalLeft);
    normalLeft = q(normalLeft - normalPart);
    let good = Math.max(0, q(lot.received - normalPart - lot.rejected));
    for (const c of claims) {
      if (good <= 0) break;
      if (c.raisedSeq >= lot.seq) continue;
      const take = Math.min(good, q(c.owedBefore - (got.get(c.key) as number)));
      if (take <= 0) continue;
      got.set(c.key, q((got.get(c.key) as number) + take));
      good = q(good - take);
    }
  }
  if (q(input.received + input.closedShort - input.ordered) >= 0) {
    for (const c of claims) if (lots.some((l) => l.seq > c.raisedSeq)) got.set(c.key, Math.max(got.get(c.key) as number, c.owedBefore));
  }
  return got;
};

/** The supplier's choices on a return (their words, and whether each is offered: Master › Reasons, return_decision) */
export const SETTLEMENTS = ['replacement', 'debit_note'] as const;
/** What happens to the rejected goods of a return cancelled before it is sent (words and offered: Master › Reasons, return_disposition) */
export const CANCEL_DISPOSITIONS = ['kept', 'scrapped'] as const;
export interface SettlementLineInput { lineId: string; replacement?: number; debitNote?: number }
export interface SettlementPart { replacement: number; debit: number }

/**
 * The supplier's decision on what a return still owes: everything replaced, everything debited, or per line split
 * between the two (SAP / Dynamics 365 settle a return by quantity: replace 6, credit 4). Every owed quantity is
 * decided, exactly. kind: replacement / debit_note / mixed
 */
export const checkSettlement = (
  lines: { id: string; lineNo: number; owed: number; uom: string; decimals: number }[],
  input: { decision?: string; lines?: SettlementLineInput[] | null },
): { kind: 'replacement' | 'debit_note' | 'mixed'; parts: Map<string, SettlementPart> } => {
  const parts = new Map<string, SettlementPart>();
  const owing = lines.filter((l) => l.owed > 0);
  if (input.lines !== undefined && input.lines !== null) {
    if (input.decision) throw new DomainError('Give the decision for the whole return or per line, not both', 422);
    if (!Array.isArray(input.lines)) throw new DomainError('The lines are a list', 422);
    const byId = new Map(lines.map((l) => [l.id, l]));
    for (const r of input.lines) {
      const line = byId.get(r?.lineId);
      if (!line) throw new DomainError('A decision is for a line that is not on this return', 422);
      const at = `Line ${line.lineNo}`;
      if (parts.has(line.id)) throw new DomainError(`${at} is given twice`, 422);
      const part: SettlementPart = { replacement: 0, debit: 0 };
      for (const [k, field, what] of [['replacement', 'replacement', 'to replace'], ['debit', 'debitNote', 'to debit']] as const) {
        const v = r[field];
        if (v === undefined || v === null) continue;
        if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new DomainError(`${at}: the quantity ${what} must be 0 or more`, 422);
        if (roundTo(v, line.decimals) !== v) throw new DomainError(`${at}: ${v} is not a quantity of ${line.uom} (${line.decimals ? `at most ${line.decimals} decimals` : 'whole numbers only'})`, 422);
        part[k] = v;
      }
      if (q(part.replacement + part.debit) !== line.owed) {
        throw new DomainError(`${at}: ${line.owed} ${line.uom} ${line.owed === 1 ? 'is' : 'are'} owed: split ${line.owed === 1 ? 'it' : 'them'} between replacement and debit note (${q(part.replacement + part.debit)} given)`, 422);
      }
      parts.set(line.id, part);
    }
    const missing = owing.filter((l) => !parts.has(l.id));
    if (missing.length) throw new DomainError(`Say how line ${missing.map((l) => l.lineNo).join(', ')} ${missing.length > 1 ? 'are' : 'is'} settled: every owed quantity is replaced or debited`, 422);
  } else {
    const decision = String(input.decision || '');
    if (!(SETTLEMENTS as readonly string[]).includes(decision)) throw new DomainError('The supplier\'s decision is replacement or debit_note', 422);
    for (const l of owing) parts.set(l.id, decision === 'replacement' ? { replacement: l.owed, debit: 0 } : { replacement: 0, debit: l.owed });
    if (!owing.length) return { kind: decision as 'replacement' | 'debit_note', parts };
  }
  const replaced = [...parts.values()].some((p) => p.replacement > 0);
  const debited = [...parts.values()].some((p) => p.debit > 0);
  return { kind: replaced && debited ? 'mixed' : debited ? 'debit_note' : 'replacement', parts };
};
