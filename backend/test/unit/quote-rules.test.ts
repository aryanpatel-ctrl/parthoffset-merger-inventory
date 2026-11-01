/**
 * Supplier quote rules (no database): the link's path and expiry, when a link opens the page, the page read-only
 * after the deadline, the supplier's quote and decline as its page sends them, landed values, the comparison's order
 * and the complete / lowest flags.
 */
import { describe, expect, test } from 'vitest';
import { checkExtensionAsk, checkLinkDecline, checkLinkQuote, checkNewValidity, isComplete, linkExpiry, linkOpensClosed, linkUsable, lowestQuotes, pageState, quoteLanded, quoteLinkPathOf, rankOffers } from '../../src/modules/purchasing/domain/quote-rules';
import { addDays } from '../../src/common/local-dates';

describe('a quote\'s validity extension (owner decision 2026-10-31)', () => {
  test('asked with a real date, today or later, after the validity, a year at most, and why; the name is optional', () => {
    expect(checkExtensionAsk({ validUntil: ' 2026-12-15 ', reason: ' Mill rates hold ', contactName: ' Ramesh ' }, '2026-11-20', '2026-11-01')).toEqual({ validUntil: '2026-12-15', reason: 'Mill rates hold', contactName: 'Ramesh' });
    expect(() => checkExtensionAsk({ validUntil: '2026-12-15', reason: 'ok' }, '2026-11-20', '2026-11-01')).toThrow('Please give a short reason (at least 5 characters)');
    expect(() => checkExtensionAsk({ validUntil: '2026-12-15' }, '2026-11-20', '2026-11-01')).toThrow('Please give a short reason (at least 5 characters)');
    expect(() => checkExtensionAsk({ validUntil: '2026-12-15', reason: 'x'.repeat(501) }, '2026-11-20', '2026-11-01')).toThrow('The reason is at most 500 characters');
    expect(checkNewValidity('2026-11-01', '2026-10-20', '2026-11-01')).toBe('2026-11-01');
    expect(checkNewValidity('2027-11-01', '2026-11-20', '2026-11-01')).toBe('2027-11-01');
    expect(() => checkNewValidity('2027-11-02', '2026-11-20', '2026-11-01')).toThrow('A quotation can be extended by at most one year.');
    expect(() => checkNewValidity('2026-11-20', '2026-11-20', '2026-11-01')).toThrow('The new date must be after the current validity (2026-11-20).');
    expect(() => checkNewValidity('2026-10-31', '2026-10-20', '2026-11-01')).toThrow('The new validity date must be today or later.');
    for (const bad of ['2026-02-30', '15-12-2026', '', null, 20261215]) expect(() => checkNewValidity(bad, '2026-11-20', '2026-11-01')).toThrow('Give the new validity date (like 2026-11-30)');
  });

  test('a link the RFQ\'s close stopped still opens the page (read-only, to ask) while unexpired, its supplier asked and with a quote; never cancelled, withdrawn or replaced', () => {
    const now = new Date('2026-11-01T10:00:00Z');
    const closed = { revokedReason: 'closed', expiresAt: new Date('2026-12-01T00:00:00Z') };
    expect(linkOpensClosed(closed, 'closed', 'invited', true, now)).toBe(true);
    expect(linkOpensClosed(closed, 'closed', 'invited', false, now)).toBe(false);
    expect(linkOpensClosed(closed, 'closed', 'withdrawn', true, now)).toBe(false);
    expect(linkOpensClosed({ ...closed, expiresAt: new Date('2026-11-01T09:00:00Z') }, 'closed', 'invited', true, now)).toBe(false);
    for (const reason of ['cancelled', 'withdrawn', 'replaced', null]) expect(linkOpensClosed({ ...closed, revokedReason: reason }, 'closed', 'invited', true, now)).toBe(false);
    for (const status of ['sent', 'sent_for_review', 'cancelled']) expect(linkOpensClosed(closed, status, 'invited', true, now)).toBe(false);
  });
});

describe('quote links', () => {
  test('the page path carries the company and the token; the link works until the end of the deadline day + grace, in the company\'s time zone', () => {
    expect(quoteLinkPathOf('parth', 'ab'.repeat(32))).toBe(`/public/supplier-quote/parth/${'ab'.repeat(32)}`);
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    // 5 Nov + 30 days = 5 Dec, 23:59:59.999 in India = 18:29:59.999 UTC
    expect(linkExpiry('2026-11-05', 30, 'Asia/Kolkata').toISOString()).toBe('2026-12-05T18:29:59.999Z');
    expect(linkExpiry('2026-11-05', 0, 'Asia/Kolkata').toISOString()).toBe('2026-11-05T18:29:59.999Z');
  });

  test('a link opens the page only while live, its RFQ waits for quotes and its supplier is asked', () => {
    const now = new Date('2026-11-01T10:00:00Z');
    const live = { revokedAt: null, expiresAt: new Date('2026-12-01T00:00:00Z') };
    expect(linkUsable(live, 'sent', 'invited', now)).toBe(true);
    expect(linkUsable({ ...live, revokedAt: now }, 'sent', 'invited', now)).toBe(false);
    expect(linkUsable({ ...live, expiresAt: now }, 'sent', 'invited', now)).toBe(false);
    for (const status of ['draft', 'sent_for_review', 'closed', 'cancelled']) expect(linkUsable(live, status, 'invited', now)).toBe(false);
    expect(linkUsable(live, 'sent', 'withdrawn', now)).toBe(false);
    expect(linkUsable(live, 'sent', null, now)).toBe(false);
  });

  test('read-only only after the deadline day', () => {
    expect(pageState('2026-11-05', '2026-11-05')).toBe('open');
    expect(pageState('2026-11-05', '2026-11-06')).toBe('deadline_passed');
  });
});

describe('the supplier\'s answer on its page', () => {
  const today = '2026-11-01';
  const ids = ['l1', 'l2'];
  const quoted = { rfqLineId: 'l1', quantity: 4, rate: 1900, gstPercent: 12, deliveryDays: 6 };

  test('every line once, quoted or not available, at least one quoted; anything else sent is not taken', () => {
    const q = checkLinkQuote({ validUntil: '2026-11-20', contactName: ' Sales desk ', lines: [quoted, { rfqLineId: 'l2', available: false }], freightCharges: 250, paymentTerms: 'advance' } as never, ids, today);
    expect(q).toEqual({ contactName: 'Sales desk', validUntil: '2026-11-20', lines: [quoted], discountPercent: 0, freightCharges: 250, packingCharges: 0, otherCharges: 0 });
    expect(() => checkLinkQuote({ validUntil: '2026-11-20', lines: [quoted] }, ids, today)).toThrow('Answer every line: quote it, or mark it not available');
    expect(() => checkLinkQuote({ validUntil: '2026-11-20', lines: [quoted, quoted] }, ids, today)).toThrow('Line 2 answers a line twice: reload the page');
    expect(() => checkLinkQuote({ validUntil: '2026-11-20', lines: [{ ...quoted, rfqLineId: 'x' }] }, ids, today)).toThrow('Line 1 is not on this RFQ: reload the page');
    expect(() => checkLinkQuote({ validUntil: '2026-11-20', lines: ids.map((rfqLineId) => ({ rfqLineId, available: false })) }, ids, today)).toThrow('Every line is marked not available: decline the RFQ instead');
  });

  test('a quoted line has its quantity, a rate above 0, its GST % and delivery days; valid from today up to a year', () => {
    const one = (l: Record<string, unknown>, validUntil = '2026-11-20') => () => checkLinkQuote({ validUntil, lines: [{ ...quoted, ...l }] }, ['l1'], today);
    expect(one({ quantity: 0 })).toThrow('Line 1: give the quantity you offer (more than 0)');
    expect(one({ rate: 0 })).toThrow('Line 1: give your rate (more than 0)');
    expect(one({ gstPercent: undefined })).toThrow('Line 1: give the GST % (0 to 100)');
    expect(one({ deliveryDays: 2.5 })).toThrow('Line 1: give the delivery days (0 to 365)');
    expect(one({ discountPercent: 120 })).toThrow('Line 1: the discount % is 0 to 100');
    expect(one({}, '2026-10-31')).toThrow('Your quote must be valid from today up to one year ahead');
    expect(one({}, '2027-11-02')).toThrow('Your quote must be valid from today up to one year ahead');
    expect(one({}, '30/11/2026')).toThrow('Give the date your quote is valid until (like 2026-11-30)');
    expect(() => checkLinkQuote({ validUntil: '2026-11-20', lines: [quoted], freightCharges: -1 }, ['l1'], today)).toThrow('Freight must be 0 or more');
    expect(one({}, '2027-11-01')().validUntil).toBe('2027-11-01');
  });

  test('a decline needs a reason of 5 to 500 characters', () => {
    expect(checkLinkDecline({ reason: ' no stock of 300 GSM ', contactName: 'Ramesh' })).toEqual({ reason: 'no stock of 300 GSM', contactName: 'Ramesh' });
    expect(() => checkLinkDecline({ reason: 'no' })).toThrow('Please give a short reason (at least 5 characters)');
    expect(() => checkLinkDecline({})).toThrow('Please give a short reason (at least 5 characters)');
    expect(() => checkLinkDecline({ reason: 'x'.repeat(501) })).toThrow('The reason is at most 500 characters');
  });
});

describe('landed values and the comparison', () => {
  test('landed: taxable + the charges shared by taxable value + GST only when it can\'t be claimed back', () => {
    const lines = [{ quantity: 4, taxable: 8000, gst: 960 }, { quantity: 2, taxable: 2000, gst: 360 }];
    expect(quoteLanded(lines, 500, true)).toEqual({ lines: [8400, 2100], total: 10500 });
    expect(quoteLanded(lines, 500, false)).toEqual({ lines: [9360, 2460], total: 11820 });
    expect(quoteLanded([{ quantity: 4, taxable: 7600, gst: 0 }], 0, false)).toEqual({ lines: [7600], total: 7600 });
  });

  test('offers cheapest landed first, the lowest landed marked; taxable then the name break a tie', () => {
    const offers = [
      { supplierName: 'B', landedPerStockUnit: 4.25, taxablePerStockUnit: 4 },
      { supplierName: 'A', landedPerStockUnit: 4.2, taxablePerStockUnit: 4.2 },
      { supplierName: 'C', landedPerStockUnit: 4.2, taxablePerStockUnit: 4.1 },
      { supplierName: 'D', landedPerStockUnit: 4.2, taxablePerStockUnit: 4.1 },
    ];
    // B has the lowest taxable rate but costs most delivered (its freight)
    expect(rankOffers(offers).map((o) => [o.supplierName, o.lowest])).toEqual([['C', true], ['D', true], ['A', true], ['B', false]]);
    expect(rankOffers([])).toEqual([]);
  });

  test('complete: every line for all it asks; lowest: cheapest landed among the complete, once two quotes are in', () => {
    const asked = [{ rfqLineId: 'p', quantity: 2000 }, { rfqLineId: 'i', quantity: 4 }];
    expect(isComplete(asked, new Map([['p', 2000], ['i', 4]]))).toBe(true);
    expect(isComplete(asked, new Map([['p', 1500], ['i', 4]]))).toBe(false);
    expect(isComplete(asked, new Map([['p', 2000]]))).toBe(false);
    const quotes = [{ quoteId: 'part', landedAmount: 5700, complete: false }, { quoteId: 'local', landedAmount: 8500, complete: true }, { quoteId: 'other', landedAmount: 8500.004, complete: true }];
    expect([...lowestQuotes(quotes)]).toEqual(['local', 'other']);
    expect([...lowestQuotes([quotes[1]])]).toEqual([]);
    expect([...lowestQuotes([quotes[0], { ...quotes[0], quoteId: 'part2' }])]).toEqual([]);
  });
});
