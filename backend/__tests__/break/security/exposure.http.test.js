/**
 * Security QA (break/security): data exposure and the public supplier links.
 *   1. staff API answers (lists, details, activity, connections) never carry a password hash, refresh / reset token,
 *      tokenVersion or a link's tokenHash / tokenEnc, whoever is populated in them
 *   2. supplier links: one link opens exactly one document of one supplier; it never shows another supplier's
 *      name / rate / quote, or the buyer's internal notes; links are 256-bit random, stored hashed; a replaced
 *      link stops working; an unknown token and a malformed one get the same answer
 *   3. staff attachment files on disk: what /uploads serves without a login
 */
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: jest.fn(async () => ({ messageId: 'mock' })), verify: jest.fn(async () => true) }) }));

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const st = require('supertest');
const { setup, ctx, rejectedDelivery, day, idOf } = require('../../helpers/inbound');
const { server, makeUser, api } = require('../../helpers/http');
const { User } = require('../../../core/models');
const Supplier = require('../../../modules/master/models/supplier.model');

setup();

const SECRET_KEYS = /"(password|refreshToken|resetToken|resetTokenExpiration|tokenVersion|tokenHash|tokenEnc)"\s*:/;
const BCRYPT = /\$2[aby]\$\d\d\$/;
const MARK = 'INTERNAL-ONLY-7731';

let flow;
let rfqCase;
beforeAll(async () => {
  // Every user gets a real bcrypt hash and token markers, so a leak would be visible in any populated user
  const hash = await bcrypt.hash('Leak@123', 4);
  await User.updateMany({}, { $set: { password: hash, refreshToken: 'REFRESH-MARKER', resetToken: 'RESET-MARKER' } });

  flow = await rejectedDelivery({ quantity: 100, rejected: 30 });
  await ctx.A.ok.post(`/inventory/purchase-return/${flow.pr._id}/send-to-vendor`, { sendVia: 'manual' });

  // RFQ with two suppliers: A quotes on its link, B is recorded by the buyer with a distinctive rate
  const { A, B } = ctx;
  const [sA, sB] = await Promise.all([
    Supplier.create({ supplierName: 'Alpha Papers', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] }),
    Supplier.create({ supplierName: 'Bravo Secret Mills', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] }),
  ]);
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'exposure test' }, requestingDepartment: 'production', requiredDate: day(12),
    items: [{ itemType: 'other', itemName: 'Exposure board', quantity: 50, unit: 'Nos' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const rfq = await A.ok.post('/inventory/rfq', {
    materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(sA) }, { supplier: idOf(sB) }],
    items: [{ itemType: 'other', itemName: 'Exposure board', quantity: 50, unit: 'Nos', mrItemIndex: 0 }], remarks: MARK,
  });
  await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const full = await A.ok.get(`/inventory/rfq/${rfq._id}`);
  const tokenOf = async (s) => {
    const entry = full.suppliers.find((e) => idOf(e.supplier) === idOf(s));
    const { url } = await A.ok.get(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/link`);
    return { token: url.split('/').pop(), entryId: idOf(entry._id) };
  };
  const linkA = await tokenOf(sA);
  const linkB = await tokenOf(sB);
  const portalA = await st(server).post(`/vendor-quote/api/${linkA.token}/quote`)
    .send({ validUntil: day(20), contactName: 'Alpha desk', items: [{ rfqItemIndex: 0, isAvailable: true, quotedQty: 50, rate: 12.5, gstPercent: 0, deliveryDays: 3 }] });
  expect(portalA.status).toBe(200);
  const qB = await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, {
    supplier: idOf(sB), validUntil: day(30), remarks: MARK, items: [{ rfqItemIndex: 0, itemName: 'Exposure board', quotedQty: 50, unit: 'Nos', rate: 77.77 }],
  });
  rfqCase = { rfq, sA, sB, linkA, linkB, qB: qB.quote || qB };

  // Internal notes on the PO and the return that the supplier must never see
  await mongoose.connection.collection('purchaseorders').updateOne({ _id: new mongoose.Types.ObjectId(idOf(flow.po)) }, { $set: { remarks: MARK, internalNotes: MARK, 'hold.reason': MARK } });
  await mongoose.connection.collection('purchasereturns').updateOne({ _id: new mongoose.Types.ObjectId(idOf(flow.pr)) }, { $set: { remarks: MARK } });
});

describe('1. staff API answers never carry secrets of populated users or links', () => {
  test('lists, details, activity and connections of MR / RFQ / PO / GRN / return / review / debit notes', async () => {
    const { A } = ctx;
    const { rfq } = rfqCase;
    const paths = [
      '/inventory/material-requisition', `/inventory/material-requisition/${flow.mr._id}`, `/inventory/material-requisition/${flow.mr._id}/connections`,
      '/inventory/material-requisition/review-queue',
      '/inventory/rfq', `/inventory/rfq/${rfq._id}`, `/inventory/rfq/quote/${idOf(rfqCase.qB)}`, '/inventory/rfq/ready-for-rfq',
      '/inventory/purchase-order', `/inventory/purchase-order/${flow.po._id}`,
      '/inventory/grn', `/inventory/grn/${flow.grn._id}`,
      '/inventory/purchase-return', `/inventory/purchase-return/${flow.pr._id}`, `/inventory/purchase-return/${flow.pr._id}/full`,
      '/inventory/quotation-review', '/inventory/debit-note', '/inventory/gate-entries', '/inventory/adjustments', '/inventory/transaction',
      `/inventory/activity/mr/${flow.mr._id}`, `/inventory/activity/rfq/${rfq._id}`, `/inventory/activity/po/${flow.po._id}`, `/inventory/activity/grn/${flow.grn._id}`,
      `/inventory/activity/pr/${flow.pr._id}`,
    ];
    const leaks = [];
    for (const p of paths) {
      const res = await A.get(p, { join: 'createdBy,updatedBy,approvedBy,requestedBy' }); // eslint-disable-line no-await-in-loop
      const text = JSON.stringify(res.body);
      if (res.status >= 400) leaks.push(`${p}: ${res.status}`);
      if (SECRET_KEYS.test(text) || BCRYPT.test(text) || /REFRESH-MARKER|RESET-MARKER/.test(text)) leaks.push(`${p}: ${text.match(SECRET_KEYS)?.[0] || 'hash/marker'}`);
    }
    expect(leaks).toEqual([]);
  });
});

describe('2. public supplier links', () => {
  const quotePage = (t) => st(server).get(`/vendor-quote/api/${t}`);

  test('link A shows only supplier A: never B\'s name, rate, quote number, nor the buyer\'s internal remarks', async () => {
    const { linkA, qB, sB } = rfqCase;
    const res = await quotePage(linkA.token);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).toContain('Alpha Papers');
    expect(text).not.toContain(sB.supplierName);
    expect(text).not.toContain('77.77');
    expect(text).not.toContain(qB.quoteNumber);
    expect(text).not.toContain(MARK);
    expect(text).not.toMatch(SECRET_KEYS);
  });

  test('link A cannot fetch B\'s attachment, and each kind of link works only on its own page', async () => {
    const { linkA } = rfqCase;
    const res = await st(server).get(`/vendor-quote/api/${linkA.token}/attachments/${new mongoose.Types.ObjectId()}`);
    expect(res.status).toBe(404);
    // An RFQ link on the PO / return pages (and the other way): not found
    expect((await st(server).get(`/vendor-po/api/${linkA.token}`)).status).toBe(404);
    expect((await st(server).get(`/vendor-return/api/${linkA.token}`)).status).toBe(404);
  });

  test('PO link: shows the order only; no internal remarks / hold reason / approvals; not usable on the quote page', async () => {
    const { url } = await ctx.A.ok.get(`/inventory/purchase-order/${flow.po._id}/supplier-link`);
    const token = url.split('/').pop();
    const res = await st(server).get(`/vendor-po/api/${token}`);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(MARK);
    expect(text).not.toMatch(SECRET_KEYS);
    expect(text).not.toMatch(/approvedBy|approvalHistory|"hold"/);
    expect((await quotePage(token)).status).toBe(404);
  });

  test('return link: shows the return only; no internal remarks', async () => {
    const { url } = await ctx.A.ok.get(`/inventory/purchase-return/${flow.pr._id}/supplier-link`);
    const token = url.split('/').pop();
    const res = await st(server).get(`/vendor-return/api/${token}`);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(MARK);
    expect(text).not.toMatch(SECRET_KEYS);
  });

  test('tokens: 43 chars base64url (256 bits), stored only as a hash + encrypted copy, never in clear', async () => {
    const { linkA } = rfqCase;
    expect(linkA.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const raw = await mongoose.connection.collection('rfqvendorlinks').find({}).toArray();
    expect(raw.length).toBeGreaterThan(0);
    expect(JSON.stringify(raw)).not.toContain(linkA.token);
  });

  test('unknown valid-format token and malformed token: same 404 message (no oracle); a replaced link stops working', async () => {
    const unknown = await quotePage('Z'.repeat(43));
    const malformed = await quotePage('short');
    expect([unknown.status, malformed.status]).toEqual([404, 404]);
    expect(unknown.body.message).toBe(malformed.body.message);
    const { rfq, linkB } = rfqCase;
    expect((await quotePage(linkB.token)).status).toBe(200);
    await ctx.A.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${linkB.entryId}/regenerate-link`, { reason: 'link was forwarded by mistake' });
    expect((await quotePage(linkB.token)).status).toBe(404);
  });

  test('a staff user without vendorRFQ_update cannot read a supplier link (cannot act as the supplier)', async () => {
    const { rfq, linkA } = rfqCase;
    const viewer = api(await makeUser({ name: 'RfqViewer', permissions: ['vendorRFQ_read', 'purchaseOrder_read', 'purchaseReturn_read'] }));
    expect((await viewer.get(`/inventory/rfq/${rfq._id}/suppliers/${linkA.entryId}/link`)).status).toBe(403);
    expect((await viewer.get(`/inventory/purchase-order/${flow.po._id}/supplier-link`)).status).toBe(403);
    expect((await viewer.get(`/inventory/purchase-return/${flow.pr._id}/supplier-link`)).status).toBe(403);
    // ...and the RFQ detail they can read does not contain the link token
    const detail = await viewer.get(`/inventory/rfq/${rfq._id}`);
    expect(JSON.stringify(detail.body)).not.toContain(linkA.token);
  });

  test('public pages send no-referrer / noindex / no-store and a strict CSP', async () => {
    const res = await st(server).get(`/vendor-quote/${rfqCase.linkA.token}`);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-robots-tag']).toMatch(/noindex/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-security-policy']).toMatch(/script-src 'self'/);
  });
});

describe('3. staff attachments on disk', () => {
  test('FIXED (2026-10-29): an attached file on disk is NOT served by /uploads without login, only by the staff download', async () => {
    // Cloudinary (live) keeps files private; on disk (no Cloudinary keys: local / Render disk) uploads/attachments is
    // now a private folder like uploads/vendor-quotes (app.js PRIVATE_UPLOAD_FOLDERS): even a leaked path gets nothing.
    delete process.env.CLOUDINARY_CLOUD_NAME;
    const up = await st(server).post(`/admin/inventory/attachments/mr/${flow.mr._id}`).set('Authorization', `Bearer ${(await makeUser({ superAdmin: true })).token}`)
      .attach('file', Buffer.from('confidential drawing'), { filename: 'drawing.txt', contentType: 'text/plain' });
    expect(up.status).toBe(200);
    expect(JSON.stringify(up.body)).not.toMatch(/"key"/); // the stored path is not handed out
    const doc = await mongoose.connection.collection('materialrequisitions').findOne({ _id: new mongoose.Types.ObjectId(idOf(flow.mr)) });
    const { key } = doc.attachments[doc.attachments.length - 1];
    try {
      const anon = await st(server).get(`/uploads/${key}`);
      expect(anon.status).toBe(404);
      expect(anon.text).not.toContain('confidential drawing');
      // The authenticated download sends it as an attachment (no inline rendering of a client-declared type)
      const staff = await ctx.A.get(`/inventory/attachments/mr/${flow.mr._id}/${idOf(doc.attachments[doc.attachments.length - 1]._id)}/download`);
      expect(staff.status).toBe(200);
    } finally {
      fs.rmSync(path.dirname(path.join(__dirname, '../../../uploads', key)), { recursive: true, force: true });
    }
  });
});
