/**
 * The MR compat mappings (src/compat/inventory/mr/old-mr.ts), pure: the platform's MR, figures and change documents in
 * the current app's shapes and words (materialRequisition.model.js, mrPlanning getRfqPlan, activity.service buildMR).
 */
import { buyLot } from '../../src/modules/masters/domain/item-types';
import { coverFromSupply } from '../../src/modules/stock/domain/mr-rules';
import { describe, expect, test } from 'vitest';
import {
  cannotSubmit, changedInMeantime, decisionCounts, inLineUnit, inStockUnit, mrListStatus, mrSteps, oldMr, oldMrMessage, oldMrStats, oldReview, oldReviewHistory, oldReviewStats,
  oldRfqPlan, oldTypeOf, PlatformMr, PlatformMrLine, platformDecision, platformTypeOf, reviewLinesMessage,
} from '../../src/compat/inventory/mr/old-mr';

const U = (n: number) => `${String(n).padStart(8, '0')}-1b49-4317-85b6-138c25079fcd`;
const L = (uuid: string) => uuid.replace(/-/g, '').slice(0, 24);

const line = (over: Partial<PlatformMrLine> = {}): PlatformMrLine => ({
  id: U(11), lineNo: 1, itemId: U(21), itemCode: 'OTH-0001', itemName: 'Review glue', uom: 'Kg', hsnCode: null, specification: '', quantity: 100, entryQuantity: 100, entryUom: 'Kg',
  decision: 'pending', approvedQty: null, decisionReason: null, decidedBy: null, decidedAt: null, rejectionOpen: false, rejectionAcceptedBy: null, rejectionAcceptedAt: null,
  rejectionLog: [], atReview: null, issuedQty: 0, reorderedQty: 0, parentLineId: null, sentForRfqAt: null, stillToIssue: 100,
  ...over,
} as PlatformMrLine);

const mrOf = (over: Partial<PlatformMr> = {}, lines: PlatformMrLine[] = [line()]): PlatformMr => ({
  id: U(1), number: 'MR-2026-0001', status: 'pending_approval', mrType: 'job', companyId: U(2), plantId: U(3), jobDocId: U(4), purposeCategory: null, purpose: null,
  requiredBy: '2026-11-10', remarks: null, requestedBy: U(5), submittedAt: new Date('2026-10-31T05:00:00Z'), departmentId: U(6), departmentName: 'Production', urgency: 'normal',
  rejectedOpen: 0, lines, ...over,
} as PlatformMr);

const personOf = (id: string | null | undefined) => (id ? { _id: L(id), id: L(id), name: id === U(7) ? 'Asha Approver' : 'Ravi Requester' } : null);
const figures = (over: Record<string, number> = {}) => ({ stillToIssue: 100, reserved: 30, free: 0, available: 30, short: 70, inRfq: 0, onOrder: 0, received: 0, coming: 0, comingOn: [], onBuyingList: 0, toRfq: 70, ...over });

describe('types and bodies', () => {
  test('platform MR types ↔ the current origin / mrType / isReorder', () => {
    expect(oldTypeOf('job', true)).toEqual({ origin: 'job_card', mrType: 'main', isReorder: false });
    expect(oldTypeOf('supplementary', true)).toEqual({ origin: 'job_card', mrType: 'supplementary', isReorder: false });
    expect(oldTypeOf('advance', false)).toEqual({ origin: 'advance_purchase', mrType: 'main', isReorder: false });
    expect(oldTypeOf('reorder', false)).toEqual({ origin: 'advance_purchase', mrType: 'supplementary', isReorder: true });
    expect(platformTypeOf({ origin: 'advance_purchase' })).toBe('advance');
    expect(platformTypeOf({ origin: 'job_card', jobCard: 'x' })).toBe('job');
    expect(platformTypeOf({ jobCard: 'x' })).toBe('job');
    expect(platformTypeOf({ jobCard: 'x', mrType: 'supplementary', supplementaryReason: { category: 'wastage' } })).toBe('supplementary');
    expect(platformTypeOf({ isReorder: true })).toBe('reorder');
    expect(platformTypeOf({ origin: 'sales_order' })).toBe('sales_order');
  });

  test('quantities between the line unit and the stock unit', () => {
    const ream = line({ quantity: 1500, entryQuantity: 3, entryUom: 'Ream', uom: 'Sheets' });
    expect(inLineUnit(ream, 500)).toBe(1);
    expect(inStockUnit(ream, 2)).toBe(1000);
    expect(platformDecision({ decision: 'approved', approvedQty: 2, reason: 'two reams' }, ream)).toEqual({ lineId: ream.id, decision: 'approve', quantity: 1000, reason: 'two reams' });
    expect(platformDecision({ decision: 'hold' }, ream)).toEqual({ lineId: ream.id, decision: 'hold' });
    expect(platformDecision({ decision: 'rejected', reason: 'no' }, ream)).toEqual({ lineId: ream.id, decision: 'reject', reason: 'no' });
    expect(decisionCounts([{ decision: 'approve' }, { decision: 'hold' }, { decision: 'approve' }])).toEqual({ approved: 2, hold: 1, rejected: 0 });
  });
});

describe('the MR', () => {
  test('a line decision as the review subdocument: none yet, held → hold, approved less only with approvedQty', () => {
    expect(oldReview(line(), personOf)).toEqual({});
    expect(oldReview(line({ decision: 'held', decidedBy: U(7), decidedAt: new Date('2026-10-31T06:00:00Z') }), personOf)).toMatchObject({ decision: 'hold', by: { name: 'Asha Approver' }, at: '2026-10-31T06:00:00.000Z' });
    expect(oldReview(line({ decision: 'approved', approvedQty: 100 }), personOf)).not.toHaveProperty('approvedQty');
    expect(oldReview(line({ decision: 'approved', approvedQty: 30, decisionReason: 'thirty' }), personOf)).toMatchObject({ decision: 'approved', approvedQty: 30, reason: 'thirty', askedQty: 100 });
    expect(oldReview(line({ decision: 'rejected', decisionReason: 'no' }), personOf)).toMatchObject({ decision: 'rejected', rejectionAccepted: false });
  });

  test('the document: legacy ids, statuses, job card populated, figures at review, send pending, the step dates from the history', () => {
    const at = '2026-10-31T06:00:00.000Z';
    const decided = line({ decision: 'approved', approvedQty: 100, decidedBy: U(7), decidedAt: new Date(at), atReview: { available: 30, toRfq: 70, at, projected: 5, projection: { onHand: 30, heldForMrs: 30, freeNow: 0, onOrder: 0, inRfq: 0, requested: 0, wanted: 25, waiting: 0, projected: 5 } } });
    const mr = mrOf({ status: 'approved' }, [decided]);
    const history = [
      { action: 'create', changes: [{ field: 'status', from: null, to: 'draft' }], reason: null, userId: U(5), at: '2026-10-31T04:00:00Z' },
      { action: 'transition', changes: [{ field: 'status', from: 'draft', to: 'pending_approval' }], reason: null, userId: U(5), at: '2026-10-31T05:00:00Z' },
      { action: 'update', changes: [{ field: 'line 1', from: 'pending', to: 'approved' }], reason: 'looks right', userId: U(7), at },
      { action: 'transition', changes: [{ field: 'status', from: 'pending_approval', to: 'approved' }], reason: null, userId: U(7), at },
    ];
    const old = oldMr(mr, {
      personOf, history, createdAt: '2026-10-31T04:00:00Z', updatedAt: at, createdBy: U(5), job: { id: U(4), number: 'JC-2026-0001', rows: [{ sobNumber: 'SOB-1', clientName: 'Acme' }] },
      parent: null, itemTypes: new Map([[U(21), 'other']]), figures: new Map([[U(11), figures()]]),
    });
    expect(old).toMatchObject({
      _id: L(U(1)), requisitionNo: 'MR-2026-0001', mrStatus: 'approved', origin: 'job_card', mrType: 'main', customerName: 'Acme', requiredDate: '2026-11-10T00:00:00.000Z',
      jobCard: { _id: L(U(4)), jobCardNo: { jobCardNo: 'JC-2026-0001', artWorkDetails: [{ sobNo: 'SOB-1', clientName: 'Acme' }] } },
      department: { _id: L(U(6)), name: 'Production' }, requestedBy: { name: 'Ravi Requester' },
      approvedAt: at, approvedBy: { name: 'Asha Approver' }, approvalComment: 'looks right', awaitingRfqSend: true,
    });
    expect(old.items[0]).toMatchObject({
      _id: L(U(11)), item: L(U(21)), itemType: 'other', quantity: 100, unit: 'Kg', availableStock: 30, rfqSendPending: true,
      stockAtReview: { available: 30, toRfq: 70, at, projected: 5, projection: { unit: 'Kg', wantedByApproved: 25, waitingApproval: 0 } },
    });
    expect(old.reviewHistory.map((h) => h.action)).toEqual(['submitted', 'approved']);
    expect(oldMr(mrOf({ status: 'approved' }, [line({ decision: 'approved', issuedQty: 10 })]), {
      personOf, history: [], createdAt: null, updatedAt: null, createdBy: null, job: null, parent: null, itemTypes: new Map(),
    }).mrStatus).toBe('partially_fulfilled');
    // A Job Material Demand: approved by the system as it is made, so the screens read it as approved from then
    const extras = { personOf, history: [], createdAt: null, updatedAt: null, createdBy: null, job: null, parent: null, itemTypes: new Map() };
    const jmd = oldMr(mrOf({ status: 'approved', systemDemand: true, number: 'JMD-261107-G' }, [line({ decision: 'approved' })]), extras);
    expect([jmd.mrStatus, jmd.approvedAt, jmd.approvalComment]).toEqual(['approved', new Date('2026-10-31T05:00:00Z'), 'Made by the system with its Job Card']);
    expect(oldMr(mrOf({ status: 'approved', systemDemand: false }, [line({ decision: 'approved' })]), extras).approvedAt).toBeNull();
  });

  test('the RFQ plan: need / toBuy / toRfq, a held line or one back in Review buys nothing, a line waiting for its Send for RFQ is not "to RFQ" yet', () => {
    const lines = [
      line({ decision: 'approved', approvedQty: 100, sentForRfqAt: new Date('2026-10-31T06:00:00Z') }),
      line({ id: U(12), lineNo: 2, itemName: 'Review thread', decision: 'held' }),
      line({ id: U(13), lineNo: 3, itemName: 'Review tape', decision: 'approved', approvedQty: 100 }),
      // Sent back to Review by the buyer (pending again on the approved MR): it still needs 70, buys nothing until decided
      line({ id: U(14), lineNo: 4, itemName: 'Review board', decisionReason: 'Sent back by the buyer: check the sheets' }),
    ];
    const plan = oldRfqPlan(mrOf({ status: 'approved' }, lines), {
      itemTypes: new Map([[U(21), 'other']]), personOf, rfqs: [], projected: new Map(),
      figures: new Map([[U(11), figures()], [U(12), figures({ toRfq: 0 })], [U(13), figures({ toRfq: 40 })], [U(14), figures()]]),
    });
    expect(plan.items.map((i) => [i.itemName, i.need, i.required, i.toBuy, i.toRfq, i.sendPending])).toEqual([
      ['Review glue', 70, 70, 70, 70, false], ['Review thread', 70, 0, 0, 0, false], ['Review tape', 70, 40, 40, 0, true], ['Review board', 70, 70, 0, 0, false],
    ]);
    expect(plan.summary).toMatchObject({ isApproved: true, hasJobCard: true, itemsToSend: 1, itemsToRfq: 1, byType: [{ itemType: 'other', items: 4, toRfq: 1 }] });
  });
});

describe('the history and activity', () => {
  const lineOf = (n: number) => (n === 1 ? { itemName: 'Held screw', uom: 'Nos' } : { itemName: 'Kept screen', uom: 'Nos' });
  test('field edits are minor changes in the current labels; held lines decided later; lines sent; a review folded into its approval', () => {
    const steps = mrSteps([
      { action: 'create', changes: [], reason: null, userId: U(5), at: '2026-10-31T04:00:00Z' },
      { action: 'update', changes: [{ field: 'remarks', from: null, to: 'Deliver to press 2' }, { field: 'requiredBy', from: '2026-11-10', to: '2026-11-12' }], reason: null, userId: U(5), at: '2026-10-31T04:10:00Z' },
      { action: 'transition', changes: [{ field: 'status', from: 'draft', to: 'pending_approval' }], reason: null, userId: U(5), at: '2026-10-31T05:00:00Z' },
      { action: 'update', changes: [{ field: 'line 1', from: 'pending', to: 'held' }, { field: 'line 2', from: 'pending', to: 'approved 30 of 50' }], reason: 'note', userId: U(7), at: '2026-10-31T06:00:00Z' },
      { action: 'transition', changes: [{ field: 'status', from: 'pending_approval', to: 'approved' }], reason: null, userId: U(7), at: '2026-10-31T06:00:00Z' },
      { action: 'update', changes: [{ field: 'line 2', from: 'approved', to: 'sent for RFQ' }], reason: null, userId: U(7), at: '2026-10-31T07:00:00Z' },
      { action: 'update', changes: [{ field: 'line 1', from: 'held', to: 'approved' }], reason: null, userId: U(7), at: '2026-10-31T08:00:00Z' },
    ], lineOf);
    expect(steps.map((s) => [s.type, s.text])).toEqual([
      ['created', 'created this'],
      ['field_change', 'changed the value of Remarks'],
      ['field_change', 'changed the value of Required by'],
      ['submitted', 'submitted this for review'],
      ['approved', 'Approved'],
      ['sent_for_rfq', 'sent it for RFQ'],
      ['hold_released', 'decided the items on hold: Held screw approved'],
    ]);
    expect(steps[1].change).toEqual({ field: 'remarks', label: 'Remarks', from: null, to: 'Deliver to press 2' });
    expect(steps[2].change).toEqual({ field: 'requiredDate', label: 'Required by', from: '10/11/2026', to: '12/11/2026' });
    expect(steps[4].comment).toBe('note');
    const history = oldReviewHistory(steps, personOf);
    expect(history.map((h) => h.action)).toEqual(['submitted', 'approved', 'sent_for_rfq', 'hold_released']);
    expect(changedInMeantime('MR-2026-0001', history[1])).toBe('MR-2026-0001 was just approved by Asha Approver. Reload it to see where it stands now, then decide again.');
    expect(changedInMeantime('MR-2026-0001', undefined)).toBe('MR-2026-0001 was just changed by someone else. Reload it to see where it stands now, then decide again.');
  });

  test('held, rejected, resubmitted', () => {
    const steps = mrSteps([
      { action: 'update', changes: [{ field: 'line 1', from: 'pending', to: 'held' }], reason: 'On hold: Held screw', userId: U(7), at: '2026-10-31T06:00:00Z' },
      { action: 'transition', changes: [{ field: 'status', from: 'pending_approval', to: 'under_review' }], reason: null, userId: U(7), at: '2026-10-31T06:00:00Z' },
      { action: 'transition', changes: [{ field: 'status', from: 'under_review', to: 'rejected' }], reason: 'Rejected: Held screw (no)', userId: U(7), at: '2026-10-31T07:00:00Z' },
      { action: 'transition', changes: [{ field: 'status', from: 'rejected', to: 'pending_approval' }], reason: null, userId: U(5), at: '2026-10-31T08:00:00Z' },
    ], lineOf);
    expect(steps.map((s) => [s.type, s.text, s.comment])).toEqual([
      ['held', 'put the items on hold', 'On hold: Held screw'], ['rejected', 'Rejected', 'Rejected: Held screw (no)'], ['resubmitted', 'resubmitted this for review', undefined],
    ]);
  });
});

describe('words and lists', () => {
  test("the platform's refusals in the current app's words", () => {
    expect(oldMrMessage('Line 1: the quantity must be more than 0')).toBe('Quantity must be a positive number');
    // Cancel refused while buying is open: the current app's words, for an MR and a Purchase Requisition alike
    expect(oldMrMessage("Can't cancel PRQ-2026-0002: RFQ-2026-0001 (sent) is still open. Deal with it first.")).toBe('PRQ-2026-0002 is already being purchased. Cancel RFQ-2026-0001 first.');
    expect(oldMrMessage("Can't close MR-2026-0003: RFQ-2026-0001 (sent), PO-2026-0004 (draft) are still open. Deal with them first.")).toBe('MR-2026-0003 is already being purchased. Cancel RFQ-2026-0001, PO-2026-0004 first.');
    expect(oldMrMessage('MR-2026-0001 is waiting for review: to change it, the approver rejects it'))
      .toBe('MR-2026-0001 is waiting for review, so it cannot be changed. To change it, the approver rejects it; then edit it and submit it again.');
    const own = 'MR-2026-0001 is your own: deciding it needs the right materialRequisition_approve_own';
    expect(oldMrMessage(own, 'decide')).toBe("You requested MR-2026-0001: only a role with 'Approve own MR' may decide its items. Ask another approver, or log in as one.");
    expect(oldMrMessage(own, 'approve')).toBe("You requested MR-2026-0001: only a role with 'Approve own MR' may approve it. Ask another approver, or log in as one.");
    expect(oldMrMessage(own, 'reject')).toBe("You requested MR-2026-0001: only a role with 'Approve own MR' may reject it. To withdraw your own MR, delete it (or cancel it).");
    expect(oldMrMessage('JC-2026-0001 needs 800 paper sheets. MR-2026-0001 already asks 800; this MR asks 800. Raise a supplementary MR for wastage if more sheets are really needed.'))
      .toBe('Job Card JC-2026-0001 needs 800 sheets of paper. MR-2026-0001 already requests 800; this MR asks 800. Raise a supplementary MR for wastage if more sheets are really needed.');
    expect(oldMrMessage('JC-2026-0001 needs 12000 paper sheets. this MR asks 15000. Reduce it to 12000 sheets, or raise a supplementary MR for wastage.'))
      .toBe('Job Card JC-2026-0001 needs 12,000 sheets of paper. this MR asks 15,000. Reduce it to 12,000 sheets, or raise a supplementary MR for wastage.');
    expect(oldMrMessage('JC-2026-0001 already has MR-2026-0001. For extra material, raise a supplementary MR (with the reason) instead of a second MR.'))
      .toBe('Job Card JC-2026-0001 already has MR-2026-0001. For extra material, raise a supplementary MR (with the reason) instead of a second MR.');
    expect(oldMrMessage('Something else')).toBe('Something else');
    expect(cannotSubmit('pending_approval')).toBe("Cannot submit MR in 'pending_approval' status. Only draft or rejected MRs can be submitted.");
  });

  test('the MR list buttons (listConfigs MR_VIEWS) as the platform list status words', () => {
    const notPartly = { rejectedOpen: { $in: [0, null] } };
    const of = (f: object) => mrListStatus({ $and: [f] });
    expect(of({ mrStatus: { $in: ['draft'] } })).toBe('draft');
    expect(of({ mrStatus: { $in: ['pending_approval', 'under_review'] }, ...notPartly })).toBe('submitted');
    expect(of({ mrStatus: { $in: ['approved', 'partially_fulfilled'] }, ...notPartly })).toBe('approved');
    expect(of({ mrStatus: { $in: ['fulfilled'] }, ...notPartly })).toBe('fulfilled');
    expect(of({ $or: [{ mrStatus: { $in: ['rejected'] } }, { rejectedOpen: { $gt: 0 }, mrStatus: { $nin: ['closed', 'cancelled'] } }] })).toBe('rejected');
    expect(of({ mrStatus: { $in: ['closed'] } })).toBe('closed');
    expect(of({ mrStatus: { $in: ['cancelled'] } })).toBe('cancelled');
    expect(mrListStatus({ mrStatus: { $in: ['approved', 'partially_fulfilled'] }, approvedAt: { $ne: null } })).toBe('approved');
    expect(mrListStatus(null)).toBeUndefined();
  });

  test('the KPI counts and the review-lines message', () => {
    expect(oldMrStats({ total: 9, byStatus: { draft: 1, submitted: 2, approved: 3, fulfilled: 1, rejected: 1, closed: 0, cancelled: 1 } }, 2))
      .toEqual({ total: 9, pendingApproval: 2, approved: 3, rejected: 1, draft: 1, fulfilled: 1, submitted: 2, cancelled: 1, closed: 0, approvedOpen: 3 });
    expect(oldReviewStats({ total: 5, byTab: { pending: 1, in_process: 2, approved: 1, rejected: 1, ended: 0 } })).toEqual({ pending: 1, inProcess: 2, approved: 1, rejected: 1, ended: 0, total: 5 });
    expect(reviewLinesMessage('approved', { approved: 2, hold: 1, rejected: 1 }, 1)).toBe('Material requisition approved (2 approved, 1 on hold, 1 rejected). 1 item(s) are short in stock: send them for RFQ in step 3 (Approved).');
    expect(reviewLinesMessage('held', { approved: 0, hold: 2, rejected: 0 }, 0)).toBe('Every item is on hold: the MR stays in review until they are released (2 on hold).');
    expect(reviewLinesMessage('rejected', { approved: 0, hold: 0, rejected: 1 }, 0)).toBe('Every item was rejected: the MR went back to the requester.');
    expect(reviewLinesMessage('released', { approved: 1, hold: 0, rejected: 0 }, 0)).toBe('Held items decided (1 approved).');
  });
});

describe('the net requirement and the lot', () => {
  test('a line takes what is coming in queue order; what a line brings beyond its shortage is spare; a line of its own covers itself first', () => {
    const a = coverFromSupply([{ lineId: 'a', short: 5, own: 0 }, { lineId: 'b', short: 5, own: 0 }], 7);
    expect([a.coming.get('a'), a.coming.get('b'), a.left]).toEqual([5, 2, 0]);
    const b = coverFromSupply([{ lineId: 'a', short: 5, own: 20 }, { lineId: 'b', short: 5, own: 0 }], 0);
    expect([b.coming.get('a'), b.coming.get('b'), b.left]).toEqual([0, 5, 10]);
    const c = coverFromSupply([{ lineId: 'a', short: 5, own: 2 }], 1);
    expect([c.coming.get('a'), c.left]).toEqual([1, 0]);
    expect(coverFromSupply([], 4).left).toBe(4);
  });

  test('a shortage is bought as: a floor item at least its Reorder Quantity, then whole packs; nothing short, nothing bought', () => {
    expect(buyLot(0.06, { pack: null, reorderQty: 50, floor: true })).toBe(50);
    expect(buyLot(60, { pack: null, reorderQty: 50, floor: true })).toBe(60);
    expect(buyLot(0.06, { pack: 1, reorderQty: null, floor: true })).toBe(1);
    expect(buyLot(51, { pack: 20, reorderQty: 50, floor: true })).toBe(60);
    expect(buyLot(0.06, { pack: null, reorderQty: null, floor: true })).toBe(0.06);
    expect(buyLot(5, { pack: null, reorderQty: 50, floor: false })).toBe(5);
    expect(buyLot(0, { pack: 1, reorderQty: 50, floor: true })).toBe(0);
  });
});
