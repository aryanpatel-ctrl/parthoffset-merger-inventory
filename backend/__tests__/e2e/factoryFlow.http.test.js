/**
 * The factory's whole flow, end to end through the HTTP API, with every figure checked after every step:
 *   1. happy path: Sales Order → SOB → ArtWork → Job Sheet → Job Card → MR → review → one RFQ per item type →
 *      quotes → PO → GRN → Quality Check → stock (reserved for the Job Card) → Material Issue
 *   2. the same order when the stock is already free: no RFQ / PO at all, the stock is reserved and issued; when
 *      only part is free, only the shortage is bought; two Job Cards competing for one lot
 *   3. backward / forward: reject and resubmit, cancel RFQ, supplier declines, revise, cancel PO, short GRN, QC
 *      reject → reset → redo, cancel a posted GRN, return → debit note → re-order, issue → return
 *   4. a seeded random walk of forward and backward actions on several MRs at once, checked after every action
 * After each step the shared invariants (stock = ledger, value = qty × rate, PO received = posted GRNs, MR poQty =
 * live POs) and this file's own (reserved ≤ on hand, nothing negative, issued ≤ asked) must hold.
 */
const request = require('supertest');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const { legacyDecline } = require('../helpers/legacyPoAnswer');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = require('../../modules/master/models');

const { MaterialRequisition, InventoryStock } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const r4 = (v) => Math.round((Number(v) || 0) * 1e4) / 1e4;

let A; let B; let Q; let store; let bin; // Q: a QC inspector without the right to post (QC waits for posting)
let masters;
let paperMill; let paperMill2; let inkHouse;

// ------------------------------------------------------------------------------------------------ invariants
/**
 * The shared invariants plus this flow's own:
 *  - every stock row: reserved + free = quantity (rows in a held bin / expired: nothing free), nothing negative
 *  - reserved for Job Cards never exceeds what is on hand, per item
 *  - an MR line never has more issued than it asks (plus what its re-orders cover)
 *  - every approved MR's plan: no negative figure; still-to-buy is never more than what it needs
 */
const checkAll = async (label) => {
  await expectConsistent(label);
  const stock = rowsOf(await A.ok.get('/inventory/stock?limit=500'));
  const perItem = new Map();
  stock.forEach((r) => {
    const q = r4(r.quantity);
    expect({ step: label, item: r.itemName, negative: q < 0 || r.reservedQty < 0 || r.availableQty < 0 }).toEqual({ step: label, item: r.itemName, negative: false });
    if (!r.held && !r.expired) {
      expect({ step: label, item: r.itemName, batch: r.batchNumber, sum: r4(r.reservedQty + r.availableQty) }).toEqual({ step: label, item: r.itemName, batch: r.batchNumber, sum: q });
    }
    const k = `${r.itemType}|${String(r.itemName).toLowerCase()}`;
    const t = perItem.get(k) || { onHand: 0, reserved: 0 };
    t.onHand += q; t.reserved += r4(r.reservedQty);
    perItem.set(k, t);
  });
  perItem.forEach((t, k) => expect({ step: label, item: k, over: t.reserved > t.onHand + 1e-6 }).toEqual({ step: label, item: k, over: false }));

  const mrs = await MaterialRequisition.find({ status: 1, mrStatus: { $nin: ['cancelled', 'draft', 'rejected', 'pending_approval'] } }).lean();
  for (const mr of mrs) {
    mr.items.forEach((l, i) => expect({ step: label, mr: mr.requisitionNo, line: i, overIssued: r4(l.issuedQty) > r4(l.quantity) + 1e-6 })
      .toEqual({ step: label, mr: mr.requisitionNo, line: i, overIssued: false }));
    // eslint-disable-next-line no-await-in-loop
    const plan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
    (plan.items || []).forEach((p) => {
      const bad = ['need', 'rfqQty', 'onOrder', 'toRfq', 'receivedQty'].filter((f) => Number(p[f]) < -1e-9);
      expect({ step: label, mr: mr.requisitionNo, line: p.itemName, negative: bad }).toEqual({ step: label, mr: mr.requisitionNo, line: p.itemName, negative: [] });
      expect({ step: label, mr: mr.requisitionNo, line: p.itemName, toRfqOverNeed: p.toRfq > p.need + 1e-6 }).toEqual({ step: label, mr: mr.requisitionNo, line: p.itemName, toRfqOverNeed: false });
    });
  }
};

// ------------------------------------------------------------------------------------------------ helpers
const planOf = async (mrId) => A.ok.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
const lineOf = (plan, name) => plan.items.find((p) => p.itemName === name);
const stockOf = async (itemName) => rowsOf(await A.ok.get('/inventory/stock?limit=500')).filter((r) => r.itemName === itemName);
// Usable stock (rows in a held bin, i.e. quarantine, or expired are not usable) and what sits in quarantine
const onHand = async (itemName) => r4((await stockOf(itemName)).filter((r) => !r.held && !r.expired).reduce((t, r) => t + r.quantity, 0));
const quarantined = async (itemName) => r4((await stockOf(itemName)).filter((r) => r.held).reduce((t, r) => t + r.quantity, 0));
const reservedOf = async (itemName) => r4((await stockOf(itemName)).reduce((t, r) => t + (r.reservedQty || 0), 0));
const freeOf = async (itemName) => r4((await stockOf(itemName)).reduce((t, r) => t + (r.availableQty || 0), 0));
const waitingRowsOf = async (mrId) => rowsOf(await A.ok.get('/inventory/rfq?rfqStatus=waiting_for_rfq&limit=200')).filter((r) => idOf(r.materialRequisition?._id) === idOf(mrId));

let seq = 0;
/**
 * A Sales Order all the way to its Job Card, through the same API the screens use:
 * Order Received → complete (SOB made) → SOB filled + complete (ArtWork made) → ArtWork complete → Job Sheet →
 * complete → Create Job Card. Prints CMYK front, K back, Pantone 186 C front: paper + 5 inks.
 */
const jobCardFromOrder = async ({ cartons = 10000, sheets = 1750, gsm = 300 } = {}) => {
  seq += 1;
  const tag = `T${seq}`;
  const id = (x) => idOf(x);
  const created = await A.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: id(masters.email), client: id(masters.client), products: [id(masters.product)],
    category: id(masters.box), paperType: id(masters.artCard), poNo: `MPPL/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm, totalQuantity: cartons, deliveryAt: 'office', deliveryAtAddress: 'Mehta Pharma, Ahmedabad', isBatchRequired: 'false',
    artWorkNumber: `AW-${tag}`, extraNotes: 'Paracetamol carton',
  });
  const order = Array.isArray(created) ? created[0] : created;
  await A.ok.patch(`/order-received/${id(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await A.ok.get(`/sales-order-booking/by-order/${id(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [id(masters.p186)] };
  const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };
  await A.ok.patch(`/sales-order-booking/${id(sob)}`, {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', printingFrontSide: front, printingBackSide: back,
    frontLamination: ['Gloss Thermal'], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no',
    dieCut: 'yes', emboss: 'no', cutting: 'yes', folding: 'yes', pesting: 'Side+Bottom', salesOrderBookingStatus: 'complete',
  });
  const awRes = await A.ok.get(`/art-work/by-sob/${id(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  await A.ok.patch(`/art-work/${id(artWork)}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
  const sheet = await A.ok.post('/job-sheet-preparation', {
    jobCardNo: `JC-${1000 + seq}`, category: id(masters.box), paperType: id(masters.artCard), artWork: [id(artWork)],
    jobPaperSize: '23x36', jobSheetQuantity: String(sheets - Math.round(sheets * 0.05)), quality: 'Art Card', mill: 'ITC', totalSheet: sheets, wastage: Math.round(sheets * 0.05),
    printingFrontSide: front, printingBackSide: back,
    frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg', // required since the merge (team rule)
    artWorkDetails: [{
      productId: id(masters.product), sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: masters.client.clientName, poNo: `MPPL/PO/${tag}`,
      productName: masters.product.productName, paper: 'Art Card', gsm, ups: 6, orderQuantity: cartons, productionQty: cartons, pendingQty: 0,
      printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [id(masters.p186)], backPantoneInkCode: [], artWorkStatus: 'complete',
    }],
  });
  await A.ok.patch(`/job-sheet-preparation/${id(sheet)}`, { jobSheetStatus: 'complete' });
  const made = await A.ok.post(`/job-sheet-preparation/create-job-card/${id(sheet)}`, {});
  const jobCard = made.jobCard || made;
  return { order, sob, artWork, sheet, jobCard, jobCardNo: `JC-${1000 + seq}` };
};

/**
 * The sales order's quantity changes the team's way: Update Quantity on the SOB (the Order Received cannot be edited
 * once its Job Card exists); the Order Received, ArtWork and Job Sheet follow, the Job Card does not (that is
 * "Create supplementary MR" / "Undo the increase")
 */
const sobQuantityTo = (sob, newQuantity) => A.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity, batches: [], reason: 'Client Change Request', remark: 'test' });

/** The Job Card's MR, submitted and approved by the second user (approval only in Review) */
const approvedJobCardMr = async (jobCard) => {
  const mr = await A.ok.post(`/inventory/material-requisition/simple-from-job-card/${idOf(jobCard)}`, {});
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for production' });
  // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return MaterialRequisition.findById(mr._id).lean();
};

/** One RFQ for one item type of an MR: the plan's lines still to request, to these suppliers; sent */
const rfqFor = async (mr, itemType, suppliers) => {
  const plan = await planOf(mr._id);
  const lines = plan.items.filter((p) => p.toRfq > 0 && (itemType === 'ink' ? ['ink', 'chemical'].includes(p.itemType) : p.itemType === itemType));
  const rfq = await A.ok.post('/inventory/rfq', {
    materialRequisition: mr._id, validUntil: day(5), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
    items: lines.map((p) => ({ itemType: p.itemType, itemModel: p.itemModel, item: p.item ? idOf(p.item) : undefined, itemName: p.itemName, quantity: p.toRfq, unit: p.unit, mrItemIndex: p.index })),
  });
  await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  return A.ok.get(`/inventory/rfq/${rfq._id}`);
};
const quoteAll = (rfq, supplier, rate) => A.ok.post(`/inventory/rfq/${rfq._id}/quote`, {
  supplier: idOf(supplier), validUntil: day(30),
  items: rfq.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: typeof rate === 'function' ? rate(l) : rate })),
}).then((r) => r.quote);
/** Submit a PO; over the approval limit it waits for the approver (second user); then it is sent */
const submitAndSend = async (poId, client = A) => {
  const submitted = await client.post(`/inventory/purchase-order/${poId}/submit`);
  if (submitted.status >= 500) throw new Error(`submit → ${submitted.status}`);
  const po = await A.ok.get(`/inventory/purchase-order/${poId}`);
  if (po.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${poId}/approve`, { comment: 'within budget' });
  return client.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
};
/** Award one quotation, make its PO, submit and send it */
const poFromQuote = async (rfq, quote) => {
  await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quote), selectionReason: 'best rate' });
  const made = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
  const po = (made.purchaseOrders || [made.purchaseOrder])[0];
  expect((await submitAndSend(po._id)).status).toBeLessThan(400);
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};
/**
 * GRN for some PO lines: [{ line, qty, rejected?, reason? }] → sent to QC → QC, which posts to stock in the same
 * action. stopAt 'qc': QC by the inspector without the right to post, so the GRN waits "QC done, not posted".
 */
const receive = async (po, parts, { batch = 'B1', stopAt = 'posted' } = {}) => {
  const grn = await A.ok.post('/inventory/grn', {
    purchaseOrder: po._id, receiptDate: today,
    items: parts.map((p) => ({ poItemIndex: p.line, receivedQty: p.qty, storageLocation: String(bin._id), batchNumber: `${batch}-${p.line}` })),
  });
  if (stopAt === 'draft') return grn;
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  if (stopAt === 'pending_qc') return grn;
  const qc = await (stopAt === 'qc' ? Q : A).ok.post(`/inventory/grn/${grn._id}/complete-qc`, {
    items: parts.map((p, i) => ({ itemIndex: i, acceptedQty: p.qty - (p.rejected || 0), rejectedQty: p.rejected || 0, ...(p.rejected ? { rejectionReasonCode: p.reason || 'physical_damage' } : {}) })),
  });
  expect(qc.posted).toBe(stopAt !== 'qc');
  if (stopAt === 'qc') return grn;
  return A.ok.get(`/inventory/grn/${grn._id}`);
};
/** A Material Issue of these MR lines ([{ index, qty }]), confirmed */
const issue = async (mr, parts, { confirm = true } = {}) => {
  const fresh = await MaterialRequisition.findById(mr._id).lean();
  const draft = await A.ok.post('/inventory/material-issue', {
    issueDate: today, issuedTo: store.id, materialRequisition: mr._id,
    items: parts.map((p) => {
      const l = fresh.items[p.index];
      return { itemType: l.itemType, itemModel: l.itemModel, item: l.item ? idOf(l.item) : undefined, itemName: l.itemName, issuedQty: p.qty, unit: l.unit, mrItemIndex: p.index };
    }),
  });
  if (!confirm) return draft;
  await A.ok.post(`/inventory/material-issue/${draft._id}/issue`);
  return A.ok.get(`/inventory/material-issue/${draft._id}`);
};
/** A direct PO (no MR) for free stock: [{ itemType, itemModel, item, itemName, qty, unit, rate }], received in full */
const buyFreeStock = async (supplier, lines, batch) => {
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), expectedDeliveryDate: day(3),
    items: lines.map((l) => ({ itemType: l.itemType, itemModel: l.itemModel, item: l.item ? idOf(l.item) : undefined, itemName: l.itemName, quantity: l.qty, unit: l.unit, rate: l.rate })),
  });
  expect((await submitAndSend(po._id)).status).toBeLessThan(400);
  return receive(await A.ok.get(`/inventory/purchase-order/${po._id}`), lines.map((l, i) => ({ line: i, qty: l.qty })), { batch });
};

const PAPER = 'Art Card - 300 GSM - ITC';
/** Each scenario its own paper (GSM), so one scenario's stock is never another's */
const paperOf = async (gsm) => {
  const found = await Paper.findOne({ quality: 'Art Card', gsm, mill: 'ITC' });
  const master = found || await Paper.create({ quality: 'Art Card', gsm, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9', status: 1 });
  return { master, name: `Art Card - ${gsm} GSM - ITC`, line: (qty) => ({ itemType: 'paper', itemModel: 'Paper', item: master._id, itemName: `Art Card - ${gsm} GSM - ITC`, qty, unit: 'Sheets', rate: 9 }) };
};
const inkLine = async (name, qty) => {
  const m = await InkAndChemical.findOne({ materialName: name });
  return { itemType: 'ink', itemModel: 'InkAndChemical', item: m._id, itemName: name, qty, unit: 'Kg', rate: 450 };
};
/** Close what an MR still waits for, so its claim on stock ends with its scenario */
const closeMr = (mr) => A.ok.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'end of this test scenario' });
const INKS = ['Process Cyan', 'Process Magenta', 'Process Yellow', 'Process Black', 'Pantone 186 C'];

beforeAll(async () => {
  store = await makeUser({ name: 'Store', superAdmin: true });
  A = api(store);
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  Q = api(await makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_create', 'grn_update', 'inventoryStock_read'] }));
  bin = await fx.location();
  masters = {
    client: await Client.create({ clientCode: 'MEHTA01', clientName: 'Mehta Pharma Pvt Ltd', officeAddress: 'Ahmedabad', status: 1 }),
    product: await Product.create({ productName: 'Paracetamol 500 mg 10x10 Carton', status: 1 }),
    box: await Category.create({ name: 'Box', status: 1 }),
    artCard: await PaperType.create({ name: 'Art Card', status: 1 }),
    email: await OrderMode.create({ name: 'Email', status: 1 }),
    paper: await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9', status: 1 }),
  };
  for (const name of ['Cyan', 'Magenta', 'Yellow', 'Black']) {
    // eslint-disable-next-line no-await-in-loop
    await InkAndChemical.create({ materialName: `Process ${name}`, unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
  }
  masters.p186 = await InkAndChemical.create({ materialName: 'Pantone 186 C', unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
  const supplier = (supplierName, itemTypes) => Supplier.create({ supplierName, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes });
  paperMill = await supplier('Shree Paper Mart', ['paper']);
  paperMill2 = await supplier('Khanna Paper House', ['paper']);
  inkHouse = await supplier('Om Inks & Chemicals', ['ink']);
});

// Each scenario stands alone: whatever MR it leaves open (e.g. after a failure) stops claiming stock afterwards
afterEach(async () => {
  const open = await MaterialRequisition.find({ status: 1, mrStatus: { $in: ['approved', 'partially_fulfilled'] } }).select('_id').lean();
  for (const mr of open) await A.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'end of the scenario' }); // eslint-disable-line no-await-in-loop
});

// ================================================================================================ 1. happy path
describe('1. happy path: Sales Order to stock to the machine', () => {
  test('Order → Job Card → MR → RFQ per type → PO → GRN → QC → stock reserved → issued', async () => {
    const { jobCard, jobCardNo } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    expect(jobCard.totalSheet).toBe(1750);

    // The Job Card's lines: the paper and 5 inks, each linked to its master
    const lines = await A.ok.get(`/inventory/material-requisition/job-card-lines/${idOf(jobCard)}`);
    expect(lines.map((l) => [l.itemType, l.itemName, l.quantity])).toEqual([
      ['paper', PAPER, 1750], ...INKS.slice(0, 4).map((n) => ['ink', n, 1]), ['ink', 'Pantone 186 C', 1],
    ]);
    expect(lines.every((l) => !!l.item)).toBe(true);

    // MR: submitted, approved in Review; nothing in stock, so everything is to buy
    const mr = await approvedJobCardMr(jobCard);
    expect(mr.mrStatus).toBe('approved');
    let plan = await planOf(mr._id);
    expect(lineOf(plan, PAPER)).toMatchObject({ need: 1750, toRfq: 1750, onOrder: 0 });
    INKS.forEach((n) => expect(lineOf(plan, n)).toMatchObject({ need: 1, toRfq: 1 }));
    expect(plan.summary.byType.map((t) => [t.itemType, t.items, t.toRfq])).toEqual([['paper', 1, 1], ['ink', 5, 5]]);
    expect((await waitingRowsOf(mr._id)).map((r) => [r.itemType, r.itemsToRfq])).toEqual([['paper', 1], ['ink', 5]]);
    await checkAll('MR approved');

    // Paper RFQ to the two paper mills; the ink house may not be asked for paper
    const wrong = await A.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(inkHouse) }], items: [{ itemType: 'paper', itemName: PAPER, quantity: 1750, unit: 'Sheets', mrItemIndex: 0 }] });
    expect(wrong.status).toBe(400);
    const paperRfq = await rfqFor(mr, 'paper', [paperMill, paperMill2]);
    const inkRfq = await rfqFor(mr, 'ink', [inkHouse]);
    expect(paperRfq.items).toHaveLength(1);
    expect(inkRfq.items).toHaveLength(5);
    expect(await waitingRowsOf(mr._id)).toHaveLength(0);
    plan = await planOf(mr._id);
    expect(lineOf(plan, PAPER)).toMatchObject({ rfqQty: 1750, toRfq: 0 });
    await checkAll('RFQs sent');

    const q1 = await quoteAll(paperRfq, paperMill, 9);
    await quoteAll(paperRfq, paperMill2, 9.5);
    const qi = await quoteAll(inkRfq, inkHouse, (l) => (/Pantone/.test(l.itemName) ? 900 : 450));
    const paperPo = await poFromQuote(paperRfq, q1);
    const inkPo = await poFromQuote(inkRfq, qi);
    expect(paperPo.items[0]).toMatchObject({ itemName: PAPER, quantity: 1750, rate: 9 });
    expect(inkPo.items).toHaveLength(5);
    plan = await planOf(mr._id);
    expect(lineOf(plan, PAPER)).toMatchObject({ rfqQty: 0, onOrder: 1750, toRfq: 0 });
    await checkAll('POs sent');

    // Paper arrives in two deliveries; the inks in one. QC passes everything
    await receive(paperPo, [{ line: 0, qty: 1000 }], { batch: 'P1' });
    plan = await planOf(mr._id);
    expect(lineOf(plan, PAPER)).toMatchObject({ onOrder: 750, receivedQty: 1000, toRfq: 0 });
    expect(await onHand(PAPER)).toBe(1000);
    expect(await reservedOf(PAPER)).toBe(1000);
    expect(await freeOf(PAPER)).toBe(0);
    await checkAll('first paper delivery');
    await receive(paperPo, [{ line: 0, qty: 750 }], { batch: 'P2' });
    await receive(inkPo, inkPo.items.map((l, i) => ({ line: i, qty: l.quantity })), { batch: 'I1' });
    expect(await onHand(PAPER)).toBe(1750);
    expect(await reservedOf(PAPER)).toBe(1750);
    const paperRows = await stockOf(PAPER);
    expect(paperRows.flatMap((r) => (r.reservedFor || []).map((h) => h.jobCardNo))).toContain(jobCardNo);
    expect((await A.ok.get(`/inventory/purchase-order/${paperPo._id}`)).poStatus).toBe('received');
    plan = await planOf(mr._id);
    expect(lineOf(plan, PAPER)).toMatchObject({ onOrder: 0, toRfq: 0, receivedQty: 1750 });
    await checkAll('all received');

    // Issue to the machine: everything, the MR is fully issued and the stock is used up
    await issue(mr, plan.items.map((p) => ({ index: p.index, qty: p.quantity })));
    expect(await onHand(PAPER)).toBe(0);
    for (const n of INKS) expect(await onHand(n)).toBe(0); // eslint-disable-line no-await-in-loop
    expect((await MaterialRequisition.findById(mr._id).lean()).mrStatus).toBe('fulfilled');
    await checkAll('issued');
  });
});

// ================================================================================================ 2. free stock
describe('2. the same order when the stock is already there', () => {
  test('all free: no RFQ, no PO; the stock is reserved for the Job Card and issued', async () => {
    const paper = await paperOf(350);
    await buyFreeStock(paperMill, [paper.line(2000), ...(await Promise.all(INKS.map((n) => inkLine(n, 2))))], 'FREE');
    expect(await freeOf(paper.name)).toBe(2000);
    await checkAll('free stock bought');

    const { jobCard, jobCardNo } = await jobCardFromOrder({ sheets: 1750, gsm: 350 });
    const mr = await approvedJobCardMr(jobCard);
    const plan = await planOf(mr._id);
    // Covered by stock: nothing needed, nothing to request, no waiting row, nothing for a direct PO
    plan.items.forEach((p) => expect({ line: p.itemName, need: p.need, toRfq: p.toRfq }).toEqual({ line: p.itemName, need: 0, toRfq: 0 }));
    expect(await waitingRowsOf(mr._id)).toHaveLength(0);
    const prefill = await A.get(`/inventory/purchase-order/prefill/${mr._id}`);
    expect(prefill.status >= 400 || (prefill.body.data?.lines || []).length === 0).toBe(true);
    // An RFQ for it anyway is refused: there is nothing left to request
    const extraRfq = await A.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(paperMill) }], items: [{ itemType: 'paper', itemName: paper.name, quantity: 1750, unit: 'Sheets', mrItemIndex: 0 }] });
    expect(extraRfq.status).toBe(400);
    // The stock is kept for this Job Card: 1,750 reserved, 250 still free
    expect(await reservedOf(paper.name)).toBe(1750);
    expect(await freeOf(paper.name)).toBe(250);
    expect((await stockOf(paper.name)).flatMap((r) => (r.reservedFor || []).map((h) => h.jobCardNo))).toContain(jobCardNo);
    for (const n of INKS) expect([await reservedOf(n), await freeOf(n)]).toEqual([1, 1]); // eslint-disable-line no-await-in-loop
    await checkAll('reserved from free stock');

    // Straight to the machine
    await issue(mr, plan.items.map((p) => ({ index: p.index, qty: p.quantity })));
    expect(await onHand(paper.name)).toBe(250);
    expect(await reservedOf(paper.name)).toBe(0);
    expect((await MaterialRequisition.findById(mr._id).lean()).mrStatus).toBe('fulfilled');
    await checkAll('issued from free stock');
    // 1 Kg of each ink is left free: the next scenario's Job Card finds it
    for (const n of INKS) expect(await onHand(n)).toBe(1); // eslint-disable-line no-await-in-loop
  });

  test('part free: only the shortage is bought; its delivery joins the reservation', async () => {
    const paper = await paperOf(400);
    await buyFreeStock(paperMill, [paper.line(1000)], 'PART');
    const { jobCard } = await jobCardFromOrder({ sheets: 1750, gsm: 400 });
    const mr = await approvedJobCardMr(jobCard);
    let plan = await planOf(mr._id);
    // Paper: 1,000 from stock, 750 short. Inks: 1 Kg each still in stock from the last scenario → covered
    expect(lineOf(plan, paper.name)).toMatchObject({ need: 750, toRfq: 750 });
    INKS.forEach((n) => expect(lineOf(plan, n)).toMatchObject({ need: 0, toRfq: 0 }));
    expect((await waitingRowsOf(mr._id)).map((r) => [r.itemType, r.itemsToRfq])).toEqual([['paper', 1]]);
    expect(await reservedOf(paper.name)).toBe(1000);
    await checkAll('part free');

    const rfq = await rfqFor(mr, 'paper', [paperMill]);
    expect(rfq.items[0]).toMatchObject({ quantity: 750 });
    const po = await poFromQuote(rfq, await quoteAll(rfq, paperMill, 9));
    expect(po.items[0].quantity).toBe(750);
    plan = await planOf(mr._id);
    expect(lineOf(plan, paper.name)).toMatchObject({ need: 750, onOrder: 750, toRfq: 0 });
    await receive(po, [{ line: 0, qty: 750 }], { batch: 'SHORT' });
    expect(await reservedOf(paper.name)).toBe(1750);
    expect(await freeOf(paper.name)).toBe(0);
    plan = await planOf(mr._id);
    expect(lineOf(plan, paper.name)).toMatchObject({ need: 0, onOrder: 0, toRfq: 0 });
    await checkAll('shortage received');

    await issue(mr, plan.items.map((p) => ({ index: p.index, qty: p.quantity })));
    expect(await onHand(paper.name)).toBe(0);
    for (const n of INKS) expect(await onHand(n)).toBe(0); // eslint-disable-line no-await-in-loop
    await checkAll('part free issued');
  });

  test('two Job Cards, one lot: the first approved gets it; when it lets go the second takes over', async () => {
    const paper = await paperOf(250);
    await buyFreeStock(paperMill, [paper.line(1000)], 'LOT');
    const first = await jobCardFromOrder({ sheets: 800, gsm: 250 });
    const second = await jobCardFromOrder({ sheets: 600, gsm: 250 });
    const mr1 = await approvedJobCardMr(first.jobCard);
    const mr2 = await approvedJobCardMr(second.jobCard);
    // 1,000 on hand: JC-a takes 800, JC-b gets the last 200 and is 400 short
    expect(lineOf(await planOf(mr1._id), paper.name)).toMatchObject({ need: 0, toRfq: 0 });
    expect(lineOf(await planOf(mr2._id), paper.name)).toMatchObject({ need: 400, toRfq: 400 });
    expect(await reservedOf(paper.name)).toBe(1000);
    const holders = (await stockOf(paper.name)).flatMap((r) => (r.reservedFor || []).map((h) => h.jobCardNo));
    expect(holders).toEqual(expect.arrayContaining([first.jobCardNo, second.jobCardNo]));
    await checkAll('two holders');

    // JC-b buys its 400; the delivery is pegged to JC-b, not to JC-a
    const rfq = await rfqFor(mr2, 'paper', [paperMill2]);
    const po = await poFromQuote(rfq, await quoteAll(rfq, paperMill2, 9.2));
    await receive(po, [{ line: 0, qty: 400 }], { batch: 'JCB' });
    expect(lineOf(await planOf(mr2._id), paper.name)).toMatchObject({ need: 0, toRfq: 0 });
    expect(lineOf(await planOf(mr1._id), paper.name)).toMatchObject({ need: 0, toRfq: 0 });
    expect(await reservedOf(paper.name)).toBe(1400);
    await checkAll('JC-b delivery pegged');

    // JC-a is closed before using anything: its 800 is free again, JC-b keeps what it has
    await closeMr(mr1);
    expect(await reservedOf(paper.name)).toBe(600);
    expect(await freeOf(paper.name)).toBe(800);
    await checkAll('JC-a closed');
    await issue(mr2, [{ index: 0, qty: 600 }]);
    expect(await onHand(paper.name)).toBe(800);
    await closeMr(mr2);
    await checkAll('JC-b issued');
  });
});

// ================================================================================================ 3. backward / forward
describe('3. backward and forward through every step', () => {
  test('reject → resubmit → RFQ cancelled → declined → revised → PO cancelled → re-bought → short GRN → QC reset → GRN cancelled → return → debit note → re-order → issue → return to stock', async () => {
    const paper = await paperOf(230);
    const P = paper.name;
    const { jobCard } = await jobCardFromOrder({ sheets: 1750, gsm: 230 });
    // Inks for this job are bought off the record (free stock), so the paper carries the story
    await buyFreeStock(inkHouse, await Promise.all(INKS.map((n) => inkLine(n, 1))), 'INK3');

    // a. Rejected in review, corrected, submitted again, approved
    const mr = await A.ok.post(`/inventory/material-requisition/simple-from-job-card/${idOf(jobCard)}`, {});
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    // (A is a Super Admin and holds "Approve own MR"; the requester rule for roles is in ownRights.http.test.js)
    const rejected = await B.post(`/inventory/material-requisition/${mr._id}/reject`, { reason: 'required date is too early, please check' });
    if ((await MaterialRequisition.findById(mr._id).lean()).mrStatus === 'approved') {
      // self-approval is on in this setup: nothing to reject; the story goes on from approved
      expect(rejected.status).toBe(400);
    } else {
      expect((await MaterialRequisition.findById(mr._id).lean()).mrStatus).toBe('rejected');
      // A rejected MR claims no stock and is not on the buying list
      expect(await waitingRowsOf(mr._id)).toHaveLength(0);
      const cur = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
      await A.ok.put(`/inventory/material-requisition/${mr._id}`, { requiredDate: day(12), __v: cur.__v });
      await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
      await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'date fixed' });
      // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
      await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
    }
    expect((await MaterialRequisition.findById(mr._id).lean()).mrStatus).toBe('approved');
    let plan = await planOf(mr._id);
    expect(lineOf(plan, P)).toMatchObject({ need: 1750, toRfq: 1750 });
    INKS.forEach((n) => expect(lineOf(plan, n)).toMatchObject({ toRfq: 0 }));
    await checkAll('3a approved after a rejection');

    // b. RFQ sent, then cancelled: the 1,750 is back on the buying list
    const rfq1 = await rfqFor(mr, 'paper', [paperMill, paperMill2]);
    expect(lineOf(await planOf(mr._id), P)).toMatchObject({ rfqQty: 1750, toRfq: 0 });
    await A.ok.post(`/inventory/rfq/${rfq1._id}/cancel`, { reason: 'wrong suppliers asked' });
    expect(lineOf(await planOf(mr._id), P)).toMatchObject({ rfqQty: 0, toRfq: 1750 });
    expect((await waitingRowsOf(mr._id)).map((r) => r.itemType)).toEqual(['paper']);
    await checkAll('3b RFQ cancelled');

    // c. New RFQ → PO → declined by the supplier (an older answer) → reopened → revised (rate) → sent
    const rfq2 = await rfqFor(mr, 'paper', [paperMill, paperMill2]);
    const qa = await quoteAll(rfq2, paperMill, 9);
    const qb = await quoteAll(rfq2, paperMill2, 9.4);
    let po = await poFromQuote(rfq2, qa);
    // Declined on its link before 2026-10-28 (no supplier answer is taken since): still handled
    await legacyDecline(po._id, { reason: 'mill shutdown this week', byName: 'Ramesh' });
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus).toBe('supplier_rejected');
    // Still counted as ordered until the buyer decides: nothing is bought twice
    expect(lineOf(await planOf(mr._id), P)).toMatchObject({ onOrder: 1750, toRfq: 0 });
    await A.ok.post(`/inventory/purchase-order/${po._id}/reopen`, { note: 'spoke on the phone' });
    await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill asks 9.2 per sheet' });
    po = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: po.items.map((l) => ({ ...l, rate: 9.2 })), __v: po.__v });
    expect((await submitAndSend(po._id)).status).toBeLessThan(400);
    po = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    expect(po.items[0]).toMatchObject({ quantity: 1750, rate: 9.2 });
    await checkAll('3c declined, revised, sent');

    // d. The PO is cancelled before anything arrives: the award is open again on the RFQ ("in RFQ", not bought
    //    twice), and the RFQ offers the runner-up's quotation for it
    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'mill cannot deliver in time after all' });
    plan = await planOf(mr._id);
    expect(lineOf(plan, P)).toMatchObject({ onOrder: 0, rfqQty: 1750, toRfq: 0 });
    const fallback = await A.ok.get(`/inventory/rfq/${rfq2._id}/fallback-options?purchaseOrderId=${po._id}`);
    expect(fallback.open).toEqual([expect.objectContaining({ quantity: 1750 })]);
    expect(fallback.options.map((o) => [idOf(o.quoteId), o.enough])).toEqual([[idOf(qb), true]]);
    // Selecting again is not the way (the RFQ is awarded); the cancelled supplier cannot be re-awarded
    expect((await A.post(`/inventory/rfq/${rfq2._id}/select-quote`, { quoteId: idOf(qb) })).status).toBe(400);
    expect((await A.post(`/inventory/rfq/${rfq2._id}/reaward`, { purchaseOrderId: idOf(po._id), quoteId: idOf(qa), reason: 'same mill again' })).status).toBe(400);
    await checkAll('3d PO cancelled');

    // e. Re-awarded to the runner-up → its PO
    await A.ok.post(`/inventory/rfq/${rfq2._id}/reaward`, { purchaseOrderId: idOf(po._id), quoteId: idOf(qb), reason: 'Khanna can deliver this week' });
    const made = await A.ok.post(`/inventory/rfq/${rfq2._id}/generate-po`);
    let po2 = (made.purchaseOrders || [made.purchaseOrder])[0];
    expect(idOf(po2.supplier)).toBe(idOf(paperMill2));
    expect((await submitAndSend(po2._id)).status).toBeLessThan(400);
    po2 = await A.ok.get(`/inventory/purchase-order/${po2._id}`);
    expect(po2.items[0].quantity).toBe(1750);
    expect(lineOf(await planOf(mr._id), P)).toMatchObject({ onOrder: 1750, toRfq: 0, rfqQty: 0 });
    await checkAll('3e bought again');

    // f. Short delivery 1,000: the inspector's QC rejects 100 (it waits: no right to post), is reset, redone by the
    //    store with 50 rejected, which posts it
    const g1 = await receive(po2, [{ line: 0, qty: 1000, rejected: 100 }], { batch: 'G1', stopAt: 'qc' });
    expect((await A.ok.get(`/inventory/grn/${g1._id}`)).grnStatus).toBe('qc_passed');
    await A.ok.post(`/inventory/grn/${g1._id}/reset-qc`);
    expect((await A.ok.get(`/inventory/grn/${g1._id}`)).grnStatus).toBe('pending_qc');
    expect(await A.ok.post(`/inventory/grn/${g1._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 950, rejectedQty: 50, rejectionReasonCode: 'size_incorrect' }] })).toMatchObject({ posted: true });
    expect(await onHand(P)).toBe(950);
    expect(await quarantined(P)).toBe(50);
    expect(await reservedOf(P)).toBe(950);
    expect((await A.ok.get(`/inventory/purchase-order/${po2._id}`)).items[0].receivedQty).toBe(950);
    await checkAll('3f short GRN with QC reset');

    // g. The GRN was wrong (another lot): cancelled → stock, quarantine and PO received all go back; its open
    //    purchase return is cancelled with it
    await A.ok.post(`/inventory/grn/${g1._id}/cancel`, { reason: 'challan was for another lot' });
    expect(await onHand(P)).toBe(0);
    expect(await quarantined(P)).toBe(0);
    expect((await A.ok.get(`/inventory/purchase-order/${po2._id}`)).items[0].receivedQty).toBe(0);
    expect(lineOf(await planOf(mr._id), P)).toMatchObject({ onOrder: 1750, receivedQty: 0 });
    await checkAll('3g posted GRN cancelled');

    // h. Received properly: 1,750 with 80 rejected → return → debit note → re-order MR for the 80
    const g2 = await receive(po2, [{ line: 0, qty: 1750, rejected: 80 }], { batch: 'G2' });
    expect(await onHand(P)).toBe(1670);
    expect(await quarantined(P)).toBe(80);
    const pr = rowsOf(await A.ok.get(`/inventory/purchase-return/by-grn/${g2._id}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
    expect(pr).toBeTruthy();
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const reorderId = idOf(decided.urgentRequisition);
    const dn = await A.ok.get(`/inventory/debit-note/${idOf(decided.debitNote)}`);
    expect(dn.totalAmount).toBeGreaterThan(0);
    // The original MR is not edited; the re-order covers the 80; the old PO line is closed short by 80
    const orig = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
    expect(orig.items[0]).toMatchObject({ quantity: 1750, replacedQty: 80 });
    expect((await A.ok.get(`/inventory/purchase-order/${po2._id}`)).items[0]).toMatchObject({ receivedQty: 1670, shortClosedQty: 80 });
    if ((await MaterialRequisition.findById(reorderId).lean()).mrStatus === 'pending_approval') {
      await B.ok.post(`/inventory/material-requisition/${reorderId}/approve`, { comment: 'buy the 80 again' });
      // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
      await B.post(`/inventory/material-requisition/${reorderId}/send-for-rfq`);
    }
    expect(lineOf(await planOf(reorderId), P)).toMatchObject({ need: 80, toRfq: 80 });
    await checkAll('3h debit note, re-order MR');

    // i. The re-order is bought from the old RFQ's other quotation, received, and joins the job
    const sourcing = await A.ok.get(`/inventory/material-requisition/${reorderId}/shortfall-sourcing`);
    let po3;
    if (sourcing.applies && sourcing.options?.length) {
      po3 = (await A.ok.post('/inventory/purchase-order/from-old-quote', { materialRequisition: reorderId, quoteId: idOf(sourcing.options[0].quoteId) }));
      po3 = po3.purchaseOrder || po3;
    } else {
      const pre = await A.ok.get(`/inventory/purchase-order/prefill/${reorderId}`);
      po3 = await A.ok.post('/inventory/purchase-order', { supplier: idOf(paperMill), materialRequisition: reorderId, expectedDeliveryDate: day(4), items: pre.lines.map((l) => ({ ...l, rate: 9.4 })) });
    }
    expect((await submitAndSend(po3._id)).status).toBeLessThan(400);
    po3 = await A.ok.get(`/inventory/purchase-order/${po3._id}`);
    expect(po3.items[0].quantity).toBe(80);
    await receive(po3, [{ line: 0, qty: 80 }], { batch: 'G3' });
    expect(await onHand(P)).toBe(1750);
    expect(await reservedOf(P)).toBe(1750);
    expect(lineOf(await planOf(reorderId), P)).toMatchObject({ toRfq: 0, onOrder: 0 });
    await checkAll('3i re-order received');

    // j. Issued to the machine (everything), then 100 sheets come back unused → stock again, MR open for 100
    plan = await planOf(mr._id);
    const iss = await issue(mr, plan.items.map((p) => ({ index: p.index, qty: p.quantity - (p.replacedQty || 0) })));
    expect(await onHand(P)).toBe(80);
    await issue(await MaterialRequisition.findById(reorderId).lean(), [{ index: 0, qty: 80 }]);
    expect(await onHand(P)).toBe(0);
    await checkAll('3j issued');
    const back = await A.ok.post(`/inventory/material-issue/${iss._id}/return`, { returnDate: today, returnTo: 'stock', returnReason: 'job finished early', items: [{ itemIndex: 0, returnedQty: 100 }] });
    expect(back).toBeTruthy();
    expect(await onHand(P)).toBe(100);
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].issuedQty).toBe(1570);
    await checkAll('3j returned to stock');
    await closeMr(mr);
    await checkAll('3 closed');
  });
});

// ================================================================================================ 4. random walk
/**
 * A seeded random walk: three Job Cards compete for one paper; at every step one action that makes sense in the
 * current state is picked at random (forward or backward) and done through the API. A refusal (4xx) is fine when
 * the rule says no; a server error (5xx) never is. After every action all the invariants must hold.
 */
const mulberry32 = (seed) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('5. the sales order grows: Job Card + supplementary MR, bought on the main MR\'s old quotes', () => {
  test('Sales order 10,000 → 16,000 (Update Quantity on the SOB) → Create supplementary MR (Job Card +1,000 sheets, MR 1,000 sheets) → Review → PO from the old quote (our supplier allowed, by rate); again 16,000 → 19,000 → RFQ with a carried quote', async () => {
    const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    const mr = await approvedJobCardMr(jobCard);
    const paperName = (await planOf(mr._id)).items.find((p) => p.itemType === 'paper').itemName;
    // The main MR's paper is bought: Shree quotes ₹5, Khanna ₹6; Shree is selected and gets the PO
    const rfq = await rfqFor(mr, 'paper', [paperMill, paperMill2]);
    const qShree = await quoteAll(rfq, paperMill, 5);
    const qKhanna = await quoteAll(rfq, paperMill2, 6);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qShree) });
    await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    const status = () => A.ok.get(`/inventory/material-requisition/order-increase/${idOf(sob)}`);
    expect(await status()).toMatchObject({ applies: false, canCreate: false, from: 10000, to: 10000 });

    // 1. The sales order grows: Update Quantity on the SOB (the Order Received is locked once the Job Card exists; it follows)
    await sobQuantityTo(sob, 16000);
    expect((await A.ok.get(`/sales-order-booking/${idOf(sob)}`)).totalQuantity).toBe(16000);
    expect((await A.ok.get(`/order-received/${idOf(order)}`)).totalQuantity).toBe(16000);
    expect((await A.patch(`/order-received/${idOf(order)}`, { totalQuantity: 17000 })).status).toBe(400); // locked: Job Card made
    const before = await mongoose.model('JobCardGenerate').findById(idOf(jobCard)).lean();
    expect(before.totalSheet).toBeGreaterThan(0);
    expect(await status()).toMatchObject({ applies: true, canCreate: true, from: 10000, to: 16000, extra: 6000, ups: 6, extraSheets: 1000, mainMr: { requisitionNo: mr.requisitionNo } });

    // 2. Create supplementary MR: the Job Card grows by 1,000 sheets, the MR asks for them (a draft)
    const made = await A.post(`/inventory/material-requisition/order-increase/${idOf(sob)}`);
    expect(made.status).toBe(201);
    const inc = made.body.data;
    expect(inc).toMatchObject({ mrType: 'supplementary', mrStatus: 'draft', supplementaryReason: { category: 'order_increase' }, orderIncrease: { sobNo: sob.sobNo, from: 10000, to: 16000, sheets: 1000 } });
    expect(idOf(inc.parentRequisition)).toBe(idOf(mr._id));
    expect(inc.items.map((l) => [l.itemType, l.itemName, l.quantity, l.unit])).toEqual([['paper', paperName, 1000, 'Sheets']]);
    const jc = await mongoose.model('JobCardGenerate').findById(idOf(jobCard)).lean();
    expect(jc.artWorkDetails.find((a) => a.sobNo === sob.sobNo).orderQuantity).toBe(16000);
    expect(jc.totalSheet).toBe(before.totalSheet + 1000);
    expect(jc.jobSheetQuantity).toBe(Number(before.jobSheetQuantity) + 1000);
    expect(jc.wastage).toBe(before.wastage); // the set-up waste stays
    // Done: nothing more to add; a second click is refused
    expect(await status()).toMatchObject({ applies: false, from: 16000, to: 16000 });
    expect((await A.post(`/inventory/material-requisition/order-increase/${idOf(sob)}`)).status).toBe(400);
    await checkAll('order increase: MR made');

    // 3. Review → Send for RFQ → the RFQ list row points at the main MR's RFQ
    await A.ok.post(`/inventory/material-requisition/${inc._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${inc._id}/approve`, { comment: 'order grew' });
    await B.ok.post(`/inventory/material-requisition/${inc._id}/send-for-rfq`);
    const row = (await waitingRowsOf(inc._id))[0];
    expect(row.orderIncreaseOf).toMatchObject({ mr: { requisitionNo: mr.requisitionNo }, rfq: { rfqNumber: rfq.rfqNumber } });

    // 4. The old quotes: nobody excluded (Shree, our supplier, too), by rate for the new 1,000 sheets
    const sourcing = await A.ok.get(`/inventory/material-requisition/${inc._id}/shortfall-sourcing`);
    expect(sourcing).toMatchObject({ applies: true, kind: 'order_increase', rfq: { rfqNumber: rfq.rfqNumber }, failedPo: null });
    const bySupplier = Object.fromEntries(sourcing.options.map((o) => [o.supplier.supplierName, o]));
    expect(bySupplier['Shree Paper Mart']).toMatchObject({ enough: true, complete: true, expired: false, total: 5000 });
    expect(bySupplier['Khanna Paper House']).toMatchObject({ enough: true, total: 6000 });
    // Create PO from Shree's old quote: 1,000 sheets at ₹5
    const po = await A.ok.post('/inventory/purchase-order/from-old-quote', { materialRequisition: inc._id, quoteId: idOf(qShree) });
    expect(idOf(po.supplier)).toBe(idOf(paperMill));
    expect(po.items.map((l) => [l.quantity, l.rate])).toEqual([[1000, 5]]);
    expect(po.remarks).toMatch(/^Order increase 10,000 → 16,000/);
    expect(lineOf(await planOf(inc._id), paperName)).toMatchObject({ onOrder: 1000 });
    await checkAll('order increase: PO from the old quote');

    // 5. It grows again (16,000 → 19,000: +500 sheets); this time a new RFQ carries Khanna's old quote
    await sobQuantityTo(sob, 19000);
    const inc2 = (await A.post(`/inventory/material-requisition/order-increase/${idOf(sob)}`)).body.data;
    expect(inc2.items[0].quantity).toBe(500);
    await A.ok.post(`/inventory/material-requisition/${inc2._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${inc2._id}/approve`, { comment: 'order grew again' });
    await B.ok.post(`/inventory/material-requisition/${inc2._id}/send-for-rfq`);
    const plan2 = await planOf(inc2._id);
    const p2 = plan2.items.find((p) => p.itemType === 'paper');
    const rfq2 = await A.ok.post('/inventory/rfq', {
      materialRequisition: inc2._id, validUntil: day(5), suppliers: [{ supplier: idOf(paperMill) }],
      items: [{ itemType: 'paper', itemModel: p2.itemModel, item: p2.item ? idOf(p2.item) : undefined, itemName: p2.itemName, quantity: p2.toRfq, unit: p2.unit, mrItemIndex: p2.index }],
      carriedQuotes: [{ fromQuote: idOf(qKhanna) }],
    });
    const full2 = await A.ok.get(`/inventory/rfq/${rfq2._id}`);
    expect(full2.suppliers.map((e) => e.supplier?.supplierName).sort()).toEqual(['Khanna Paper House', 'Shree Paper Mart']);
    expect(full2.carriedQuotes.map((c) => idOf(c.fromQuote))).toEqual([idOf(qKhanna)]);
    await checkAll('order increase: RFQ with a carried quote');
  });

  test('backward: cancel / delete the increase MR shrinks the Job Card back and it is offered again; order back down → Undo the increase (refused while an RFQ is open); Job Card needing more than its MRs → MR for the missing sheets only', async () => {
    const JC = mongoose.model('JobCardGenerate');
    const { sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    const mr = await approvedJobCardMr(jobCard);
    const status = () => A.ok.get(`/inventory/material-requisition/order-increase/${idOf(sob)}`);
    const card = async () => {
      const jc = await JC.findById(idOf(jobCard)).lean();
      return { qty: jc.artWorkDetails.find((a) => a.sobNo === sob.sobNo).orderQuantity, sheets: jc.totalSheet, jobSheets: Number(jc.jobSheetQuantity) };
    };
    const start = await card();
    const grow = async () => (await A.ok.post(`/inventory/material-requisition/order-increase/${idOf(sob)}`));

    // 1. 10,000 → 16,000, MR made (Job Card +1,000), then the MR is cancelled: the Job Card is back, the increase offered again
    await sobQuantityTo(sob, 16000);
    const inc1 = await grow();
    expect(inc1.orderIncrease).toMatchObject({ from: 10000, to: 16000, sheets: 1000, grewJobCard: true });
    expect(await card()).toEqual({ qty: 16000, sheets: start.sheets + 1000, jobSheets: start.jobSheets + 1000 });
    await A.ok.post(`/inventory/material-requisition/${inc1._id}/cancel`, { reason: 'made by mistake, check again' });
    expect(await card()).toEqual(start);
    expect(await status()).toMatchObject({ applies: true, mode: 'increase', canCreate: true, extra: 6000, extraSheets: 1000 });
    await checkAll('order increase: MR cancelled');

    // 2. Made again and deleted as a draft: same, the Job Card is back
    const inc2 = await grow();
    await A.ok.delete(`/inventory/material-requisition/${inc2._id}`);
    expect(await card()).toEqual(start);
    expect(await status()).toMatchObject({ mode: 'increase', canCreate: true });

    // 3. Made again, approved, sent for RFQ; the order goes back down to 10,000: "Undo the increase"
    const inc3 = await grow();
    await A.ok.post(`/inventory/material-requisition/${inc3._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${inc3._id}/approve`, { comment: 'order grew' });
    await B.ok.post(`/inventory/material-requisition/${inc3._id}/send-for-rfq`);
    await sobQuantityTo(sob, 10000);
    expect(await status()).toMatchObject({ applies: true, mode: 'undo', canUndo: true, from: 16000, to: 10000, undoMr: { requisitionNo: inc3.requisitionNo, sheets: 1000 } });
    // An open RFQ on it blocks the undo (it is being bought); cancelled, the undo is offered again
    const rfq = await rfqFor(inc3, 'paper', [paperMill]);
    const blocked = await status();
    expect(blocked).toMatchObject({ mode: 'undo', canUndo: false });
    expect(blocked.reason).toContain(rfq.rfqNumber);
    expect((await A.post(`/inventory/material-requisition/order-increase/${idOf(sob)}/undo`)).status).toBe(400);
    await A.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'order went back down' });
    expect(await status()).toMatchObject({ mode: 'undo', canUndo: true });
    const undone = await A.post(`/inventory/material-requisition/order-increase/${idOf(sob)}/undo`);
    expect(undone.status).toBe(200);
    expect(undone.body.message).toContain(`${inc3.requisitionNo} is cancelled`);
    expect((await A.ok.get(`/inventory/material-requisition/${inc3._id}`)).mrStatus).toBe('cancelled');
    expect(await card()).toEqual(start);
    expect(await status()).toMatchObject({ applies: false, from: 10000, to: 10000 });
    await checkAll('order increase: undone');

    // 4. The Job Card needs 300 sheets more than its MRs ask (raised by hand): an MR for those only, the Job Card stays
    await JC.updateOne({ _id: idOf(jobCard) }, { $inc: { totalSheet: 300, jobSheetQuantity: 300 } });
    const raised = await card();
    expect(await status()).toMatchObject({ applies: true, mode: 'missing', canCreate: true, extraSheets: 300, mainMr: { requisitionNo: mr.requisitionNo } });
    const more = await grow();
    expect(more.orderIncrease).toMatchObject({ from: 10000, to: 10000, sheets: 300, grewJobCard: false });
    expect(more.items.map((l) => [l.itemType, l.quantity])).toEqual([['paper', 300]]);
    expect(await card()).toEqual(raised);
    expect(await status()).toMatchObject({ applies: false });
    // Cancelling it leaves the Job Card alone (it did not grow it) and offers the 300 sheets again
    await A.ok.post(`/inventory/material-requisition/${more._id}/cancel`, { reason: 'ask again later' });
    expect(await card()).toEqual(raised);
    expect(await status()).toMatchObject({ mode: 'missing', extraSheets: 300 });
    await checkAll('order increase: missing sheets');
  });

  test('backward, harder: two increases undone in one go or one at a time; a PO blocks the undo; a rejected MR is deleted; a Job Card changed by hand is never corrupted', async () => {
    const JC = mongoose.model('JobCardGenerate');
    const { sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    await approvedJobCardMr(jobCard);
    const status = () => A.ok.get(`/inventory/material-requisition/order-increase/${idOf(sob)}`);
    const card = async () => {
      const jc = await JC.findById(idOf(jobCard)).lean();
      const line = jc.artWorkDetails.find((a) => a.sobNo === sob.sobNo);
      return { qty: line.orderQuantity, sheets: jc.totalSheet, jobSheets: Number(jc.jobSheetQuantity), production: line.productionQty };
    };
    const start = await card();
    const orderTo = (q) => sobQuantityTo(sob, q);
    const grow = () => A.ok.post(`/inventory/material-requisition/order-increase/${idOf(sob)}`);
    const undo = () => A.post(`/inventory/material-requisition/order-increase/${idOf(sob)}/undo`);
    const approve = async (m) => {
      await A.ok.post(`/inventory/material-requisition/${m._id}/submit`);
      await B.ok.post(`/inventory/material-requisition/${m._id}/approve`, { comment: 'order grew' });
    };
    const mrStatusOf = async (m) => (await mongoose.model('MaterialRequisition').findById(m._id).lean());

    // 1. 10,000 → 16,000 → 19,000 (two MRs, +1,000 and +500 sheets); straight back to 10,000: one undo takes both back
    await orderTo(16000);
    const incA = await grow();
    await orderTo(19000);
    const incB = await grow();
    expect(await card()).toMatchObject({ qty: 19000, sheets: start.sheets + 1500 });
    await orderTo(10000);
    expect(await status()).toMatchObject({ mode: 'undo', canUndo: true, undoMrs: [{ requisitionNo: incB.requisitionNo, sheets: 500 }, { requisitionNo: incA.requisitionNo, sheets: 1000 }], undoMr: { sheets: 1500 } });
    const both = await undo();
    expect(both.status).toBe(200);
    expect(both.body.message).toContain(`${incB.requisitionNo} is cancelled, ${incA.requisitionNo} is cancelled`);
    expect(await card()).toEqual(start);
    expect(await status()).toMatchObject({ applies: false });
    await checkAll('order increase: two undone at once');

    // 2. Again 16,000 → 19,000, back to 16,000: only the last one is undone; the first stays (and is bought: a PO)
    await orderTo(16000);
    const incC = await grow();
    await approve(incC);
    await orderTo(19000);
    const incD = await grow();
    await orderTo(16000);
    expect(await status()).toMatchObject({ mode: 'undo', canUndo: true, undoMrs: [{ requisitionNo: incD.requisitionNo }] });
    expect((await undo()).status).toBe(200);
    expect((await mrStatusOf(incD)).mrStatus).toBe('cancelled');
    expect((await mrStatusOf(incC)).mrStatus).toBe('approved');
    expect(await card()).toMatchObject({ qty: 16000, sheets: start.sheets + 1000 });
    // incC bought on a PO (from its MR): back to 10,000, the undo is refused and nothing changes
    await B.ok.post(`/inventory/material-requisition/${incC._id}/send-for-rfq`);
    const pre = await A.ok.get(`/inventory/purchase-order/prefill/${incC._id}?itemType=paper`);
    const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(paperMill), materialRequisition: incC._id, expectedDeliveryDate: day(4), items: pre.lines.map((l) => ({ ...l, rate: 5 })) });
    await orderTo(10000);
    const blocked = await status();
    expect(blocked).toMatchObject({ mode: 'undo', canUndo: false });
    expect(blocked.reason).toContain(`${incC.requisitionNo} is already being bought`);
    expect((await undo()).status).toBe(400);
    // Cancelling the MR directly is refused too while the PO is open (the Job Card stays)
    expect((await A.post(`/inventory/material-requisition/${incC._id}/cancel`, { reason: 'trying to cancel with a PO' })).status).toBe(400);
    expect(await card()).toMatchObject({ qty: 16000, sheets: start.sheets + 1000 });
    // The draft PO deleted: the undo goes through
    await A.ok.delete(`/inventory/purchase-order/${po._id}`);
    expect((await undo()).status).toBe(200);
    expect(await card()).toEqual(start);
    await checkAll('order increase: PO removed, undone');

    // 3. A rejected increase MR: the undo deletes it (a rejected MR cannot be cancelled), the Job Card is back
    await orderTo(16000);
    const incE = await grow();
    await A.ok.post(`/inventory/material-requisition/${incE._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${incE._id}/reject`, { reason: 'please check the quantity again' });
    expect((await mrStatusOf(incE)).mrStatus).toBe('rejected');
    await orderTo(10000);
    const del = await undo();
    expect(del.status).toBe(200);
    expect(del.body.message).toContain(`${incE.requisitionNo} is deleted`);
    expect((await mrStatusOf(incE)).status).toBe(2);
    expect(await card()).toEqual(start);

    // 4. The Job Card is changed by hand after an increase (16,000 → 17,000 on it): cancelling the MR leaves the Job Card
    // as the user set it (never shrinks something it does not recognise); the panel then says to fix the Job Card
    await orderTo(16000);
    const incF = await grow();
    await JC.updateOne({ _id: idOf(jobCard), 'artWorkDetails.sobNo': sob.sobNo }, { $set: { 'artWorkDetails.$.orderQuantity': 17000 } });
    const byHand = await card();
    await A.ok.post(`/inventory/material-requisition/${incF._id}/cancel`, { reason: 'Job Card changed by hand' });
    expect(await card()).toEqual(byHand);
    const st = await status();
    expect(st).toMatchObject({ applies: false, canUndo: false, canCreate: false });
    expect(st.reason).toContain('change the Job Card on its page');
    await checkAll('order increase: Job Card changed by hand');
  });
});

describe('4. random walk of forward and backward actions', () => {
  const { VendorRFQ, PurchaseOrder, GRN, PurchaseReturn, MaterialIssue } = fx.models;
  const SEEDS = [11, 23, 47];
  const STEPS = 45;

  test.each(SEEDS)('seed %i: every action keeps the books straight, no server error', async (seed) => {
    const rnd = mulberry32(seed);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const between = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
    const gsm = 200 + seed; // this walk's own paper
    const paper = await paperOf(gsm);
    const P = paper.name;
    // Inks plentiful (the walk is about the paper); some paper free at the start
    await buyFreeStock(inkHouse, await Promise.all(INKS.map((n) => inkLine(n, 50))), `WINK${seed}`);
    await buyFreeStock(paperMill, [paper.line(between(200, 900))], `WFREE${seed}`);
    const jobs = [];
    for (let j = 0; j < 3; j += 1) jobs.push(await jobCardFromOrder({ sheets: between(400, 1200), gsm })); // eslint-disable-line no-await-in-loop
    const mine = new Set(); // this walk's MR ids (Job Card MRs and their re-orders)

    const log = [];
    const call = async (label, method, path, body) => {
      const res = await A[method](path, body);
      if (res.status >= 500) throw new Error(`step ${log.length + 1} ${label}: ${method.toUpperCase()} ${path} → ${res.status} ${res.body?.message}`);
      return res;
    };
    const ok = (res) => res.status < 400 && res.body?.status !== false;
    const data = (res) => res.body?.data?.data?._id ? res.body.data.data : res.body?.data;

    const mrsOf = async (statuses) => MaterialRequisition.find({ _id: { $in: [...mine] }, mrStatus: { $in: statuses } }).lean();
    const paperRfqLines = async (mr) => (await planOf(mr._id)).items.filter((p) => p.itemType === 'paper' && p.toRfq > 0);

    const actions = {
      async newMr() {
        const jc = pick(jobs.filter((j) => !j.mr));
        if (!jc) return 'skip';
        const res = await call('newMr', 'post', `/inventory/material-requisition/simple-from-job-card/${idOf(jc.jobCard)}`, {});
        if (!ok(res)) return `refused: ${res.body?.message}`;
        jc.mr = data(res); mine.add(idOf(jc.mr));
        await call('submit', 'post', `/inventory/material-requisition/${jc.mr._id}/submit`);
        return 'created + submitted';
      },
      async decide() {
        const mr = pick(await mrsOf(['pending_approval']));
        if (!mr) return 'skip';
        if (rnd() < 0.25) {
          const r = await B.post(`/inventory/material-requisition/${mr._id}/reject`, { reason: 'please check the quantity again' });
          if (r.status >= 500) throw new Error(`reject → ${r.status}`);
          return `reject ${r.status}`;
        }
        const r = await B.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the walk' });
        if (r.status >= 500) throw new Error(`approve → ${r.status}`);
        return `approve ${r.status}`;
      },
      async resubmit() {
        const mr = pick(await mrsOf(['rejected']));
        if (!mr) return 'skip';
        return `resubmit ${(await call('resubmit', 'post', `/inventory/material-requisition/${mr._id}/submit`)).status}`;
      },
      async rfq() {
        const mr = pick(await mrsOf(['approved', 'partially_fulfilled']));
        if (!mr) return 'skip';
        const lines = await paperRfqLines(mr);
        if (!lines.length) return 'nothing to request';
        const res = await call('rfq', 'post', '/inventory/rfq', {
          materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(paperMill) }, { supplier: idOf(paperMill2) }],
          items: lines.map((p) => ({ itemType: p.itemType, itemModel: p.itemModel, item: p.item ? idOf(p.item) : undefined, itemName: p.itemName, quantity: rnd() < 0.1 ? p.toRfq + 50 : p.toRfq, unit: p.unit, mrItemIndex: p.index })),
        });
        if (!ok(res)) return `refused: ${res.body?.message}`;
        const rfq = data(res);
        await call('send', 'post', `/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
        const fresh = await A.ok.get(`/inventory/rfq/${rfq._id}`);
        for (const s of [paperMill, paperMill2]) {
          // eslint-disable-next-line no-await-in-loop
          await call('quote', 'post', `/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(s), validUntil: day(30), items: fresh.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 9 + between(0, 9) / 10 })) });
        }
        return `${fresh.rfqNumber} for ${fresh.items[0].quantity}`;
      },
      async cancelRfq() {
        const rfq = pick(await VendorRFQ.find({ materialRequisition: { $in: [...mine] }, rfqStatus: { $in: ['sent', 'partially_received', 'all_received'] } }).lean());
        if (!rfq) return 'skip';
        return `cancel ${rfq.rfqNumber} ${(await call('cancelRfq', 'post', `/inventory/rfq/${rfq._id}/cancel`, { reason: 'changed our mind in the walk' })).status}`;
      },
      async award() {
        const rfq = pick(await VendorRFQ.find({ materialRequisition: { $in: [...mine] }, rfqStatus: { $in: ['partially_received', 'all_received'] } }).lean());
        if (!rfq) return 'skip';
        const quotes = rowsOf((await A.ok.get(`/inventory/rfq/${rfq._id}`)).suppliers).map((e) => e.quoteId).filter(Boolean);
        const q = pick(quotes);
        if (!q) return 'no quote';
        const sel = await call('select', 'post', `/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q), selectionReason: 'walk' });
        if (!ok(sel)) return `select refused: ${sel.body?.message}`;
        const made = await call('generate-po', 'post', `/inventory/rfq/${rfq._id}/generate-po`);
        if (!ok(made)) return `po refused: ${made.body?.message}`;
        const pos = data(made).purchaseOrders || [data(made).purchaseOrder];
        for (const po of pos) {
          await submitAndSend(po._id); // eslint-disable-line no-await-in-loop
        }
        return `${rfq.rfqNumber} → ${pos.map((p) => p.poNumber).join(',')}`;
      },
      async directPo() {
        const mr = pick(await mrsOf(['approved', 'partially_fulfilled']));
        if (!mr) return 'skip';
        const pre = await call('prefill', 'get', `/inventory/purchase-order/prefill/${mr._id}?itemType=paper`);
        const lines = ok(pre) ? (data(pre).lines || []) : [];
        if (!lines.length) return 'nothing to buy';
        const res = await call('directPo', 'post', '/inventory/purchase-order', { supplier: idOf(pick([paperMill, paperMill2])), materialRequisition: mr._id, expectedDeliveryDate: day(4), items: lines.map((l) => ({ ...l, rate: 9.3, quantity: rnd() < 0.1 ? l.quantity + 100 : l.quantity })) });
        if (!ok(res)) return `refused: ${res.body?.message}`;
        const po = data(res);
        await submitAndSend(po._id);
        return `${po.poNumber} for ${po.items[0].quantity}`;
      },
      async cancelPo() {
        const po = pick(await PurchaseOrder.find({ $or: [{ materialRequisition: { $in: [...mine] } }, { materialRequisitions: { $in: [...mine] } }], poStatus: { $in: ['sent_to_vendor', 'acknowledged', 'approved'] } }).lean());
        if (!po) return 'skip';
        const res = await call('cancelPo', 'post', `/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier let us down in the walk' });
        if (!ok(res) || !po.linkedRfq) return `cancel ${po.poNumber} ${res.status}`;
        // The open award: re-award to the other mill when it can take it, else release it to a new RFQ
        const fb = await call('fallback', 'get', `/inventory/rfq/${po.linkedRfq}/fallback-options?purchaseOrderId=${po._id}`);
        const option = (data(fb)?.options || []).find((o) => o.enough && !o.expired);
        if (option && rnd() < 0.6) {
          const r = await call('reaward', 'post', `/inventory/rfq/${po.linkedRfq}/reaward`, { purchaseOrderId: idOf(po._id), quoteId: idOf(option.quoteId), reason: 'other mill takes it over' });
          if (ok(r)) {
            const made = await call('generate-po', 'post', `/inventory/rfq/${po.linkedRfq}/generate-po`);
            for (const p of (ok(made) ? (data(made).purchaseOrders || [data(made).purchaseOrder]) : [])) {
              await submitAndSend(p._id); // eslint-disable-line no-await-in-loop
            }
          }
          return `cancel ${po.poNumber} → reaward ${r.status}`;
        }
        const d = await call('drop', 'post', `/inventory/rfq/${po.linkedRfq}/drop-award`, { purchaseOrderId: idOf(po._id), reason: 'request it again from new mills' });
        return `cancel ${po.poNumber} → drop award ${d.status}`;
      },
      async receive() {
        const po = pick(await PurchaseOrder.find({ $or: [{ materialRequisition: { $in: [...mine] } }, { materialRequisitions: { $in: [...mine] } }], poStatus: { $in: ['sent_to_vendor', 'acknowledged', 'partially_received'] } }).lean());
        if (!po) return 'skip';
        const l = po.items[0];
        const pending = Math.max(0, l.quantity - (l.receivedQty || 0) - (l.shortClosedQty || 0));
        if (pending <= 0) return 'nothing pending';
        const qty = rnd() < 0.1 ? pending + 200 : between(1, pending);
        const res = await call('grn', 'post', '/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: String(bin._id), batchNumber: `W${seed}-${log.length}` }] });
        if (!ok(res)) return `GRN refused: ${res.body?.message}`;
        const grn = data(res);
        await call('submit-qc', 'post', `/inventory/grn/${grn._id}/submit-qc`);
        return `${grn.grnNumber} ${qty} of ${pending} pending, sent to QC`;
      },
      async qc() {
        const grn = pick(await GRN.find({ purchaseOrder: { $in: (await PurchaseOrder.find({ $or: [{ materialRequisition: { $in: [...mine] } }, { materialRequisitions: { $in: [...mine] } }] }).select('_id').lean()).map((p) => p._id) }, grnStatus: 'pending_qc', status: 1 }).lean());
        if (!grn) return 'skip';
        const rec = grn.items[0].receivedQty;
        const rejected = rnd() < 0.4 ? between(0, Math.floor(rec / 3)) : 0;
        // A third by the inspector (QC saved, waits for posting), the rest by the store (posted at once)
        const by = rnd() < 0.35 ? Q : A;
        const res = await by.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: rec - rejected, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }] });
        if (res.status >= 500) throw new Error(`complete-qc → ${res.status} ${res.body?.message}`);
        return `${grn.grnNumber} QC ${rec - rejected}/${rejected} ${res.status} ${res.body?.data?.posted ? "posted" : "waiting to post"}`;
      },
      async resetOrPost() {
        const grn = pick(await GRN.find({ grnStatus: { $in: ['qc_passed', 'qc_failed'] }, postedToInventory: { $ne: true }, status: 1, 'items.batchNumber': new RegExp(`^W${seed}-`) }).lean());
        if (!grn) return 'skip';
        if (rnd() < 0.3) return `${grn.grnNumber} reset ${(await call('reset', 'post', `/inventory/grn/${grn._id}/reset-qc`)).status}`;
        return `${grn.grnNumber} post ${(await call('post', 'post', `/inventory/grn/${grn._id}/post`)).status}`;
      },
      async cancelGrn() {
        const grn = pick(await GRN.find({ grnStatus: 'posted', status: 1, 'items.batchNumber': new RegExp(`^W${seed}-`) }).lean());
        if (!grn) return 'skip';
        const res = await call('cancelGrn', 'post', `/inventory/grn/${grn._id}/cancel`, { reason: 'wrong lot booked in the walk' });
        return `${grn.grnNumber} cancel ${res.status}${ok(res) ? '' : `: ${res.body?.message}`}`;
      },
      async debitNote() {
        const pr = pick(await PurchaseReturn.find({ returnStatus: { $in: ['draft', 'submitted', 'sent_to_vendor', 'acknowledged'] }, 'decision.type': { $in: [null] }, status: 1, purchaseOrder: { $in: (await PurchaseOrder.find({ $or: [{ materialRequisition: { $in: [...mine] } }, { materialRequisitions: { $in: [...mine] } }] }).select('_id').lean()).map((p) => p._id) } }).lean());
        if (!pr) return 'skip';
        const res = await call('decision', 'post', `/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
        if (ok(res) && data(res).urgentRequisition) mine.add(idOf(data(res).urgentRequisition));
        return `${pr.returnNumber} debit note ${res.status}`;
      },
      async issue() {
        const mr = pick(await mrsOf(['approved', 'partially_fulfilled']));
        if (!mr) return 'skip';
        const i = mr.items.findIndex((l) => l.itemType === 'paper');
        const line = mr.items[i];
        const left = Math.max(0, line.quantity - (line.issuedQty || 0));
        if (left <= 0) return 'paper fully issued';
        const res = await call('issue', 'post', '/inventory/material-issue', { issueDate: today, issuedTo: store.id, materialRequisition: mr._id, items: [{ itemType: 'paper', itemModel: line.itemModel, item: line.item ? idOf(line.item) : undefined, itemName: line.itemName, issuedQty: rnd() < 0.15 ? left + 100 : between(1, left), unit: line.unit, mrItemIndex: i }] });
        if (!ok(res)) return `issue refused: ${res.body?.message}`;
        const conf = await call('confirm', 'post', `/inventory/material-issue/${data(res)._id}/issue`);
        return `${mr.requisitionNo} issue ${conf.status}${ok(conf) ? '' : `: ${conf.body?.message}`}`;
      },
      async issueReturn() {
        const iss = pick(await MaterialIssue.find({ materialRequisition: { $in: [...mine] }, issueStatus: { $in: ['issued', 'partially_returned'] }, status: 1 }).lean());
        if (!iss) return 'skip';
        const l = iss.items[0];
        const out = (l.issuedQty || 0) - (l.returnedQty || 0);
        if (out <= 0) return 'nothing out';
        const res = await call('return', 'post', `/inventory/material-issue/${iss._id}/return`, { returnDate: today, returnTo: rnd() < 0.8 ? 'stock' : 'quarantine', returnReason: 'walk', items: [{ itemIndex: 0, returnedQty: between(1, out) }] });
        return `${iss.issueNumber} return ${res.status}`;
      },
      async closeMr() {
        if (rnd() < 0.6) return 'skip';
        const mr = pick(await mrsOf(['approved', 'partially_fulfilled']));
        if (!mr) return 'skip';
        return `${mr.requisitionNo} close ${(await call('close', 'post', `/inventory/material-requisition/${mr._id}/close`, { reason: 'job dropped in the walk' })).status}`;
      },
    };
    // Forward actions more often than backward ones
    const weighted = [
      ...Array(3).fill('newMr'), ...Array(3).fill('decide'), 'resubmit', ...Array(3).fill('rfq'), 'cancelRfq', ...Array(3).fill('award'),
      ...Array(2).fill('directPo'), 'cancelPo', ...Array(4).fill('receive'), ...Array(3).fill('qc'), ...Array(3).fill('resetOrPost'),
      'cancelGrn', ...Array(2).fill('debitNote'), ...Array(3).fill('issue'), 'issueReturn', 'closeMr',
    ];

    const idle = (outcome) => /^(skip|nothing|paper fully|no quote)/.test(outcome);
    for (let step = 1; step <= STEPS; step += 1) {
      // Weighted random order of all actions; the first one that can do something in this state is the step
      const order = [...new Set(weighted.map((n) => [n, rnd()]).sort((a, b) => a[1] - b[1]).map(([n]) => n))];
      let name;
      let outcome = 'skip';
      for (const candidate of order) {
        name = candidate;
        try {
          outcome = await actions[name](); // eslint-disable-line no-await-in-loop
        } catch (e) {
          throw new Error(`seed ${seed} step ${step} (${name}) failed: ${e.message}\nwalk so far:\n${log.join('\n')}`);
        }
        if (!idle(outcome)) break;
      }
      log.push(`${step}. ${name}: ${outcome}`);
      try {
        await checkAll(`seed ${seed} step ${step} ${name}`); // eslint-disable-line no-await-in-loop
      } catch (e) {
        throw new Error(`seed ${seed} step ${step} (${name}: ${outcome}) broke an invariant:\n${e.message}\nwalk so far:\n${log.join('\n')}`);
      }
    }
    // The walk did real work (not only skips) and the paper's figures still add up
    console.log(`walk seed ${seed}:\n${log.join('\n')}`);
    const done = log.filter((l) => !/: (skip|nothing|paper fully|no quote)/.test(l));
    expect(done.length).toBeGreaterThan(STEPS / 2);
    expect(await onHand(P)).toBeGreaterThanOrEqual(0);
    for (const id of mine) await A.post(`/inventory/material-requisition/${id}/close`, { reason: 'end of this walk' }); // eslint-disable-line no-await-in-loop
    await checkAll(`seed ${seed} end`);
  }, 600000);
});

describe('6. a Job Card with a paper cut (the team\'s rule: paper sheets = (job sheets + wastage) ÷ paper cut)', () => {
  test('+6,000 cartons ÷ 6 UPS = 1,000 job sheets = 500 paper sheets (÷ 2): the MR asks 500 Sheets; undo puts both back', async () => {
    const JC = mongoose.model('JobCardGenerate');
    const { sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    // Two job sheets from one paper sheet: 1,662 job sheets + 88 wastage = 1,750 → 875 paper sheets
    const card0 = await JC.findById(idOf(jobCard)).lean();
    const js = Number(card0.jobSheetQuantity);
    const waste = Number(card0.wastage);
    const paper0 = Math.ceil((js + waste) / 2);
    await JC.updateOne({ _id: idOf(jobCard) }, { $set: { paperCut: 2, totalSheet: paper0, paperSheetQty: paper0 } });
    await approvedJobCardMr(jobCard);

    await sobQuantityTo(sob, 16000);
    const status = () => A.ok.get(`/inventory/material-requisition/order-increase/${idOf(sob)}`);
    const paper1 = Math.ceil((js + 1000 + waste) / 2);
    expect(await status()).toMatchObject({ mode: 'increase', canCreate: true, extra: 6000, ups: 6, extraJobSheets: 1000, extraSheets: paper1 - paper0, paperCut: 2 });

    const inc = (await A.post(`/inventory/material-requisition/order-increase/${idOf(sob)}`)).body.data;
    expect(inc.items).toHaveLength(1);
    expect(inc.items[0]).toMatchObject({ itemType: 'paper', quantity: paper1 - paper0, unit: 'Sheets' });
    expect(inc.orderIncrease).toMatchObject({ sheets: paper1 - paper0, jobSheets: 1000, grewJobCard: true });
    const grown = await JC.findById(idOf(jobCard)).lean();
    expect(grown).toMatchObject({ jobSheetQuantity: js + 1000, totalJobSheetQty: js + 1000 + waste, totalSheet: paper1, paperSheetQty: paper1, sheetQuantity: Math.ceil(paper1 / 2) });

    // Back down: undo cancels the MR and the Job Card is where it was (job sheets and paper sheets)
    await sobQuantityTo(sob, 10000);
    expect((await A.post(`/inventory/material-requisition/order-increase/${idOf(sob)}/undo`)).status).toBe(200);
    const back = await JC.findById(idOf(jobCard)).lean();
    expect(back).toMatchObject({ jobSheetQuantity: js, totalSheet: paper0 });
    expect(back.artWorkDetails.find((a) => a.sobNo === sob.sobNo).orderQuantity).toBe(10000);
  });
});
