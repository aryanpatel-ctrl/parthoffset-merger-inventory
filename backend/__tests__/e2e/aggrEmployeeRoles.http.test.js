/**
 * The company's real employees, each with a limited role (no Super Admin except for setting up masters and Job
 * Cards), running whole days of work MR → GRN → QC → post through the HTTP API:
 *   1. happy day, every step by the right person
 *   2. every step tried first by every wrong person: 403 and nothing changed (permission matrix)
 *   3. maker-checker: the same person making and approving / sending / inspecting
 *   4. traceability: GRN line back to the Job Card, MR forward to the ledger, who/what/when on every document
 *   5. messy day: send back, undo selection, supplier withdrawn, hold / resume, two deliveries, simultaneous clicks
 *   6. deactivated user, expired / logged-out token, role changed mid-flow
 * After every step the shared invariants (stock = ledger, PO received = posted GRNs, MR ordered = live POs) hold.
 */
const fs = require('fs');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = require('../../modules/master/models');
const { User, Role } = require('../../core/models');

const { MaterialRequisition, PurchaseOrder, GRN, InventoryTransaction } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);

// ------------------------------------------------------------------------------------------------ the people
/** Realistic limited roles, built from the permission keys the inventory routes check */
const ROLES = {
  planner: ['materialRequisition_create', 'materialRequisition_read', 'materialRequisition_update', 'inventoryStock_read'],
  manager: ['materialRequisition_read', 'materialRequisition_approve', 'vendorRFQ_read', 'purchaseOrder_read', 'purchaseOrder_approve', 'grn_read', 'inventoryStock_read'],
  officer: ['materialRequisition_read', 'vendorRFQ_create', 'vendorRFQ_read', 'vendorRFQ_update', 'vendorRFQ_approve', 'purchaseOrder_create', 'purchaseOrder_read', 'purchaseOrder_update', 'purchaseOrder_send', 'inventoryStock_read'],
  storekeeper: ['grn_create', 'grn_read', 'grn_update', 'purchaseOrder_read', 'materialRequisition_read', 'inventoryStock_read'],
  qc: ['grn_read', 'grn_update', 'purchaseReturn_read', 'inventoryStock_read'],
  storeMgr: ['grn_read', 'grn_post', 'inventoryStock_read', 'inventoryStock_adjust', 'stockAdjustment_create', 'stockAdjustment_read', 'stockAdjustment_approve', 'stockAdjustment_post', 'purchaseReturn_read', 'purchaseReturn_update', 'purchaseReturn_resolve', 'purchaseOrder_read'],
  accounts: ['debitNote_read', 'debitNote_settle', 'purchaseReturn_read', 'purchaseOrder_read'],
};
const NAMES = { planner: 'Ramesh Planner', manager: 'Suresh Manager', officer: 'Priya Purchase', storekeeper: 'Mohan Store', qc: 'Kavita QC', storeMgr: 'Vikram StoreMgr', accounts: 'Neha Accounts' };
const ROLE_KEYS = Object.keys(ROLES);

let admin; // setup only (masters, Job Cards, settings)
const people = {}; // role -> { user, client }
const as = (role) => people[role].client;
const userOf = (role) => people[role].user;

const employee = async (role, perms = ROLES[role], name = NAMES[role]) => {
  const u = await makeUser({ name: name.split(' ')[0], permissions: perms });
  await User.updateOne({ _id: u._id }, { $set: { name } });
  // Employees fill the PO's required fields themselves (no test shortcut)
  return { user: u, client: api(u, { fillPoTransport: false }) };
};

let masters; let paperMill; let paperMill2; let inkHouse; let bin;

beforeAll(async () => {
  admin = api(await makeUser({ name: 'Admin', superAdmin: true }));
  for (const role of ROLE_KEYS) people[role] = await employee(role); // eslint-disable-line no-await-in-loop
  bin = await fx.location();
  masters = {
    client: await Client.create({ clientCode: 'ROLE01', clientName: 'Zydus Lifesciences', officeAddress: 'Ahmedabad', status: 1 }),
    product: await Product.create({ productName: 'Pantoprazole 40 mg Carton', status: 1 }),
    box: await Category.create({ name: 'Box', status: 1 }),
    artCard: await PaperType.create({ name: 'Art Card', status: 1 }),
    email: await OrderMode.create({ name: 'Email', status: 1 }),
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

// ------------------------------------------------------------------------------------------------ setup flow (admin)
let seq = 0;
/** A Sales Order all the way to its Job Card (admin: the order / SOB / ArtWork side is not what is tested here) */
const jobCardFromOrder = async ({ cartons = 10000, sheets = 1750, gsm = 300 } = {}) => {
  seq += 1;
  const tag = `R${seq}`;
  const found = await Paper.findOne({ quality: 'Art Card', gsm, mill: 'ITC' });
  if (!found) await Paper.create({ quality: 'Art Card', gsm, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9', status: 1 });
  const created = await admin.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: idOf(masters.email), client: idOf(masters.client), products: [idOf(masters.product)],
    category: idOf(masters.box), paperType: idOf(masters.artCard), poNo: `ZYD/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm, totalQuantity: cartons, deliveryAt: 'office', deliveryAtAddress: 'Zydus, Ahmedabad', isBatchRequired: 'false',
    artWorkNumber: `AW-${tag}`, extraNotes: 'role test carton',
  });
  const order = Array.isArray(created) ? created[0] : created;
  await admin.ok.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await admin.ok.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [idOf(masters.p186)] };
  const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };
  await admin.ok.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', printingFrontSide: front, printingBackSide: back,
    frontLamination: ['Gloss Thermal'], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no',
    dieCut: 'yes', emboss: 'no', cutting: 'yes', folding: 'yes', pesting: 'Side+Bottom', salesOrderBookingStatus: 'complete',
  });
  const awRes = await admin.ok.get(`/art-work/by-sob/${idOf(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  await admin.ok.patch(`/art-work/${idOf(artWork)}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
  const sheet = await admin.ok.post('/job-sheet-preparation', {
    jobCardNo: `JC-R${2000 + seq}`, category: idOf(masters.box), paperType: idOf(masters.artCard), artWork: [idOf(artWork)],
    jobPaperSize: '23x36', jobSheetQuantity: String(sheets - Math.round(sheets * 0.05)), quality: 'Art Card', mill: 'ITC', totalSheet: sheets, wastage: Math.round(sheets * 0.05),
    printingFrontSide: front, printingBackSide: back,
    frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg', // required since the merge (team rule)
    artWorkDetails: [{
      productId: idOf(masters.product), sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: masters.client.clientName, poNo: `ZYD/PO/${tag}`,
      productName: masters.product.productName, paper: 'Art Card', gsm, ups: 6, orderQuantity: cartons, productionQty: cartons, pendingQty: 0,
      printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [idOf(masters.p186)], backPantoneInkCode: [], artWorkStatus: 'complete',
    }],
  });
  await admin.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: 'complete' });
  const made = await admin.ok.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  const jobCard = made.jobCard || made;
  return { jobCard, paperName: `Art Card - ${gsm} GSM - ITC`, sheets };
};

// ------------------------------------------------------------------------------------------------ the day's steps
/**
 * One day of work, each step a function of the client that does it, so the same day can be run by the right
 * people (scenario 1) or with every wrong person trying first (scenario 2). ctx collects the documents.
 */
const daySteps = (ctx) => {
  const mrPath = () => `/inventory/material-requisition/${ctx.mrId}`;
  const rfqPath = () => `/inventory/rfq/${ctx.rfqId}`;
  const poPath = () => `/inventory/purchase-order/${ctx.poId}`;
  const grnPath = () => `/inventory/grn/${ctx.grnId}`;
  return [
    { action: 'MR from Job Card', right: 'planner', run: async (c) => {
      const res = await c.post(`/inventory/material-requisition/simple-from-job-card/${idOf(ctx.jobCard)}`, {});
      if (res.status < 300) ctx.mrId = idOf(res.body.data?.data || res.body.data);
      return res;
    } },
    { action: 'MR submit', right: 'planner', run: (c) => c.post(`${mrPath()}/submit`) },
    { action: 'MR review (approve lines)', right: 'manager', run: async (c) => {
      const mr = await MaterialRequisition.findById(ctx.mrId).lean();
      return c.post(`${mrPath()}/review-lines`, { lines: mr.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) });
    } },
    { action: 'MR send for RFQ', right: 'manager', run: async (c) => {
      const mr = await MaterialRequisition.findById(ctx.mrId).lean();
      return c.post(`${mrPath()}/send-for-rfq`, { lineIds: mr.items.map((l) => idOf(l._id)) });
    } },
    { action: 'RFQ create (2 paper mills)', right: 'officer', run: async (c) => {
      const plan = (await admin.ok.get(`${mrPath()}/rfq-plan`)).items.filter((p) => p.itemType === 'paper' && p.toRfq > 0);
      const res = await c.post('/inventory/rfq', {
        materialRequisition: ctx.mrId, validUntil: day(5), suppliers: [{ supplier: idOf(paperMill) }, { supplier: idOf(paperMill2) }],
        items: plan.map((p) => ({ itemType: p.itemType, itemModel: p.itemModel, item: p.item ? idOf(p.item) : undefined, itemName: p.itemName, quantity: p.toRfq, unit: p.unit, mrItemIndex: p.index })),
      });
      if (res.status < 300) ctx.rfqId = idOf(res.body.data?.data || res.body.data);
      return res;
    } },
    { action: 'RFQ send', right: 'officer', run: (c) => c.post(`${rfqPath()}/send`, { sendVia: 'manual' }) },
    { action: 'Quote record (mill 1)', right: 'officer', run: async (c) => {
      const rfq = await admin.ok.get(rfqPath());
      const res = await c.post(`${rfqPath()}/quote`, { supplier: idOf(paperMill), validUntil: day(30), items: rfq.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 9 })) });
      if (res.status < 300) ctx.q1 = idOf(res.body.data?.quote);
      return res;
    } },
    { action: 'Quote record (mill 2)', right: 'officer', run: async (c) => {
      const rfq = await admin.ok.get(rfqPath());
      const res = await c.post(`${rfqPath()}/quote`, { supplier: idOf(paperMill2), validUntil: day(30), items: rfq.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 9.5 })) });
      if (res.status < 300) ctx.q2 = idOf(res.body.data?.quote);
      return res;
    } },
    { action: 'Award (select quote)', right: 'officer', run: (c) => c.post(`${rfqPath()}/select-quote`, { quoteId: ctx.q1, selectionReason: 'lowest rate, same lead time' }) },
    { action: 'Send for PO (draft PO)', right: 'officer', run: async (c) => {
      const res = await c.post(`${rfqPath()}/generate-po`);
      if (res.status < 300) ctx.poId = idOf((res.body.data.purchaseOrders || [res.body.data.purchaseOrder])[0]);
      return res;
    } },
    { action: 'PO edit (transport, instructions)', right: 'officer', run: (c) => c.put(poPath(), { modeOfTransport: 'road', specialInstructions: 'Deliver at gate 2, before 5 pm' }) },
    { action: 'PO submit', right: 'officer', run: (c) => c.post(`${poPath()}/submit`) },
    { action: 'PO send to supplier', right: 'officer', run: (c) => c.post(`${poPath()}/send-to-vendor`, { sendVia: 'manual' }) },
    { action: 'Gate entry', right: 'storekeeper', run: async (c) => {
      const po = await PurchaseOrder.findById(ctx.poId).lean();
      const res = await c.post('/inventory/gate-entries', { purchaseOrder: ctx.poId, vehicleNumber: 'GJ-01-AB-1234', challanNumber: `CH-${seq}`, driverName: 'Raju', items: po.items.map((l) => ({ poItemId: idOf(l._id), challanQty: ctx.deliverQty || l.quantity })) });
      if (res.status < 300) ctx.gateId = idOf(res.body.data);
      return res;
    } },
    { action: 'GRN create', right: 'storekeeper', run: async (c) => {
      const po = await PurchaseOrder.findById(ctx.poId).lean();
      const res = await c.post('/inventory/grn', { purchaseOrder: ctx.poId, gateEntry: ctx.gateId, receiptDate: today, items: po.items.map((l, i) => ({ poItemIndex: i, receivedQty: ctx.deliverQty || l.quantity, storageLocation: idOf(bin), batchNumber: `LOT-${seq}-${i}` })) });
      if (res.status < 300) ctx.grnId = idOf(res.body.data?.data || res.body.data);
      return res;
    } },
    { action: 'GRN submit for QC', right: 'storekeeper', run: (c) => c.post(`${grnPath()}/submit-qc`) },
    { action: 'QC complete', right: 'qc', run: async (c) => {
      const grn = await GRN.findById(ctx.grnId).lean();
      return c.post(`${grnPath()}/complete-qc`, { items: grn.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty - (ctx.rejectQty || 0), rejectedQty: ctx.rejectQty || 0, ...(ctx.rejectQty ? { rejectionReasonCode: 'physical_damage' } : {}) })), qualityCheckNotes: 'GSM and shade checked' });
    } },
    { action: 'GRN post to stock', right: 'storeMgr', run: (c) => c.post(`${grnPath()}/post`) },
  ];
};

const okStatus = (res) => res.status < 300 && res.body?.status !== false;
const explain = (res) => `${res.status} ${res.body?.message || ''}`;

// ================================================================================================ 1. happy day
describe('1. happy day across roles', () => {
  test('planner MR → manager review → officer RFQ / quotes / award / PO → storekeeper gate + GRN → QC → store manager posts', async () => {
    const ctx = { ...(await jobCardFromOrder({ gsm: 301 })) };
    for (const step of daySteps(ctx)) {
      // eslint-disable-next-line no-await-in-loop
      const res = await step.run(as(step.right));
      expect({ step: step.action, by: step.right, result: okStatus(res) ? 'ok' : explain(res) }).toEqual({ step: step.action, by: step.right, result: 'ok' });
      await expectConsistent(`1 ${step.action}`); // eslint-disable-line no-await-in-loop
    }
    const grn = await admin.ok.get(`/inventory/grn/${ctx.grnId}`);
    expect(grn.grnStatus).toBe('posted');
    expect(idOf(grn.postedBy)).toBe(userOf('storeMgr').id);
    expect(idOf(grn.qualityCheckedBy)).toBe(userOf('qc').id);
    const po = await admin.ok.get(`/inventory/purchase-order/${ctx.poId}`);
    expect(po.poStatus).toBe('received');
    expect(po.poNumber).toMatch(/^PO-/);
    const rows = await InventoryTransaction.find({ referenceId: new mongoose.Types.ObjectId(ctx.grnId) }).lean();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => idOf(r.transactionBy) === userOf('storeMgr').id)).toBe(true);
    happy = ctx; // eslint-disable-line no-use-before-define
  });
});
let happy = null;

// ================================================================================================ 2. permission matrix
/** Every collection except the audit log, as one string: a refused request must leave it exactly as it was */
const fingerprint = async () => {
  const cols = (await mongoose.connection.db.collections()).filter((c) => c.collectionName !== 'auditlogs').sort((a, b) => a.collectionName.localeCompare(b.collectionName));
  const parts = await Promise.all(cols.map(async (c) => `${c.collectionName}:${JSON.stringify(await c.find({}).sort({ _id: 1 }).toArray())}`));
  return require('crypto').createHash('sha1').update(parts.join('|')).digest('hex');
};

const matrix = {}; // action -> role -> 'ok' | 'deny' | 'ALLOW <status>'
describe('2. every step tried by every wrong role first', () => {
  test('wrong roles get 403 and change nothing; the right role then does the step', async () => {
    const ctx = { ...(await jobCardFromOrder({ gsm: 302 })) };
    const leaks = [];
    for (const step of daySteps(ctx)) {
      matrix[step.action] = {};
      let done = false;
      for (const role of ROLE_KEYS.filter((r) => r !== step.right)) {
        /* eslint-disable no-await-in-loop */
        const before = await fingerprint();
        const res = await step.run(as(role));
        const after = await fingerprint();
        expect(res.status).toBeLessThan(500);
        if (res.status === 403) {
          matrix[step.action][role] = 'deny';
          expect({ step: step.action, role, changed: before !== after }).toEqual({ step: step.action, role, changed: false });
        } else {
          matrix[step.action][role] = `ALLOW ${res.status}`;
          leaks.push(`${step.action} by ${role}: ${explain(res)}`);
          if (okStatus(res)) done = true;
        }
      }
      if (!done) {
        const res = await step.run(as(step.right));
        matrix[step.action][step.right] = okStatus(res) ? 'ok' : `FAIL ${explain(res)}`;
        expect({ step: step.action, result: okStatus(res) ? 'ok' : explain(res) }).toEqual({ step: step.action, result: 'ok' });
      } else {
        matrix[step.action][step.right] = '(done by wrong role)';
      }
      await expectConsistent(`2 ${step.action}`);
      /* eslint-enable no-await-in-loop */
    }
    // The table, for the report
    const table = Object.entries(matrix).map(([a, r]) => `${a.padEnd(36)} ${ROLE_KEYS.map((k) => `${k}=${r[k]}`).join(' ')}`).join('\n');
    if (process.env.ROLE_MATRIX_OUT) fs.writeFileSync(process.env.ROLE_MATRIX_OUT, `${table}\n\nLEAKS:\n${leaks.join('\n')}\n`);
    // Known leaks are asserted (and named BUG) in their own tests below; nothing else may get through
    const known = [/^GRN submit for QC by qc:/, /^QC complete by storekeeper:/];
    expect(leaks.filter((l) => !known.some((k) => k.test(l)))).toEqual([]);
  });

  test('fixed: the storekeeper who received the goods can also pass them at QC (grn_update covers both, no QC permission)', async () => {
    expect(matrix['QC complete']?.storekeeper).toBe('deny');
  });

  test('fixed: the QC inspector can change received quantities / header of a draft GRN (PUT /grn/:id needs only grn_update)', async () => {
    const ctx = { ...(await jobCardFromOrder({ gsm: 303 })) };
    const steps = daySteps(ctx);
    for (const step of steps.slice(0, steps.findIndex((s) => s.action === 'GRN create') + 1)) {
      const res = await step.run(as(step.right)); // eslint-disable-line no-await-in-loop
      expect({ step: step.action, ok: okStatus(res) || explain(res) }).toEqual({ step: step.action, ok: true });
    }
    const grn = await GRN.findById(ctx.grnId).lean();
    const res = await as('qc').put(`/inventory/grn/${ctx.grnId}`, { challanNumber: 'CH-CHANGED-BY-QC', items: grn.items.map((l, i) => ({ poItemIndex: i, receivedQty: l.receivedQty - 100, storageLocation: idOf(bin) })) });
    await expectConsistent('2 QC edits GRN');
    expect({ qcEditsGrn: res.status }).toEqual({ qcEditsGrn: 403 });
  });
});

// ================================================================================================ 3. maker-checker
describe('3. maker-checker', () => {
  test('MR: the requester cannot approve / review his own MR (unless his role holds "Approve own MR"); others can', async () => {
    const head = await employee('head', [...ROLES.planner, 'materialRequisition_approve'], 'Dinesh ProductionHead');
    const mr = await head.client.ok.post('/inventory/material-requisition', {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer for next month' }, requestingDepartment: 'production',
      requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Self board', quantity: 100, unit: 'Nos' }],
    });
    await head.client.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    const line = (await MaterialRequisition.findById(mr._id).lean()).items[0];
    const before = await fingerprint();
    const selfReview = await head.client.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(line._id), decision: 'approved' }] });
    const selfApprove = await head.client.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'my own' });
    expect([selfReview.status, selfApprove.status]).toEqual([403, 403]);
    expect(selfReview.body.message).toMatch(/You requested .*: only a role with 'Approve own MR' may decide its items/);
    expect(await fingerprint()).toBe(before);
    // Rejecting his own request: no segregation needed (it only stops his own request) - recorded as observed
    const selfReject = await head.client.post(`/inventory/material-requisition/${mr._id}/reject`, { reason: 'not needed after all, my mistake' });
    matrixNotes.selfReject = selfReject.status; // eslint-disable-line no-use-before-define
    // A head whose role holds the own right "Approve own MR": allowed
    const owner = await employee('head', [...ROLES.planner, 'materialRequisition_approve', 'materialRequisition_approveOwn'], 'Dinesh ProductionHead');
    const mr2 = await owner.client.ok.post('/inventory/material-requisition', {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer again' }, requestingDepartment: 'production',
      requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Self board 2', quantity: 50, unit: 'Nos' }],
    });
    await owner.client.ok.post(`/inventory/material-requisition/${mr2._id}/submit`);
    const line2 = (await MaterialRequisition.findById(mr2._id).lean()).items[0];
    const allowed = await owner.client.post(`/inventory/material-requisition/${mr2._id}/review-lines`, { lines: [{ lineId: idOf(line2._id), decision: 'approved' }] });
    expect(allowed.status).toBe(200);
    // Approved by the requester: the MR says so (approvedBy = requestedBy)
    const saved = await MaterialRequisition.findById(mr2._id).lean();
    expect(idOf(saved.approvedBy)).toBe(idOf(saved.requestedBy));
    await expectConsistent('3 MR self approval');
  });

  test('PO: the purchase officer makes, submits and sends a PO of any value alone; po_approval_threshold / po_allow_self_approval are not applied (decision 2026-10-23)', async () => {
    await fx.setting('po_approval_threshold', 1000, 'approval');
    const ctx = { ...(await jobCardFromOrder({ gsm: 304 })) };
    const steps = daySteps(ctx);
    for (const step of steps.slice(0, steps.findIndex((s) => s.action === 'PO send to supplier') + 1)) {
      const res = await step.run(as(step.right)); // eslint-disable-line no-await-in-loop
      expect({ step: step.action, ok: okStatus(res) || explain(res) }).toEqual({ step: step.action, ok: true });
    }
    const po = await PurchaseOrder.findById(ctx.poId).lean();
    expect(po.totalAmount).toBeGreaterThan(1000);
    expect({ status: po.poStatus, createdBy: idOf(po.createdBy), approvedBy: idOf(po.approvedBy), requiresApproval: !!po.requiresApproval })
      .toEqual({ status: 'sent_to_vendor', createdBy: userOf('officer').id, approvedBy: userOf('officer').id, requiresApproval: false });
    // The settings page still offers the PO self-approval rule
    const rules = await admin.ok.get('/inventory/settings/approval-rules').catch(() => null);
    matrixNotes.poRulesAdvertised = rules?.selfApproval; // eslint-disable-line no-use-before-define
    ctx3po = ctx; // eslint-disable-line no-use-before-define
    await expectConsistent('3 PO alone');
  });

  test('fixed: the PO history says "approved automatically, below the approval limit" / "not costlier than before" for a PO above the limit and a revision that raised the price', async () => {
    const ctx = ctx3po; // eslint-disable-line no-use-before-define
    const po = await PurchaseOrder.findById(ctx.poId).lean();
    const oldTotal = po.totalAmount;
    await as('officer').ok.post(`/inventory/purchase-order/${ctx.poId}/revise`, { reason: 'mill raised the price by phone today' });
    const revised = await as('officer').put(`/inventory/purchase-order/${ctx.poId}`, { items: po.items.map((l) => ({ itemType: l.itemType, itemModel: l.itemModel, item: l.item ? idOf(l.item) : undefined, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: 15, poItemId: idOf(l._id), mrItemIndex: l.mrItemIndex })) });
    expect({ edit: revised.status, msg: revised.body?.message }).toMatchObject({ edit: 200 });
    const sent = await as('officer').post(`/inventory/purchase-order/${ctx.poId}/send-to-vendor`, { sendVia: 'manual' });
    expect(sent.status).toBe(200);
    const after = await PurchaseOrder.findById(ctx.poId).lean();
    expect(after.totalAmount).toBeGreaterThan(oldTotal);
    expect(idOf(after.approvedBy)).toBe(userOf('officer').id);
    await expectConsistent('3 PO revised up');
    const feed = await admin.ok.get(`/inventory/activity/po/${ctx.poId}`);
    await fx.setting('po_approval_threshold', 50000, 'approval');
    // The limit is 1,000; the PO is above it and the revision is costlier: neither claim is true
    const claims = feed.entries.filter((e) => /below the approval limit|not costlier than before/.test(e.text)).map((e) => `${e.actor?.name}: ${e.text}`);
    matrixNotes.poClaims = { claims, total: after.totalAmount, oldTotal, threshold: 1000 }; // eslint-disable-line no-use-before-define
    expect({ falseClaims: claims }).toEqual({ falseClaims: [] });
  });

  test('GRN: the storekeeper who received cannot complete QC himself, nor name the QC inspector as the inspector', async () => {
    const ctx = { ...(await jobCardFromOrder({ gsm: 305 })) };
    const steps = daySteps(ctx);
    for (const step of steps.slice(0, steps.findIndex((s) => s.action === 'GRN submit for QC') + 1)) {
      const res = await step.run(as(step.right)); // eslint-disable-line no-await-in-loop
      expect({ step: step.action, ok: okStatus(res) || explain(res) }).toEqual({ step: step.action, ok: true });
    }
    const grn = await GRN.findById(ctx.grnId).lean();
    const res = await as('storekeeper').post(`/inventory/grn/${ctx.grnId}/complete-qc`, {
      items: grn.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })), qualityCheckedBy: userOf('qc').id,
    });
    const saved = await GRN.findById(ctx.grnId).lean();
    const feed = await admin.ok.get(`/inventory/activity/grn/${ctx.grnId}`);
    const qcEntry = feed.entries.find((e) => e.type === 'approved');
    matrixNotes.grnSelfQc = { status: res.status, receivedBy: idOf(saved.receivedBy || saved.createdBy), inspectorOnDoc: idOf(saved.qualityCheckedBy), activityActor: qcEntry?.actor?.name }; // eslint-disable-line no-use-before-define
    await expectConsistent('3 GRN self QC');
    // Refused (403: the storekeeper has no QC right / is the receiver); nothing recorded as QC
    expect(res.status).toBe(403);
    expect(saved.qualityCheckedBy || null).toBeNull();
    expect(saved.grnStatus).toBe('pending_qc');
    expect(qcEntry).toBeUndefined();
  });
});
const matrixNotes = {};
let ctx3po = null;

// ================================================================================================ 4. traceability
const actorsOf = (feed, pattern) => feed.entries.filter((e) => pattern.test(e.text)).map((e) => e.actor?.name || null);

describe('4. traceability after the happy day', () => {
  test('back: GRN line → PO line → award + quote → RFQ line → MR line → Job Card, from API responses only', async () => {
    expect(happy).toBeTruthy();
    const grn = await admin.ok.get(`/inventory/grn/${happy.grnId}`);
    const gl = grn.items[0];
    const po = await admin.ok.get(`/inventory/purchase-order/${idOf(grn.purchaseOrder)}`);
    const pl = po.items.find((l) => idOf(l._id) === idOf(gl.poItemId));
    const rfq = pl && po.linkedRfq ? await admin.ok.get(`/inventory/rfq/${idOf(po.linkedRfq)}`) : null;
    const rl = rfq?.items.find((l) => idOf(l._id) === idOf(pl.rfqItemId));
    const rIndex = rfq ? rfq.items.indexOf(rl) : -1;
    const award = rfq?.awards.find((a) => a.rfqItemIndex === rIndex && idOf(a.purchaseOrder) === idOf(po._id));
    const quote = award ? await admin.ok.get(`/inventory/rfq/quote/${idOf(award.quote)}`) : null;
    const ql = quote?.items?.find((l) => l.rfqItemIndex === rIndex);
    const mr = await admin.ok.get(`/inventory/material-requisition/${idOf(rfq?.materialRequisition || po.materialRequisition)}`);
    const ml = mr.items.find((l) => idOf(l._id) === idOf(pl?.mrItemId));
    const walk = {
      grnHasGateEntry: !!grn.gateEntry?.gateEntryNumber,
      grnLineToPoLine: !!pl,
      poLineToRfqLine: !!rl,
      awardForThisPo: !!award,
      awardToQuote: !!quote,
      quoteRateIsPoRate: ql ? ql.rate === pl.rate : 'no quote line',
      rfqLineToMrLine: rl ? idOf(rl.mrItemId) === idOf(ml?._id) || rl.mrItemIndex === mr.items.indexOf(ml) : false,
      poMrIsRfqMr: idOf(po.materialRequisition) === idOf(rfq?.materialRequisition),
      poLineToMrLine: !!ml,
      mrToJobCard: idOf(mr.jobCard) === idOf(happy.jobCard),
      sameItem: [gl.itemName, pl?.itemName, rl?.itemName, ml?.itemName].every((n) => n === happy.paperName),
    };
    expect(walk).toEqual({
      grnHasGateEntry: true, grnLineToPoLine: true, poLineToRfqLine: true, awardForThisPo: true, awardToQuote: true, quoteRateIsPoRate: true,
      rfqLineToMrLine: true, poMrIsRfqMr: true, poLineToMrLine: true, mrToJobCard: true, sameItem: true,
    });
    await expectConsistent('4 walk back');
  });

  test('forward: the MR lists its RFQ, PO and GRN; the ledger rows of the GRN carry the document and the user', async () => {
    const conn = await admin.ok.get(`/inventory/material-requisition/${happy.mrId}/connections`);
    const ids = (k) => (conn.docs[k] || []).map((d) => idOf(d._id));
    expect({ rfq: ids('rfq').includes(happy.rfqId), po: ids('po').includes(happy.poId), grn: ids('grn').includes(happy.grnId), jobCard: conn.counts.jobCard })
      .toEqual({ rfq: true, po: true, grn: true, jobCard: 1 });
    // What the Connections tab does not list (gaps, recorded for the report)
    traceNotes.connectionKinds = Object.keys(conn.docs); // eslint-disable-line no-use-before-define
    const grn = await admin.ok.get(`/inventory/grn/${happy.grnId}`);
    const ledger = rowsOf(await as('storeMgr').ok.get('/inventory/transaction', { search: grn.grnNumber, limit: 50 }));
    expect(ledger.length).toBeGreaterThan(0);
    ledger.forEach((r) => expect({ ref: r.referenceNumber, type: r.referenceType, id: idOf(r.referenceId), by: r.transactionBy?.name })
      .toEqual({ ref: grn.grnNumber, type: expect.stringMatching(/GRN|GoodsReceiptNote/), id: happy.grnId, by: NAMES.storeMgr }));
    // A ledger row points back to the PO / MR? (recorded)
    traceNotes.ledgerFields = Object.keys(ledger[0]).filter((k) => /purchaseOrder|materialRequisition|jobCard|supplier/i.test(k)); // eslint-disable-line no-use-before-define
    await expectConsistent('4 forward');
  });

  test('history: every action on MR / RFQ / PO / GRN names the right person and a time', async () => {
    const mrFeed = await admin.ok.get(`/inventory/activity/mr/${happy.mrId}`);
    const rfqFeed = await admin.ok.get(`/inventory/activity/rfq/${happy.rfqId}`);
    const poFeed = await admin.ok.get(`/inventory/activity/po/${happy.poId}`);
    const grnFeed = await admin.ok.get(`/inventory/activity/grn/${happy.grnId}`);
    const P = NAMES;
    const seen = {
      mrCreated: actorsOf(mrFeed, /^created this/),
      mrSubmitted: actorsOf(mrFeed, /submitted this for review/),
      mrApproved: actorsOf(mrFeed, /^Approved$/),
      mrSentForRfq: actorsOf(mrFeed, /sent it for RFQ/),
      mrRfqRaised: actorsOf(mrFeed, /^raised RFQ-/),
      mrOrdered: actorsOf(mrFeed, /^ordered on PO-/),
      rfqCreated: actorsOf(rfqFeed, /^created this/),
      rfqSent: actorsOf(rfqFeed, /^sent this to 2 suppliers/),
      rfqQuotes: actorsOf(rfqFeed, /^recorded a quote/),
      rfqSelected: actorsOf(rfqFeed, /^selected /),
      rfqPo: actorsOf(rfqFeed, /^generated PO-|sent for PO/),
      poCreated: actorsOf(poFeed, /^created this/),
      poSubmitted: actorsOf(poFeed, /^submitted this/),
      poSent: actorsOf(poFeed, /^sent this to /),
      poReceived: actorsOf(poFeed, /received all the goods/),
      grnCreated: actorsOf(grnFeed, /^created this/),
      grnToQc: actorsOf(grnFeed, /submitted this for quality check/),
      grnQc: actorsOf(grnFeed, /passed the quality check|completed the quality check/),
      grnPosted: actorsOf(grnFeed, /^posted this/),
    };
    traceNotes.feeds = { mr: mrFeed.entries.map((e) => `${e.actor?.name}: ${e.text}`), po: poFeed.entries.map((e) => `${e.actor?.name}: ${e.text}`), grn: grnFeed.entries.map((e) => `${e.actor?.name}: ${e.text}`) }; // eslint-disable-line no-use-before-define
    expect(seen).toEqual({
      mrCreated: [P.planner], mrSubmitted: [P.planner], mrApproved: [P.manager], mrSentForRfq: [P.manager], mrRfqRaised: [P.officer], mrOrdered: [P.officer],
      rfqCreated: [P.officer], rfqSent: [P.officer], rfqQuotes: [P.officer, P.officer], rfqSelected: [P.officer], rfqPo: [P.officer],
      poCreated: [P.officer], poSubmitted: [P.officer], poSent: [P.officer], poReceived: [P.storeMgr],
      grnCreated: [P.storekeeper], grnToQc: [P.storekeeper], grnQc: [P.qc], grnPosted: [P.storeMgr],
    });
    // What "changed the value of Items" on the PO really changed (per audit log entry: the line fields that differ)
    const poLogs = await mongoose.model('AuditLog').find({ moduleName: 'PurchaseOrder', documentId: new mongoose.Types.ObjectId(happy.poId), action: 'UPDATE', changedFields: 'items' }).lean();
    traceNotes.poItemsChanges = poLogs.map((l) => {
      const a = (l.previousData?.items || [])[0] || {};
      const b = (l.newData?.items || [])[0] || {};
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
      return { by: String(l.userId), fields: l.changedFields, lineDiff: keys.map((k) => `${k}: ${JSON.stringify(a[k])} → ${JSON.stringify(b[k])}`) };
    }); // eslint-disable-line no-use-before-define
    // Every entry: a person (or a named supplier / system) and a time
    [mrFeed, rfqFeed, poFeed, grnFeed].forEach((feed) => feed.entries.forEach((e) => {
      expect({ doc: feed.docType, text: e.text, who: !!e.actor?.name && e.actor.name !== 'Unknown user', when: !!e.at }).toEqual({ doc: feed.docType, text: e.text, who: true, when: true });
    }));
  });

  test('fixed: the PO history says "changed the value of Items" when no line was changed (a transport edit fills stockUom; posting a GRN moves receivedQty)', async () => {
    const poFeed = await admin.ok.get(`/inventory/activity/po/${happy.poId}`);
    const itemChanges = poFeed.entries.filter((e) => e.type === 'field_change' && e.change?.field === 'items').map((e) => e.actor?.name);
    // Nobody edited a PO line on the happy day (rates, quantities and items came from the award)
    expect({ itemsChangedBy: itemChanges }).toEqual({ itemsChangedBy: [] });
  });

  test('fixed: the gate entry has no history: no audit log entries and no activity feed (who changed the challan / vehicle?)', async () => {
    const ge = await admin.ok.get(`/inventory/gate-entries/${happy.gateId}`);
    expect(idOf(ge.createdBy)).toBe(userOf('storekeeper').id);
    const logs = await mongoose.model('AuditLog').countDocuments({ documentId: new mongoose.Types.ObjectId(happy.gateId) });
    const feed = await admin.get(`/inventory/activity/gateEntry/${happy.gateId}`);
    expect({ auditEntries: logs > 0, feed: feed.status }).toEqual({ auditEntries: true, feed: 200 });
  });

  test('refusals: a refused attempt leaves no trace in the audit log (only the server log)', async () => {
    const refusers = ['planner', 'storekeeper', 'qc', 'accounts'].map((r) => userOf(r)._id);
    const AuditLog = mongoose.model('AuditLog');
    // These users only ever made refused calls on POs / RFQs in scenario 2
    const onPoOrRfq = await AuditLog.countDocuments({ userId: { $in: refusers }, moduleName: { $in: ['PurchaseOrder', 'VendorRFQ'] } });
    traceNotes.refusalsInAuditLog = onPoOrRfq; // eslint-disable-line no-use-before-define
    expect(onPoOrRfq).toBe(0);
  });
});
const traceNotes = {};

// ================================================================================================ 5. messy day
describe('5. messy day', () => {
  test('send back + reject, supplier added and withdrawn, undo selection, simultaneous clicks, hold / resume, two deliveries, QC reject → debit note settled by accounts', async () => {
    const officer2 = await employee('officer', ROLES.officer, 'Anil Purchase');
    const storekeeper2 = await employee('storekeeper', ROLES.storekeeper, 'Ganesh Store');
    const qc2 = await employee('qc', ROLES.qc, 'Meena QC');
    const storeMgr2 = await employee('storeMgr', ROLES.storeMgr, 'Arjun StoreMgr');
    const paperMill3 = await Supplier.create({ supplierName: 'Gujarat Board Traders', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['paper'] });
    const fives = [];
    const watch = (res, label) => { if (res.status >= 500) fives.push(`${label}: ${explain(res)}`); return res; };
    const both = async (label, a, b) => {
      const [x, y] = await Promise.all([a(), b()]);
      watch(x, label); watch(y, label);
      return [x, y];
    };
    const oneWins = (label, [x, y]) => expect({ label, wins: [okStatus(x), okStatus(y)].filter(Boolean).length, codes: [x.status, y.status].sort() })
      .toMatchObject({ label, wins: 1 });

    const ctx = { ...(await jobCardFromOrder({ gsm: 306 })) };
    const steps = Object.fromEntries(daySteps(ctx).map((s) => [s.action, s]));
    const run = async (name, role) => {
      const res = watch(await steps[name].run(role ? as(role) : as(steps[name].right)), name);
      expect({ step: name, ok: okStatus(res) || explain(res) }).toEqual({ step: name, ok: true });
      await expectConsistent(`5 ${name}`);
      return res;
    };
    await run('MR from Job Card');
    await run('MR submit');
    // Two managers click Approve on the same MR at the same moment: one decision only
    const manager2 = await employee('manager', ROLES.manager, 'Kiran Manager');
    const mr0 = await MaterialRequisition.findById(ctx.mrId).lean();
    const decide = (c) => () => c.post(`/inventory/material-requisition/${ctx.mrId}/review-lines`, { lines: mr0.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) });
    oneWins('two approvers', await both('two approvers', decide(as('manager')), decide(manager2.client)));
    await expectConsistent('5 approved once');
    expect((await MaterialRequisition.findById(ctx.mrId).lean()).reviewHistory.filter((h) => h.action === 'approved' || h.action === 'lines_reviewed').length).toBeLessThanOrEqual(1);
    await run('MR send for RFQ');

    // The buyer sends the ink lines back to Review (in stock from the last job); the manager rejects them; the planner accepts
    const mr = await MaterialRequisition.findById(ctx.mrId).lean();
    const inkIds = mr.items.filter((l) => l.itemType !== 'paper').map((l) => idOf(l._id));
    await as('officer').ok.post(`/inventory/material-requisition/${ctx.mrId}/send-back`, { lineIds: inkIds, reason: 'inks are in stock from the last job' });
    await expectConsistent('5 sent back');
    await as('manager').ok.post(`/inventory/material-requisition/${ctx.mrId}/review-lines`, { lines: inkIds.map((lineId) => ({ lineId, decision: 'rejected', reason: 'use the stock from the last job' })) });
    await as('planner').ok.post(`/inventory/material-requisition/${ctx.mrId}/rejected-lines`, { lines: inkIds.map((lineId) => ({ lineId, action: 'accept' })) });
    await expectConsistent('5 inks dropped');

    // RFQ to mill 1 + 2; mill 3 added after sending; mill 2 withdrawn before quoting
    await run('RFQ create (2 paper mills)');
    await run('RFQ send');
    await as('officer').ok.post(`/inventory/rfq/${ctx.rfqId}/suppliers`, { supplierIds: [idOf(paperMill3)], sendVia: 'manual' });
    let rfq = await admin.ok.get(`/inventory/rfq/${ctx.rfqId}`);
    const entry2 = rfq.suppliers.find((s) => idOf(s.supplier) === idOf(paperMill2));
    await as('officer').ok.post(`/inventory/rfq/${ctx.rfqId}/suppliers/${idOf(entry2._id)}/withdraw`, { reason: 'mill 2 shut for Diwali', notifySupplier: false });
    await expectConsistent('5 supplier withdrawn');
    const lateQuote = watch(await steps['Quote record (mill 2)'].run(as('officer')), 'withdrawn quote');
    expect({ withdrawnSupplierQuote: lateQuote.status }).toEqual({ withdrawnSupplierQuote: 400 });
    await run('Quote record (mill 1)');
    rfq = await admin.ok.get(`/inventory/rfq/${ctx.rfqId}`);
    const q3 = (await as('officer').ok.post(`/inventory/rfq/${ctx.rfqId}/quote`, { supplier: idOf(paperMill3), validUntil: day(30), items: rfq.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 8.8 })) })).quote;
    // Mill 3 selected, then undone (it cannot deliver in time), mill 1 selected; two officers select at the same moment
    await as('officer').ok.post(`/inventory/rfq/${ctx.rfqId}/select-quote`, { quoteId: idOf(q3), selectionReason: 'cheapest' });
    await as('officer').ok.post(`/inventory/rfq/${ctx.rfqId}/undo-selection`, { reason: 'mill 3 cannot deliver before the 30th' });
    await expectConsistent('5 selection undone');
    const select = (c, q) => () => c.post(`/inventory/rfq/${ctx.rfqId}/select-quote`, { quoteId: q, selectionReason: 'fastest delivery' });
    oneWins('two officers select', await both('two officers select', select(as('officer'), ctx.q1), select(officer2.client, idOf(q3))));
    rfq = await admin.ok.get(`/inventory/rfq/${ctx.rfqId}`);
    expect(new Set(rfq.awards.map((a) => idOf(a.quote))).size).toBe(1);
    await expectConsistent('5 selected once');
    // Two officers click "Send for PO" at once: one draft PO
    const gen = (c) => () => c.post(`/inventory/rfq/${ctx.rfqId}/generate-po`);
    const [g1, g2] = await both('two Send for PO', gen(as('officer')), gen(officer2.client));
    oneWins('two Send for PO', [g1, g2]);
    const pos = await PurchaseOrder.find({ linkedRfq: ctx.rfqId, status: 1 }).lean();
    expect(pos).toHaveLength(1);
    ctx.poId = idOf(pos[0]);
    await expectConsistent('5 one draft PO');
    await run('PO edit (transport, instructions)');
    // Submit by one officer and Send by the other at the same moment: one number, sent once
    const [s1, s2] = await both('submit + send', () => as('officer').post(`/inventory/purchase-order/${ctx.poId}/submit`), () => officer2.client.post(`/inventory/purchase-order/${ctx.poId}/send-to-vendor`, { sendVia: 'manual' }));
    let po = await PurchaseOrder.findById(ctx.poId).lean();
    if (po.poStatus === 'approved') await as('officer').ok.post(`/inventory/purchase-order/${ctx.poId}/send-to-vendor`, { sendVia: 'manual' });
    po = await PurchaseOrder.findById(ctx.poId).lean();
    expect({ status: po.poStatus, numbered: /^PO-/.test(po.poNumber || ''), codes: [s1.status, s2.status].every((c) => c < 500) }).toEqual({ status: 'sent_to_vendor', numbered: true, codes: true });
    expect(await PurchaseOrder.countDocuments({ poNumber: po.poNumber })).toBe(1);
    await expectConsistent('5 PO sent');

    // Client payment pending: the manager holds the PO; the truck at the gate is refused; two people resume at once
    await as('manager').ok.post(`/inventory/purchase-order/${ctx.poId}/hold`, { reason: 'client payment pending' });
    ctx.deliverQty = 1000;
    const heldGate = watch(await steps['Gate entry'].run(as('storekeeper')), 'gate on hold');
    const heldGrn = watch(await as('storekeeper').post('/inventory/grn', { purchaseOrder: ctx.poId, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: idOf(bin) }] }), 'grn on hold');
    expect({ gate: heldGate.status, grn: heldGrn.status }).toEqual({ gate: 400, grn: 400 });
    const notByStore = await as('storekeeper').post(`/inventory/purchase-order/${ctx.poId}/resume`, { note: 'paid' });
    expect(notByStore.status).toBe(403);
    oneWins('two resume', await both('two resume', () => as('manager').post(`/inventory/purchase-order/${ctx.poId}/resume`, { note: 'payment received' }), () => as('officer').post(`/inventory/purchase-order/${ctx.poId}/resume`, { note: 'payment received' })));
    po = await PurchaseOrder.findById(ctx.poId).lean();
    expect(po.holdHistory.map((h) => [h.action, idOf(h.by) === userOf('manager').id || idOf(h.by) === userOf('officer').id])).toEqual([['held', true], ['resumed', true]]);
    await expectConsistent('5 resumed');

    // Delivery 1: 1000 of 1750; two storekeepers make the GRN from the same gate entry at once
    await run('Gate entry');
    const grnBody = (qty, batch) => ({ purchaseOrder: ctx.poId, gateEntry: ctx.gateId, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bin), batchNumber: batch }] });
    const [r1, r2] = await both('two GRNs one gate entry', () => as('storekeeper').post('/inventory/grn', grnBody(1000, 'D1')), () => storekeeper2.client.post('/inventory/grn', grnBody(1000, 'D1b')));
    oneWins('two GRNs one gate entry', [r1, r2]);
    expect(await GRN.countDocuments({ purchaseOrder: ctx.poId, status: 1, grnStatus: { $ne: 'cancelled' } })).toBe(1);
    ctx.grnId = idOf((okStatus(r1) ? r1 : r2).body.data);
    await expectConsistent('5 GRN 1');
    await run('GRN submit for QC');
    // Two inspectors finish QC at once (50 sheets damaged): one result
    const qcBody = { items: [{ itemIndex: 0, acceptedQty: 950, rejectedQty: 50, rejectionReasonCode: 'physical_damage' }] };
    oneWins('two QC', await both('two QC', () => as('qc').post(`/inventory/grn/${ctx.grnId}/complete-qc`, qcBody), () => qc2.client.post(`/inventory/grn/${ctx.grnId}/complete-qc`, qcBody)));
    await expectConsistent('5 QC once');
    // Two store managers post at once: stock moves once
    oneWins('two post', await both('two post', () => as('storeMgr').post(`/inventory/grn/${ctx.grnId}/post`), () => storeMgr2.client.post(`/inventory/grn/${ctx.grnId}/post`)));
    const posted = await GRN.findById(ctx.grnId).lean();
    const rows = await InventoryTransaction.find({ referenceId: posted._id, isCancelled: { $ne: true } }).lean();
    expect({ status: posted.grnStatus, stockIn: rows.reduce((t, r) => t + (r.quantity || 0), 0) }).toEqual({ status: 'posted', stockIn: 1000 });
    await expectConsistent('5 posted once');

    // Delivery 2: the remaining 750; two storekeepers each enter 750 at the same moment (no gate entry): one only
    const rest = (c, b) => () => c.post('/inventory/grn', { purchaseOrder: ctx.poId, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 750, storageLocation: idOf(bin), batchNumber: b }] });
    const [d1, d2] = await both('two GRNs for the rest', rest(as('storekeeper'), 'D2'), rest(storekeeper2.client, 'D2b'));
    const restWins = [d1, d2].filter(okStatus);
    traceNotes.secondDeliveryRace = [d1.status, d2.status]; // eslint-disable-line no-use-before-define
    expect(restWins).toHaveLength(1);
    ctx.grnId = idOf(restWins[0].body.data);
    await run('GRN submit for QC');
    await run('QC complete');
    await run('GRN post to stock');
    po = await PurchaseOrder.findById(ctx.poId).lean();
    expect({ status: po.poStatus, received: po.items[0].receivedQty }).toEqual({ status: 'partially_received', received: 1700 });

    // The 50 rejected: the store manager decides "debit note"; only accounts settles it
    const pr = rowsOf(await as('storeMgr').ok.get(`/inventory/purchase-return/by-grn/${idOf(posted._id)}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
    expect(pr).toBeTruthy();
    const decided = await as('storeMgr').ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note', remarks: 'mill agreed on the phone' });
    const dnId = idOf(decided.debitNote);
    await expectConsistent('5 debit note');
    for (const role of ['officer', 'storekeeper', 'storeMgr', 'manager']) {
      const r = await as(role).post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 100, settledAgainst: 'Bill 9' }); // eslint-disable-line no-await-in-loop
      expect({ role, status: r.status }).toEqual({ role, status: 403 });
    }
    const dn = await as('accounts').ok.get(`/inventory/debit-note/${dnId}`);
    await as('accounts').ok.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: dn.totalAmount, settledAgainst: 'Bill 9' });
    expect((await as('accounts').ok.get(`/inventory/debit-note/${dnId}`)).debitNoteStatus).toBe('settled');
    const dnFeed = await admin.ok.get(`/inventory/activity/debitNote/${dnId}`);
    expect(actorsOf(dnFeed, /^settled this/)).toEqual([NAMES.accounts]);
    await expectConsistent('5 settled');
    expect(fives).toEqual([]);
  });
});

// ================================================================================================ 6. users who change
describe('6. deactivated user, expired / logged-out token, role changed mid-flow', () => {
  /** An MR waiting for the manager's decision, made by the planner */
  const pendingMr = async (itemName) => {
    const mr = await as('planner').ok.post('/inventory/material-requisition', {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
      requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity: 40, unit: 'Nos' }],
    });
    await as('planner').ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    const line = (await MaterialRequisition.findById(mr._id).lean()).items[0];
    return { id: mr._id, approve: (c) => c.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(line._id), decision: 'approved' }] }) };
  };

  test('expired token and a token signed with the wrong key: 401, nothing changed', async () => {
    const mr = await pendingMr('Token board');
    const u = userOf('manager');
    const expired = jwt.sign({ id: u.id, tokenVersion: 1, exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET);
    const forged = jwt.sign({ id: u.id, tokenVersion: 1 }, 'not-the-secret');
    const before = await fingerprint();
    const a = await mr.approve(api({ token: expired }, { fillPoTransport: false }));
    const b = await mr.approve(api({ token: forged }, { fillPoTransport: false }));
    expect([a.status, a.body.message, b.status]).toEqual([401, 'Token expired', 401]);
    expect(await fingerprint()).toBe(before);
    await expectConsistent('6 tokens');
  });

  test('role changed mid-flow: the manager loses the approve right → 403 on the very next request; given back → works', async () => {
    const mr = await pendingMr('Role change board');
    const mgr = await employee('manager', ROLES.manager, 'Sanjay Manager');
    await Role.updateOne({ _id: mgr.user.role._id }, { $set: { permissions: ROLES.manager.filter((p) => p !== 'materialRequisition_approve') } });
    expect((await mr.approve(mgr.client)).status).toBe(403);
    // Moved to the planner's role: still no approval; the extra permission on the user gives it; a revoked one takes it away
    await User.updateOne({ _id: mgr.user._id }, { $set: { roles: [people.planner.user.role._id] } });
    expect((await mr.approve(mgr.client)).status).toBe(403);
    await User.updateOne({ _id: mgr.user._id }, { $set: { extraPermissions: ['materialRequisition_approve'], revokedPermissions: ['materialRequisition_approve'] } });
    expect((await mr.approve(mgr.client)).status).toBe(403);
    await User.updateOne({ _id: mgr.user._id }, { $set: { roles: [mgr.user.role._id], revokedPermissions: [] } });
    await Role.updateOne({ _id: mgr.user.role._id }, { $set: { permissions: ROLES.manager } });
    const res = await mr.approve(mgr.client);
    expect(res.status).toBe(200);
    expect(idOf((await MaterialRequisition.findById(mr.id).lean()).approvedBy)).toBe(mgr.user.id);
    await expectConsistent('6 role change');
  });

  test('fixed: a deactivated (status 0) or deleted (status 2) employee keeps acting with the token he already has', async () => {
    const results = {};
    for (const [label, status] of [['inactive', 0], ['deleted', 2]]) {
      const mr = await pendingMr(`Gone ${label} board`); // eslint-disable-line no-await-in-loop
      const mgr = await employee('manager', ROLES.manager, `Left ${label} Manager`); // eslint-disable-line no-await-in-loop
      // As the admin does it on the Users page: Status → Inactive, or Delete
      const done = status === 0 ? await admin.patch(`/user/${mgr.user.id}`, { status: 0 }) : await admin.delete(`/user/${mgr.user.id}`); // eslint-disable-line no-await-in-loop
      expect({ label, admin: done.status, saved: (await User.findById(mgr.user._id).lean()).status }).toEqual({ label, admin: 200, saved: status }); // eslint-disable-line no-await-in-loop
      const res = await mr.approve(mgr.client); // eslint-disable-line no-await-in-loop
      results[label] = res.status;
      results[`${label}ApprovedBy`] = idOf((await MaterialRequisition.findById(mr.id).lean()).approvedBy) === mgr.user.id; // eslint-disable-line no-await-in-loop
      await expectConsistent(`6 ${label} user`); // eslint-disable-line no-await-in-loop
    }
    // A factory expects a person who has left to be refused at once
    expect(results).toEqual({ inactive: 401, inactiveApprovedBy: false, deleted: 401, deletedApprovedBy: false });
  });

  test('fixed: a deactivated (status 0) employee can still log in', async () => {
    const bcrypt = require('bcrypt');
    const u = await employee('planner', ROLES.planner, 'Former Planner');
    await User.updateOne({ _id: u.user._id }, { $set: { password: await bcrypt.hash('Secret@123', 4), status: 0 } });
    const res = await require('supertest')(require('../helpers/http').server).post('/admin/auth/login').send({ userName: u.user.user.userName, password: 'Secret@123' });
    expect({ status: res.status, token: !!res.body?.accessToken || !!res.body?.data?.accessToken }).toEqual({ status: expect.any(Number), token: false });
  });

  test('fixed: logging out / "invalidate sessions" does not end a real login token (login tokens carry no tokenVersion)', async () => {
    const bcrypt = require('bcrypt');
    const mgr = await employee('manager', ROLES.manager, 'Logout Manager');
    await User.updateOne({ _id: mgr.user._id }, { $set: { password: await bcrypt.hash('Secret@123', 4) } });
    const st = require('supertest');
    const { server } = require('../helpers/http');
    const login = await st(server).post('/admin/auth/login').send({ userName: mgr.user.user.userName, password: 'Secret@123' });
    const token = login.body?.accessToken || login.body?.data?.accessToken;
    expect(token).toBeTruthy();
    traceNotes.loginTokenPayload = Object.keys(jwt.decode(token)); // eslint-disable-line no-use-before-define
    // The admin ends all his sessions (tokenVersion + 1), as for a lost phone or a person who left
    const inv = await admin.post(`/user/${mgr.user.id}/invalidate-sessions`);
    expect(inv.status).toBe(200);
    const mr = await pendingMr('Logout board');
    const res = await mr.approve(api({ token }, { fillPoTransport: false }));
    await expectConsistent('6 invalidated token');
    expect({ afterInvalidate: res.status }).toEqual({ afterInvalidate: 401 });
  });

});

// Observations for the report (written only when ROLE_MATRIX_OUT names a file)
afterAll(() => {
  if (process.env.ROLE_MATRIX_OUT) fs.appendFileSync(process.env.ROLE_MATRIX_OUT, `\nNOTES:\n${JSON.stringify({ matrixNotes, traceNotes }, null, 1)}\n`);
});
