/**
 * Backend for the browser tests (frontend/e2e, Playwright): the real app on an in-memory replica set, with a
 * known Super Admin, one supplier and a store bin, and a small control server next to it:
 *   GET  /session   -> { token, user, supplier, bin }   (the browser signs in by storing the token)
 *   POST /reset     -> empties the database and seeds again (between test files)
 *   POST /seed-stock { itemName, quantity, rate, unit, batchNumber } -> a stock row in the bin
 *   POST /seed-list-docs { model, field, number, prefix, docs } -> documents in given statuses (list buttons)
 *
 *   E2E_PORT=4104 node scripts/e2e-server.js      (control server on E2E_PORT + 1)
 * Never points at a real database: it ignores MONGO_URI entirely.
 */
require('../__tests__/helpers/env');
// The browser tests run Quotation Review as production does (no settings row: the review is required). The API tests'
// env turns that default off for themselves; the browser server takes the production default back
delete process.env.QUOTATION_REVIEW_DEFAULT;
// The browser tests' frontend runs on its own port: let CORS accept it (config/cors.config.js reads FRONTEND_URL)
process.env.FRONTEND_URL = process.env.FRONTEND_URL || `http://localhost:${Number(process.env.E2E_PORT || 4104) - 1000}`;
// Supplier links point at this server (the portal pages call the API from this origin)
process.env.PUBLIC_APP_URL = `http://localhost:${Number(process.env.E2E_PORT || 4104)}`;
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const db = require('../__tests__/helpers/db');
const fx = require('../__tests__/helpers/fixtures');
const app = require('../app');
const { User, Role } = require('../core/models');
const Supplier = require('../modules/master/models/supplier.model');

const PORT = Number(process.env.E2E_PORT || 4104);
let session = null;

const seed = async () => {
  // The frontend treats exactly the role name "Super Admin" as all permissions (UserContext.isSuperAdmin)
  const role = await Role.create({ roleId: 1, roleName: 'Super Admin', permissions: [], status: 1 });
  const user = await User.create({ name: 'E2E Admin', email: 'e2e@test.local', userName: 'e2e', password: 'x', roles: [role._id], status: 1, tokenVersion: 1 });
  const token = jwt.sign({ id: String(user._id), tokenVersion: 1 }, process.env.JWT_SECRET, { expiresIn: '12h' });
  // A second Super Admin: approvals that the requester may not give themselves
  const approver = await User.create({ name: 'E2E Approver', email: 'approver@test.local', userName: 'approver', password: 'x', roles: [role._id], status: 1, tokenVersion: 1 });
  const approverToken = jwt.sign({ id: String(approver._id), tokenVersion: 1 }, process.env.JWT_SECRET, { expiresIn: '12h' });
  const supplier = await Supplier.create({ supplierName: 'Shree Paper Mart', email: 'supplier@test.local', phoneNo: '9876543210', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  const bin = await fx.location({ fullName: 'Main Store', locationCode: 'MAIN', locationType: 'warehouse' });
  await fx.setting('po_approval_threshold', 1000000, 'procurement');
  session = { token, user: { id: String(user._id), name: user.name }, approver: { id: String(approver._id), name: approver.name, token: approverToken }, supplier: { id: String(supplier._id), name: supplier.supplierName }, bin: { id: String(bin._id), name: bin.fullName } };
  return session;
};

const control = express();
control.use(express.json());
control.get('/session', (req, res) => res.json(session));
control.post('/reset', async (req, res, next) => {
  try { await db.clear(); res.json(await seed()); } catch (e) { next(e); }
});
// Opening stock through the ledger (an opening row), so the stock page, the ledger and the reconcile agree
control.post('/seed-stock', async (req, res, next) => {
  try {
    const { itemName, quantity, rate, unit = 'Kg', batchNumber = 'E2E1', itemType = 'other' } = req.body || {};
    const { postStockMovement } = require('../modules/inventory/services/stockLedger.service');
    const withTransaction = require('../core/utils/withTransaction');
    const key = `e2e-opening:${itemName}:${batchNumber}:${Date.now()}`;
    const { stock } = await withTransaction((txn) => postStockMovement({
      itemType, itemName, itemCode: `E2E-${itemName.replace(/\s+/g, '-').toUpperCase()}`, location: session.bin.id,
      batchNumber, unit, qty: quantity, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'E2E opening',
      idempotencyKey: key, userId: session.user.id, remarks: 'Opening stock for the browser tests',
    }, txn));
    res.json({ id: String(stock._id) });
  } catch (e) { next(e); }
});
// Another store bin (transfers)
control.post('/seed-bin', async (req, res, next) => {
  try {
    const bin = await fx.location({ locationType: (req.body && req.body.locationType) || 'warehouse' });
    res.json({ id: String(bin._id), name: bin.fullName });
  } catch (e) { next(e); }
});
// A Job Card (with its job sheet number) so a Job Card MR and a Material Issue can be made in the browser
// Time passing: a PO's delivery date moved into the past (the API never takes a past date), for the overdue tests
control.post('/age-po', async (req, res, next) => {
  try {
    const { poId, days = 3 } = req.body || {};
    await mongoose.model('PurchaseOrder').updateOne({ _id: poId }, { $set: { expectedDeliveryDate: new Date(Date.now() - Number(days) * 864e5) } });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

control.post('/seed-job-card', async (req, res, next) => {
  try {
    const JobSheetPreparation = require('../modules/production/models/jobSheetPreparation.model');
    const { JobCardGenerate } = require('../modules/process_approval/models');
    const n = (await JobCardGenerate.countDocuments()) + 1;
    const sheet = await JobSheetPreparation.create({ jobCardNo: `JC-E2E-${n}`, status: 1 });
    // { sheets }: the Job Card carries its paper (Art Card 300 GSM ITC 23x36, with its master), as a real one does
    const sheets = Number(req.body && req.body.sheets) || 0;
    if (sheets) {
      const Paper = require('../modules/master/models/paper.model');
      const found = await Paper.findOne({ quality: 'Art Card', gsm: 300, mill: 'ITC' });
      if (!found) await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
    }
    const paperFields = sheets ? { quality: 'Art Card', gsm: 300, mill: 'ITC', sheetSize: '23x36', totalSheet: sheets } : {};
    const jobCard = await JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', ...paperFields });
    res.json({ id: String(jobCard._id), jobCardNo: sheet.jobCardNo });
  } catch (e) { next(e); }
});
// The masters a sales order needs (client, product, category, paper type, order mode, paper, CMYK + Pantone 186 C) and two
// paper suppliers, so a browser test can go Order Received → SOB → ArtWork → Job Sheet → Job Card through the API
control.post('/seed-order-masters', async (req, res, next) => {
  try {
    const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = require('../modules/master/models');
    const Paper = require('../modules/master/models/paper.model');
    const once = async (Model, where, data) => (await Model.findOne(where)) || Model.create({ ...where, ...data, status: 1 });
    const client = await once(Client, { clientName: 'Mehta Pharma Pvt Ltd' }, { clientCode: 'MEHTA01', officeAddress: 'Ahmedabad' });
    const product = await once(Product, { productName: 'Paracetamol 500 mg Carton' }, {});
    const box = await once(Category, { name: 'Box' }, {});
    const artCard = await once(PaperType, { name: 'Art Card' }, {});
    const email = await once(OrderMode, { name: 'Email' }, {});
    await once(Paper, { quality: 'Art Card', gsm: 300, mill: 'ITC' }, { sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9' });
    for (const name of ['Process Cyan', 'Process Magenta', 'Process Yellow', 'Process Black']) {
      await once(InkAndChemical, { materialName: name }, { unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215' }); // eslint-disable-line no-await-in-loop
    }
    const p186 = await once(InkAndChemical, { materialName: 'Pantone 186 C' }, { unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215' });
    const millA = await once(Supplier, { supplierName: 'Mill One Papers' }, { gstRegistrationType: 'unregistered', state: 'Gujarat', itemTypes: ['paper'] });
    const millB = await once(Supplier, { supplierName: 'Mill Two Papers' }, { gstRegistrationType: 'unregistered', state: 'Gujarat', itemTypes: ['paper'] });
    const id = (d) => String(d._id);
    res.json({ client: { id: id(client), name: client.clientName }, product: { id: id(product), name: product.productName }, box: id(box), artCard: id(artCard), email: id(email), p186: id(p186), millA: { id: id(millA), name: millA.supplierName }, millB: { id: id(millB), name: millB.supplierName } });
  } catch (e) { next(e); }
});
// A user holding only the given rights (a role of its own), for the role tests of frontend/e2e/journey:
//   { name, permissions: [...] } -> { id, name, token }   (not a Super Admin: every rule applies to it)
control.post('/create-user', async (req, res, next) => {
  try {
    const { name = 'E2E user', permissions = [] } = req.body || {};
    const n = (await Role.countDocuments()) + 1;
    const role = await Role.create({ roleId: 1000 + n, roleName: `E2E role ${n} (${name})`, permissions, status: 1 });
    const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '') || 'user';
    const user = await User.create({ name, email: `${slug}.${n}@test.local`, userName: `${slug}${n}`, password: 'x', roles: [role._id], status: 1, tokenVersion: 1 });
    const token = jwt.sign({ id: String(user._id), tokenVersion: 1 }, process.env.JWT_SECRET, { expiresIn: '12h' });
    res.json({ id: String(user._id), name: user.name, token, permissions });
  } catch (e) { next(e); }
});
// More rights on a user's role(s) (e.g. an own right such as grn_qcOwn), or rights taken off with remove: true:
//   { userId, permissions: [...], remove? } -> { permissions } (the user's role rights after the change)
control.post('/grant', async (req, res, next) => {
  try {
    const { userId, permissions = [], remove = false } = req.body || {};
    const user = await User.findById(userId).select('roles').lean();
    if (!user) throw new Error(`No user ${userId}`);
    await Role.updateMany({ _id: { $in: user.roles } }, remove ? { $pull: { permissions: { $in: permissions } } } : { $addToSet: { permissions: { $each: permissions } } });
    const roles = await Role.find({ _id: { $in: user.roles } }).select('permissions').lean();
    res.json({ permissions: [...new Set(roles.flatMap((r) => r.permissions || []))] });
  } catch (e) { next(e); }
});
// Opening stock of a master item (a Paper / InkAndChemical record), so an MR line linked to that master sees it:
//   { item, itemModel: 'Paper', itemType: 'paper', itemName, quantity, rate, unit, batchNumber } -> { id }
control.post('/seed-item-stock', async (req, res, next) => {
  try {
    const { item, itemModel = 'Paper', itemType = 'paper', itemName, quantity, rate, unit = 'Sheets', batchNumber = 'OPEN1' } = req.body || {};
    const { postStockMovement } = require('../modules/inventory/services/stockLedger.service');
    const withTransaction = require('../core/utils/withTransaction');
    const { stock } = await withTransaction((txn) => postStockMovement({
      itemType, item, itemModel, itemName, itemCode: `E2E-${String(itemName).replace(/\s+/g, '-').toUpperCase()}`, location: session.bin.id,
      batchNumber, unit, qty: quantity, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'E2E opening',
      idempotencyKey: `e2e-item-opening:${item}:${batchNumber}:${Date.now()}`, userId: session.user.id, remarks: 'Opening stock for the browser tests',
    }, txn));
    res.json({ id: String(stock._id) });
  } catch (e) { next(e); }
});
// An inventory setting (e.g. over_receipt_tolerance_percent): { key, value, category }
control.post('/set-setting', async (req, res, next) => {
  try {
    const { key, value, category = 'stock' } = req.body || {};
    const row = await fx.setting(key, value, category);
    res.json({ key: row.settingKey, value: row.settingValue });
  } catch (e) { next(e); }
});
// Documents in given statuses, stored as they are (the list status-button tests): { model, field, number, docs:
// [{ status, n, extra? }] } -> n documents per status, numbered <prefix>-<status>-<i>; one more soft-deleted
const LIST_MODELS = ['GRN', 'GateEntry', 'PurchaseReturn', 'DebitNote', 'MaterialIssue', 'StockTransfer', 'StockAdjustment'];
control.post('/seed-list-docs', async (req, res, next) => {
  try {
    const { model, field, number, prefix, docs = [] } = req.body || {};
    if (!LIST_MODELS.includes(model)) throw new Error(`Unknown list model ${model}`);
    const now = new Date();
    const rows = [];
    docs.forEach(({ status, n = 1, extra: raw = {} }) => {
      // "...At" values arrive as JSON strings: stored as dates, as the app stores them
      const extra = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, /At$/.test(k) && v ? new Date(v) : v]));
      for (let i = 1; i <= n; i += 1) rows.push({ [number]: `${prefix}-${status}-${i}`, [field]: status, status: 1, items: [], createdBy: new mongoose.Types.ObjectId(session.user.id), createdAt: now, updatedAt: now, ...extra });
    });
    if (docs.length) rows.push({ [number]: `${prefix}-deleted`, [field]: docs[0].status, status: 2, items: [], createdAt: now, updatedAt: now });
    if (rows.length) await mongoose.model(model).collection.insertMany(rows);
    res.json({ inserted: rows.length });
  } catch (e) { next(e); }
});
control.use((err, req, res, next) => res.status(500).json({ message: err.message })); // eslint-disable-line no-unused-vars

(async () => {
  await db.connect();
  await seed();
  app.listen(PORT, () => console.log(`e2e api on http://localhost:${PORT}`));
  control.listen(PORT + 1, () => console.log(`e2e control on http://localhost:${PORT + 1}`));
})().catch((e) => { console.error(e); process.exit(1); });
