import { DomainError } from '../domain-error';

/**
 * A document type's lifecycle (domain: no database): its statuses and the actions that move between them.
 * One state machine per document type, so a status can only change through an allowed action, and a refusal says
 * why ("Can't submit MR-2026-0012: it is approved").
 */
export interface LifecycleAction {
  from: string[];
  to: string;
  label?: string;
  /** Refused while a document made from this one is still open (cancel an MR only after its RFQ is cancelled) */
  requiresNoOpenSuccessors?: boolean;
  requiresReason?: boolean;
}

export interface Lifecycle {
  initial: string;
  /** Statuses in which the document no longer blocks the ones it came from */
  closed: string[];
  /** Statuses only documents from before hold (no action leads to them any more) */
  history?: string[];
  actions: Record<string, LifecycleAction>;
}

/** The shortest reason a step that needs one accepts */
export const MIN_REASON = 5;

export const defineLifecycle = (lifecycle: Lifecycle): Lifecycle => {
  const statuses = new Set(statusesOf(lifecycle));
  const unknownClosed = lifecycle.closed.filter((s) => !statuses.has(s));
  if (unknownClosed.length) throw new Error(`Closed statuses not reachable in this lifecycle: ${unknownClosed.join(', ')}`);
  return lifecycle;
};

export const statusesOf = (lifecycle: Lifecycle): string[] => [...new Set([lifecycle.initial, ...Object.values(lifecycle.actions).flatMap((a) => [...a.from, a.to]), ...(lifecycle.history ?? [])])];

export const isOpen = (lifecycle: Lifecycle, status: string): boolean => !lifecycle.closed.includes(status);

/** The status after `action`, or a refusal explaining why it is not allowed now */
export const nextStatus = (lifecycle: Lifecycle, current: string, action: string, documentLabel: string, reason?: string): string => {
  const a = lifecycle.actions[action];
  if (!a) throw new DomainError(`Unknown action "${action}" for ${documentLabel}`, 400);
  const what = a.label || action;
  if (!a.from.includes(current)) throw new DomainError(`Can't ${what} ${documentLabel}: it is ${current.replace(/_/g, ' ')}`, 409);
  if (a.requiresReason && !reason?.trim()) throw new DomainError(`A reason is required to ${what} ${documentLabel}`, 422);
  // A word or two that says something, as the current app ("no" is not a reason)
  if (a.requiresReason && (reason as string).trim().length < MIN_REASON) throw new DomainError(`The reason to ${what} ${documentLabel} needs at least ${MIN_REASON} characters`, 422);
  return a.to;
};
