/**
 * Crash fixes from the 2026-10-26 review (each answered 500 before):
 *   C1. search text with pattern characters ("(", "+", "[") on the gate entry, transfer, adjustment, audit and
 *       supplier-terms lists is searched for as typed
 *   C2. page 0 / a huge limit on the gate entry and transfer lists: page 1, at most 200 rows
 *   C3. the stock item page of an item named with "%" ("50% off")
 *   C4. a supplier link past its 180 days is replaced, never handed out again
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const Supplier = require('../../modules/master/models/supplier.model');
const { postStockMovement } = require('../../modules/inventory/services/stockLedger.service');
const vendorLink = require('../../modules/inventory/services/vendorLink.service');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A;
beforeAll(async () => { A = api(await makeUser({ name: 'Crash tester', superAdmin: true })); });

test('C1. pattern characters in a search are text, not a pattern', async () => {
  for (const path of ['/inventory/gate-entries', '/inventory/stock-transfers', '/inventory/adjustments', '/inventory/audits', '/inventory/supplier-terms/items']) {
    for (const search of ['(', 'a+[', '*']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await A.get(path, { search });
      expect({ path, search, status: res.status }).toEqual({ path, search, status: 200 });
    }
  }
});

test('C2. page 0 and a huge limit: page 1, at most 200 rows', async () => {
  for (const path of ['/inventory/gate-entries', '/inventory/stock-transfers']) {
    // eslint-disable-next-line no-await-in-loop
    const res = await A.get(path, { page: 0, limit: 100000 });
    expect({ path, status: res.status }).toEqual({ path, status: 200 });
    expect(res.body.pagination || res.body.data?.pagination).toMatchObject({ page: 1, limit: 200 });
  }
});

test('C3. an item named "50% off" opens its stock page', async () => {
  const bin = await fx.location();
  await postStockMovement({ itemType: 'other', itemName: '50% off', location: bin._id, unit: 'Pcs', qty: 3, rate: 1, transactionType: 'opening', referenceType: 'Opening', idempotencyKey: 'c3-opening', userId: fx.userId() });
  const res = await A.get(`/inventory/stock/items/other/${encodeURIComponent('~50% off')}`);
  expect(res.status).toBe(200);
  expect(res.body.data.summary || res.body.data).toBeTruthy();
  const missing = await A.get(`/inventory/stock/items/other/${encodeURIComponent('~10% gone')}`);
  expect(missing.status).toBe(404);
});

test('C4. a link past its expiry is replaced by a new one', async () => {
  const s = await Supplier.create({ supplierName: 'Link Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'], email: 'link@example.com' });
  const B = api(await makeUser({ name: 'Link approver', superAdmin: true }));
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10),
    items: [{ itemType: 'other', itemName: 'Link board', quantity: 5, unit: 'Nos' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(s) }], items: [{ itemType: 'other', itemName: 'Link board', quantity: 5, unit: 'Nos', mrItemIndex: 0 }] });
  await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const entry = (await A.ok.get(`/inventory/rfq/${rfq._id}`)).suppliers[0];
  const first = await A.ok.get(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/link`);
  const tokenOf = (url) => url.split('/').pop();
  expect(await vendorLink.findActiveByToken(tokenOf(first.url))).toBeTruthy();
  await mongoose.model('RfqVendorLink').updateMany({ vendorRFQ: rfq._id }, { $set: { expiresAt: new Date(Date.now() - 864e5) } });
  expect(await vendorLink.findActiveByToken(tokenOf(first.url))).toBeNull();
  const again = await A.ok.get(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/link`);
  expect(tokenOf(again.url)).not.toBe(tokenOf(first.url));
  expect(await vendorLink.findActiveByToken(tokenOf(again.url))).toBeTruthy();
});
