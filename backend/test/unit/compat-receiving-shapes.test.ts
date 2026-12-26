/**
 * The receiving documents in the current app's shapes (src/compat/inventory/receiving/old-receiving.ts, pure): status
 * codes both ways, the list counts with every current code, the platform's refusals in the current words (quantities
 * in the PO's unit), the posted message, the activity wording
 */
import { describe, expect, test } from 'vitest';
import {
  DN_STATUS_IN, GRN_STATUS_IN, oldActivity, oldDebitNoteCounts, oldGrnCounts, oldGrnMessage, oldGrnStatus, oldPrStatus, oldReturnCounts, platformStatuses, postedMessage, PR_STATUS_IN,
} from '../../src/compat/inventory/receiving/old-receiving';

const U1 = '3eed1b97-1b49-4317-85b6-138c25079fcd';

describe('statuses', () => {
  test('platform → current codes', () => {
    expect(['draft', 'sent_to_qc', 'qc_done', 'cancelled'].map(oldGrnStatus)).toEqual(['draft', 'pending_qc', 'posted', 'cancelled']);
    expect(oldPrStatus('sent', null)).toBe('sent_to_vendor');
    expect(oldPrStatus('closed', 'replacement')).toBe('replacement_received');
    expect(oldPrStatus('closed', 'debit_note')).toBe('closed');
  });
  test('current codes asked by a list → the platform\'s; only codes the platform never has → an empty list ([])', () => {
    expect(platformStatuses(undefined, GRN_STATUS_IN)).toBeUndefined();
    expect(platformStatuses(['pending_qc', 'posted'], GRN_STATUS_IN)).toEqual(['sent_to_qc', 'qc_done']);
    // S5b: a QC recorded and not posted (the current app's Post to stock)
    expect(platformStatuses(['qc_passed', 'qc_failed'], GRN_STATUS_IN)).toEqual(['qc_passed', 'qc_failed']);
    // S5b: a return cancelled with its posted GRN
    expect(platformStatuses(['draft', 'submitted', 'cancelled'], PR_STATUS_IN)).toEqual(['draft', 'cancelled']);
    expect(platformStatuses(['draft', 'sent', 'accepted', 'disputed'], DN_STATUS_IN)).toEqual(['raised', 'disputed']);
  });
});

describe('counts', () => {
  test('every current status code, the platform tabs in their place', () => {
    const all = { total: 7, byStatus: { draft: 1, sent_to_qc: 2, qc_done: 3, cancelled: 1 }, views: { retest: 1 } };
    const inQc = { total: 6, byStatus: { draft: 0, sent_to_qc: 2, qc_done: 3, cancelled: 1 }, views: { retest: 1 } };
    expect(oldGrnCounts(all, inQc)).toEqual({
      total: 7,
      byStatus: { draft: 1, pending_qc: 2, qc_passed: 0, qc_failed: 0, posted: 3, cancelled: 1 },
      retestPending: { draft: 0, pending_qc: 0, qc_passed: 0, qc_failed: 0, posted: 1, cancelled: 0 },
      sentToQc: { draft: 0, pending_qc: 2, qc_passed: 0, qc_failed: 0, posted: 3, cancelled: 1 },
    });
    expect(oldReturnCounts({ total: 3, byStatus: { not_sent: 1, sent: 1, replacement: 0, debit_note: 0, closed: 1 }, views: {} }).byStatus).toMatchObject({ draft: 1, sent_to_vendor: 1, closed: 1, cancelled: 0 });
    expect(oldDebitNoteCounts({ total: 2, byStatus: { unsettled: 1, settled: 1 }, views: {} }).byStatus).toMatchObject({ accepted: 1, settled: 1, draft: 0 });
  });
});

describe('the current words of a refusal', () => {
  const lines = [{ itemName: 'Art Card', uom: 'Ream', decimals: 3, factor: 500, ordered: 6, receivedStock: 1000, closedShortStock: 0, receivedQty: 2, closedShortQty: 0 }];
  test('more than is open, in the PO\'s unit, naming the open GRNs', () => {
    expect(oldGrnMessage('Line 1: only 2 Ream are still open on PO-2026-0001 (2 Ream in GRN-2026-0004, not checked yet)', { lines }))
      .toBe('"Art Card": only 2 Ream can still be received (ordered 6, accepted so far 2, in other open GRNs 2 (GRN-2026-0004)).');
  });
  test('a quarantine bin; the QC sum and reasons; the receiver', () => {
    expect(oldGrnMessage('QC area is a quarantine location: goods are received into a store location', { lines }))
      .toBe('"Art Card": QC area is a quarantine bin, not a store bin. Choose a store bin for the receipt (rejected goods go to quarantine on their own when the GRN is posted).');
    expect(oldGrnMessage('Line 1: accepted (1500) + rejected (250) must be the 2000 Sheets received', { lines, qc: [{ accepted: 3, rejected: 0.5, received: 4 }] }))
      .toBe('"Art Card": accepted (3) + rejected (0.5) must equal received (4)');
    expect(oldGrnMessage('Line 1: choose the rejection reason (gsm_not_matching, other)', { lines })).toBe('"Art Card": choose the rejection reason');
    expect(oldGrnMessage('Line 1: describe the rejection reason', { lines })).toBe('"Art Card": describe the rejection reason');
    expect(oldGrnMessage('You received GRN-2026-0001: recording its QC needs the right grn_qc_own (the receiver is not the inspector)', { lines }))
      .toBe("You received GRN-2026-0001: only a role with 'QC own receipt' may record its quality check (the receiver is not the inspector). Ask a QC inspector, or log in as one.");
    expect(oldGrnMessage('Something else', { lines })).toBe('Something else');
  });
  test('the posted message', () => {
    expect(postedMessage({ grnNumber: 'GRN-1', items: [{ acceptedQty: 50, rejectedQty: 10 }] }, 'PR-1')).toBe('GRN-1 completed: 50 accepted added to stock; 10 rejected: purchase return PR-1 created.');
    expect(postedMessage({ grnNumber: 'GRN-2', items: [{ acceptedQty: 0, rejectedQty: 0 }] }, null)).toBe('GRN-2 completed: nothing added to stock.');
    expect(postedMessage({ grnNumber: 'GRN-3', items: [{ acceptedQty: 490, rejectedQty: 10, deliveredTo: 'Ajanta Plates' }] }, 'PR-2')).toBe('GRN-3 completed: 490 accepted, delivered to Ajanta Plates; 10 rejected: purchase return PR-2 created.');
    expect(postedMessage({ grnNumber: 'GRN-4', items: [{ acceptedQty: 500, rejectedQty: 0, deliveredTo: 'Ajanta Plates' }, { acceptedQty: 20, rejectedQty: 0, deliveredTo: null }] }, null)).toBe('GRN-4 completed: 500 accepted, delivered to Ajanta Plates; 20 accepted added to stock.');
  });
});

describe('activity', () => {
  test('the change history worded as the current timeline, newest first, actors as legacy ids', () => {
    const at = (m: number) => new Date(Date.UTC(2026, 9, 31, 10, m));
    const people = new Map([[U1, { _id: '3eed1b971b49431785b6138c', id: '3eed1b971b49431785b6138c', name: 'Isha', userName: 'isha' }]]);
    const grn = { items: [{ acceptedQty: 50, rejectedQty: 10 }], qualityCheckNotes: 'torn' };
    const out = oldActivity('grn', U1, [
      { action: 'create', changes: [{ field: 'status', from: null, to: 'draft' }], reason: null, userId: U1, at: at(1) },
      { action: 'transition', changes: [{ field: 'status', from: 'draft', to: 'sent_to_qc' }], reason: null, userId: U1, at: at(2) },
      { action: 'transition', changes: [{ field: 'status', from: 'sent_to_qc', to: 'qc_done' }], reason: null, userId: U1, at: at(3) },
    ], people, { grn });
    expect(out.docId).toBe('3eed1b971b49431785b6138c');
    expect(out.entries.map((e) => e.text)).toEqual([
      'completed the quality check: 50 accepted, 10 rejected; posted this: accepted goods to stock, rejected goods to quarantine',
      'submitted this for quality check',
      'created this',
    ]);
    expect(out.entries[0]).toMatchObject({ type: 'approved', comment: 'torn', actor: { id: '3eed1b971b49431785b6138c', name: 'Isha' } });
    const cancelled = oldActivity('grn', U1, [{ action: 'cancel', changes: [{ field: 'status', from: 'draft', to: 'cancelled' }], reason: 'wrong PO', userId: null, at: at(4) }], new Map());
    expect(cancelled.entries[0]).toMatchObject({ type: 'cancelled', text: 'Cancelled', comment: 'wrong PO', actor: null, actorName: 'System' });
  });
});
