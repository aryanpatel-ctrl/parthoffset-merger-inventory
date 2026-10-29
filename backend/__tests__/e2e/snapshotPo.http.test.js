/**
 * POINT-IN-TIME audit of the Purchase Order (SAP / ERPNext / Odoo rule): a submitted / sent PO keeps its own figures
 * and party details as they were at that moment; changing masters (supplier, item, company profile, GST settings)
 * afterwards must not change the PO, its PDF, its email / WhatsApp or the supplier's portal page. A revision is a
 * new version; the earlier one stays viewable as it was. Progress figures (received, pending, overdue) are live.
 *
 * Tests named "fixed(snapshot): ..." were failing "BUG(snapshot): ..." tests of this audit (2026-10-24), now fixed
 * (each PO keeps supplierSnapshot / companySnapshot, services/partySnapshot.js); the "guard:" ones keep what already
 * worked.
 *
 * PDF text is read by recording every pdf-lib drawText call while the PDF is built (staff endpoint and portal).
 */
process.env.SMTP_HOST = 'smtp.test.local';
process.env.SMTP_USER = 'erp@test.local';
process.env.SMTP_PASS = 'x';
process.env.MAIL_FROM_EMAIL = 'erp@test.local';
process.env.PUBLIC_APP_URL = process.env.PUBLIC_APP_URL || 'https://erp.test.local';

const mockSend = jest.fn(async () => ({ messageId: 'test-message' }));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSend, verify: async () => true }) }));

const request = require('supertest');
const { PDFPage } = require('pdf-lib');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { legacyConfirm } = require('../helpers/legacyPoAnswer');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const { User } = require('../../core/models');
const { clearGstSettingsCache } = require('../../modules/inventory/services/gstSettings');
const poLinks = require('../../modules/inventory/services/poLink.service');
const communication = require('../../modules/inventory/services/poCommunication.service');
const messaging = require('../../modules/inventory/services/whatsappMessaging.service');
const whatsapp = require('../../core/utils/whatsapp');
const { stateOfGstin, sameState } = require('../../modules/inventory/services/supplierTax');
const { checkAll } = require('../../modules/inventory/services/gstIntegrity.service');

const { PurchaseOrder } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const COMPANY = { COMPANY_NAME: 'Snap Print Pvt Ltd', COMPANY_ADDRESS: '1 Old Road, Ahmedabad', COMPANY_GSTIN: '24AAAAA0000A1Z5', COMPANY_STATE: 'Gujarat', COMPANY_PHONE: '079-111', COMPANY_EMAIL: 'old@snap.test' };
const setCompany = (values) => Object.entries(values).forEach(([k, v]) => { process.env[k] = v; });

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const pdfDay = (v) => IST.format(new Date(v));
const idOf = (v) => String(v?._id || v);
const saveSetting = async (key, value) => { await fx.setting(key, value); clearGstSettingsCache(); };

let A; let buyer; let supplier;
const OLD = {
  supplierName: 'Old Name Mills', officeAddress: '12 Old Supplier Lane, Surat', gstNo: '24ABCDE1234F1Z5', state: { name: 'Gujarat', iso2: 'GJ' },
  concernPersonName: 'Old Contact', concernPersonPhoneNo: '9800000001', email: 'orders@oldmills.test', whatsappNumber: '919800000001',
};
const NEW = {
  supplierName: 'Renamed Traders LLP', officeAddress: '99 New Highway, Mumbai', gstNo: '27ABCDE1234F1Z5', state: { name: 'Maharashtra', iso2: 'MH' },
  concernPersonName: 'New Contact', concernPersonPhoneNo: '9800000002',
};

beforeEach(async () => {
  await db.clear();
  clearGstSettingsCache();
  mockSend.mockClear();
  setCompany(COMPANY);
  buyer = await makeUser({ name: 'Snapbuyer', superAdmin: true });
  A = api(buyer);
  supplier = await Supplier.create({ ...OLD, gstRegistrationType: 'registered', status: 1, itemTypes: ['other', 'paper'] });
});
afterEach(() => { setCompany(COMPANY); jest.restoreAllMocks(); });

// ------------------------------------------------------------------ helpers
const line = (itemName, quantity, rate, extra = {}) => ({ itemType: 'other', itemName, quantity, unit: 'Kg', rate, gstPercent: 18, hsnCode: '3215', ...extra });
const getPo = (po) => A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const listRow = async (po) => {
  const r = await A.ok.get('/inventory/purchase-order', { limit: 100 });
  return (Array.isArray(r) ? r : r.data || r.rows || []).find((p) => idOf(p) === idOf(po));
};
/** A PO sent to the supplier (manual hand-over unless said), with lines that give paise in the GST */
const sentPo = async ({ sendVia = 'manual', items, sup = supplier, extra = {} } = {}) => {
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(sup), expectedDeliveryDate: day(7), modeOfTransport: 'road', deliveryAddress: 'Factory Gate 2, Vatva GIDC',
    paymentTerms: 'net_30', termsAndConditions: 'Old terms', freightCharges: 150,
    items: items || [line('Snap Ink Black', 7, 123.45), line('Snap Varnish', 3, 99.99, { gstPercent: 12 })],
    ...extra,
  });
  const res = await A.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia });
  if (res.status >= 400) throw new Error(`send failed ${res.status}: ${res.body?.message}`);
  return getPo(po);
};
/** Everything a PO "is" at the time it was sent: its own figures and party details */
const frozen = (po) => ({
  poNumber: po.poNumber, supplierGstNo: po.supplierGstNo, supplierAddress: po.supplierAddress, contactPerson: po.contactPerson, contactPhone: po.contactPhone,
  placeOfSupply: po.placeOfSupply, gstRegistrationType: po.gstRegistrationType, itcEligible: po.itcEligible, isInterState: po.isInterState,
  subtotal: po.subtotal, discountAmount: po.discountAmount, taxableAmount: po.taxableAmount, cgstAmount: po.cgstAmount, sgstAmount: po.sgstAmount,
  igstAmount: po.igstAmount, totalGstAmount: po.totalGstAmount, chargesAmount: po.chargesAmount, totalAmount: po.totalAmount,
  expectedDeliveryDate: po.expectedDeliveryDate, deliveryAddress: po.deliveryAddress, paymentTerms: po.paymentTerms, termsAndConditions: po.termsAndConditions,
  submittedAt: po.submittedAt, approvedBy: idOf(po.approvedBy), sentToVendorAt: po.sentToVendorAt,
  items: po.items.map((l) => ({
    itemName: l.itemName, hsnCode: l.hsnCode, quantity: l.quantity, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent, discountPercent: l.discountPercent,
    taxableAmount: l.taxableAmount, cgstAmount: l.cgstAmount, sgstAmount: l.sgstAmount, igstAmount: l.igstAmount, amount: l.amount, conversionFactor: l.conversionFactor, stockUom: l.stockUom,
  })),
});

/** Text drawn into a PDF while `fn` runs (every pdf-lib drawText call) */
const pdfTextOf = async (fn) => {
  const texts = [];
  const original = PDFPage.prototype.drawText;
  const spy = jest.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function draw(t, o) { texts.push(String(t)); return original.call(this, t, o); });
  try { await fn(); } finally { spy.mockRestore(); }
  return texts.join('\n');
};
const staffPdf = (po) => pdfTextOf(async () => {
  const res = await request(server).get(`/admin/inventory/purchase-order/${idOf(po)}/pdf`).set('Authorization', `Bearer ${buyer.token}`).buffer(true).parse((r, cb) => { r.on('data', () => {}); r.on('end', () => cb(null, null)); });
  if (res.status !== 200) throw new Error(`PDF ${res.status}`);
});
const tokenOf = async (po) => (await poLinks.getOrCreateLink({ poId: idOf(po), supplierId: idOf(po.supplier) })).token;
const portalPage = async (po) => {
  const res = await request(server).get(`/vendor-po/api/${await tokenOf(po)}`);
  if (res.status !== 200) throw new Error(`portal ${res.status}: ${res.body?.message}`);
  return res.body.data;
};
const portalPdf = async (po) => {
  const token = await tokenOf(po);
  return pdfTextOf(async () => {
    const res = await request(server).get(`/vendor-po/api/${token}/pdf`).buffer(true).parse((r, cb) => { r.on('data', () => {}); r.on('end', () => cb(null, null)); });
    if (res.status !== 200) throw new Error(`portal PDF ${res.status}`);
  });
};
/** "Email PO again": the email that goes out now, with the PDF text attached to it */
const emailAgain = async (po) => {
  mockSend.mockClear();
  const pdf = await pdfTextOf(async () => { await A.ok.post(`/inventory/purchase-order/${idOf(po)}/resend-email`); });
  const mail = mockSend.mock.calls[0][0];
  return { subject: mail.subject, html: mail.html, text: mail.text, to: mail.to, pdf };
};
const changeSupplierMaster = (set) => Supplier.updateOne({ _id: supplier._id }, { $set: set });

// ================================================================== A. what is already frozen (guards)
test('guard: stored PO figures (lines, HSN, GST split, totals, place of supply, party header, dates) unchanged after every master / setting change', async () => {
  const paper = await Paper.create({ quality: 'Snap Maplitho', gsm: 70, mill: 'JK', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], hsnCode: '4802', status: 1 });
  const po = await sentPo({
    items: [
      line('Snap Ink Black', 7, 123.45),
      { itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName: 'Snap Maplitho - 70 GSM - JK', quantity: 4, unit: 'Ream', rate: 777.77, gstPercent: 12, hsnCode: '4802' },
    ],
  });
  const before = frozen(po);
  expect(before).toMatchObject({ isInterState: false, placeOfSupply: 'Gujarat', supplierGstNo: OLD.gstNo, supplierAddress: OLD.officeAddress, contactPerson: OLD.concernPersonName });
  expect(before.items[1]).toMatchObject({ hsnCode: '4802', conversionFactor: 500, stockUom: 'Sheets' });
  const listBefore = await listRow(po);

  // Every master and setting the PO was priced / described from changes
  await changeSupplierMaster({ ...NEW, gstRegistrationType: 'composition' });
  await Paper.updateOne({ _id: paper._id }, { $set: { hsnCode: '4810', purchaseUoms: [{ uom: 'Ream', conversionFactor: 250 }] } });
  await saveSetting('round_off_gst_values', true);
  await saveSetting('gst_rates', '0, 5, 28');
  setCompany({ COMPANY_STATE: 'Maharashtra' });

  expect(frozen(await getPo(po))).toEqual(before);
  const listAfter = await listRow(po);
  expect(listAfter.totalAmount).toBe(listBefore.totalAmount);
  expect(listAfter.supplierGstNo).toBe(OLD.gstNo);
  // The PDF shows the stored figures (HSN, GST split, totals) and the stored GSTIN / address
  const pdf = await staffPdf(po);
  ['4802', '3215', 'CGST', 'SGST', OLD.gstNo, OLD.officeAddress.split(',')[0]].forEach((t) => expect(pdf).toContain(t));
  expect(pdf).not.toMatch(/IGST|4810/);
  expect(pdf).toContain(Number(before.totalAmount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  // Email PO again is still allowed (the PO's 12% / 18% are no longer "allowed rates"): a sent PO is not re-validated
  const mail = await emailAgain(po);
  expect(mail.text).toContain(`Grand total: ₹${Number(before.totalAmount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
});

test('guard: email / portal / PDF money stays the stored money after the round-off setting and GST rates change', async () => {
  const po = await sentPo({ sendVia: 'email' });
  const before = frozen(po);
  const firstMail = mockSend.mock.calls[0][0];
  await saveSetting('round_off_gst_values', true);
  await saveSetting('gst_rates', '0, 5, 28');
  const again = await emailAgain(po);
  const money = (v) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  [before.totalAmount, before.cgstAmount, before.sgstAmount].forEach((v) => { expect(again.html).toContain(money(v)); expect(firstMail.html).toContain(money(v)); });
  const page = await portalPage(po);
  expect(page.po).toMatchObject({ totalAmount: before.totalAmount, cgstAmount: before.cgstAmount, sgstAmount: before.sgstAmount, isInterState: false });
  expect(page.po.items.map((i) => [i.hsnCode, i.rate, i.gstPercent, i.amount])).toEqual(before.items.map((i) => [i.hsnCode, i.rate, i.gstPercent, i.amount]));
  expect(frozen(await getPo(po))).toEqual(before);
});

test('guard: a revision keeps the earlier version\'s figures; the portal shows the sent version (lines, rates, totals) while the revision is open', async () => {
  const po = await sentPo();
  const before = frozen(po);
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'Rate revised by the supplier' });
  const draft = await getPo(po);
  await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: draft.items.map((l) => ({ ...line(l.itemName, l.quantity + 1, l.rate + 10, { gstPercent: l.gstPercent }), _id: idOf(l._id) })) });
  const revised = await getPo(po);
  expect(revised.totalAmount).toBeGreaterThan(before.totalAmount);
  const v0 = revised.revisions[0];
  expect(v0).toMatchObject({ revision: 0, totalAmount: before.totalAmount });
  expect(v0.snapshot).toMatchObject({ subtotal: before.subtotal, cgstAmount: before.cgstAmount, sgstAmount: before.sgstAmount, totalAmount: before.totalAmount, isInterState: false, expectedDeliveryDate: before.expectedDeliveryDate });
  expect(v0.snapshot.items.map((l) => [l.quantity, l.rate, l.amount])).toEqual(before.items.map((l) => [l.quantity, l.rate, l.amount]));
  const page = await portalPage(po);
  expect(page.state).toBe('being_revised');
  expect(page.po).toMatchObject({ revision: 0, totalAmount: before.totalAmount });
  expect(page.po.items.map((l) => l.rate)).toEqual(before.items.map((l) => l.rate));
});

test('guard: progress figures are live — overdue appears once the date passes, received / pending follow posted GRNs', async () => {
  const po = await sentPo();
  expect((await getPo(po)).overdue).toBeNull();
  await PurchaseOrder.collection.updateOne({ _id: new (require('mongoose').Types.ObjectId)(String(po._id)) }, { $set: { expectedDeliveryDate: new Date(Date.now() - 3 * 864e5) } });
  const late = await getPo(po);
  expect(late.overdue).toMatchObject({ daysLate: expect.any(Number) });
  const r = await A.ok.get('/inventory/purchase-order', { overdue: 'true', limit: 100 });
  expect((Array.isArray(r) ? r : r.data || []).map((p) => p.poNumber)).toContain(po.poNumber);
  // pending = ordered - received - closed short, recomputed from the lines
  expect(late.items.map((l) => l.pendingQty)).toEqual(late.items.map((l) => l.quantity));
});

// ================================================================== B. supplier master read live
test('fixed(snapshot): supplier renamed after the PO was sent — the PO page / list show the new name (no supplier name stored on the PO)', async () => {
  const po = await sentPo();
  await changeSupplierMaster({ supplierName: NEW.supplierName });
  const doc = await getPo(po);
  const row = await listRow(po);
  // What the PO page subtitle / Supplier field and the list column show (po.supplierName if stored, else the master)
  expect(doc.supplierName ?? doc.supplier?.supplierName).toBe(OLD.supplierName);
  expect(row.supplierName ?? row.supplier?.supplierName).toBe(OLD.supplierName);
});

test('fixed(snapshot): supplier renamed after the PO was sent — staff PDF and the supplier\'s portal PDF print the new name', async () => {
  const po = await sentPo();
  expect(await staffPdf(po)).toContain(OLD.supplierName);
  await changeSupplierMaster({ supplierName: NEW.supplierName });
  const staff = await staffPdf(po);
  const portal = await portalPdf(po);
  expect({ staff: staff.includes(OLD.supplierName), portal: portal.includes(OLD.supplierName) }).toEqual({ staff: true, portal: true });
  expect(staff).not.toContain(NEW.supplierName);
});

test('fixed(snapshot): supplier renamed / contact changed — the portal page shows the new name and the master\'s contact instead of the PO\'s contact', async () => {
  const po = await sentPo();
  const first = await portalPage(po);
  expect(first.supplier).toEqual({ name: OLD.supplierName, contactName: OLD.concernPersonName });
  await changeSupplierMaster({ supplierName: NEW.supplierName, concernPersonName: NEW.concernPersonName });
  const page = await portalPage(po);
  expect(page.supplier).toEqual({ name: OLD.supplierName, contactName: OLD.concernPersonName });
});

test('fixed(snapshot): supplier renamed — "Email PO again" greets and attaches a PDF with the new name', async () => {
  const po = await sentPo({ sendVia: 'email' });
  const firstMail = mockSend.mock.calls[0][0];
  // (the letterhead bolds the name: the text of the HTML, without its tags)
  const shown = (html) => html.replace(/<[^>]+>/g, '');
  expect(shown(firstMail.html)).toContain(`Dear ${OLD.supplierName}`);
  await changeSupplierMaster({ supplierName: NEW.supplierName });
  const again = await emailAgain(po);
  expect({ html: shown(again.html).includes(`Dear ${OLD.supplierName}`), text: again.text.includes(`Dear ${OLD.supplierName}`), pdf: again.pdf.includes(OLD.supplierName) })
    .toEqual({ html: true, text: true, pdf: true });
});

test('fixed(snapshot): supplier renamed — the WhatsApp PO message (and its PDF) use the new name', async () => {
  jest.spyOn(whatsapp, 'uploadMedia').mockResolvedValue({ success: true, mediaId: 'media-1' });
  const sends = jest.spyOn(messaging, 'send').mockResolvedValue({ success: true, number: '919800000001', messageId: 'wamid-1' });
  const po = await sentPo();
  await communication.sendOrderWhatsApp(po._id, {});
  expect(sends.mock.calls[0][0].message.bodyParams[0]).toBe(OLD.supplierName);
  await changeSupplierMaster({ supplierName: NEW.supplierName });
  const pdf = await pdfTextOf(() => communication.sendOrderWhatsApp(po._id, {}));
  expect({ body: sends.mock.calls[1][0].message.bodyParams[0], pdf: pdf.includes(OLD.supplierName) }).toEqual({ body: OLD.supplierName, pdf: true });
});

test('guard: supplier address / GSTIN / state changed after send — PO header and PDF keep the stored ones', async () => {
  const po = await sentPo();
  await changeSupplierMaster({ officeAddress: NEW.officeAddress, gstNo: NEW.gstNo, state: NEW.state, concernPersonPhoneNo: NEW.concernPersonPhoneNo });
  const doc = await getPo(po);
  expect(doc).toMatchObject({ supplierGstNo: OLD.gstNo, supplierAddress: OLD.officeAddress, contactPerson: OLD.concernPersonName, contactPhone: OLD.concernPersonPhoneNo, isInterState: false, placeOfSupply: 'Gujarat' });
  const pdf = await staffPdf(po);
  expect(pdf).toContain(`GSTIN: ${OLD.gstNo}`);
  expect(pdf).not.toContain(NEW.gstNo);
  expect(pdf).not.toContain('99 New Highway');
});

test('fixed(snapshot): PO sent while the supplier had no GSTIN / address — adding them to the master later makes the PDF and the list print them', async () => {
  const bare = await Supplier.create({ supplierName: 'Bare Supplier', gstRegistrationType: 'unregistered', state: { name: 'Gujarat' }, status: 1, itemTypes: ['other'] });
  const po = await sentPo({ sup: bare });
  expect(po).toMatchObject({ supplierGstNo: '', supplierAddress: '', gstRegistrationType: 'unregistered', totalGstAmount: 0 });
  // The supplier registers for GST and gets an address in the master afterwards
  await Supplier.updateOne({ _id: bare._id }, { $set: { gstNo: '24BAREX1234F1Z5', officeAddress: '5 Later Street, Rajkot', gstRegistrationType: 'registered' } });
  const pdf = await staffPdf(po);
  const row = await listRow(po);
  expect({ pdfGstin: pdf.includes('24BAREX1234F1Z5'), pdfAddress: pdf.includes('5 Later Street'), listGstin: row.supplierGstNo || row.supplier?.gstNo || '-' })
    .toEqual({ pdfGstin: false, pdfAddress: false, listGstin: '-' });
});

// ================================================================== C. company (buyer) profile read live
test('fixed(snapshot): company name / address / GSTIN changed after send — PDF header, email and portal show the new company details', async () => {
  const po = await sentPo({ sendVia: 'email' });
  const firstPdfOld = (await staffPdf(po)).includes(COMPANY.COMPANY_GSTIN);
  expect(firstPdfOld).toBe(true);
  setCompany({ COMPANY_NAME: 'New Name Packaging Ltd', COMPANY_ADDRESS: '7 New Estate, Vadodara', COMPANY_GSTIN: '24ZZZZZ9999Z1Z5', COMPANY_EMAIL: 'new@snap.test' });
  const pdf = await staffPdf(po);
  const page = await portalPage(po);
  const again = await emailAgain(po);
  expect({
    pdfName: pdf.includes(COMPANY.COMPANY_NAME), pdfGstin: pdf.includes(COMPANY.COMPANY_GSTIN), pdfAddress: pdf.includes(COMPANY.COMPANY_ADDRESS),
    portal: page.company.name === COMPANY.COMPANY_NAME && page.company.gstin === COMPANY.COMPANY_GSTIN,
    emailSubject: again.subject.includes(COMPANY.COMPANY_NAME),
  }).toEqual({ pdfName: true, pdfGstin: true, pdfAddress: true, portal: true, emailSubject: true });
});

test('guard: company state changed after send — the stored CGST / SGST split stays (portal and PDF)', async () => {
  const po = await sentPo();
  setCompany({ COMPANY_STATE: 'Maharashtra' });
  const page = await portalPage(po);
  expect(page.po).toMatchObject({ isInterState: false, cgstAmount: po.cgstAmount, sgstAmount: po.sgstAmount, igstAmount: 0 });
  const pdf = await staffPdf(po);
  expect(pdf).toContain('CGST');
  expect(pdf).not.toContain('IGST');
});

// ================================================================== D. revisions
test('fixed(snapshot): the earlier version is not kept whole — supplier GSTIN / address / contact / place of supply / tax type are missing from the revision snapshot', async () => {
  const po = await sentPo();
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'Change of delivery address' });
  const { snapshot } = (await getPo(po)).revisions[0];
  const missing = ['supplierGstNo', 'supplierAddress', 'contactPerson', 'contactPhone', 'placeOfSupply', 'gstRegistrationType', 'itcEligible'].filter((f) => !(f in snapshot));
  expect(missing).toEqual([]);
});

test('fixed(snapshot): header changed in an unsent revision — the supplier\'s portal PDF already prints the new (unsent) address / GSTIN / contact', async () => {
  const po = await sentPo();
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'Supplier moved to a new office' });
  await A.ok.put(`/inventory/purchase-order/${po._id}`, { supplierAddress: '77 Unsent Revision Road', contactPerson: 'Unsent Person' });
  const page = await portalPage(po);
  expect(page.state).toBe('being_revised');
  const pdf = await portalPdf(po);
  expect({ oldAddress: pdf.includes(OLD.officeAddress.split(',')[0]), unsent: pdf.includes('77 Unsent Revision Road') || pdf.includes('Unsent Person') })
    .toEqual({ oldAddress: true, unsent: false });
});

test('fixed(snapshot): Discard revision does not restore the supplier address / contact of the version the supplier has', async () => {
  const po = await sentPo();
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'Try another contact person' });
  await A.ok.put(`/inventory/purchase-order/${po._id}`, { supplierAddress: '77 Unsent Revision Road', contactPerson: 'Unsent Person' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/discard-revision`);
  const back = await getPo(po);
  expect(back.revision).toBe(0);
  expect({ supplierAddress: back.supplierAddress, contactPerson: back.contactPerson }).toEqual({ supplierAddress: OLD.officeAddress, contactPerson: OLD.concernPersonName });
});

// ================================================================== E. internal consistency of what is printed
test('fixed(snapshot): draft edited after the supplier\'s GSTIN / state changed — tax is re-priced from the master (IGST) but the PO keeps and prints the old Gujarat GSTIN', async () => {
  const draft = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(7), modeOfTransport: 'road', items: [line('Snap Ink Black', 7, 123.45)] });
  expect(draft).toMatchObject({ supplierGstNo: OLD.gstNo, isInterState: false });
  await changeSupplierMaster({ gstNo: NEW.gstNo, state: NEW.state });
  await A.ok.put(`/inventory/purchase-order/${draft._id}`, { remarks: 'one more note', items: draft.items.map((l) => ({ ...line(l.itemName, l.quantity, l.rate), _id: idOf(l._id) })) });
  await A.ok.post(`/inventory/purchase-order/${draft._id}/send-to-vendor`, { sendVia: 'manual' });
  const po = await getPo(draft);
  const printedState = stateOfGstin(po.supplierGstNo);
  // The GSTIN on the PO and its place of supply / tax type must describe the same supplier
  expect({ printedState, placeOfSupply: po.placeOfSupply, igst: po.igstAmount > 0, consistent: sameState(printedState, po.placeOfSupply) })
    .toEqual({ printedState: 'Gujarat', placeOfSupply: 'Gujarat', igst: false, consistent: true });
});

test('fixed(snapshot): PDF "Expected delivery" switches to the supplier\'s promised date after it confirms — the re-sent PDF differs from the email body and from what was sent', async () => {
  const po = await sentPo({ sendVia: 'email' });
  const firstPdf = await staffPdf(po);
  expect(firstPdf).toContain(pdfDay(po.expectedDeliveryDate));
  // A PO a supplier confirmed with a later date before 2026-10-28 (no answer is taken since)
  await legacyConfirm(po._id, { deliveryDate: day(20), byName: 'Old Contact' });
  const again = await emailAgain(await getPo(po));
  expect(again.html).toContain(pdfDay(po.expectedDeliveryDate)); // email body: "Deliver by" = the PO's date
  expect(again.pdf).toContain(pdfDay(po.expectedDeliveryDate)); // PDF should carry the same PO date (the promise is a separate, labelled value)
});

test('fixed(snapshot): buyer renamed in the user master — the email sign-off of an already-sent PO changes', async () => {
  const po = await sentPo({ sendVia: 'email' });
  expect(mockSend.mock.calls[0][0].html).toContain(buyer.user.name);
  await User.updateOne({ _id: buyer._id }, { $set: { name: 'Renamed Buyer' } });
  const again = await emailAgain(po);
  expect(again.html).toContain(buyer.user.name);
});

test('fixed(snapshot): round-off choice is not stored on the PO — the GST integrity check re-prices without it and reports a correctly rounded PO as wrong', async () => {
  await saveSetting('round_off_gst_values', true);
  const po = await sentPo();
  expect(po.cgstAmount % 1).toBe(0); // rounded to whole rupees when it was made
  const report = await checkAll();
  const mine = report.withProblems.find((r) => r.number === po.poNumber);
  expect(mine ? mine.problems.map((p) => p.code) : []).toEqual([]);
});

// ================================================================== F. after the fixes (2026-10-24)
test('guard: "View version N" — the PDF of an earlier version prints that version\'s address, contact and total, not the revision\'s', async () => {
  const po = await sentPo();
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'Supplier moved to a new office' });
  const draft = await getPo(po);
  await A.ok.put(`/inventory/purchase-order/${po._id}`, {
    supplierAddress: '77 Unsent Revision Road', contactPerson: 'Unsent Person',
    items: draft.items.map((l) => ({ ...line(l.itemName, l.quantity + 1, l.rate, { gstPercent: l.gstPercent }), _id: idOf(l._id) })),
  });
  const money = (v) => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const old = await pdfTextOf(async () => {
    const res = await request(server).get(`/admin/inventory/purchase-order/${idOf(po)}/pdf?version=0`).set('Authorization', `Bearer ${buyer.token}`).buffer(true).parse((r, cb) => { r.on('data', () => {}); r.on('end', () => cb(null, null)); });
    expect(res.status).toBe(200);
  });
  expect(old).toContain(OLD.officeAddress.split(',')[0]);
  expect(old).toContain(money(po.totalAmount));
  expect(old).not.toContain('77 Unsent Revision Road');
  const missing = await request(server).get(`/admin/inventory/purchase-order/${idOf(po)}/pdf?version=7`).set('Authorization', `Bearer ${buyer.token}`);
  expect(missing.status).toBe(404);
});

test('guard: the PO keeps its own supplier / company copies, frozen at submit; a revision takes fresh ones when it is submitted, the earlier version keeps its own', async () => {
  const po = await sentPo();
  expect(po.supplierSnapshot).toMatchObject({ name: OLD.supplierName, gstNo: OLD.gstNo, address: OLD.officeAddress, state: 'Gujarat', email: OLD.email });
  expect(po.companySnapshot).toMatchObject({ name: COMPANY.COMPANY_NAME, gstin: COMPANY.COMPANY_GSTIN });
  await changeSupplierMaster({ supplierName: NEW.supplierName });
  setCompany({ COMPANY_NAME: 'New Name Packaging Ltd' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'Rate revised by the supplier' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const revised = await getPo(po);
  expect(revised.supplierSnapshot.name).toBe(NEW.supplierName);
  expect(revised.companySnapshot.name).toBe('New Name Packaging Ltd');
  expect(revised.revisions[0].snapshot.supplierSnapshot.name).toBe(OLD.supplierName);
  expect(revised.revisions[0].snapshot.companySnapshot.name).toBe(COMPANY.COMPANY_NAME);
});

test('guard: a PO made before the copies existed falls back to the master (name, GSTIN) on its page, list and PDF', async () => {
  const po = await sentPo();
  await PurchaseOrder.collection.updateOne({ _id: new (require('mongoose').Types.ObjectId)(String(po._id)) }, { $unset: { supplierSnapshot: '', companySnapshot: '', supplierGstNo: '' } });
  expect((await getPo(po)).supplierName).toBe(OLD.supplierName);
  const row = await listRow(po);
  expect({ name: row.supplierName, gstin: row.supplierGstNo }).toEqual({ name: OLD.supplierName, gstin: OLD.gstNo });
  const pdf = await staffPdf(po);
  expect(pdf).toContain(OLD.supplierName);
  expect(pdf).toContain(`GSTIN: ${OLD.gstNo}`);
  expect(pdf).toContain(COMPANY.COMPANY_NAME);
});

test('guard: hold / cancel notices go to the address the PO was emailed to, not the master\'s new email', async () => {
  const po = await sentPo({ sendVia: 'email' });
  await changeSupplierMaster({ email: 'new-orders@renamed.test' });
  mockSend.mockClear();
  await PurchaseOrder.updateOne({ _id: po._id }, { $set: { 'hold.active': true } });
  await communication.sendHoldNotice(po._id, 'held', null);
  await communication.sendCancellationEmail(po._id, 'No longer needed', null);
  const sentTo = mockSend.mock.calls.map((c) => c[0].to);
  expect(sentTo.length).toBeGreaterThan(0);
  sentTo.forEach((to) => expect(to).toBe(OLD.email));
});
