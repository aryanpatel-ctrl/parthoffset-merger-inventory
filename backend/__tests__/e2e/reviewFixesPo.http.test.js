/**
 * Review fixes on the purchasing side (PO / rate contract / RFQ / Quotation Review / pricing / GST check), 2026-10-29:
 *  1. a rate contract's rate and limit are per its own unit: a PO line in another unit of the item gets them converted
 *     through the stock unit (₹80 per Kg = ₹4,000 per Ream of 50 Kg); a unit with no conversion is refused
 *  2. a direct PO on a Job Card MR whose line is part received can still be edited (the received part is off the need)
 *  3. a substitute accepted at Send for PO moves the award's quantity in the MR line's unit (10 Ream = 5,000 Sheets)
 *  4. short close cannot close goods sent for retest (a passed retest is received on the line)
 *  5. moving a direct draft PO to another MR (no lines sent) checks the lines against that MR and re-links them
 *  6. a direct PO line for an MR line brings no factor of its own and no unit the master cannot convert
 *  7. the frozen comparison's "lowest" is among quotes for the full quantity (a partial quote is cheaper only because
 *     it covers less)
 *  8. the master's free-text purchase rate: its first number ("Rs. 85" → 85, "85-90" → 85)
 *  9. Create PO Confirm needs the preview's fingerprint; it covers the supplier's tax basis and payment terms
 * 10. the GST integrity check prices a quote again with its own round-off choice
 * 11. submit checks the lines again inside its transaction (a rate set to 0 at the same moment is refused)
 * In-memory DB only, the real Express app; India dates only.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const RateContract = require('../../modules/inventory/models/rateContract.model');
const { clearGstSettingsCache } = require('../../modules/inventory/services/gstSettings');

const { PurchaseOrder, MaterialRequisition, GRN, VendorQuote, QuotationReview } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const refused = (res, pattern, status) => {
  if (!(res.status >= 400 && res.status < 500)) throw new Error(`expected a refusal, got ${res.status}: ${res.body?.message}`);
  if (status) expect(res.status).toBe(status);
  if (pattern) expect(`${res.body?.message} ${JSON.stringify(res.body?.errors || '')}`).toMatch(pattern);
  return res;
};
const ok = (res) => {
  if (res.status >= 400 || res.body?.status === false) throw new Error(`expected success, got ${res.status}: ${res.body?.message} ${JSON.stringify(res.body?.errors || '')}`);
  return res.body.data;
};

let A; let B; let sOne; let sTwo; let bin;
beforeEach(async () => {
  await db.clear();
  clearGstSettingsCache();
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other', 'paper'] };
  sOne = await Supplier.create({ ...base, supplierName: 'Fixes Mill One' });
  sTwo = await Supplier.create({ ...base, supplierName: 'Fixes Mill Two' });
  bin = await fx.location();
});

const approvedMr = async (items, extra = {}) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'review fixes test' }, requestingDepartment: 'production', requiredDate: day(10),
    items: items.map(([itemName, quantity, more = {}]) => ({ itemType: 'other', itemName, quantity, unit: 'Kg', ...more })),
    ...extra,
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const line = (itemName, quantity, rate, extra = {}) => ({ itemType: 'other', itemName, quantity, unit: 'Kg', rate, gstPercent: 18, ...extra });
const newPo = (body) => A.post('/inventory/purchase-order', { supplier: idOf(sOne), expectedDeliveryDate: day(7), ...body });
const getPo = (po) => A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const send = (po) => A.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: 'manual' });
const getMr = (mr) => A.ok.get(`/inventory/material-requisition/${idOf(mr)}`);
/** GRN of `qty` on PO line 0, QC by the approver: `rejected` of it rejected */
const receive = async (po, qty, rejected = 0) => {
  const p = await getPo(po);
  const g = ok(await A.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemId: idOf(p.items[0]._id), receivedQty: qty, storageLocation: idOf(bin), batchNumber: `RF${Date.now() % 1e6}` }] }));
  ok(await A.post(`/inventory/grn/${g._id}/submit-qc`));
  ok(await B.post(`/inventory/grn/${g._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty - rejected, ...(rejected ? { rejectedQty: rejected, rejectionReasonCode: 'physical_damage' } : {}) }] }));
  const posted = await GRN.findById(g._id).lean();
  expect(posted.grnStatus).toBe('posted');
  return posted;
};

// =================================================================== 1. rate contract units
test('1 a rate contract in Kg on a PO line in Ream (50 Kg): rate per Ream, limit counted in Kg; a unit with no conversion is refused', async () => {
  const paper = await Paper.create({ quality: 'Contract Kraft', gsm: 120, stockUom: 'Kg', purchaseUoms: [{ uom: 'Ream', conversionFactor: 50 }], hsnCode: '4804', status: 1 });
  const master = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName: 'Contract Kraft 120' };
  const contract = await RateContract.create({
    contractNumber: 'RC-FIX-1', supplier: sOne._id, validFrom: new Date(Date.now() - 864e5), validTo: new Date(Date.now() + 30 * 864e5),
    contractStatus: 'active', docstatus: 1, items: [{ ...master, unit: 'Kg', rate: 80, gstPercent: 18, maxQty: 600 }],
  });
  const onContract = { rateContract: idOf(contract), rateContractLineId: idOf(contract.items[0]._id) };

  // 10 Ream = 500 Kg at ₹80 / Kg = ₹4,000 per Ream (the line is sent without a factor: it is resolved first)
  const po = ok(await newPo({ items: [{ ...master, quantity: 10, unit: 'Ream', rate: 1, gstPercent: 18, ...onContract }] }));
  let saved = await getPo(po);
  expect(saved.items[0]).toMatchObject({ unit: 'Ream', quantity: 10, conversionFactor: 50, rate: 4000 });
  expect(saved.subtotal).toBe(40000);
  // Every save puts the contract rate back, still per Ream
  ok(await A.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: idOf(saved.items[0]._id), ...master, quantity: 10, unit: 'Ream', rate: 80, gstPercent: 18, ...onContract }] }));
  saved = await getPo(po);
  expect(saved.items[0]).toMatchObject({ quantity: 10, rate: 4000 });

  // Released in the contract's unit: 500 Kg of 600
  const shown = await require('../../modules/inventory/services/supplierTerms.service').getContract(contract._id);
  expect(shown.items[0]).toMatchObject({ releasedQty: 500, balanceQty: 100 });
  // 3 Ream = 150 Kg: more than the 100 Kg left (counted 3 against 590 before the fix)
  refused(await newPo({ items: [{ ...master, quantity: 3, unit: 'Ream', rate: 1, gstPercent: 18, ...onContract }] }), /RC-FIX-1 has 100 Kg left of 600/);
  // 100 Kg in the contract's own unit fits; the PO edited again keeps its own 500 Kg
  const kg = ok(await newPo({ items: [{ ...master, quantity: 100, unit: 'Kg', rate: 1, gstPercent: 18, ...onContract }] }));
  expect((await getPo(kg)).items[0]).toMatchObject({ rate: 80, quantity: 100 });
  ok(await A.put(`/inventory/purchase-order/${po._id}`, { remarks: 'kept', items: [{ _id: idOf(saved.items[0]._id), ...master, quantity: 10, unit: 'Ream', rate: 4000, gstPercent: 18, ...onContract }] }));

  // A contract priced per a unit the item cannot convert (Pcs) on a line in Ream: refused, not ₹ per Pcs as ₹ per Ream
  const pcs = await RateContract.create({
    contractNumber: 'RC-FIX-2', supplier: sOne._id, validFrom: new Date(Date.now() - 864e5), validTo: new Date(Date.now() + 30 * 864e5),
    contractStatus: 'active', docstatus: 1, items: [{ ...master, unit: 'Pcs', rate: 2, gstPercent: 18 }],
  });
  refused(await newPo({ items: [{ ...master, quantity: 2, unit: 'Ream', rate: 1, gstPercent: 18, rateContract: idOf(pcs), rateContractLineId: idOf(pcs.items[0]._id) }] }),
    /RC-FIX-2 is priced per Pcs, and there is no known conversion from Pcs to Ream/);
  await expectConsistent('1 contract units');
});

// =================================================================== 2. assertWithinMr: received part of a Job Card MR line
test('2 a direct PO of 1000 on a Job Card MR with 400 received: a revision changing only the rate is accepted; more than needed is still refused', async () => {
  const { JobCardGenerate } = require('../../modules/process_approval/models');
  const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
  const mr0 = await A.ok.post('/inventory/material-requisition', { origin: 'job_card', jobCard: String(jc._id), requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'JC Board', quantity: 1000, unit: 'Kg' }] });
  await A.ok.post(`/inventory/material-requisition/${mr0._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr0._id}/approve`, { comment: 'approved in the test' });
  await B.post(`/inventory/material-requisition/${mr0._id}/send-for-rfq`);
  const mr = await getMr(mr0);

  const po = ok(await newPo({ materialRequisition: idOf(mr), items: [line('JC Board', 1000, 10, { mrItemIndex: 0 })] }));
  ok(await send(po));
  await receive(po, 400);
  expect((await getPo(po)).items[0]).toMatchObject({ receivedQty: 400 });

  ok(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'Supplier agreed a better rate' }));
  const draft = await getPo(po);
  const l = draft.items[0];
  const body = (over) => ({ items: [{ _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent, mrItemIndex: 0, mrItemId: idOf(l.mrItemId), ...over }] });
  // Only the rate: the line still orders 600 (1000 − 400 received), what the MR still needs
  ok(await A.put(`/inventory/purchase-order/${po._id}`, body({ rate: 9.5 })));
  expect((await getPo(po)).items[0]).toMatchObject({ quantity: 1000, rate: 9.5, receivedQty: 400 });
  // Raising it is still refused
  refused(await A.put(`/inventory/purchase-order/${po._id}`, body({ quantity: 1100, rate: 9.5 })), /still needs only 600 Kg/);
  await expectConsistent('2 job card MR part received');
});

// =================================================================== 3. substitute in the MR line's unit
test('3 a substitute accepted at generate-po moves 10 Ream = 5,000 Sheets on the MR (not 10 Sheets)', async () => {
  await fx.setting('quotation_review_required', false, 'approval');
  const paper = await Paper.create({ quality: 'Sub Maplitho', gsm: 70, stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], hsnCode: '4802', status: 1 });
  const name = 'Sub Maplitho 70 GSM';
  const master = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper' };
  const mr = await approvedMr([[name, 5000, { ...master, unit: 'Sheets' }]]);

  const rfq = ok(await A.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(sOne) }, { supplier: idOf(sTwo) }], items: [{ ...master, itemName: name, quantity: 10, unit: 'Ream', mrItemIndex: 0 }] }));
  ok(await A.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' }));
  const { quote } = ok(await A.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(sOne), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: name, quotedQty: 10, unit: 'Ream', rate: 700, gstPercent: 12, hasAlternateSpec: true, offeredGsm: 80, alternateSpecReason: '70 GSM out of stock' }] }));
  ok(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quote), selectionReason: 'only offer' }));
  refused(await A.post(`/inventory/rfq/${rfq._id}/generate-po`), /offers substitutes/);
  ok(await A.post(`/inventory/rfq/${rfq._id}/generate-po`, { acceptSubstitutes: true }));

  const after = await getMr(mr);
  const original = after.items.find((i) => !i.substituteOf);
  const sub = after.items.find((i) => i.substituteOf);
  // The whole 5,000 Sheets moved to the substitute; nothing left on the original to be bought again
  expect({ original: original.quantity, sub: sub.quantity, unit: sub.unit }).toEqual({ original: 0, sub: 5000, unit: 'Sheets' });
  expect(sub.poQty).toBe(5000);
  const po = await PurchaseOrder.findOne({ linkedRfq: rfq._id }).lean();
  expect(po.items[0]).toMatchObject({ quantity: 10, unit: 'Ream' });
  await expectConsistent('3 substitute units');
});

// =================================================================== 4. short close and retest
test('4 short close leaves goods under retest open: 40 rejected and sent to retest cannot be closed short', async () => {
  const mr = await approvedMr([['Retest Board', 100]]);
  const po = ok(await newPo({ materialRequisition: idOf(mr), items: [line('Retest Board', 100, 10, { mrItemIndex: 0 })] }));
  ok(await send(po));
  const grn = await receive(po, 60, 40);
  const pr = await A.ok.get(`/inventory/purchase-return/${idOf(grn.purchaseReturn)}`);
  ok(await B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Thickness to be measured again', lines: [{ lineId: idOf(pr.items[0]._id), retest: 40 }] }));
  expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).items[0]).toMatchObject({ returnQty: 0, retestQty: 40 });

  const p = await getPo(po);
  expect(p.items[0]).toMatchObject({ quantity: 100, receivedQty: 20 });
  // Open 80, of which 40 are under retest: only 40 can be closed short
  refused(await A.post(`/inventory/purchase-order/${po._id}/short-close`, { reason: 'Supplier cannot send more', lines: [{ poItemId: idOf(p.items[0]._id), qty: 80 }] }),
    /only 40 Kg can be closed short.*40 awaited from purchase returns/);
  ok(await A.post(`/inventory/purchase-order/${po._id}/short-close`, { reason: 'Supplier cannot send more', lines: [{ poItemId: idOf(p.items[0]._id), qty: 40 }] }));
  expect((await getPo(po)).items[0]).toMatchObject({ shortClosedQty: 40 });
  // The retest passes: the 40 are received on the line (there is room for them)
  ok(await A.post(`/inventory/purchase-return/${pr._id}/retest-result`, { note: 'Within tolerance', lines: [{ lineId: idOf(pr.items[0]._id), passed: 40, failed: 0 }] }));
  expect((await getPo(po)).items[0]).toMatchObject({ receivedQty: 60, shortClosedQty: 40 });
  await expectConsistent('4 retest and short close');
});

// =================================================================== 5. MR changed without lines
test('5 a direct draft moved to another MR with no lines sent: checked against that MR (not on it / more than it needs) and re-linked', async () => {
  const one = await approvedMr([['Move Glue', 10]]);
  const po = ok(await newPo({ materialRequisition: idOf(one), items: [line('Move Glue', 10, 5, { mrItemIndex: 0 })] }));
  expect((await getMr(one)).items[0].poQty).toBe(10);

  // Not on the other MR / the other MR needs only 3
  const elsewhere = await approvedMr([['Move Other Item', 10]]);
  refused(await A.put(`/inventory/purchase-order/${po._id}`, { materialRequisition: idOf(elsewhere) }), /"Move Glue" is not on/);
  const small = await approvedMr([['Move Glue', 3]]);
  refused(await A.put(`/inventory/purchase-order/${po._id}`, { materialRequisition: idOf(small) }), /still needs only 3 Kg/);
  expect(idOf((await PurchaseOrder.findById(po._id).lean()).materialRequisition)).toBe(idOf(one));

  // An MR with the item on its second line: the PO line is linked to that line (not to line 1 by the old index)
  const two = await approvedMr([['Move Wax', 50], ['Move Glue', 10]]);
  ok(await A.put(`/inventory/purchase-order/${po._id}`, { materialRequisition: idOf(two) }));
  const moved = await PurchaseOrder.findById(po._id).lean();
  expect(moved.items[0]).toMatchObject({ mrItemIndex: 1 });
  expect(idOf(moved.items[0].mrItemId)).toBe(idOf(two.items[1]._id));
  const after = await getMr(two);
  expect(after.items.map((i) => i.poQty || 0)).toEqual([0, 10]);
  expect((await getMr(one)).items[0].poQty || 0).toBe(0);
  await expectConsistent('5 MR moved');
});

// =================================================================== 6. units of a direct PO against its MR
test('6 a direct PO line for an MR line: a unit with no conversion and a client factor are refused; the MR line\'s master gives the factor', async () => {
  const pcs = await approvedMr([['Unit Label', 100, { unit: 'Pcs' }]]);
  // 100 Box against 100 Pcs (no master): counted 1 : 1 before, now refused
  refused(await newPo({ materialRequisition: idOf(pcs), items: [line('Unit Label', 100, 2, { unit: 'Box', mrItemIndex: 0 })] }), /asks in Pcs, and there is no known conversion from Box to Pcs/);
  // The client's own factor (100 Box × 0.01 = 1 Pcs) is not taken
  refused(await newPo({ materialRequisition: idOf(pcs), items: [line('Unit Label', 100, 2, { unit: 'Box', stockUom: 'Pcs', conversionFactor: 0.01, mrItemIndex: 0 })] }), /no known conversion from Box to Pcs/);
  // In the MR's unit, a client factor is dropped: 100 Pcs order 100 Pcs
  const okPo = ok(await newPo({ materialRequisition: idOf(pcs), items: [line('Unit Label', 60, 2, { unit: 'Pcs', conversionFactor: 0.01, mrItemIndex: 0 })] }));
  expect((await getPo(okPo)).items[0]).toMatchObject({ unit: 'Pcs', conversionFactor: 1 });
  expect((await getMr(pcs)).items[0].poQty).toBe(60);

  // MR line on a master (Sheets; Ream = 500): a line sent without the master and with factor 0.01 gets the master
  const paper = await Paper.create({ quality: 'Unit Maplitho', gsm: 70, stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
  const name = 'Unit Maplitho 70 GSM';
  const sheets = await approvedMr([[name, 5000, { itemType: 'paper', item: idOf(paper), itemModel: 'Paper', unit: 'Sheets' }]]);
  const paperLine = (quantity, extra) => ({ itemType: 'paper', item: null, itemName: name, quantity, unit: 'Ream', rate: 700, gstPercent: 12, mrItemIndex: 0, ...extra });
  // 1000 Ream "× 0.01" = 10 Sheets before; with the master's 500 it is 500,000 Sheets: more than the 5,000 needed
  refused(await newPo({ materialRequisition: idOf(sheets), items: [paperLine(1000, { stockUom: 'Sheets', conversionFactor: 0.01 })] }), /still needs only 5000 Sheets/);
  const ream = ok(await newPo({ materialRequisition: idOf(sheets), items: [paperLine(10, { stockUom: 'Sheets', conversionFactor: 0.01 })] }));
  const saved = (await getPo(ream)).items[0];
  expect(saved).toMatchObject({ unit: 'Ream', quantity: 10, conversionFactor: 500, stockUom: 'Sheets', itemModel: 'Paper' });
  expect(idOf(saved.item)).toBe(idOf(paper));
  expect((await getMr(sheets)).items[0].poQty).toBe(5000);
  await expectConsistent('6 direct PO units');
});

// =================================================================== 7. lowest on the frozen comparison
test('7 Quotation Review snapshot: 1000 Kg @50 is the lowest, not 100 Kg @80 (partial quantity is never "lowest")', async () => {
  await fx.setting('quotation_review_required', true, 'approval');
  const mr = await approvedMr([['CS Glue', 1000]]);
  const rfq = ok(await A.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(sOne) }, { supplier: idOf(sTwo) }], items: [{ itemType: 'other', itemName: 'CS Glue', quantity: 1000, unit: 'Kg', mrItemIndex: 0 }] }));
  ok(await A.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' }));
  const q = (s, quotedQty, rate) => A.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(s), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'CS Glue', quotedQty, unit: 'Kg', rate, gstPercent: 18, deliveryDays: 3 }] });
  ok(await q(sOne, 1000, 50));
  ok(await q(sTwo, 100, 80));
  const res = await A.post(`/inventory/rfq/${rfq._id}/send-for-review`, {});
  expect(res.status).toBe(201);
  const cs = await QuotationReview.findById(res.body.data._id).lean();
  const byName = Object.fromEntries(cs.snapshot.suppliers.map((s) => [s.supplierName, { total: s.grandTotal, complete: s.complete, lowest: s.lowest }]));
  expect(byName).toEqual({
    'Fixes Mill One': { total: 50000, complete: true, lowest: true },
    'Fixes Mill Two': { total: 8000, complete: false, lowest: false },
  });
});

// =================================================================== 8. master purchase rate text
test('8 the master\'s purchase rate text: the first number, never all digits run together; Create PO starts from it', async () => {
  const { toNumber } = require('../../modules/inventory/services/purchasePricing.service');
  expect(['Rs. 85', '85-90', '₹1,250.50 / Ream', '85', 85, 'call for price', '', null, undefined].map(toNumber)).toEqual([85, 85, 1250.5, 85, 85, null, null, null, null]);

  const paper = await Paper.create({ quality: 'Price Maplitho', gsm: 70, stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], purchaseRate: 'Rs. 85', purchaseRateUom: 'Ream', status: 1 });
  const mr = await approvedMr([['Price Maplitho 70 GSM', 5000, { itemType: 'paper', item: idOf(paper), itemModel: 'Paper', unit: 'Sheets' }]]);
  const prefill = await A.ok.get(`/inventory/purchase-order/prefill/${mr._id}`);
  expect(prefill.lines[0]).toMatchObject({ unit: 'Ream', quantity: 10, rate: 85, rateFrom: 'master' });
});

// =================================================================== 9. Create PO Confirm and its fingerprint
test('9 Create PO Confirm: no / malformed fingerprint → 400 and nothing made; a change of payment terms or tax basis → 409', async () => {
  const sFilm = await Supplier.create({ supplierName: 'Fixes Film House', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['films'], paymentTerms: 'net_30' });
  const mr = await approvedMr([['FP Film', 5, { itemType: 'films', unit: 'Roll' }]]);
  const body = (expected) => ({ materialRequisition: idOf(mr), itemType: 'films', ...(expected !== undefined ? { expected } : {}) });
  const preview = async () => ok(await A.post('/inventory/purchase-order/from-mr/preview', body())).fingerprint;

  refused(await A.post('/inventory/purchase-order/from-mr', body()), /Open the draft .* first/, 400);
  refused(await A.post('/inventory/purchase-order/from-mr', body('not-a-fingerprint')), /Open the draft .* first/, 400);
  expect(await PurchaseOrder.countDocuments({ materialRequisition: mr._id })).toBe(0);

  // Payment terms changed on the master after the preview
  let shown = await preview();
  await Supplier.updateOne({ _id: sFilm._id }, { $set: { paymentTerms: 'net_45' } });
  refused(await A.post('/inventory/purchase-order/from-mr', body(shown)), /has changed since you opened it/, 409);
  // GST registration changed (unregistered → registered with a GSTIN of another state: IGST from now)
  shown = await preview();
  await Supplier.updateOne({ _id: sFilm._id }, { $set: { gstRegistrationType: 'registered', gstNo: '27CCCCC0000C1Z5', state: 'Maharashtra' } });
  refused(await A.post('/inventory/purchase-order/from-mr', body(shown)), /has changed since you opened it/, 409);
  expect(await PurchaseOrder.countDocuments({ materialRequisition: mr._id })).toBe(0);

  // Unchanged since the preview: created, with the terms shown
  shown = await preview();
  const made = await A.post('/inventory/purchase-order/from-mr', body(shown));
  expect(made.status).toBe(201);
  const po = await PurchaseOrder.findById(made.body.data._id).lean();
  expect(po).toMatchObject({ paymentTerms: 'net_45', isInterState: true, supplierGstNo: '27CCCCC0000C1Z5' });
  await expectConsistent('9 create PO confirm');
});

// =================================================================== 10. GST integrity check of round-off quotes
test('10 the GST integrity check prices a quote with its own round-off: a rounded quote is not flagged, an unrounded one stored as rounded is', async () => {
  const { checkAll } = require('../../modules/inventory/services/gstIntegrity.service');
  const base = { status: 1, quoteStatus: 'received', isInterState: false, freightCharges: 0, packingCharges: 0, otherCharges: 0, subtotal: 1001, items: [{ itemName: 'Round glue', quotedQty: 100, unit: 'Kg', rate: 10.01, gstPercent: 18 }] };
  // Stored as they were priced (the hooks bypassed), each on its own RFQ / supplier
  const ids = () => ({ vendorRFQ: new mongoose.Types.ObjectId(), supplier: new mongoose.Types.ObjectId() });
  // 1001 × 9% = 90.09 per head: 180.18 unrounded, 180 rounded to whole rupees
  await VendorQuote.collection.insertMany([
    { ...base, ...ids(), quoteNumber: 'QT-RO-1', totalGst: 180, grandTotal: 1181, taxBasis: { roundOff: true } },
    { ...base, ...ids(), quoteNumber: 'QT-RO-2', totalGst: 180.18, grandTotal: 1181.18, taxBasis: { roundOff: false } },
    { ...base, ...ids(), quoteNumber: 'QT-RO-3', totalGst: 180.18, grandTotal: 1181.18, taxBasis: { roundOff: true } },
  ]);
  const { withProblems } = await checkAll();
  const problemsOf = (n) => (withProblems.find((r) => r.number === n)?.problems || []).map((p) => p.code);
  expect(problemsOf('QT-RO-1')).toEqual([]);
  expect(problemsOf('QT-RO-2')).toEqual([]);
  expect(problemsOf('QT-RO-3')).toEqual(['recalc']);
});

// =================================================================== 11. submit re-checks inside its transaction
test('11 submit: a rate set to 0 between the first check and the transaction is refused; the draft stays unnumbered', async () => {
  const service = require('../../modules/inventory/services/purchaseOrder.service');
  const po = ok(await newPo({ items: [line('Race glue', 10, 5)] }));
  await PurchaseOrder.updateOne({ _id: po._id }, { $set: { modeOfTransport: 'road' } });
  const userId = (await mongoose.model('User').findOne({}).lean())._id;
  const original = service.loadPo.bind(service);
  let calls = 0;
  const spy = jest.spyOn(service, 'loadPo').mockImplementation(async (id, session) => {
    calls += 1;
    // A save that lands right after the first check: the line's rate is now 0
    if (calls === 2) await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(id)) }, { $set: { 'items.0.rate': 0, totalAmount: 0 } });
    return original(id, session);
  });
  try {
    await expect(service.submitForApproval(po._id, userId)).rejects.toThrow(/Row 1 \(Race glue\): fill in the rate|The PO total is ₹0/);
  } finally {
    spy.mockRestore();
  }
  const after = await PurchaseOrder.findById(po._id).lean();
  expect(after.poStatus).toBe('draft');
  expect(after.poNumber).toBeFalsy();
});
