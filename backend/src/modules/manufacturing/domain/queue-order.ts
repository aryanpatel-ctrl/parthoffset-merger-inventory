import { DomainError } from '../../../core/domain-error';

/**
 * A job's priority on the floor and the order of a machine's queue (owner 2026-12-02: "the urgent client's job first,
 * carefully, with every Work Order's delivery date"). Rules only, no database.
 *
 * - A Work Order is Urgent, High, Normal (the default) or Low.
 * - A machine's queue: the card running on it first (a job on the machine is never pulled off), then by its job's
 *   priority, then where the planner put it (dragged on the Plant Floor, among the cards of its priority), then the cards
 *   already started (set up on the machine), then the earliest delivery date, then the booked start, then the oldest.
 * - The planner's order is refused when it puts a card before the one running, before a card of a higher priority (the
 *   priority is the job's: raise it there), or a job's later step before its earlier one on the same machine.
 */
export const PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };

export const priorityOf = (v: unknown): Priority => {
  const s = String(v ?? '').trim().toLowerCase();
  if ((PRIORITIES as readonly string[]).includes(s)) return s as Priority;
  throw new DomainError('The priority is one of: Urgent, High, Normal, Low', 422);
};
export const priorityWeight = (p: string | null | undefined) => {
  const i = (PRIORITIES as readonly string[]).indexOf(String(p ?? 'normal'));
  return i < 0 ? 2 : i;
};

export interface QueueCard {
  id: string;
  number?: string | null;
  jobId: string;
  jobNumber?: string | null;
  seq: number;
  operation?: string | null;
  priority: string;
  running?: boolean;
  started?: boolean;
  rank?: number | null;
  due?: Date | string | null;
  plannedStart?: Date | string | null;
  createdAt?: Date | string | null;
}

const time = (v: Date | string | null | undefined) => (v ? new Date(v).getTime() : Number.POSITIVE_INFINITY);
const diff = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);

/** A machine's queue in its order */
export const queueOrder = <T extends QueueCard>(cards: T[]): T[] => [...cards].sort((a, b) =>
  diff(a.running ? 0 : 1, b.running ? 0 : 1)
  || diff(priorityWeight(a.priority), priorityWeight(b.priority))
  || diff(a.rank ?? Number.POSITIVE_INFINITY, b.rank ?? Number.POSITIVE_INFINITY)
  || diff(a.started ? 0 : 1, b.started ? 0 : 1)
  || diff(time(a.due), time(b.due))
  || diff(time(a.plannedStart), time(b.plannedStart))
  || diff(time(a.createdAt), time(b.createdAt))
  || (a.jobId === b.jobId ? diff(a.seq, b.seq) : 0)
  || a.id.localeCompare(b.id));

const named = (c: QueueCard) => `${c.number ?? 'A card'}${c.jobNumber ? ` (${c.jobNumber}${c.operation ? `, ${c.operation}` : ''})` : ''}`;

/**
 * The planner's new order of a machine's queue checked: every card of the queue once, the one running first, no card
 * before one of a higher priority, a job's steps in their order. Refused in words naming the cards; else each card's
 * place (its rank) in the new order
 */
export const checkQueueOrder = <T extends QueueCard>(current: T[], order: string[], movedId?: string): Map<string, number> => {
  const byId = new Map(current.map((c) => [c.id, c]));
  if (order.length !== current.length || new Set(order).size !== order.length || order.some((id) => !byId.has(id))) {
    throw new DomainError('The queue changed since the page was read: read it again and move the card again', 409);
  }
  const list = order.map((id) => byId.get(id) as T);
  const running = list.find((c) => c.running);
  if (running && list[0].id !== running.id) throw new DomainError(`${named(running)} runs on the machine now: a card goes after it`, 422);
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i];
      const b = list[j];
      if (a.running || b.running) continue;
      if (priorityWeight(a.priority) > priorityWeight(b.priority)) {
        const moved = movedId === b.id ? b : a;
        const other = moved === a ? b : a;
        throw new DomainError(`${named(a)} is ${PRIORITY_LABEL[priorityOf(a.priority)]}: it can't go before ${named(b)}, which is ${PRIORITY_LABEL[priorityOf(b.priority)]}. `
          + `${moved === a ? `Raise ${a.jobNumber ?? 'its job'}'s priority to put it among them` : `Keep ${named(other)} first, or change a job's priority`}`, 422);
      }
      if (a.jobId === b.jobId && a.seq > b.seq) {
        throw new DomainError(`${named(a)} can't go before ${named(b)}: it is a later step of the same job`, 422);
      }
    }
  }
  return new Map(list.map((c, i) => [c.id, i]));
};
