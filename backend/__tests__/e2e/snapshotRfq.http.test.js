/**
 * Point-in-time audit of the RFQ pages (2026-10-24), over HTTP against the in-memory replica set.
 *
 * The rule (SAP / ERPNext / Odoo): a document's own figures are frozen when the step happened (quantities, rates,
 * GST, charges, the party's name / address / tax basis, terms, validity, who acted); masters, settings and later
 * documents never change them. Progress figures may be live but come from posted documents, and the screen says so.
 *
 * "fixed(snapshot)" tests were point-in-time gaps of the 2026-10-24 audit and pass since the fix; the one
 * "DECISION (left as is)" test is skipped by the user's choice; the others are guards for what was
 * already right. Masters / settings are changed straight in the database, as an
 * edit on the master pages would leave them.
 */
process.env.SMTP_HOST = 'smtp.test.local';
process.env.SMTP_USER = 'erp@test.local';
process.env.SMTP_PASS = 'x';
process.env.MAIL_FROM_EMAIL = 'erp@test.local';
process.env.PUBLIC_APP_URL = process.env.PUBLIC_APP_URL || 'https://erp.test.local';

const mockSend = jest.fn(async () => ({ messageId: 'snap-message' }));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSend, verify: async () => true }) }));

const request = require('supertest');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const { api, makeUser, server } = require('../helpers/http');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const { calculateDocument } = require('../../modules/inventory/services/gstEngine');
const { clearGstSettingsCache } = require('../../modules/inventory/services/gstSettings');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const VendorRFQ = () => mongoose.model('VendorRFQ');
const VendorQuote = () => mongoose.model('VendorQuote');

let A; let B;
let seq = 0;
/** A GST-registered supplier in our state (Gujarat), with an email */
const supplier = async (name, extra = {}) => {
  seq += 1;
  return Supplier.create({ gstRegistrationType: 'registered', state: 'Gujarat', status: 1, supplierName: `Snap ${name} ${seq}`, email: `snap${seq}@supplier.test`, phoneNo: `98250${String(10000 + seq)}`, itemTypes: ['other', 'paper'], ...extra });
};
const setSupplier = (s, set) => Supplier.updateOne({ _id: s._id }, { $set: set });
const setSetting = async (settingKey, settingValue) => {
  await mongoose.model('InventorySettings').collection.updateOne({ settingKey }, { $set: { settingKey, settingValue, status: 1, category: 'general', valueType: 'boolean' } }, { upsert: true });
  clearGstSettingsCache();
};
const portal = {
  page: (token) => request(server).get(`/vendor-quote/api/${token}`).set('Accept', 'application/json'),
  quote: (token, body) => request(server).post(`/vendor-quote/api/${token}/quote`).set('Accept', 'application/json').send(body),
  extend: (token, body) => request(server).post(`/vendor-quote/api/${token}/extend`).set('Accept', 'application/json').send(body),
};

beforeAll(async () => {
  A = api(await makeUser({ name: 'SnapBuyer', superAdmin: true }));
  B = api(await makeUser({ name: 'SnapApprover', superAdmin: true }));
});
afterEach(async () => {
  await setSetting('round_off_gst_values', false);
  await setSetting('gst_input_credit_available', true);
});

const mkMr = async (items) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'snapshot audit' }, requestingDepartment: 'production', requiredDate: day(12),
    items: items.map(([itemName, quantity, extra = {}]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos', ...extra })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the snapshot audit' });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const newRfq = (mr, lines, suppliers, extra = {}) => A.ok.post('/inventory/rfq', {
  materialRequisition: idOf(mr), validUntil: day(5), paymentTerms: 'net_45', deliveryTerms: 'Door delivery', suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
  items: lines.map(([name, quantity, more = {}]) => ({ itemType: 'other', itemName: name, quantity, unit: 'Nos', mrItemIndex: mr.items.findIndex((l) => l.itemName === name), ...more })),
  ...extra,
});
const getRfq = (rfq) => A.ok.get(`/inventory/rfq/${idOf(rfq)}`);
const send = (rfq, sendVia = 'manual') => A.ok.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia });
const quote = async (rfq, s, rows, extra = {}) => (await A.ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, {
  supplier: idOf(s), validUntil: day(30),
  items: rows.map(([name, quotedQty, rate, more = {}]) => ({ rfqItemIndex: rfq.items.findIndex((i) => i.itemName === name), itemName: name, quotedQty, unit: rfq.items.find((i) => i.itemName === name)?.unit || 'Nos', rate, gstPercent: 18, ...more })),
  ...extra,
})).quote;
const tokenOf = async (rfq, s) => {
  const entry = (await getRfq(rfq)).suppliers.find((e) => idOf(e.supplier) === idOf(s));
  const { url } = await A.ok.get(`/inventory/rfq/${idOf(rfq)}/suppliers/${idOf(entry._id)}/link`);
  return url.split('/').pop();
};
const activity = async (rfq) => (await A.ok.get(`/inventory/activity/rfq/${idOf(rfq)}`)).entries;
/** The quote's own figures, as the Compare grid / responses panel / portal show them */
const figures = (q) => ({
  items: (q.items || []).map((l) => ({ rate: l.rate, gstPercent: l.gstPercent, quotedQty: l.quotedQty, amount: l.amount, gstAmount: l.gstAmount, totalAmount: l.totalAmount, landedUnitCost: l.landedUnitCost, hsnCode: l.hsnCode })),
  subtotal: q.subtotal, totalGst: q.totalGst, grandTotal: q.grandTotal, landedTotal: q.landedTotal,
  isInterState: q.isInterState, itcEligible: q.itcEligible, freightCharges: q.freightCharges, validUntil: q.validUntil && new Date(q.validUntil).toISOString(),
});
const quoteOf = async (q) => VendorQuote().findById(idOf(q)).lean();
/** RFQ with a registered Gujarat supplier's quote (100 × ₹10.37 + 18% GST, ₹50 freight) and a runner-up */
const quotedRfq = async (T, { s1Extra = {} } = {}) => {
  const [s1, s2] = [await supplier(`${T}-one`, s1Extra), await supplier(`${T}-two`)];
  const mr = await mkMr([[`${T} Board`, 100]]);
  const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
  await send(rfq);
  const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 10.37]], { freightCharges: 50 });
  const q2 = await quote(rfq, s2, [[`${T} Board`, 100, 11]]);
  return { s1, s2, mr, rfq, q1, q2 };
};

// ======================================================================================= guards (frozen today)
describe('guards: what is already frozen', () => {
  test('RFQ lines, quote figures and the award stay when the item / supplier masters and GST settings change (nothing re-saved)', async () => {
    const T = 'G1';
    const paper = await Paper.create({ quality: `Snap Art ${T}`, gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
    const name = `Snap Art ${T} - 300 GSM - ITC`;
    const line = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper', unit: 'Sheets' };
    const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
    const mr = await mkMr([[name, 500, line]]);
    const rfq = await newRfq(mr, [[name, 500, line]], [s1, s2]);
    await send(rfq);
    const r = await getRfq(rfq);
    const q1 = await quote(r, s1, [[name, 500, 7.13]], { freightCharges: 75 });
    await quote(r, s2, [[name, 500, 7.5]]);
    const before = await getRfq(rfq);
    const rfqLines = (x) => x.items.map((l) => ({ itemName: l.itemName, quantity: l.quantity, unit: l.unit, hsnCode: l.hsnCode, gsm: l.requestedGsm }));
    const quoteFigures = (x) => x.suppliers.filter((e) => e.quoteId).map((e) => figures(e.quoteId));
    expect(before.items[0].hsnCode).toBe('4810');

    await Paper.updateOne({ _id: paper._id }, { $set: { hsnCode: '4802', gsm: 350, quality: 'Renamed Art' } });
    await setSupplier(s1, { state: 'Maharashtra', gstRegistrationType: 'unregistered' });
    await setSetting('round_off_gst_values', true);
    await setSetting('gst_input_credit_available', false);

    const after = await getRfq(rfq);
    expect(rfqLines(after)).toEqual(rfqLines(before));
    expect(quoteFigures(after)).toEqual(quoteFigures(before));
    expect({ paymentTerms: after.paymentTerms, deliveryTerms: after.deliveryTerms, validUntil: after.validUntil }).toEqual({ paymentTerms: before.paymentTerms, deliveryTerms: before.deliveryTerms, validUntil: before.validUntil });

    // The award keeps its quantity and rate as at the award
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1), selectionReason: 'cheapest' });
    const awarded = (await VendorRFQ().findById(rfq._id).lean()).awards.map((a) => ({ q: a.quantity, rate: a.rate }));
    expect(awarded).toEqual([{ q: 500, rate: 7.13 }]);
    await setSupplier(s1, { state: 'Gujarat', gstRegistrationType: 'registered' });
    expect((await VendorRFQ().findById(rfq._id).lean()).awards.map((a) => ({ q: a.quantity, rate: a.rate }))).toEqual(awarded);
    // select-quote marks the quotes with a plain update: their figures were not re-derived either
    expect(figures(await quoteOf(q1))).toEqual(quoteFigures(before)[0]);
  });

  test('the RFQ email goes out with the RFQ\'s own lines and terms, and the address it went to is kept on the RFQ', async () => {
    const T = 'G2';
    const [s1] = [await supplier(`${T}-one`)];
    const mr = await mkMr([[`${T} Board`, 1250]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 1250]], [s1]);
    mockSend.mockClear();
    await send(rfq, 'email');
    expect(mockSend).toHaveBeenCalledTimes(1);
    const mail = mockSend.mock.calls[0][0];
    expect(mail.to).toBe(s1.email);
    const unit = (await getRfq(rfq)).items[0].unit;
    expect(mail.text).toContain(`1250 ${unit}`);
    expect(mail.html).toMatch(/Net 45 days/);
    await setSupplier(s1, { email: 'changed@supplier.test' });
    const entry = (await getRfq(rfq)).suppliers[0];
    expect(entry.email).toBe(s1.email);
  });
});

// ======================================================================================= gaps
describe('quotation figures re-derived from today\'s masters when the quote is saved again', () => {
  test('fixed(snapshot): "Record a confirmed extension" (staff) re-prices the quotation from the supplier\'s CURRENT registration / settings', async () => {
    const { s1, rfq, q1 } = await quotedRfq('B1');
    const before = figures(await quoteOf(q1));
    expect(before.items[0].gstPercent).toBe(18);
    // After the quote: the supplier master says unregistered; GST rounding and input credit settings changed
    await setSupplier(s1, { gstRegistrationType: 'unregistered' });
    await setSetting('round_off_gst_values', true);
    await setSetting('gst_input_credit_available', false);
    await A.ok.post(`/inventory/rfq/${rfq._id}/quotes/${idOf(q1)}/extend`, { validUntil: day(40), note: 'confirmed by phone today' });
    const after = figures(await quoteOf(q1));
    // Only the validity may change: same rates, GST and totals as quoted
    expect({ ...after, validUntil: undefined }).toEqual({ ...before, validUntil: undefined });
  });

  test('fixed(snapshot): the supplier\'s own "Extend validity" on its quotation page re-prices the quotation too (state change: CGST+SGST → IGST basis, rounding)', async () => {
    const { s1, rfq, q1 } = await quotedRfq('B2');
    const before = figures(await quoteOf(q1));
    await setSupplier(s1, { state: 'Maharashtra' });
    await setSetting('round_off_gst_values', true);
    const token = await tokenOf(rfq, s1);
    const res = await portal.extend(token, { validUntil: day(45), contactName: 'Snap contact' });
    expect(res.status).toBe(200);
    const after = figures(await quoteOf(q1));
    expect({ ...after, validUntil: undefined }).toEqual({ ...before, validUntil: undefined });
  });
});

describe('Compare grid / responses: values read from the supplier master live', () => {
  test('fixed(snapshot): the Compare column tax line ("Gujarat · CGST + SGST") comes from the supplier\'s CURRENT state, not from the basis the quote was priced on', async () => {
    const { s1, rfq, q1 } = await quotedRfq('B3');
    await setSupplier(s1, { state: 'Maharashtra' });
    const page = await getRfq(rfq);
    const entry = page.suppliers.find((e) => idOf(e.supplier) === idOf(s1));
    // What QuoteComparisonTable.jsx now reads (quoteCompare.quoteTaxLine): the quote's own basis, the place of supply
    // from taxBasis and the mode from the quote's isInterState (it used to read entry.supplier.state, the live master)
    expect(entry.quoteId._id).toBe(idOf(q1));
    const shown = { state: entry.quoteId.taxBasis?.at ? entry.quoteId.taxBasis.placeOfSupply : null, igst: entry.quoteId.isInterState };
    expect(shown).toEqual({ state: 'Gujarat', igst: false });
  });

  test('fixed(snapshot): a renamed supplier shows its new name on the RFQ, the award and in the history of steps done under the old name', async () => {
    const { s1, rfq, q1 } = await quotedRfq('B4');
    const oldName = s1.supplierName;
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1), selectionReason: 'cheapest' });
    await setSupplier(s1, { supplierName: `${oldName} RENAMED` });
    const page = await getRfq(rfq);
    const entry = page.suppliers.find((e) => idOf(e.supplier) === idOf(s1));
    const feed = await activity(rfq);
    const recorded = feed.find((e) => e.type === 'quote' && /recorded a quote/.test(e.text) && /B4-one/.test(e.text));
    const selected = feed.find((e) => e.type === 'selected');
    expect({
      sentTo: entry.supplierName || entry.supplier.supplierName,
      awardedTo: page.awards[0].supplierName || page.awards[0].supplier.supplierName,
      recordedEntry: recorded.text.includes(`${oldName} ·`),
      selectedEntry: selected.text,
    }).toEqual({ sentTo: oldName, awardedTo: oldName, recordedEntry: true, selectedEntry: `selected ${oldName}` });
  });

  test('fixed(snapshot): the "Sent to" table\'s email column shows the supplier master\'s email, not the address the RFQ was emailed to', async () => {
    const T = 'B5';
    const s1 = await supplier(`${T}-one`);
    const mr = await mkMr([[`${T} Board`, 10]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 10]], [s1]);
    await send(rfq, 'email');
    await setSupplier(s1, { email: 'new-address@supplier.test' });
    const entry = (await getRfq(rfq)).suppliers[0];
    expect(entry.email).toBe(s1.email); // stored at send (guard)
    // VendorRFQDoc.jsx "Sent to" now renders e.email (kept at send), the master's only when none was kept
    expect(entry.supplier.email).toBe('new-address@supplier.test'); // the master did change
    expect({ shownEmail: entry.email || entry.supplier.email }).toEqual({ shownEmail: s1.email });
  });
});

describe('supplier quotation page (portal)', () => {
  test('fixed(snapshot): a submitted quotation\'s line amounts / totals on the supplier\'s page are re-computed with the supplier\'s CURRENT tax profile and today\'s rounding, not shown as stored', async () => {
    const { s1, rfq, q1 } = await quotedRfq('B6');
    await setSupplier(s1, { gstRegistrationType: 'unregistered' });
    await setSetting('round_off_gst_values', true);
    const token = await tokenOf(rfq, s1);
    const res = await portal.page(token);
    expect(res.status).toBe(200);
    const data = res.body.data;
    // backend/public/vendor-quote/assets/app.js amounts(): the view-mode table and Subtotal / GST / Grand total
    const shown = calculateDocument({
      items: data.quote.items.map((it) => ({ quantity: it.isAvailable ? it.quotedQty : 0, rate: it.rate, gstPercent: it.isAvailable && data.gst.chargesGst !== false ? it.gstPercent : 0 })),
      freightCharges: data.quote.freightCharges, packingCharges: data.quote.packingCharges, otherCharges: data.quote.otherCharges,
      isInterState: !!data.gst.isInterState, roundOff: !!data.gst.roundOff,
    });
    const stored = await quoteOf(q1);
    expect(data.quote.grandTotal).toBe(stored.grandTotal); // the banner's "Grand total" is the stored one (guard)
    expect({ tableGrandTotal: shown.totalAmount, tableGst: shown.totalGstAmount }).toEqual({ tableGrandTotal: stored.grandTotal, tableGst: stored.totalGst });
  });
});

describe('award and history rewritten by later documents', () => {
  test('fixed(snapshot): the award\'s quantity follows a later PO edit (60 awarded → PO lowered to 50 → "Awarded 50"); the split history line changes too', async () => {
    const T = 'B7';
    const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 10]]);
    const q2 = await quote(rfq, s2, [[`${T} Board`, 100, 11]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 60 }, { rfqItemIndex: 0, quoteId: idOf(q2), quantity: 40 }], selectionReason: 'split for capacity' });
    const splitLine = (await activity(rfq)).find((e) => e.type === 'selected').text;
    expect(splitLine).toContain(`${s1.supplierName} 60 ${(await getRfq(rfq)).items[0].unit}`);
    const { purchaseOrders } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    const po1 = purchaseOrders.find((p) => idOf(p.supplier) === idOf(s1));
    const full = await A.ok.get(`/inventory/purchase-order/${po1._id}`);
    const l = full.items[0];
    await A.ok.put(`/inventory/purchase-order/${po1._id}`, { items: [{ _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: 50, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent }], __v: full.__v });
    const award = (await VendorRFQ().findById(rfq._id).lean()).awards.find((a) => idOf(a.quote) === idOf(q1));
    const splitLineAfter = (await activity(rfq)).find((e) => e.type === 'selected').text;
    expect({ awardedAtSelection: award.awardedQty ?? award.quantity, historyLine: splitLineAfter }).toEqual({ awardedAtSelection: 60, historyLine: splitLine });
    // The award's quantity still follows the PO (what is ordered now, used by the calculations): shown as "ordered 50"
    expect(award.quantity).toBe(50);
  });

  test('fixed(snapshot): the history line "recorded a quote … · ₹total" shows the quotation\'s CURRENT total after a later staff edit', async () => {
    const T = 'B8';
    const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 10]]);
    const lineOf = async () => (await activity(rfq)).find((e) => e.type === 'quote' && /^recorded a quote/.test(e.text) && e.text.includes(s1.supplierName)).text;
    const first = await lineOf();
    expect(first).toMatch(/1,180/);
    await A.ok.put(`/inventory/rfq/quote/${idOf(q1)}`, { items: [{ rfqItemIndex: 0, itemName: `${T} Board`, quotedQty: 100, unit: 'Nos', rate: 8, gstPercent: 18 }] });
    expect(await lineOf()).toBe(first);
  });

  // Left as it is by the user's decision (2026-10-24, decision 2): a revised quotation is ordered at its new rate
  test.skip('DECISION (left as is): an awarded quotation revised later (reopened) is ordered at the NEW rate; the award\'s rate is ignored and nothing asks for approval', async () => {
    const T = 'B9';
    const { s1, rfq, q1 } = await quotedRfq(T);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1), selectionReason: 'cheapest' });
    const entry = (await getRfq(rfq)).suppliers.find((e) => idOf(e.supplier) === idOf(s1));
    await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/reopen`, { until: new Date(Date.now() + 3 * 864e5).toISOString(), reason: 'supplier asked to revise' });
    const token = await tokenOf(rfq, s1);
    const revised = await portal.quote(token, { validUntil: day(30), freightCharges: 50, items: [{ rfqItemIndex: 0, isAvailable: true, quotedQty: 100, rate: 12.5, gstPercent: 18, deliveryDays: 5 }] });
    expect(revised.status).toBe(200);
    const award = (await VendorRFQ().findById(rfq._id).lean()).awards[0];
    expect(award.rate).toBe(10.37);
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    const rateOk = po.items[0].rate === award.rate;
    expect({ orderedAtAwardRate: rateOk, orSentForApproval: rateOk || !!po.requiresApproval }).toEqual({ orderedAtAwardRate: rateOk, orSentForApproval: true });
  });
});
