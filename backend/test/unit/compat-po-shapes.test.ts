/** The PO mappings of the compatibility layer (src/compat/inventory/po/old-po.ts): pure, no database */
import { describe, expect, test } from 'vitest';
import { oldListQuery } from '../../src/compat/compat-shapes';
import { changedLines, oldPoActivity, oldPoLine, oldPoMessage, oldPoStats, oldPoStatus, PlatformPoLine, poListQuery } from '../../src/compat/inventory/po/old-po';

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const line = (over: Partial<PlatformPoLine> = {}): PlatformPoLine => ({
  id: U(1), lineNo: 1, itemId: U(2), itemName: 'Art Card 300', stockUom: 'Sheets', mrLineId: U(3), rfqLineId: U(4), quantity: 2, uom: 'Ream', quantityStock: 1000, factor: 500, rate: 4750,
  rateLocked: true, discountPercent: 0, gstPercent: 12, taxableAmount: 9500, gstAmount: 1140, amount: 10640, receivedStock: 500, closedShortStock: 0, status: 'partially_received', ...over,
});

describe('PO shapes', () => {
  test('statuses in the current codes', () => {
    expect(['draft', 'sent', 'partially_received', 'received', 'closed', 'cancelled'].map(oldPoStatus)).toEqual(['draft', 'sent_to_vendor', 'partially_received', 'received', 'closed', 'cancelled']);
  });

  test('a line in Ream stocked in Sheets: factor 500, received and pending in the line\'s unit, GST split for the same state', () => {
    const l = oldPoLine(line(), { itemType: 'paper', code: 'PAP-1', hsnCode: '4810' }, false);
    expect(l).toMatchObject({ quantity: 2, unit: 'Ream', conversionFactor: 500, stockUom: 'Sheets', receivedQty: 1, shortClosedQty: 0, pendingQty: 1, itemModel: 'Paper', cgstAmount: 570, sgstAmount: 570, igstAmount: 0, quotedQty: 2 });
    expect(oldPoLine(line({ status: 'closed' }), undefined, true)).toMatchObject({ lineStatus: 'closed_short', igstAmount: 1140, cgstAmount: 0, itemType: 'other', itemModel: null });
  });

  test('the list query: the PO_VIEWS filters as status words, on hold, overdue, search', () => {
    const view = (filter: object, extra: Record<string, string> = {}) => {
      const raw = { filter: JSON.stringify({ $and: [filter, {}] }), ...extra };
      return poListQuery(oldListQuery(raw), raw);
    };
    expect(view({ poStatus: { $in: ['draft', 'pending_approval', 'approved'] }, 'hold.active': { $ne: true } })).toEqual({ status: 'draft,pending_approval,approved', onHold: 'false' });
    expect(view({ 'hold.active': true, poStatus: { $nin: ['cancelled', 'received', 'closed'] } })).toEqual({ onHold: 'true' });
    expect(view({}, { overdue: 'true', search: 'PO-2026' })).toEqual({ overdue: 'true', q: 'PO-2026' });
  });

  test('stats: the current keys and the buttons\' views', () => {
    const s = oldPoStats({ total: 9, byStatus: { draft: 2, sent: 3, partly_received: 1, on_hold: 1, received: 1, cancelled: 1 }, views: { overdue: 2 } });
    expect(s).toMatchObject({ total: 9, draft: 2, sent: 3, partiallyReceived: 1, onHold: 1, received: 1, cancelled: 1, open: 7, views: { draft: 2, sent: 3, partlyReceived: 1, onHold: 1, received: 1, cancelled: 1, overdue: 2 } });
  });

  test('PUT lines: only changed ones go to the platform; new and missing lines counted', () => {
    const stored = [line(), line({ id: U(5), lineNo: 2, quantity: 5, rate: 800 })];
    const find = (raw: string) => stored.find((l) => l.id === raw)?.id;
    expect(changedLines([{ _id: U(1), quantity: 2, rate: 4750 }, { _id: U(5), quantity: 4, rate: 800 }], stored, find)).toEqual({ lines: [{ lineId: U(5), quantity: 4, rate: 800 }], added: 0, removed: [] });
    const other = changedLines([{ _id: U(1), quantity: 2 }, { itemName: 'new' }], stored, find);
    expect([other.lines, other.added, other.removed.map((l) => l.id)]).toEqual([undefined, 1, [U(5)]]);
    expect(changedLines(undefined, stored, find).lines).toBeUndefined();
  });

  test('refusals in the current words', () => {
    expect(oldPoMessage("The delivery date can't be in the past (2026-10-30)")).toBe('Expected delivery date cannot be in the past');
    expect(oldPoMessage('Draft PO needs a delivery date and a mode of transport before it is sent')).toBe('Fill in first: Expected delivery, Mode of transport.');
    expect(oldPoMessage('PO-2026-0001 is on hold: resume it first', { label: 'PO-2026-0001', holdReason: 'Client payment pending' })).toBe('PO-2026-0001 is on hold (Client payment pending). Resume it before you send it.');
    expect(oldPoMessage('Something else')).toBe('Something else');
  });

  test('activity from the change documents: the current texts, newest first, actors as legacy ids', () => {
    const at = (m: number) => new Date(Date.UTC(2026, 9, 31, 10, m));
    const out = oldPoActivity([
      { action: 'create', changes: [{ field: 'status', from: null, to: 'draft' }], reason: null, userId: U(7), at: at(0) },
      { action: 'transition', changes: [{ field: 'status', from: 'draft', to: 'sent' }, { field: 'number', from: null, to: 'PO-2026-0001' }], reason: null, userId: U(8), at: at(1) },
      { action: 'update', changes: [{ field: 'on hold', from: false, to: true }], reason: 'Client payment pending', userId: U(8), at: at(2) },
      { action: 'update', changes: [{ field: 'modeOfTransport', from: null, to: 'road' }], reason: null, userId: U(8), at: at(3) },
      { action: 'cancel', changes: [{ field: 'status', from: 'sent', to: 'cancelled' }], reason: 'Client cancelled', userId: U(8), at: at(4) },
    ], { id: U(9), totalAmount: 6726, supplierName: 'Alpha Paper House', rfqNumber: 'RFQ-2026-0001', mrNumber: null }, (id) => (id ? { id, name: id === U(7) ? 'Rekha' : 'Bharat' } : null));
    expect(out.docId).toBe(U(9).replace(/-/g, '').slice(0, 24));
    const entries = out.entries as unknown as { actor: { id: string; name: string } | null; text: string; comment?: string }[];
    expect(entries.map((e) => [e.actor?.name, e.text, e.comment ?? null])).toEqual([
      ['Bharat', 'Cancelled', 'Client cancelled'], ['Bharat', 'changed the value of Transport', null], ['Bharat', 'put this on hold', 'Client payment pending'],
      ['Bharat', 'sent this to Alpha Paper House', null], ['Rekha', 'created this from RFQ-2026-0001 · ₹6,726.00', null],
    ]);
    expect(entries[0].actor?.id).toMatch(/^[0-9a-f]{24}$/);
  });
});
