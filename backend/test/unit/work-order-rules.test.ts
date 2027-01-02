/** The Work Order's rules (manufacturing step 2; the 40-page PDF pages 4, 24, test 07) */
import { describe, expect, test } from 'vitest';
import { addDays, linesDiffer, mrLineWord, needByProblem, proposedNeedBy, ReleaseFacts, releaseChecks, TOOL_TABS, toolState } from '../../src/modules/manufacturing/domain/work-order-rules';

describe('the work order need-by date and its MR lines', () => {
  test('PDF test 07: due day 8 less 7 standard production days is day 1; a proposal before today is today', () => {
    expect(proposedNeedBy('2027-01-08', 7, '2027-01-01')).toEqual({ proposed: '2027-01-01', needBy: '2027-01-01', how: 'due 2027-01-08 less 7 standard production days = 2027-01-01' });
    expect(proposedNeedBy('2027-01-08', 7, '2027-01-03')).toEqual({ proposed: '2027-01-01', needBy: '2027-01-03', how: 'due 2027-01-08 less 7 standard production days = 2027-01-01, past: 2027-01-03' });
    expect(proposedNeedBy('2027-03-02', 1, '2027-01-01').how).toBe('due 2027-03-02 less 1 standard production day = 2027-03-01');
    expect([addDays('2028-02-28', 1), addDays('2027-01-01', -1)]).toEqual(['2028-02-29', '2026-12-31']);
  });

  test('another date than proposed needs its reason; never in the past or after the due date; a real date', () => {
    const base = { proposed: '2027-01-01', due: '2027-01-08', today: '2027-01-01', reason: null };
    expect(needByProblem({ ...base, needBy: '2027-01-01' })).toBeNull();
    expect(needByProblem({ ...base, needBy: '2027-01-03' })).toBe('Say why the material is needed by 2027-01-03, not 2027-01-01 as proposed (at least 5 characters)');
    expect(needByProblem({ ...base, needBy: '2027-01-03', reason: 'press booked' })).toBeNull();
    expect(needByProblem({ ...base, needBy: '2026-12-31', reason: 'early' })).toBe("The material need-by date can't be in the past (2026-12-31)");
    expect(needByProblem({ ...base, needBy: '2027-01-09', reason: 'late board' })).toBe("The material need-by date can't be after the due date (2027-01-08)");
    expect(needByProblem({ ...base, needBy: '2027-02-31' })).toBe('The material need-by date must be a real date (YYYY-MM-DD)');
  });

  test('the MR asks the plan\'s lines as planned; what differs is named; a line reads as its status only', () => {
    const planned = [{ itemId: 'a', quantity: 1300, name: 'FBB 300' }, { itemId: 'b', quantity: 1.25, name: 'Black' }];
    expect(linesDiffer(planned, [{ itemId: 'a', quantity: 1300 }, { itemId: 'b', quantity: 1.2504 }])).toEqual([]);
    expect(linesDiffer(planned, [{ itemId: 'a', quantity: 1400 }, { itemId: 'c', quantity: 1 }])).toEqual(['FBB 300 is 1400, the plan says 1300', 'Black is missing', 'an item not on the plan is asked']);
    expect(['pending', 'approved', 'held', 'rejected'].map((d) => mrLineWord(d))).toEqual(['Open', 'Decided', 'Held', 'Rejected']);
    // Approved: by what is held for it and what is bought or coming (PDF page 16)
    const f = { stillToIssue: 1200, reserved: 0, inRfq: 0, onOrder: 0, coming: 0 };
    expect(mrLineWord('approved', f)).toBe('Decided');
    expect(mrLineWord('approved', { ...f, inRfq: 1200 })).toBe('On the way');
    expect(mrLineWord('approved', f, true)).toBe('Sent for RFQ');
    expect(mrLineWord('approved', { ...f, onBuyingList: 1200 })).toBe('On Buying List');
    expect(mrLineWord('approved', { ...f, inRfq: 1200 }, true)).toBe('On the way');
    expect(mrLineWord('approved', { ...f, reserved: 600, onOrder: 600 })).toBe('Part reserved');
    expect(mrLineWord('approved', { ...f, reserved: 1200 })).toBe('Fully reserved');
    expect(mrLineWord('approved', { ...f, stillToIssue: 0 })).toBe('Issued');
    expect(mrLineWord('pending', { ...f, reserved: 1200 })).toBe('Open');
  });

  test('a needed tool: where it stands, from its Process Approval step and then its tool (PDF pages 3, 19)', () => {
    expect(toolState(null, null)).toBe('not_requested');
    expect(['pending', 'draft', 'sent', 'viewed', 'responded', 'correction_required', 'rejected'].map((st) => toolState(st, null)))
      .toEqual(['requested', 'requested', 'with_vendor', 'with_vendor', 'to_review', 'correction', 'correction']);
    // Approved, done or reused: the tool's own condition; none registered yet says so
    // The die's drawing approved: the die itself is still with the vendor
    expect(toolState('drawing_approved', null)).toBe('with_vendor');
    expect(['done', 'approved', 'reused'].map((st) => toolState(st, null))).toEqual(['not_registered', 'not_registered', 'not_registered']);
    expect(['ready', 'inspect', 'issued', 'damaged', 'retired'].map((c) => toolState('done', c))).toEqual(['ready', 'inspect', 'issued', 'damaged', 'retired']);
    // Each state in one tab
    const all = Object.values(TOOL_TABS).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('an operation\'s release checklist (PDF page 8; owner 2026-12-24: operation by operation)', () => {
  const facts = (x: Partial<ReleaseFacts> = {}): ReleaseFacts => ({
    sheetRevision: 2, plannedRevision: 2, jobSheetNumber: '261213-B', artworksNotApproved: [], incompleteLines: [], step: { seq: 1, label: 'Printing' }, materialWhy: [], hasMaterial: true, before: [],
    tools: [{ kind: 'printing_plate', label: 'Printing Plate', says: 'PL-1: Ready', ready: true }, { kind: 'die_drawing', label: 'Die Drawing', says: 'PS-1: With the vendor', ready: false }],
    toolsAtRelease: ['printing_plate'], operations: [{ seq: 1, label: 'Printing', placed: true }, { seq: 2, label: 'Die-cut', placed: true }],
    heldOrders: [], lastDay: '2027-01-05', afterDays: 1, dueDate: '2027-01-08', late: 'allow', ...x,
  });
  const blocking = (f: ReleaseFacts) => releaseChecks(f).filter((c) => c.blocks).map((c) => `${c.key}: ${c.says}`);
  test('all passed: plates ready, the die only before die cutting, finished before due', () => {
    const checks = releaseChecks(facts());
    expect(checks.map((c) => [c.key, c.ok])).toEqual([['artwork', true], ['calculation', true], ['material', true], ['tools', true], ['schedule', true], ['order', true], ['holds', true], ['due', true]]);
    expect(checks.find((c) => c.key === 'tools')?.says).toBe('Printing Plate ready; before their operation starts: Die Drawing');
    expect(checks.find((c) => c.key === 'due')?.says).toBe('Last operation 2027-01-05 + 1 day final inspection and dispatch = 2027-01-06; due 2027-01-08');
    expect(checks.find((c) => c.key === 'material')?.says).toBe('Every MR line of Printing fully reserved');
    expect(releaseChecks(facts({ hasMaterial: false })).find((c) => c.key === 'material')?.says).toBe('Printing uses no material of the MR');
  });
  test('each missing thing keeps it back, named; its own slot placed; the ones before it released first', () => {
    expect(blocking(facts({ sheetRevision: 3, artworksNotApproved: ['A-1 (correction)'] }))).toEqual(['artwork: 261213-B changed after its plan (revision 3, planned 2): plan it again']);
    expect(blocking(facts({ artworksNotApproved: ['A-1 (correction)'], incompleteLines: ['Glue'], materialWhy: ['Board: Part reserved'], heldOrders: ['OR-7'] }))).toEqual([
      'artwork: Not approved now: A-1 (correction)', 'calculation: Not worked out: Glue', 'material: Board: Part reserved', 'holds: On hold: OR-7']);
    expect(blocking(facts({ tools: [{ kind: 'printing_plate', label: 'Printing Plate', says: 'PS-9: With the vendor', ready: false }] }))).toEqual(['tools: Not ready: Printing Plate (PS-9: With the vendor)']);
    expect(blocking(facts({ toolsAtRelease: ['printing_plate', 'die_drawing'] }))).toEqual(['tools: Not ready: Die Drawing (PS-1: With the vendor)']);
    // A cancelled order: one of several only says so; every one cancelled keeps the release back
    expect(blocking(facts({ cancelledOrders: ['OR-7'] }))).toEqual([]);
    expect(releaseChecks(facts({ cancelledOrders: ['OR-7'] })).find((c) => c.key === 'holds')).toMatchObject({ ok: false, blocks: false, says: 'Cancelled: OR-7' });
    expect(blocking(facts({ cancelledOrders: ['OR-7'], everyOrderCancelled: true }))).toEqual(['holds: Cancelled: OR-7 (nothing is left to make it for: stop the job)']);
    // Only its own slot is needed (owner 2026-12-24): the others may be placed later
    const later = facts({ operations: [{ seq: 1, label: 'Printing', placed: true }, { seq: 2, label: 'Die-cut', placed: false }], lastDay: null });
    expect(blocking(later)).toEqual([]);
    expect(releaseChecks(later).find((c) => c.key === 'schedule')?.says).toBe('Printing placed; not placed yet: 2 Die-cut');
    expect(blocking(facts({ operations: [{ seq: 1, label: 'Printing', placed: false }], lastDay: null }))).toEqual(['schedule: Printing is not placed yet: place it on the board']);
    expect(blocking(facts({ step: { seq: 2, label: 'Die-cut' }, before: ['1 Printing'] }))).toEqual(['order: Release 1 Printing first: Die-cut comes after it']);
  });
  test('a late finish is shown; it keeps the release back only with the stop setting', () => {
    const late = facts({ lastDay: '2027-01-09' });
    expect(releaseChecks(late).find((c) => c.key === 'due')).toMatchObject({ ok: false, blocks: false, says: 'Last operation 2027-01-09 + 1 day final inspection and dispatch = 2027-01-10; due 2027-01-08: 2 days late (raise its priority or agree a new date with sales)' });
    expect(blocking({ ...late, late: 'stop' })).toEqual(['due: Last operation 2027-01-09 + 1 day final inspection and dispatch = 2027-01-10; due 2027-01-08: 2 days late (raise its priority or agree a new date with sales)']);
  });
});
