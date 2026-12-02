import { describe, expect, test } from 'vitest';
import { checkQueueOrder, priorityOf, queueOrder, type QueueCard } from '../../src/modules/manufacturing/domain/queue-order';
import { DomainError } from '../../src/core/domain-error';

const refusal = (f: () => unknown) => {
  try {
    f();
    return null;
  } catch (e) {
    if (e instanceof DomainError) return e.message;
    throw e;
  }
};
const card = (id: string, over: Partial<QueueCard> = {}): QueueCard => ({ id, number: id, jobId: `job-${id}`, jobNumber: `JOB-${id}`, seq: 1, priority: 'normal', ...over });

describe('a machine\'s queue (owner 2026-12-02)', () => {
  test('running first, then priority, then the planner\'s place, the started ones, the delivery date, the booking, the oldest', () => {
    const cards = [
      card('late-due', { due: '2026-12-20' }),
      card('early-due', { due: '2026-12-05' }),
      card('urgent', { priority: 'urgent', due: '2026-12-30' }),
      card('low', { priority: 'low', due: '2026-12-01' }),
      card('running', { running: true, priority: 'low' }),
      card('started', { started: true, due: '2026-12-25' }),
      card('placed', { rank: 0, due: '2026-12-31' }),
      card('high', { priority: 'high' }),
    ];
    expect(queueOrder(cards).map((c) => c.id)).toEqual(['running', 'urgent', 'high', 'placed', 'started', 'early-due', 'late-due', 'low']);
    // Same delivery date: the booked start, then the oldest
    expect(queueOrder([card('b', { plannedStart: '2026-12-03T10:00:00Z' }), card('a', { plannedStart: '2026-12-03T08:00:00Z' })]).map((c) => c.id)).toEqual(['a', 'b']);
    // A job's steps on one machine in their order
    expect(queueOrder([card('back', { jobId: 'j', seq: 3 }), card('front', { jobId: 'j', seq: 2 })]).map((c) => c.id)).toEqual(['front', 'back']);
  });

  test('the priority read in words', () => {
    expect(priorityOf(' Urgent ')).toBe('urgent');
    expect(refusal(() => priorityOf('asap'))).toBe('The priority is one of: Urgent, High, Normal, Low');
  });

  test('the planner\'s order: the running card first, no card before a higher priority, a job\'s steps in order; else each card\'s place', () => {
    const run = card('run', { running: true });
    const u = card('u', { priority: 'urgent' });
    const n1 = card('n1');
    const n2 = card('n2');
    const front = card('front', { jobId: 'j', jobNumber: 'JOB-J', seq: 2, operation: 'Printing (front)' });
    const back = card('back', { jobId: 'j', jobNumber: 'JOB-J', seq: 3, operation: 'Printing (back)' });
    const queue = [run, u, n1, n2, front, back];
    // Allowed: n2 before n1 (same priority)
    expect([...checkQueueOrder(queue, ['run', 'u', 'n2', 'n1', 'front', 'back'], 'n2').entries()]).toEqual([['run', 0], ['u', 1], ['n2', 2], ['n1', 3], ['front', 4], ['back', 5]]);
    expect(refusal(() => checkQueueOrder(queue, ['u', 'run', 'n1', 'n2', 'front', 'back'], 'u'))).toBe('run (JOB-run) runs on the machine now: a card goes after it');
    expect(refusal(() => checkQueueOrder(queue, ['run', 'n1', 'u', 'n2', 'front', 'back'], 'n1')))
      .toBe('n1 (JOB-n1) is Normal: it can\'t go before u (JOB-u), which is Urgent. Raise JOB-n1\'s priority to put it among them');
    expect(refusal(() => checkQueueOrder(queue, ['run', 'u', 'n1', 'n2', 'back', 'front'], 'back')))
      .toBe('back (JOB-J, Printing (back)) can\'t go before front (JOB-J, Printing (front)): it is a later step of the same job');
    // A card the page didn't know, or one missing: read again
    expect(refusal(() => checkQueueOrder(queue, ['run', 'u', 'n1', 'n2', 'front'], 'n1'))).toBe('The queue changed since the page was read: read it again and move the card again');
  });
});
