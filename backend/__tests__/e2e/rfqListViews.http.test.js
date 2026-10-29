/**
 * Vendor RFQ list: every view's count (the page's cards and view buttons) equals the rows its list returns, for RFQs
 * at every step; search finds an RFQ by the number of its MR.
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let s1; let s2;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  s1 = await Supplier.create({ supplierName: 'View Supplier 1', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  s2 = await Supplier.create({ supplierName: 'View Supplier 2', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

const approvedMr = async (itemName) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity: 10, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return mr;
};
const rfqFor = async (mr, itemName, suppliers = [s1, s2]) => A.ok.post('/inventory/rfq', {
  materialRequisition: mr._id, validUntil: day(5), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
  items: [{ itemType: 'other', itemName, quantity: 10, unit: 'Kg', mrItemIndex: 0 }],
});
const quote = (rfq, s, itemName) => A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(s), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName, quotedQty: 10, unit: 'Kg', rate: 5 }] });
const totalOf = async (statuses, search = '') => {
  const res = await A.get(`/inventory/rfq?${statuses ? `rfqStatus=${statuses}&` : ''}limit=1${search ? `&search=${encodeURIComponent(search)}` : ''}`);
  return res.body.pagination?.total ?? res.body.data?.pagination?.total;
};

test('each view count equals its list; search by MR number', async () => {
  // waiting (no RFQ), draft, awaiting quotes (sent; one of two quotes in), quotes received, supplier selected, PO created, cancelled
  await approvedMr('Waiting glue');
  await rfqFor(await approvedMr('Draft glue'), 'Draft glue');
  const sentMr = await approvedMr('Sent glue');
  const sent = await rfqFor(sentMr, 'Sent glue');
  await A.ok.post(`/inventory/rfq/${sent._id}/send`, { sendVia: 'manual' });
  const partial = await rfqFor(await approvedMr('Partial glue'), 'Partial glue');
  await A.ok.post(`/inventory/rfq/${partial._id}/send`, { sendVia: 'manual' });
  await quote(partial, s1, 'Partial glue');
  const received = await rfqFor(await approvedMr('Received glue'), 'Received glue', [s1]);
  await A.ok.post(`/inventory/rfq/${received._id}/send`, { sendVia: 'manual' });
  await quote(received, s1, 'Received glue');
  const selected = await rfqFor(await approvedMr('Selected glue'), 'Selected glue', [s1]);
  await A.ok.post(`/inventory/rfq/${selected._id}/send`, { sendVia: 'manual' });
  const q = (await quote(selected, s1, 'Selected glue')).quote;
  await A.ok.post(`/inventory/rfq/${selected._id}/select-quote`, { quoteId: idOf(q), selectionReason: 'only quote' });
  const ordered = await rfqFor(await approvedMr('Ordered glue'), 'Ordered glue', [s1]);
  await A.ok.post(`/inventory/rfq/${ordered._id}/send`, { sendVia: 'manual' });
  const q2 = (await quote(ordered, s1, 'Ordered glue')).quote;
  await A.ok.post(`/inventory/rfq/${ordered._id}/select-quote`, { quoteId: idOf(q2), selectionReason: 'only quote' });
  await A.ok.post(`/inventory/rfq/${ordered._id}/generate-po`);
  const cancelled = await rfqFor(await approvedMr('Cancelled glue'), 'Cancelled glue');
  await A.ok.post(`/inventory/rfq/${cancelled._id}/cancel`, { reason: 'not needed any more' });

  const stats = await A.ok.get('/inventory/rfq/stats');
  expect(stats).toMatchObject({ draft: 1, awaitingQuotes: 2, quotesReceived: 1, vendorSelected: 1, poCreated: 1, cancelled: 1, total: 7, open: 5 });
  // The old "Sent" / "Awaiting response" pair no longer repeats one number under two names
  expect(stats.awaitingResponse).toBe(stats.awaitingQuotes);
  const waiting = await totalOf('waiting_for_rfq');
  // "Waiting glue", and the MR of the cancelled RFQ (its quantity is free to request again)
  expect(waiting).toBe(2);
  const views = {
    'waiting_for_rfq,draft,sent,partially_received,all_received,closed': waiting + stats.open,
    draft: stats.draft, 'sent,partially_received': stats.awaitingQuotes, all_received: stats.quotesReceived,
    closed: stats.vendorSelected, po_generated: stats.poCreated, cancelled: stats.cancelled, '': waiting + stats.total,
  };
  for (const [statuses, expected] of Object.entries(views)) {
    // eslint-disable-next-line no-await-in-loop
    expect({ statuses, rows: await totalOf(statuses) }).toEqual({ statuses, rows: expected });
  }

  // Search: an RFQ is found by its MR's number (and the RFQ number still works)
  const rows = (await A.ok.get(`/inventory/rfq?search=${encodeURIComponent(sentMr.requisitionNo)}&limit=20`)).data;
  expect(rows.map((r) => r.rfqNumber)).toEqual([sent.rfqNumber]);
  expect(await totalOf('', sent.rfqNumber)).toBe(1);
});
