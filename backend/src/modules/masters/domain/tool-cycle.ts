import { DomainError } from '../../../core/domain-error';

/**
 * The tool cycle (owner 2026-12-24, step 2 of docs/manufacturing-plan-2026-12-24.md; the PDF Job_Sheet_to_Shop_Floor_Flow
 * pages 3 and 19): Inspect > Ready > Issued > Returned (Inspect) > Inspect. Only a Ready tool is issued; a returned one
 * is inspected before it is used again; a damaged one is blocked until it is repaired and inspected again; an obsolete
 * revision is retired (made inactive) and may be brought back to be inspected.
 */
export const TOOL_CONDITIONS = {
  inspect: { label: 'To Inspect' },
  ready: { label: 'Ready' },
  issued: { label: 'Issued' },
  damaged: { label: 'Damaged' },
  // Its life is used up (the architecture flow: Refurbish_Required): blocked until refurbished, or its use allowed
  refurbish: { label: 'Refurbish Required' },
  retired: { label: 'Retired' },
} as const;
export type ToolCondition = keyof typeof TOOL_CONDITIONS;

/** What a move needs: the conditions it starts from, where it ends, whether it needs a note (why) */
export const TOOL_MOVES = {
  issue: { label: 'Issue', from: ['ready'], to: 'issued', needsNote: false },
  return: { label: 'Return', from: ['issued'], to: 'inspect', needsNote: false },
  inspect_ok: { label: 'Inspected: OK', from: ['inspect'], to: 'ready', needsNote: false },
  // Found damaged on inspection, or in the store
  inspect_damaged: { label: 'Damaged', from: ['inspect', 'ready', 'refurbish'], to: 'damaged', needsNote: true },
  repaired: { label: 'Repaired', from: ['damaged'], to: 'inspect', needsNote: true },
  // Its life used up and refurbished (re-ruled, re-chromed, remade): a new life starts, inspected before it is used
  refurbished: { label: 'Refurbished', from: ['refurbish'], to: 'inspect', needsNote: true },
  // Authorised to run past its life for so many uses more (its own right), said why
  allow_use: { label: 'Allow use', from: ['refurbish'], to: 'ready', needsNote: true },
  retire: { label: 'Retire', from: ['inspect', 'ready', 'damaged', 'refurbish'], to: 'retired', needsNote: true },
  reinstate: { label: 'Bring back', from: ['retired'], to: 'inspect', needsNote: false },
} as const satisfies Record<string, { label: string; from: readonly ToolCondition[]; to: ToolCondition; needsNote: boolean }>;
export type ToolMove = keyof typeof TOOL_MOVES;

export const conditionLabel = (c: string): string => (TOOL_CONDITIONS as Record<string, { label: string }>)[c]?.label ?? c;

/** Why a tool in this condition can't be issued or used for a job (null: it can) */
export const blockedWhy = (code: string, condition: string): string | null => {
  switch (condition) {
    case 'ready': return null;
    case 'issued': return `${code} is issued: it is returned and inspected first`;
    case 'inspect': return `${code} is to be inspected: inspect it first`;
    case 'damaged': return `${code} is damaged: it is repaired and inspected again first`;
    case 'refurbish': return `${code} has used up its life: it is refurbished, or its further use allowed, first (Master › Tools)`;
    case 'retired': return `${code} is retired: bring it back and inspect it first`;
    default: return `${code} is ${condition}`;
  }
};

/** A tool kept for repeat orders may be chosen for one unless it is damaged or retired (inspected before it is issued) */
export const reuseBlockedWhy = (code: string, condition: string): string | null =>
  condition === 'damaged' || condition === 'retired' || condition === 'refurbish' ? blockedWhy(code, condition) : null;

export const moveOf = (v: unknown): ToolMove => {
  const k = String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!(k in TOOL_MOVES)) throw new DomainError(`The move is one of ${Object.keys(TOOL_MOVES).join(', ')}`, 422);
  return k as ToolMove;
};

/**
 * A move checked against the tool's condition: where it goes, or the refusal. Issue is refused with the reason the
 * tool is blocked; a move that needs a note (damaged, repaired, retired) is refused without one. A return goes to
 * inspection only when the factory inspects tools (`inspect`, the setting tools.received_inspection); otherwise it is
 * Ready at once (owner 2026-12-25: received and returned are ready)
 */
export const checkMove = (code: string, condition: string, move: ToolMove, note: string | null, inspect = true): ToolCondition => {
  const m = TOOL_MOVES[move];
  if (!(m.from as readonly string[]).includes(condition)) {
    if (move === 'issue') throw new DomainError(blockedWhy(code, condition) as string, 409);
    throw new DomainError(`${code} is ${conditionLabel(condition).toLowerCase()}: ${m.label.toLowerCase()} is for a tool that is ${m.from.map((f) => conditionLabel(f).toLowerCase()).join(' or ')}`, 409);
  }
  if (m.needsNote && !note) throw new DomainError(`Say why (${m.label.toLowerCase()}: ${code})`, 422);
  return move === 'return' && !inspect ? 'ready' : m.to;
};

/** The uses a return adds (impressions or jobs, as the factory counts): a whole number from 1; none given: 1 */
export const usesOf = (v: unknown): number => {
  if (v === undefined || v === null || v === '') return 1;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000) throw new DomainError('The uses are a whole number from 1 to 1,000,000', 422);
  return n;
};

/** A tool's life: the uses it gives before it is refurbished (none: no limit), from where its present life started */
export interface ToolLife { usageCount: number; maxUses: number | null; lifeFrom: number; lifeExtra: number }
/** The uses of its present life, and what is left before it is refurbished (null: no limit) */
export const lifeOf = (t: ToolLife): { used: number; limit: number | null; left: number | null } => {
  const used = Math.max(0, t.usageCount - t.lifeFrom);
  const limit = t.maxUses === null ? null : t.maxUses + t.lifeExtra;
  return { used, limit, left: limit === null ? null : Math.max(0, limit - used) };
};
/** Its life is used up: it is refurbished before the next job */
export const lifeOver = (t: ToolLife): boolean => {
  const l = lifeOf(t);
  return l.limit !== null && l.used >= l.limit;
};
/** The life it is given: a whole number of uses from 1; none: no limit */
export const maxUsesOf = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 100_000_000) throw new DomainError('The life is a whole number of uses from 1 to 10,00,00,000 (blank: no limit)', 422);
  return n;
};
