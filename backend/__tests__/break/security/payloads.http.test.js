/**
 * Security QA (break/security): payload handling.
 *   1. body size: staff bodies are parsed only AFTER authentication, 1 MB at most (app.config bodyLimit); the public
 *      routes' own 20 KB parsers apply
 *   2. deep nesting, 10,000-element arrays, very long strings, unicode / RTL / emoji / NUL
 *   3. HTML / script stored and returned; e-mail templates escape every value
 * Sizes stay small (≤ 2 MB): this is a check of the limits, not a load test.
 */
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: jest.fn(async () => ({ messageId: 'mock' })), verify: jest.fn(async () => true) }) }));

const mongoose = require('mongoose');
const st = require('supertest');
const db = require('../../helpers/db');
const { api, makeUser, server } = require('../../helpers/http');
const appConfig = require('../../../config/app.config');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const MR = () => mongoose.model('MaterialRequisition');
let A; let admin;
beforeAll(async () => {
  admin = await makeUser({ name: 'PayloadAdmin', superAdmin: true });
  A = api(admin);
});
const mrBody = (extra = {}) => ({
  origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'payload test' }, requestingDepartment: 'production', requiredDate: day(10),
  items: [{ itemType: 'other', itemName: 'Payload board', quantity: 10, unit: 'Kg' }], ...extra,
});
const idOf = (res) => String(res.body?.data?.data?._id || res.body?.data?._id);

describe('1. body size and parser order', () => {
  test('config: JSON and urlencoded bodies up to 1 MB (5 MB only on the listed long-list routes)', () => {
    expect(appConfig.bodyLimit).toBe('1mb');
    expect(appConfig.largeBodyLimit).toBe('5mb');
    expect(appConfig.uploadLimit).toBeUndefined();
  });

  test('FIXED: an anonymous request is refused before its JSON body is read (malformed or valid → 401)', async () => {
    const post = async (body) => {
      try {
        return (await st(server).post('/admin/inventory/material-requisition').set('Content-Type', 'application/json').send(body)).status;
      } catch (e) {
        // The 401 went out before the client finished writing a big body: the server closed the connection
        return e.code;
      }
    };
    const half = `{"x":"${'a'.repeat(512 * 1024)}"`; // malformed: no closing brace (the parser would answer 400)
    expect(await post(half)).toBe(401);
    expect(await post(`${half}}`)).toBe(401);
    const big = `{"x":"${'a'.repeat(2 * 1024 * 1024)}"`;
    expect([401, 'ECONNRESET', 'EPIPE']).toContain(await post(big));
    expect([401, 'ECONNRESET', 'EPIPE']).toContain(await post(`${big}}`));
  });

  test('a logged-in request: over 1 MB → 413, malformed JSON → 400 with a short message (no parser text)', async () => {
    const big = JSON.stringify({ remarks: 'b'.repeat(1100 * 1024) });
    const tooBig = await st(server).post('/admin/inventory/material-requisition').set('Authorization', `Bearer ${admin.token}`).set('Content-Type', 'application/json').send(big);
    expect({ status: tooBig.status, message: tooBig.body.message }).toEqual({ status: 413, message: 'The request is too large' });
    const bad = await st(server).post('/admin/inventory/material-requisition').set('Authorization', `Bearer ${admin.token}`).set('Content-Type', 'application/json').send('{"x":');
    expect({ status: bad.status, message: bad.body.message }).toEqual({ status: 400, message: 'The request body is not valid JSON' });
  });

  test('a long-list route (stock count bulk-count) still takes a body over 1 MB', async () => {
    const counts = Array.from({ length: 1 }, () => ({ itemIndex: 0, physicalQty: 1, remarks: 'c'.repeat(1100 * 1024) }));
    const res = await st(server).post(`/admin/inventory/audits/${new mongoose.Types.ObjectId()}/bulk-count`).set('Authorization', `Bearer ${admin.token}`).set('Content-Type', 'application/json').send({ counts });
    expect(res.status).not.toBe(413);
  });

  test('FIXED: the public routes\' 20 KB limit applies: a 1 MB body is refused (413) before the service', async () => {
    const junk = 'j'.repeat(1024 * 1024);
    // (the PO link's confirm / decline read no body any more: no supplier answer is taken since 2026-10-28)
    for (const p of ['/vendor-return/api/%T/decision', '/vendor-quote/api/%T/decline', '/vendor-quote/api/%T/extend']) {
      const res = await st(server).post(p.replace('%T', 'Q'.repeat(43))).set('Content-Type', 'application/json').send({ reason: 'cannot supply now', type: 'debit_note', junk }); // eslint-disable-line no-await-in-loop
      expect({ p, status: res.status }).toEqual({ p, status: 413 });
    }
    // A small body still reaches the service (unknown link → 404)
    const small = await st(server).post(`/vendor-quote/api/${'Q'.repeat(43)}/decline`).send({ reason: 'cannot supply now' });
    expect(small.status).toBe(404);
  });
});

describe('2. odd shapes and sizes (authenticated)', () => {
  test('deeply nested JSON (5,000 levels) is refused cleanly (< 500)', async () => {
    let nested = '1';
    for (let i = 0; i < 5000; i += 1) nested = `{"a":${nested}}`;
    const res = await st(server).post('/admin/inventory/material-requisition').set('Authorization', `Bearer ${admin.token}`).set('Content-Type', 'application/json')
      .send(`{"purpose":${nested}}`);
    expect(res.status).toBeLessThan(500);
  });

  test('WEAKNESS (low): an MR with 10,000 lines is accepted (no maximum on items)', async () => {
    const items = Array.from({ length: 10000 }, (_, i) => ({ itemType: 'other', itemName: `Line ${i}`, quantity: 1, unit: 'Kg' }));
    const t0 = Date.now();
    const res = await A.post('/inventory/material-requisition', mrBody({ items }));
    const ms = Date.now() - t0;
    expect(res.status).toBeLessThan(500);
    if (res.status < 300) {
      const saved = await MR().findById(idOf(res)).select('items').lean();
      expect(saved.items.length).toBe(10000);
    }
    process.stdout.write(`\n[security] MR with 10,000 lines: ${res.status} in ${ms} ms\n`);
  }, 120000);

  test('FIXED (MR validator): remarks of 200,000 characters are refused (400), nothing stored', async () => {
    const before = await MR().countDocuments();
    const res = await A.post('/inventory/material-requisition', mrBody({ remarks: 'r'.repeat(200000) }));
    expect(res.status).toBe(400);
    expect(await MR().countDocuments()).toBe(before);
  });

  test('unicode, RTL, emoji and zero-width characters round-trip unchanged; a NUL byte does not crash', async () => {
    const name = 'काग़ज़ ورق 紙 📦 ‮gnp.exe‬ zero​width';
    const res = await A.post('/inventory/material-requisition', mrBody({ items: [{ itemType: 'other', itemName: name, quantity: 1, unit: 'Kg' }] }));
    expect(res.status).toBeLessThan(300);
    const back = await A.ok.get(`/inventory/material-requisition/${idOf(res)}`);
    expect(back.items[0].itemName).toBe(name);
    const nul = await A.post('/inventory/material-requisition', mrBody({ remarks: 'a\u0000b' }));
    expect(nul.status).toBeLessThan(500);
  });
});

describe('3. HTML / script', () => {
  const XSS = '<script>alert(1)</script><img src=x onerror=alert(2)>"\'';

  test('stored as typed and returned as JSON data (the React UI escapes on render; no server-side HTML)', async () => {
    const res = await A.post('/inventory/material-requisition', mrBody({ remarks: XSS, items: [{ itemType: 'other', itemName: XSS, quantity: 1, unit: 'Kg' }] }));
    expect(res.status).toBeLessThan(300);
    const back = await st(server).get(`/admin/inventory/material-requisition/${idOf(res)}`).set('Authorization', `Bearer ${admin.token}`);
    expect(back.headers['content-type']).toMatch(/application\/json/);
    expect(back.headers['x-content-type-options']).toBe('nosniff');
  });

  test('e-mail templates escape every value (no raw tag in the HTML), the buyer contact line included', () => {
    const saved = { name: process.env.COMPANY_NAME, addr: process.env.COMPANY_ADDRESS };
    process.env.COMPANY_NAME = XSS;
    process.env.COMPANY_ADDRESS = XSS;
    try {
      const rfqT = require('../../../modules/inventory/services/rfqEmail.templates'); // eslint-disable-line global-require
      const poT = require('../../../modules/inventory/services/poEmail.templates'); // eslint-disable-line global-require
      const prT = require('../../../modules/inventory/services/returnEmail.templates'); // eslint-disable-line global-require
      const item = { itemName: XSS, specification: XSS, unit: XSS, quantity: 5, rate: 2, amount: 10, gstPercent: XSS, requestedGsm: XSS, requestedSizeLength: XSS, requestedSizeWidth: XSS, returnQty: 1, rejectionReason: XSS, rejectionReasonCode: 'other' };
      const company = { name: XSS, address: XSS, phone: XSS, email: XSS, gstin: XSS };
      const doc = {
        rfqNumber: XSS, poNumber: XSS, returnNumber: XSS, debitNoteNumber: XSS, validUntil: new Date(), expectedDeliveryDate: new Date(), paymentTerms: XSS, deliveryTerms: XSS,
        specialInstructions: XSS, items: [item], revision: 1, revisionReason: XSS, totalAmount: 10, taxableAmount: 10, companySnapshot: company, supplierSnapshot: { name: XSS },
        purchaseOrder: { poNumber: XSS }, grn: { grnNumber: XSS }, decision: { type: 'replacement', promisedDate: new Date(), remarks: XSS }, termsAndConditions: XSS, contactPerson: XSS,
      };
      const args = {
        rfq: doc, po: doc, pr: doc, dn: doc, supplierName: XSS, url: `https://x.test/${XSS}`, adminUrl: `https://x.test/${XSS}`, buyer: { name: XSS, email: XSS }, reason: XSS, note: XSS,
        quoteNumber: XSS, validUntil: new Date(), until: new Date(), total: 10, action: 'declined', referenceNo: XSS, deliveryDate: new Date(), byName: XSS, kind: 'hold', since: new Date(),
        dueDate: new Date(), daysLate: 2, pending: [{ itemName: XSS, qty: 1, unit: XSS }], previousTotal: 5, resend: true, company,
      };
      const fns = { ...rfqT, ...poT, ...prT };
      const checked = [];
      const raw = [];
      Object.entries(fns).forEach(([name, fn]) => {
        if (typeof fn !== 'function' || ['layout', 'button', 'factsStrip', 'escapeHtml', 'reasonText', 'company'].includes(name)) return;
        let out;
        try { out = fn(args); } catch (e) { return; }
        if (!out || typeof out.html !== 'string') return;
        checked.push(name);
        if (/<script/i.test(out.html) || /<img src=x/i.test(out.html)) raw.push(name);
      });
      expect(checked.length).toBeGreaterThanOrEqual(12);
      // FIXED: rfqExtensionRequest / rfqRevisionReopened escape the buyer's name / email like every other value
      expect(checked).toEqual(expect.arrayContaining(['rfqExtensionRequest', 'rfqRevisionReopened']));
      expect(raw).toEqual([]);
    } finally {
      process.env.COMPANY_NAME = saved.name;
      process.env.COMPANY_ADDRESS = saved.addr;
      if (saved.name === undefined) delete process.env.COMPANY_NAME;
      if (saved.addr === undefined) delete process.env.COMPANY_ADDRESS;
    }
  });
});
