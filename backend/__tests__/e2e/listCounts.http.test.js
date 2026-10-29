/**
 * List status buttons (GRN, Quality Check, gate entry, purchase return, debit note, material issue, stock transfer,
 * stock adjustment): GET /<doctype>/counts answers one count per status (soft-deleted documents never), each count
 * equals the rows the list returns for that status, a list of statuses filters on all of them, and the counts need
 * the doctype's read right.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');

beforeAll(db.connect);
afterAll(db.disconnect);

let A;
beforeAll(async () => {
  A = api(await makeUser({ name: 'Counter', superAdmin: true }));
});

const totalOf = (res) => {
  expect(res.status).toBe(200);
  return res.body?.pagination?.total ?? res.body?.data?.pagination?.total;
};

/**
 * path: list endpoint; model / field / number: the documents; param: the list's own status query param (custom
 * lists), else the shared ?filter= the list pages send; right: the read permission
 */
const DOCTYPES = [
  { name: 'GRN', path: '/inventory/grn', model: 'GRN', field: 'grnStatus', number: 'grnNumber', right: 'grn_read' },
  { name: 'gate entry', path: '/inventory/gate-entries', model: 'GateEntry', field: 'entryStatus', number: 'gateEntryNumber', param: 'entryStatus', right: 'grn_read' },
  { name: 'purchase return', path: '/inventory/purchase-return', model: 'PurchaseReturn', field: 'returnStatus', number: 'returnNumber', right: 'purchaseReturn_read' },
  { name: 'debit note', path: '/inventory/debit-note', model: 'DebitNote', field: 'debitNoteStatus', number: 'debitNoteNumber', right: 'debitNote_read' },
  { name: 'material issue', path: '/inventory/material-issue', model: 'MaterialIssue', field: 'issueStatus', number: 'issueNumber', right: 'materialIssue_read' },
  { name: 'stock transfer', path: '/inventory/stock-transfers', model: 'StockTransfer', field: 'transferStatus', number: 'transferNumber', param: 'transferStatus', right: 'stockTransfer_read' },
  { name: 'stock adjustment', path: '/inventory/adjustments', model: 'StockAdjustment', field: 'adjustmentStatus', number: 'adjustmentNumber', param: 'adjustmentStatus', right: 'stockAdjustment_read' },
];

const listTotal = async (t, statuses, extraFilter = {}) => {
  if (t.param) return totalOf(await A.get(t.path, { [t.param]: statuses.join(','), limit: 1 }));
  const filter = JSON.stringify({ $and: [{ [t.field]: { $in: statuses }, ...extraFilter }, {}] });
  return totalOf(await A.get(t.path, { filter, status: 'all', limit: 1 }));
};

describe.each(DOCTYPES)('$name counts', (t) => {
  let values;
  const expected = {};

  beforeAll(async () => {
    const Model = mongoose.model(t.model);
    values = Model.schema.path(t.field).enumValues;
    // 1, 2, 3 … documents per status (stored as they are, so every status is present), plus a deleted one
    const docs = [];
    values.forEach((value, i) => {
      expected[value] = i + 1;
      for (let n = 0; n <= i; n += 1) docs.push({ [t.number]: `${t.model}-C-${i}-${n}`, [t.field]: value, status: 1, items: [], createdAt: new Date(), updatedAt: new Date() });
    });
    docs.push({ [t.number]: `${t.model}-C-deleted`, [t.field]: values[0], status: 2, items: [], createdAt: new Date(), updatedAt: new Date() });
    await Model.collection.insertMany(docs);
  });

  test('one count per status, the deleted document left out; each equals its list', async () => {
    const counts = await A.ok.get(`${t.path}/counts`);
    expect(counts.byStatus).toEqual(expected);
    expect(counts.total).toBe(Object.values(expected).reduce((a, b) => a + b, 0));
    for (const value of values) {
      // eslint-disable-next-line no-await-in-loop
      expect(await listTotal(t, [value])).toBe(counts.byStatus[value]);
    }
    // A button that covers several statuses: its list is the sum of their counts
    const two = values.slice(0, 2);
    expect(await listTotal(t, two)).toBe(counts.byStatus[two[0]] + counts.byStatus[two[1]]);
  });

  test('the counts need the read right', async () => {
    const none = api(await makeUser({ name: 'Nobody', permissions: [] }));
    expect((await none.get(`${t.path}/counts`)).status).toBe(403);
    const reader = api(await makeUser({ name: 'Reader', permissions: [t.right] }));
    const res = await reader.get(`${t.path}/counts`);
    expect(res.status).toBe(200);
    expect(res.body.data.byStatus).toEqual(expected);
  });
});

test('GRN counts: per status the ones waiting for a retest and the ones sent to QC (Quality Check buttons)', async () => {
  const GRN = mongoose.model('GRN');
  const now = new Date();
  await GRN.collection.insertMany([
    { grnNumber: 'GRN-QC-1', grnStatus: 'posted', retestPending: true, qcSubmittedAt: now, status: 1, items: [] },
    // Cancelled after it reached QC (under QC's Cancelled) and cancelled as a draft (only on the GRN list)
    { grnNumber: 'GRN-QC-2', grnStatus: 'cancelled', qcSubmittedAt: now, status: 1, items: [] },
    { grnNumber: 'GRN-QC-3', grnStatus: 'cancelled', status: 1, items: [] },
    { grnNumber: 'GRN-QC-4', grnStatus: 'cancelled', qcSubmittedAt: now, status: 2, items: [] },
  ]);
  const counts = await A.ok.get('/inventory/grn/counts');
  const grn = DOCTYPES[0];
  expect(counts.retestPending.posted).toBe(1);
  expect(await listTotal(grn, ['posted'], { retestPending: true })).toBe(1);
  expect(counts.sentToQc.cancelled).toBe(1);
  expect(await listTotal(grn, ['cancelled'], { qcSubmittedAt: { $ne: null } })).toBe(counts.sentToQc.cancelled);
  expect(await listTotal(grn, ['cancelled'])).toBe(counts.byStatus.cancelled);
});
