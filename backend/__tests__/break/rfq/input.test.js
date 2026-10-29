/**
 * BREAK 5: bad input and mass assignment on the RFQ, the staff quotation and the Quotation Review routes.
 * Correct = refused (4xx, never 5xx) or the extra fields ignored; nothing stored that the server did not decide.
 */
const K = require('./_kit');

const { idOf, day } = K;
const { VendorRFQ, VendorQuote, PurchaseOrder } = K.models;

beforeAll(K.connect);
afterAll(K.disconnect);
jest.setTimeout(5 * 60 * 1000);

beforeEach(() => K.fresh({ review: false }));

test('mass assignment on create / update: status, awards, POs, lock, creator, docstatus are ignored', async () => {
  const L = [[K.name('Board'), 100]];
  const mr = await K.mkMr(L);
  const fake = K.mongoose.Types.ObjectId.createFromTime(1).toHexString();
  const evil = { rfqStatus: 'po_generated', docstatus: 1, awards: [{ rfqItemIndex: 0, supplier: idOf(K.s1), quote: fake, quantity: 100 }], purchaseOrders: [fake], purchaseOrderGenerated: true,
    quotationReviewLock: fake, createdBy: fake, rfqNumber: 'RFQ-1999-0001', status: 1, selectedSupplier: idOf(K.s1), responseRev: 99 };
  const rfq = await K.BUYER.ok.post('/inventory/rfq', { ...K.rfqBody(mr, L, [K.s1, K.s2]), ...evil });
  const doc = await VendorRFQ.findById(rfq._id).lean();
  expect({ st: doc.rfqStatus, awards: doc.awards.length, pos: (doc.purchaseOrders || []).length, lock: doc.quotationReviewLock || null, gen: !!doc.purchaseOrderGenerated, num: /^RFQ-1999/.test(doc.rfqNumber), sel: doc.selectedSupplier || null })
    .toEqual({ st: 'draft', awards: 0, pos: 0, lock: null, gen: false, num: false, sel: null });
  await K.BUYER.ok.put(`/inventory/rfq/${rfq._id}`, { remarks: 'edited', ...evil, __v: doc.__v });
  const after = await VendorRFQ.findById(rfq._id).lean();
  expect({ st: after.rfqStatus, awards: after.awards.length, remarks: after.remarks }).toEqual({ st: 'draft', awards: 0, remarks: 'edited' });
  await K.expectConsistent('mass assignment');
});

test('mass assignment on a staff quote: status, totals, RFQ and creator are the server\'s', async () => {
  const { rfq, lines: [[name]] } = await K.rfqWithQuotes({ quotes: [] });
  const body = K.quoteBody(rfq, K.s1, [[name, 100, 10]]);
  const fake = K.mongoose.Types.ObjectId.createFromTime(1).toHexString();
  const res = await K.BUYER.post(`/inventory/rfq/${rfq._id}/quote`, { ...body, quoteStatus: 'selected', grandTotal: 1, subtotal: 1, vendorRFQ: fake, quoteNumber: 'VQ-HACK', createdBy: fake,
    items: body.items.map((i) => ({ ...i, amount: 1, totalAmount: 1, conversionFactor: 1000, stockUom: 'Kg' })) });
  expect(res.status).toBeLessThan(300);
  const q = await VendorQuote.findOne({ vendorRFQ: rfq._id }).lean();
  expect({ st: q.quoteStatus, total: q.grandTotal, num: q.quoteNumber === 'VQ-HACK', rfq: idOf(q.vendorRFQ), factor: q.items[0].conversionFactor, amount: q.items[0].amount })
    .toEqual({ st: 'received', total: 1000, num: false, rfq: idOf(rfq._id), factor: 1, amount: 1000 });
  await K.expectConsistent('quote mass assignment');
});

test('lines for another MR, a line not on the MR, mixed item types, duplicate suppliers, unknown / inactive supplier', async () => {
  const L1 = [[K.name('Board'), 100]];
  const L2 = [[K.name('Board'), 40]];
  const mr1 = await K.mkMr(L1);
  const mr2 = await K.mkMr(L2);
  const cases = [
    ['line of MR2 on an RFQ for MR1', { ...K.rfqBody(mr1, L1, [K.s1]), items: [{ itemType: 'other', itemName: L2[0][0], quantity: 10, unit: 'Nos', mrItemIndex: 0 }] }, /not the item|not on Material Requisition/],
    ['mrItemId of MR2', { ...K.rfqBody(mr1, L1, [K.s1]), items: [{ itemType: 'other', itemName: L1[0][0], quantity: 10, unit: 'Nos', mrItemId: idOf(mr2.items[0]._id) }] }, /not the item|not on|does not exist/],
    ['line index out of range', { ...K.rfqBody(mr1, L1, [K.s1]), items: [{ itemType: 'other', itemName: L1[0][0], quantity: 10, unit: 'Nos', mrItemIndex: 7 }] }, /not the item|does not exist/],
    ['mixed types', { ...K.rfqBody(mr1, L1, [K.s1]), items: [{ itemType: 'other', itemName: L1[0][0], quantity: 10, unit: 'Nos', mrItemIndex: 0 }, { itemType: 'ink', itemName: 'Varnish', quantity: 1, unit: 'Nos' }] }, /item type|not on/],
    ['duplicate supplier', { ...K.rfqBody(mr1, L1, [K.s1, K.s1]) }, /twice/],
    ['operator as supplier', { ...K.rfqBody(mr1, L1, [K.s1]), suppliers: [{ supplier: { $ne: null } }] }, /supplier/i],
    ['operator as quantity', { ...K.rfqBody(mr1, L1, [K.s1]), items: [{ itemType: 'other', itemName: L1[0][0], quantity: { $gt: 0 }, unit: 'Nos', mrItemIndex: 0 }] }, /quantity/i],
    ['deadline in the past', { ...K.rfqBody(mr1, L1, [K.s1]), validUntil: day(-1) }, /Valid until|after/],
    ['quotation validity 5 years', { ...K.rfqBody(mr1, L1, [K.s1]), quotationValidity: 1825 }, /quotationValidity|365/],
    ['zero quantity', { ...K.rfqBody(mr1, [[L1[0][0], 0]], [K.s1]) }, /positive/],
  ];
  for (const [label, body, re] of cases) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const res = await K.BUYER.post('/inventory/rfq', body);
    expect({ label, ok: res.status >= 400 && res.status < 500, msg: re.test([res.body?.message, ...(res.body?.errors || [])].join(' | ')) }).toEqual({ label, ok: true, msg: true });
  }
  expect(await VendorRFQ.countDocuments({})).toBe(0);
  expect((await K.plan(mr1))[L1[0][0]]).toMatchObject({ toRfq: 100, rfq: 0 });
  await K.expectConsistent('bad lines');
});

test('a supplier id that does not exist, or an inactive supplier, cannot be put on an RFQ (create, update)', async () => {
  const L = [[K.name('Board'), 100]];
  const mr = await K.mkMr(L);
  const ghost = K.mongoose.Types.ObjectId.createFromTime(5);
  await K.Supplier.updateOne({ _id: K.s3._id }, { $set: { status: 0 } });
  const res = await Promise.all([
    K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 10]], [K.s1, ghost])),
    K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 10]], [K.s3])),
  ]);
  // (the supplier link "add supplier" route already refuses both: 'not found or is no longer active')
  expect({ ghost: res[0].status, inactive: res[1].status }).toEqual({ ghost: 400, inactive: 400 });
  await K.expectConsistent('ghost supplier');
});

test('unit with no conversion: an MR line in Nos cannot be asked as "Box" (no item master, no factor) and counted as Nos', async () => {
  const L = [[K.name('Glue'), 100]];
  const mr = await K.mkMr(L);
  const res = await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 100, { unit: 'Box' }]], [K.s1]));
  const plan = (await K.plan(mr))[L[0][0]];
  // Correct: refused (no known Box → Nos conversion); observed otherwise: 100 Box counted as 100 Nos
  expect({ status: res.status, rfq: plan.rfq }).toEqual({ status: 400, rfq: 0 });
  await K.expectConsistent('unit no conversion');
});

test('a client-sent conversion factor cannot shrink what the MR counts: 100 Box "× 0.01" must not count as 1 Nos', async () => {
  const L = [[K.name('Glue'), 100]];
  const mr = await K.mkMr(L);
  const res = await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 100, { unit: 'Box', stockUom: 'Nos', conversionFactor: 0.01 }]], [K.s1]));
  const second = await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 99]], [K.s2]));
  const asked = (await VendorRFQ.find({ materialRequisition: mr._id, status: { $ne: 2 } }).lean()).flatMap((r) => r.items.map((i) => `${i.quantity} ${i.unit}`));
  // Correct: the first refused (no master conversion), or accepted as 100 Nos so the second (99 more) is refused
  // (units are stored in their canonical spelling: "Nos" is kept as "Pcs", uom.normalizeUom)
  const { normalizeUom } = require('../../../modules/inventory/services/uom');
  expect({ first: res.status, second: second.status, asked }).toEqual(res.status >= 400 ? { first: res.status, second: 201, asked: [`99 ${normalizeUom('Nos')}`] } : { first: 201, second: 400, asked: ['100 Box'] });
  await K.expectConsistent('client factor');
});

test('staff quote: unit other than the RFQ\'s, line not on the RFQ, GST 7%, negative rate, qty over, unknown supplier, future date', async () => {
  const { rfq, lines: [[name]] } = await K.rfqWithQuotes({ quotes: [] });
  const one = K.quoteBody(rfq, K.s1, [[name, 100, 10]]);
  const cases = [
    ['unit Kg', { ...one, items: one.items.map((i) => ({ ...i, unit: 'Kg' })) }, /asks in/],
    ['line not on RFQ', { ...one, items: [{ ...one.items[0], rfqItemIndex: 3 }] }, /not on RFQ/],
    ['GST 7%', { ...one, items: one.items.map((i) => ({ ...i, gstPercent: 7 })) }, /not an allowed rate/],
    ['negative rate', { ...one, items: one.items.map((i) => ({ ...i, rate: -1 })) }, /rate/],
    ['qty over RFQ', { ...one, items: one.items.map((i) => ({ ...i, quotedQty: 101 })) }, /cannot be more/],
    ['supplier not on RFQ', { ...one, supplier: idOf(K.mongoose.Types.ObjectId.createFromTime(9)) }, /not in the RFQ/],
    ['quote date in future', { ...one, quoteDate: day(2) }, /future|date/i],
  ];
  for (const [label, body, re] of cases) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const res = await K.BUYER.post(`/inventory/rfq/${rfq._id}/quote`, body);
    expect({ label, ok: res.status >= 400 && res.status < 500, msg: re.test([res.body?.message, ...(res.body?.errors || [])].join(' | ')) }).toEqual({ label, ok: true, msg: true });
  }
  expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id })).toBe(0);
  // The supplier link refuses a duplicate line ("An item appears twice"); staff must too: otherwise the quotation's
  // total (and the CS comparison) counts the line twice
  await K.expectConsistent('staff quote input');
});

test('staff quote with the same RFQ line twice is refused (the link refuses it): else the total and the CS count it twice', async () => {
  const { rfq, lines: [[name]] } = await K.rfqWithQuotes({ quotes: [] });
  const one = K.quoteBody(rfq, K.s1, [[name, 100, 10]]);
  const dup = await K.BUYER.post(`/inventory/rfq/${rfq._id}/quote`, { ...one, items: [one.items[0], one.items[0]] });
  const stored = await VendorQuote.findOne({ vendorRFQ: rfq._id }).lean();
  expect({ status: dup.status, total: stored?.grandTotal ?? null }).toEqual({ status: 400, total: null });
});

test('staff quote valid for 5 years is refused (the link and both extension paths cap validity at one year)', async () => {
  const { rfq, lines: [[name]] } = await K.rfqWithQuotes({ quotes: [] });
  const far = await K.BUYER.post(`/inventory/rfq/${rfq._id}/quote`, K.quoteBody(rfq, K.s2, [[name, 100, 10]], { validUntil: day(5 * 365) }));
  expect(far.status).toBe(400);
});

test('staff quote line named / typed differently from the RFQ line: the PO must order the RFQ\'s item', async () => {
  const { rfq, lines: [[name]] } = await K.rfqWithQuotes({ quotes: [] });
  const body = K.quoteBody(rfq, K.s1, [[name, 100, 10]]);
  const res = await K.BUYER.post(`/inventory/rfq/${rfq._id}/quote`, { ...body, items: body.items.map((i) => ({ ...i, itemName: 'Gold foil premium', itemType: 'paper', itemCode: 'GOLD-1' })) });
  if (res.status >= 400) return; // refused at entry: correct
  // Accepted: then it must become a PO for the RFQ's own item (the supplier link always takes item details from the
  // RFQ). Observed: the award is made, and only Send for PO fails ("Gold foil premium is not on MR-...")
  const q = res.body.data.quote;
  await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
  const gen = await K.SUPER.post(`/inventory/rfq/${rfq._id}/generate-po`);
  const po = gen.status < 300 ? await PurchaseOrder.findById(gen.body.data.purchaseOrders[0]._id).lean() : null;
  expect({ status: gen.status, itemName: po?.items[0].itemName, itemType: po?.items[0].itemType }).toEqual({ status: 200, itemName: name, itemType: 'other' });
  await K.expectConsistent('renamed quote line');
});

test('invalid ids and odd query strings: 4xx, never 5xx', async () => {
  const { rfq, quotes: [q1] } = await K.rfqWithQuotes();
  const other = await K.rfqWithQuotes();
  const missing = K.mongoose.Types.ObjectId.createFromTime(3).toHexString();
  const res = await Promise.all([
    K.SUPER.get('/inventory/rfq/not-an-id'),
    K.SUPER.get(`/inventory/rfq/${missing}`),
    K.SUPER.get('/inventory/quotation-review/xyz'),
    K.SUPER.get(`/inventory/quotation-review/${missing}`),
    K.SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(other.quotes[0]) }),
    K.SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: 'zzz' }),
    K.SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: { $gt: 0 } }] }),
    K.SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 5, quoteId: idOf(q1), quantity: 1 }] }),
    K.SUPER.put(`/inventory/rfq/quote/${missing}`, { remarks: 'x' }),
    K.SUPER.post(`/inventory/rfq/${rfq._id}/quotes/${idOf(other.quotes[0])}/remove`, { reason: 'not my quote' }),
    K.SUPER.post(`/inventory/rfq/${missing}/send-for-review`),
  ]);
  res.forEach((r, i) => expect({ i, ok: r.status >= 400 && r.status < 500 }).toEqual({ i, ok: true }));
  const queries = ['page=-5&limit=-1', 'limit=100000', 'rfqStatus[$ne]=draft', 'search=(((', 'supplierId[$ne]=1', 'inReview=exclude&rfqStatus=sent_for_review'];
  for (const q of queries) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const r = await K.SUPER.get(`/inventory/rfq?${q}`);
    expect({ q, five: r.status >= 500 }).toEqual({ q, five: false });
  }
  for (const q of ['status[$ne]=x', 'search=.*', 'page=abc&limit=zz']) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const r = await K.SUPER.get(`/inventory/quotation-review?${q}`);
    expect({ q, five: r.status >= 500 }).toEqual({ q, five: false });
  }
  expect((await K.getRfq(rfq)).awards).toEqual([]);
});

test('the RFQ list with an unreadable date / supplier filter answers 400, not 500 (with a Mongoose cast message)', async () => {
  const res = await Promise.all([K.SUPER.get('/inventory/rfq?fromDate=garbage'), K.SUPER.get('/inventory/rfq?toDate=31-31-2026'), K.SUPER.get('/inventory/rfq?supplierId=zzz'), K.SUPER.get('/inventory/rfq?sort=$where')]);
  expect(res.map((r) => r.status)).toEqual([400, 400, 400, 400]);
});

test('200 suppliers on one RFQ: no 5xx; if accepted, every supplier has an entry and the RFQ sends', async () => {
  const many = await K.Supplier.insertMany(Array.from({ length: 200 }, (_, i) => ({ ...K.base, supplierName: `Bulk Mill ${i}` })));
  const L = [[K.name('Board'), 10]];
  const mr = await K.mkMr(L);
  const t0 = Date.now();
  const res = await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, L, many));
  expect(res.status).toBeLessThan(500);
  if (res.status < 300) {
    const id = res.body.data._id || res.body.data.data?._id;
    const sent = await K.BUYER.post(`/inventory/rfq/${id}/send`, { sendVia: 'manual' });
    expect(sent.status).toBe(200);
    expect((await VendorRFQ.findById(id).lean()).suppliers).toHaveLength(200);
  }
  expect(Date.now() - t0).toBeLessThan(30000);
});
