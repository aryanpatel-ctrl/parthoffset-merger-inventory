/**
 * The RFQ area's mappings (src/compat/inventory/rfq/old-rfq.ts), pure: the platform's RFQ, quotes, review and change
 * documents in the current app's statuses, shapes and words.
 */
import { describe, expect, test } from 'vitest';
import {
  ChangeRow, csStatusOf, endOfDay, oldQuote, oldSnapshot, PlatformQuote, quoteLineMessage, readyMrs, reviewActivity, reviewHistory, rfqActivity, rfqLineMessage, rfqListStatusOf, rfqStatusOf,
  rfqStatusQuery, selfReviewMessage, waitingRows, WaitingLine,
} from '../../src/compat/inventory/rfq/old-rfq';

const U = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const L = (n: number) => `${String(n).padStart(8, '0')}00004000800000000000`.slice(0, 24);
const at = (s: number) => new Date(Date.UTC(2026, 9, 31, 4, 0, s)).toISOString();

describe('statuses', () => {
  test('the RFQ: from the platform status, the answers of the suppliers still asked, and its review', () => {
    const asked = (...r: string[]) => r.map((response) => ({ status: 'invited', response }));
    expect(rfqStatusOf('draft', [])).toBe('draft');
    expect(rfqStatusOf('sent', asked('pending', 'pending'))).toBe('sent');
    expect(rfqStatusOf('sent', asked('quoted', 'pending'))).toBe('partially_received');
    expect(rfqStatusOf('sent', [...asked('quoted', 'declined'), { status: 'withdrawn', response: 'pending' }])).toBe('all_received');
    expect(rfqStatusOf('sent_for_review', asked('quoted', 'quoted'))).toBe('all_received');
    expect(rfqStatusOf('sent_for_review', asked('quoted'), true)).toBe('closed');
    expect(rfqStatusOf('closed', asked('quoted'))).toBe('po_generated');
    expect(rfqListStatusOf('sent', { suppliers: 2, quotes: 1, responses: 1 })).toBe('partially_received');
    expect(rfqListStatusOf('sent', { suppliers: 2, quotes: 1, responses: 2 })).toBe('all_received');
    expect(rfqListStatusOf('cancelled', { suppliers: 2, quotes: 0, responses: 0 })).toBe('cancelled');
  });

  test('the review: pending without / with a choice, sent back, sent for PO, cancelled', () => {
    expect([csStatusOf('pending', false), csStatusOf('pending', true), csStatusOf('sent_back', false), csStatusOf('sent_for_po', true), csStatusOf('cancelled', false)])
      .toEqual(['pending_review', 'selected', 'returned', 'sent_for_po', 'cancelled']);
  });

  test('the list\'s rfqStatus words as the platform list\'s, and whether the waiting rows are asked', () => {
    expect(rfqStatusQuery(undefined)).toEqual({ statuses: null, waiting: true });
    expect(rfqStatusQuery('waiting_for_rfq')).toEqual({ statuses: [], waiting: true });
    expect(rfqStatusQuery('sent,partially_received')).toEqual({ statuses: ['awaiting'], waiting: false });
    expect(rfqStatusQuery('all_received')).toEqual({ statuses: ['quotes_in'], waiting: false });
    expect(rfqStatusQuery('sent_for_review')).toEqual({ statuses: ['sent_for_review', 'closed'], waiting: false });
    expect(rfqStatusQuery('po_generated,cancelled').statuses).toEqual(['closed', 'cancelled']);
  });
});

describe('shapes', () => {
  const quote: PlatformQuote = {
    id: U(11), docId: U(12), number: 'QT-2026-0001', supplierId: U(2), supplierName: 'Alpha', revision: 2, status: 'current', source: 'supplier_link', contactName: 'Ravi',
    validUntil: '2026-11-30', paymentTerms: 'net_30', isInterState: false, discountPercent: 0, freightCharges: 100, packingCharges: 0, otherCharges: 0,
    taxableAmount: 5700, cgstAmount: 513, sgstAmount: 513, igstAmount: 0, totalAmount: 6826, gstCreditable: true, landedAmount: 5800, removedReason: null, createdAt: at(1),
    lines: [{ rfqLineId: U(5), quantity: 600, uom: 'Sheets', rate: 9.5, gstPercent: 18, deliveryDays: 3, taxableAmount: 5700, gstAmount: 1026, amount: 6726, discountPercent: 0, landedAmount: 5800 }],
  };

  test('a quote: its quote document\'s id (kept by its revisions), money as recorded, lines by the RFQ line\'s index, revision from 0', () => {
    const q = oldQuote(quote, U(1), [{ id: U(5), index: 0, itemName: 'Art Card', itemType: 'paper', unit: 'Sheets' }], { _id: L(2), supplierName: 'Alpha' }, '2026-12-01');
    expect(q).toMatchObject({
      _id: L(12), quoteNumber: 'QT-2026-0001', vendorRFQ: L(1), subtotal: 5700, totalGst: 1026, grandTotal: 6826, freightCharges: 100, revision: 1, submittedVia: 'vendor_link',
      submittedBy: { name: 'Ravi' }, validUntil: endOfDay('2026-11-30'), isExpired: true, landedTotal: 5800, supplier: { supplierName: 'Alpha' },
    });
    expect(q.items).toEqual([expect.objectContaining({ rfqItemIndex: 0, rfqItemId: L(5), itemName: 'Art Card', quotedQty: 600, unit: 'Sheets', rate: 9.5, gstPercent: 18, amount: 5700, gstAmount: 1026, totalAmount: 6726, deliveryDays: 3, isAvailable: true })]);
    expect(endOfDay('2026-11-30')).toBe('2026-11-30T18:29:59.999Z');
  });

  test('the frozen comparison as the CS snapshot: quotes by their documents, in the RFQ\'s unit, expired against today', () => {
    const snap = oldSnapshot({
      lines: [{ rfqLineId: U(5), lineNo: 1, itemName: 'Art Card', quantity: 3000, uom: 'Sheets', offers: [{ quoteId: U(11), quoteNumber: 'QT-1', supplierId: U(2), supplierName: 'Alpha', quantity: 6, uom: 'Ream', rate: 4500, gstPercent: 12, deliveryDays: 4, amount: 30240, validUntil: '2026-10-30', lowest: true }] }],
      suppliers: [{ quoteId: U(11), quoteNumber: 'QT-1', supplierId: U(2), supplierName: 'Alpha', taxableAmount: 27000, gstAmount: 3240, charges: 0, totalAmount: 30240, landedAmount: 27000, paymentTerms: 'net_30', validUntil: '2026-10-30', complete: true, lowest: false }],
    }, at(0), 2, [{ id: U(5), index: 0, itemName: 'Art Card', itemType: 'paper', unit: 'Ream', quantity: 6 }], () => U(12), '2026-10-31');
    expect(snap).toMatchObject({ version: 2, lines: [{ rfqItemIndex: 0, rfqItemId: L(5), unit: 'Ream', quantity: 6, itemType: 'paper', quotes: [{ quoteId: L(12), supplier: L(2), quotedQty: 6, rate: 4500, expired: true, lowest: true, available: true }] }] });
    expect(snap.suppliers).toEqual([expect.objectContaining({ quoteId: L(12), subtotal: 27000, grandTotal: 30240, landedTotal: 27000, complete: true, deliveryDays: 4, expired: true })]);
  });

  test('"Waiting to buy": one row per MR and item type (newest first); ready-for-rfq one per MR', () => {
    const line = (mr: number, type: string, sent: string, extra: Partial<WaitingLine> = {}): WaitingLine => ({
      mrLineId: U(mr * 10 + 1), mrId: U(mr), mrNumber: `MR-2026-000${mr}`, mrType: 'advance', lineNo: 1, itemType: type, itemName: 'X', toBuy: 5, inRfq: 0, requiredBy: '2026-11-10', urgency: 'normal', sentForRfqAt: sent, reorderOf: null, ...extra,
    });
    const rows = waitingRows([line(1, 'paper', at(1)), line(1, 'ink', at(1)), line(1, 'ink', at(1), { mrLineId: U(19), inRfq: 2 }), line(2, 'paper', at(9))], new Map([[`${U(1)}:ink`, 3]]));
    expect(rows.map((r) => [r._id, r.itemTypeLabel, r.itemsToRfq, r.totalItems, r.hasOpenRfq, r.isAdvancePurchase])).toEqual([
      [`${L(2)}:paper`, 'Paper', 1, 1, false, true], [`${L(1)}:paper`, 'Paper', 1, 1, false, true], [`${L(1)}:ink`, 'Ink & chemicals', 2, 3, true, true],
    ]);
    expect(rows[0]).toMatchObject({ rowType: 'mr_waiting', rfqNumber: null, rfqStatus: 'waiting_for_rfq', materialRequisition: { _id: L(2), requisitionNo: 'MR-2026-0002' } });
    expect(readyMrs([line(1, 'paper', at(1)), line(1, 'ink', at(1))]).map((m) => [m._id, m.requisitionNo, (m.rfqPlanSummary as { itemsToRfq: number }).itemsToRfq])).toEqual([[L(1), 'MR-2026-0001', 2]]);
  });
});

describe('histories and words', () => {
  const change = (s: number, action: string, changes: ChangeRow['changes'], userId: string | null = 'u1', reason: string | null = null): ChangeRow => ({ action, changes, reason, userId, at: at(s) });

  test('a review\'s change documents as cs.history: one entry per step (lines chosen together), undo with "Was: …", send back, sent again as the next version, sent for PO', () => {
    const names: Record<string, string> = { a: 'Alpha', b: 'Beta' };
    const rows = [
      change(1, 'create', [{ field: 'status', from: null, to: 'pending' }], 'buyer', 'Alpha cheaper'),
      change(2, 'update', [{ field: 'line 1', from: null, to: [{ supplierId: 'b', quantity: 50 }] }], 'rev', 'Beta faster'),
      change(3, 'update', [{ field: 'line 1', from: 'chosen', to: null }], 'rev', 'split it'),
      change(4, 'update', [{ field: 'line 1', from: null, to: [{ supplierId: 'a', quantity: 30 }, { supplierId: 'b', quantity: 20 }] }], 'rev', 'Alpha only 30'),
      change(4, 'update', [{ field: 'line 2', from: null, to: [{ supplierId: 'a', quantity: 5 }] }], 'rev', 'Alpha only 30'),
      change(5, 'transition', [{ field: 'status', from: 'pending', to: 'sent_back' }], 'rev', 'better rate'),
      change(6, 'transition', [{ field: 'status', from: 'sent_back', to: 'pending' }], 'buyer'),
      change(6, 'update', [{ field: 'version', from: 1, to: 2 }], 'buyer'),
      change(7, 'update', [{ field: 'line 1', from: null, to: [{ supplierId: 'a', quantity: 50 }] }], 'rev'),
      change(8, 'transition', [{ field: 'status', from: 'pending', to: 'sent_for_po' }], 'rev'),
    ];
    const h = reviewHistory(rows, (id) => names[id], 1);
    expect(h.map((x) => [x.type, x.by, x.comment ?? null, x.version])).toEqual([
      ['sent_for_review', 'buyer', 'Alpha cheaper', 1], ['selected', 'rev', 'Beta faster', 1], ['selection_undone', 'rev', 'Was: Beta. split it', 1], ['selected', 'rev', 'Alpha only 30', 1],
      ['sent_back', 'rev', 'better rate', 1], ['sent_for_review', 'buyer', null, 2], ['selected', 'rev', null, 2], ['sent_for_po', 'rev', '1 draft PO for Alpha', 2],
    ]);
    expect(h[3].detail).toEqual({ suppliers: ['Alpha', 'Beta'], split: true });
    expect(reviewActivity(h, { id: U(1), number: 'RFQ-2026-0001' }, ['PO-2026-0001']).map((e) => e.text)).toEqual([
      'sent RFQ-2026-0001 for review (version 1)', 'selected Beta', 'undid the supplier selection', 'split the award: Alpha, Beta', 'sent it back to the buyer', 'sent RFQ-2026-0001 for review (version 2)', 'selected Alpha', 'sent it for PO (PO-2026-0001)',
    ]);
  });

  test('an RFQ\'s change documents as its activity: made for its MR, sent to N suppliers, suppliers added / withdrawn (named from their events), quotes, review steps, cancelled', () => {
    const rows = [
      change(1, 'create', [{ field: 'status', from: null, to: 'draft' }]),
      change(2, 'transition', [{ field: 'status', from: 'draft', to: 'sent' }]),
      change(3, 'update', [{ field: 'supplier', from: null, to: 'invited' }]),
      change(4, 'update', [{ field: 'supplier', from: 'invited', to: 'withdrawn' }], 'u1', 'wrong supplier'),
      change(5, 'update', [{ field: 'quote of Alpha', from: null, to: 'QT-2026-0001 revision 1: 6726' }]),
      change(6, 'update', [{ field: 'quote of Beta', from: null, to: 'QT-2026-0002 revision 1: 100' }], null),
      change(7, 'update', [{ field: 'quote of Alpha', from: 'quoted', to: 'removed' }], 'u1', 'typed wrong'),
      change(8, 'transition', [{ field: 'status', from: 'sent', to: 'sent_for_review' }], 'u1', 'Alpha is local'),
      change(9, 'transition', [{ field: 'status', from: 'sent_for_review', to: 'sent' }], 'rev', 'ask again'),
      change(10, 'cancel', [{ field: 'status', from: 'sent', to: 'cancelled' }], 'u1', 'not needed'),
    ];
    const entries = rfqActivity(rows, {
      mrs: [{ id: U(7), number: 'MR-2026-0007' }], suppliersAtSend: () => 2, reviewNumberAt: () => 'CS-2026-0001',
      events: [{ type: 'RFQ.quote_link', at: at(3), supplierId: U(3), supplierName: 'Gamma' }, { type: 'RFQ.supplier_withdrawn', at: at(4), supplierId: U(2), supplierName: 'Beta' }],
    });
    expect(entries.map((e) => [e.actor ?? e.actorName, e.text, e.comment ?? null])).toEqual([
      ['u1', 'created this for MR-2026-0007', null], ['u1', 'sent this to 2 suppliers', null], ['u1', 'added Gamma to the RFQ', null], ['u1', 'withdrew the RFQ from Beta', 'wrong supplier'],
      ['u1', 'recorded a quote from Alpha · ₹6,726.00', null], ['Beta', 'submitted a quotation online', 'QT-2026-0002 revision 1: 100'], ['u1', 'removed the quotation of Alpha', 'typed wrong'],
      ['u1', 'sent this for Quotation Review CS-2026-0001', 'Alpha is local'], ['rev', 'CS-2026-0001 sent back to the buyer', 'ask again'], ['u1', 'Cancelled', 'not needed'],
    ]);
    expect(entries[0].link).toEqual({ type: 'mr', id: L(7), label: 'MR-2026-0007' });
  });

  test('the platform\'s refusals in the current app\'s words', () => {
    const lines = [{ itemName: 'Limit glue', unit: 'Kg', askedQuantity: 80, askedUnit: 'Kg' }, { itemName: 'Art Card', unit: 'Sheets', askedQuantity: 3, askedUnit: 'Ream' }];
    expect(rfqLineMessage('Line 1: MR-2026-0001 line 1 still needs only 50 (asked 80)', lines)).toBe('Limit glue: only 50 Kg still needs an RFQ (requested 80).');
    expect(rfqLineMessage('Line 2: MR-2026-0001 line 1 still needs only 0 (asked 1500)', lines)).toBe('Art Card: only 0 Sheets still needs an RFQ (requested 1500 Sheets = 3 Ream).');
    expect(rfqLineMessage('Something else', lines)).toBe('Something else');
    expect(quoteLineMessage('Quote line 1: 60 Kg is more than the 50 Kg asked', 'RFQ-2026-0003', [{ itemName: 'Typo board', quantity: 50, unit: 'Kg' }])).toBe('Typo board: RFQ-2026-0003 asks for 50 Kg; the quoted quantity cannot be more.');
    expect(selfReviewMessage('You sent CS-2026-0001 for review: choosing the supplier needs the right quotationReview_approve_own', 'select the supplier on it'))
      .toBe("You sent CS-2026-0001 for review: only a role with 'Review own quotation' may select the supplier on it. Ask a reviewer, or log in as one.");
  });
});
