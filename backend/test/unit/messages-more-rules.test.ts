/**
 * The rules of the overdue PO reminder, the RFQ deadline / reopen emails and Meta's WhatsApp webhook, without a
 * database or any network: when a PO is overdue and what it still waits for; the current app's wording of the new
 * emails; Meta's address check and signature (the app secret, the exact bytes); delivery reports moving a message
 * forward only; what a supplier wrote; the webhook's settings off unless set.
 */
import { describe, expect, inject, test } from 'vitest';
import { loadEnv } from '../../src/config/env';
import * as T from '../../src/integration/mail/email-templates';
import { deliveryPatch, describeFailure, incomingText, isValidSignature, signatureOf, verifyChallenge, webhookItems } from '../../src/integration/whatsapp/whatsapp-webhook';
import { overdueOf, stillDue } from '../../src/modules/purchasing/domain/po-receipt-rules';

const x: T.Ctx = { company: { name: 'Acme Cartons', address: '5 Ring Road, Ahmedabad 380015' }, timeZone: 'Asia/Kolkata' };
const nita = { name: 'Nita Shah', email: 'patelaryan2707+nita@gmail.com' };
const rfq: T.RfqFacts = { number: 'RFQ-2026-0007', date: '2026-10-28', quoteDeadline: '2026-11-09', paymentTermsLabel: 'Net 30 days', lines: [{ itemName: 'Art Card - 300 GSM - ITC', quantity: 3000, uom: 'Sheets' }] };
const supplier: T.SupplierParty = { name: 'Shree Paper Mart', city: 'Mumbai' };
const URL = `https://erp.example.test/public/supplier-quote/acme/${'b'.repeat(64)}`;

describe('an overdue PO', () => {
  const line = { itemName: 'Art Card', status: 'open', quantity: 6, uom: 'Ream', quantityStock: 3000, receivedStock: 0, closedShortStock: 0 };
  test('what is still to come, in the line\'s own unit: ordered less received and closed short; cancelled and finished lines left out', () => {
    expect(stillDue([line, { ...line, itemName: 'Ink', quantity: 5, uom: 'Kg', quantityStock: 5, receivedStock: 2, closedShortStock: 1 }, { ...line, itemName: 'Gone', status: 'cancelled' }, { ...line, itemName: 'Done', receivedStock: 3000 }]))
      .toEqual([{ itemName: 'Art Card', quantity: 6, uom: 'Ream' }, { itemName: 'Ink', quantity: 2, uom: 'Kg' }]);
    expect(stillDue([{ ...line, receivedStock: 1000 }])).toEqual([{ itemName: 'Art Card', quantity: 4, uom: 'Ream' }]);
  });

  test('with the supplier, not on hold, something still due, the delivery date passed (the delivery day itself is not late); days late by date', () => {
    const po = { status: 'sent', onHold: false, deliveryDate: '2026-10-28' };
    expect(overdueOf(po, 1, '2026-10-31')).toEqual({ dueDate: '2026-10-28', daysLate: 3 });
    expect(overdueOf({ ...po, status: 'partially_received' }, 1, '2026-10-29')).toEqual({ dueDate: '2026-10-28', daysLate: 1 });
    expect(overdueOf(po, 1, '2026-10-28')).toBeNull();
    expect(overdueOf(po, 1, '2026-10-27')).toBeNull();
    expect(overdueOf({ ...po, onHold: true }, 1, '2026-10-31')).toBeNull();
    expect(overdueOf(po, 0, '2026-10-31')).toBeNull();
    for (const status of ['draft', 'received', 'closed', 'cancelled']) expect(overdueOf({ ...po, status }, 1, '2026-10-31')).toBeNull();
    // Across a month end
    expect(overdueOf({ ...po, deliveryDate: '2026-10-30' }, 1, '2026-11-02')).toEqual({ dueDate: '2026-10-30', daysLate: 3 });
  });

  test('the reminder email carries the buyer\'s note when given (the current app\'s "Message from")', () => {
    const facts = { number: 'PO-2026-0003', sentAt: '2026-10-20', deliveryDate: '2026-10-28', paymentTermsLabel: null, totalAmount: 100, taxableAmount: 100, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, isInterState: false, freightCharges: 0, packingCharges: 0, otherCharges: 0, lines: [], supplier };
    const pending = [{ itemName: 'Art Card', quantity: 4, uom: 'Ream' }];
    const withNote = T.poDeliveryReminder(x, { po: facts, dueDate: '2026-10-28', daysLate: 3, pending, note: 'Please send by Friday', buyer: nita });
    expect(withNote.subject).toBe('Delivery reminder: Purchase Order PO-2026-0003 from Acme Cartons');
    expect(withNote.text).toBe('Dear Shree Paper Mart,\n\nPurchase Order PO-2026-0003 was due on 28 Oct 2026 (3 days ago) and these items have not reached us yet. Please send them, or tell us the new delivery date.\n- Art Card: 4 Ream\n\nPlease send by Friday\n\nRegards,\nNita Shah\nAcme Cartons');
    expect(withNote.html).toContain('MESSAGE FROM NITA SHAH');
    const without = T.poDeliveryReminder(x, { po: facts, dueDate: '2026-10-28', daysLate: 1, pending, buyer: nita });
    expect(without.text).toContain('(1 day ago)');
    expect(without.html).not.toContain('MESSAGE FROM');
  });
});

describe('the RFQ emails (the current app\'s wording)', () => {
  test('a new deadline: the previous and the new one, the reason, the supplier\'s own link', () => {
    const m = T.rfqDeadlineChanged(x, { rfq, previous: '2026-11-04', supplier, url: URL, buyer: nita, reason: 'The mill is shut for Diwali' });
    expect(m.subject).toBe('New deadline for RFQ-2026-0007: 09 Nov 2026');
    expect(m.text).toBe(`Dear Shree Paper Mart,\n\nThe quotation deadline for RFQ-2026-0007 is now 09 Nov 2026.\nNote: The mill is shut for Diwali\n\nQuotation page: ${URL}\n\nRegards,\nNita Shah\nAcme Cartons`);
    for (const piece of ['DEADLINE REVISED', 'PREVIOUS DEADLINE', '04 Nov 2026', 'NEW DEADLINE', 'REASON FOR CHANGE', 'Open Quotation Page', `href="${URL}"`, 'Please do not forward this email.']) expect(m.html).toContain(piece);
    const plain = T.rfqDeadlineChanged(x, { rfq, previous: null, supplier, url: URL, buyer: null, reason: null });
    expect(plain.text).not.toContain('Note:');
    expect(plain.html).not.toContain('REASON FOR CHANGE');
  });

  test('reopened: open for revision until the deadline, the lines, the link; no reason (the reviewer\'s remark is internal)', () => {
    const m = T.rfqReopened(x, { rfq, supplier, url: URL, buyer: nita });
    expect(m.subject).toBe('RFQ-2026-0007: your quotation is open for revision until 09 Nov 2026');
    expect(m.text).toBe(`Dear Shree Paper Mart,\n\nWe have reopened your quotation for RFQ-2026-0007. You can submit a revised quotation (new rates or validity) until 09 Nov 2026.\n\n1. Art Card - 300 GSM - ITC: 3,000 Sheets\n\nRevise it here: ${URL}\n\nAcme Cartons`);
    for (const piece of ['QUOTATION REOPENED', 'REVISE BY', 'Revise My Quotation', 'Art Card - 300 GSM - ITC']) expect(m.html).toContain(piece);
    expect(m.html).not.toContain('REASON');
  });

  test('reopened to a supplier that never quoted (owner decision 2026-10-31): "The RFQ is open again for your quotation", not "We have reopened your quotation"', () => {
    const m = T.rfqReopened(x, { rfq, supplier, url: URL, buyer: nita, quoted: false });
    expect(m.subject).toBe('RFQ-2026-0007: the RFQ is open again for your quotation until 09 Nov 2026');
    expect(m.text).toBe(`Dear Shree Paper Mart,\n\nThe RFQ RFQ-2026-0007 is open again for your quotation. You can submit your quotation until 09 Nov 2026.\n\n1. Art Card - 300 GSM - ITC: 3,000 Sheets\n\nQuote here: ${URL}\n\nAcme Cartons`);
    for (const piece of ['RFQ OPEN AGAIN', 'QUOTE BY', 'Submit My Quotation', 'Art Card - 300 GSM - ITC', `href="${URL}"`]) expect(m.html).toContain(piece);
    expect(m.html + m.text).not.toContain('reopened your quotation');
  });

  test('a supplier asks to extend its quotation\'s validity: the buyer\'s alert in the current app\'s words, with the dates and why', () => {
    const m = T.buyerResponseAlert(x, { number: 'RFQ-2026-0007', supplierName: 'Shree Paper Mart', action: 'extension_requested', quoteNumber: 'QT-2026-0004', validUntil: '2026-11-20', requestedUntil: '2026-12-15', reason: 'Mill rates hold' });
    expect(m.subject).toBe('Shree Paper Mart asked to extend the validity of its quotation for RFQ-2026-0007');
    expect(m.text).toBe('Shree Paper Mart asked to extend the validity of its quotation for RFQ-2026-0007.\nQuotation: QT-2026-0004\nValid until: 20 Nov 2026\nNew date asked: 15 Dec 2026\nReason: Mill rates hold\n\nAcme Cartons');
    for (const piece of ['SUPPLIER RESPONSE', 'Validity extension requested', 'QT-2026-0004', '20 Nov 2026', '15 Dec 2026', 'Mill rates hold', 'WHAT TO DO']) expect(m.html).toContain(piece);
    // A quote's alert is unchanged
    const quoted = T.buyerResponseAlert(x, { number: 'RFQ-2026-0007', supplierName: 'Shree Paper Mart', action: 'submitted', total: 1000, quoteNumber: 'QT-2026-0004' });
    expect(quoted.text).toBe('Shree Paper Mart submitted a quotation for RFQ-2026-0007.\nTotal: ₹1,000.00\n\nAcme Cartons');
    expect(quoted.html).not.toContain('WHAT TO DO');
  });

  test('a supplier\'s WhatsApp reply to the buyer: its words quoted, on the letterhead, internal', () => {
    const m = T.whatsappReplyAlert(x, { number: 'PO-2026-0003', supplierName: 'Gujarat Board House', name: 'Ramesh', text: 'Truck leaves <today>' });
    expect(m.subject).toBe('Gujarat Board House replied on WhatsApp about PO-2026-0003');
    expect(m.text).toBe('Gujarat Board House (Ramesh) wrote on WhatsApp about PO-2026-0003:\n\n"Truck leaves <today>"\n\nAnswer from the WhatsApp Business app or by phone; the ERP does not send free-form replies.\n\nAcme Cartons');
    expect(m.html).toContain('&quot;Truck leaves &lt;today&gt;&quot;');
    expect(m.html).not.toContain('<today>');
    expect(m.html).toContain('Internal notification. Not for distribution outside Acme Cartons.');
  });
});

describe('Meta\'s webhook', () => {
  const body = Buffer.from('{"entry":[{"changes":[]}]}');
  test('the address check: its challenge only with the verify token this server was given', () => {
    expect(verifyChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'tok', 'hub.challenge': '42' }, 'tok')).toBe('42');
    expect(verifyChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'tok' }, 'tok')).toBe('');
    expect(verifyChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '42' }, 'tok')).toBeNull();
    expect(verifyChallenge({ 'hub.mode': 'unsubscribe', 'hub.verify_token': 'tok', 'hub.challenge': '42' }, 'tok')).toBeNull();
    // No token set here: every check refused (also an empty one)
    expect(verifyChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '42' }, undefined)).toBeNull();
  });

  test('the signature: "sha256=" and the HMAC-SHA256 of the exact bytes with the app secret; anything else refused', () => {
    const good = signatureOf(body, 'secret');
    expect(good).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(isValidSignature(body, good, 'secret')).toBe(true);
    expect(isValidSignature(Buffer.from(`${body.toString()} `), good, 'secret')).toBe(false);
    expect(isValidSignature(body, signatureOf(body, 'other'), 'secret')).toBe(false);
    expect(isValidSignature(body, good.toUpperCase(), 'secret')).toBe(false);
    expect(isValidSignature(body, good.slice(0, 20), 'secret')).toBe(false);
    expect(isValidSignature(body, undefined, 'secret')).toBe(false);
    expect(isValidSignature(undefined, good, 'secret')).toBe(false);
    // No secret set here: nothing is ever taken
    expect(isValidSignature(body, signatureOf(body, ''), undefined)).toBe(false);
  });

  test('a delivery report moves a message forward only (read stays read), failed once with Meta\'s reason', () => {
    const sent = { status: 'sent', deliveryStatus: null, deliveredAt: null };
    const at = new Date(1793390100 * 1000);
    expect(deliveryPatch(sent, { status: 'sent', timestamp: '1793390100' })).toEqual({ deliveryStatus: 'sent' });
    expect(deliveryPatch(sent, { status: 'delivered', timestamp: '1793390100' })).toEqual({ deliveryStatus: 'delivered', deliveredAt: at });
    // Read before delivered came: delivered then too
    expect(deliveryPatch(sent, { status: 'read', timestamp: '1793390100' })).toEqual({ deliveryStatus: 'read', readAt: at, deliveredAt: at });
    expect(deliveryPatch({ ...sent, deliveryStatus: 'delivered', deliveredAt: new Date(0) }, { status: 'read', timestamp: '1793390100' })).toEqual({ deliveryStatus: 'read', readAt: at });
    expect(deliveryPatch({ ...sent, deliveryStatus: 'read', deliveredAt: at }, { status: 'delivered' })).toBeNull();
    expect(deliveryPatch({ ...sent, deliveryStatus: 'delivered', deliveredAt: at }, { status: 'delivered' })).toBeNull();
    expect(deliveryPatch(sent, { status: 'deleted' })).toBeNull();
    expect(deliveryPatch(sent, { status: 'failed', errors: [{ code: 131047, title: 'Re-engagement message' }] })).toEqual({ status: 'failed', deliveryStatus: 'failed', lastError: 'Re-engagement message (code 131047)' });
    expect(deliveryPatch({ ...sent, status: 'failed', deliveryStatus: 'failed' }, { status: 'failed' })).toBeNull();
    expect(deliveryPatch({ ...sent, status: 'failed' }, { status: 'read' })).toBeNull();
    expect([describeFailure([{ code: 131026, message: 'Undeliverable', error_data: { details: 'Receiver is incapable' } }]), describeFailure([]), describeFailure(undefined)])
      .toEqual(['Receiver is incapable (code 131026)', 'Message not delivered', 'Message not delivered']);
  });

  test('what the supplier wrote: its text, a button\'s text, or its kind; every report and message of a delivery, with the sender\'s name', () => {
    expect([incomingText({ type: 'text', text: { body: 'Hi' } }), incomingText({ type: 'button', button: { text: 'Yes' } }), incomingText({ type: 'image' }), incomingText({})]).toEqual(['Hi', 'Yes', '[image]', '']);
    const items = webhookItems({ entry: [
      { changes: [{ value: { statuses: [{ id: 'wamid.1', status: 'read' }] } }] },
      { changes: [{ value: { contacts: [{ profile: { name: 'Someone else' }, wa_id: '911111111111' }, { profile: { name: ' Ramesh ' }, wa_id: '919825012345' }], messages: [{ from: '919825012345', id: 'wamid.in', type: 'text', text: { body: 'Hello' } }] } }] },
    ] });
    expect(items).toEqual({ statuses: [{ id: 'wamid.1', status: 'read' }], messages: [{ message: { from: '919825012345', id: 'wamid.in', type: 'text', text: { body: 'Hello' } }, name: 'Ramesh' }] });
    expect(webhookItems(null)).toEqual({ statuses: [], messages: [] });
    expect(webhookItems({ entry: 'x' })).toEqual({ statuses: [], messages: [] });
  });

  test('its settings: off unless set (no secret, no verify token)', () => {
    const e = loadEnv({ NODE_ENV: 'test', DATABASE_URL: inject('databaseUrl'), JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long' });
    expect([e.WHATSAPP_APP_SECRET, e.WHATSAPP_VERIFY_TOKEN]).toEqual([undefined, undefined]);
  });
});
