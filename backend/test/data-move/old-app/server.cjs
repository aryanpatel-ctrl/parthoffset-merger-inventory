/**
 * The current app (backend/) on an in-memory MongoDB replica set, for the data-move tests: the parity kit's
 * current-app scenarios run against it, so the documents the move reads are made by the current app itself.
 * The same seed and control endpoints as main:backend/scripts/e2e-server.js, with the owner's test addresses only:
 *   GET  /session              -> { token, approver: { token }, … }
 *   POST /reset                -> empties the database and seeds again
 *   POST /snapshot { name }    -> copies the database as it is now into database <name> (the same replica set)
 *   GET  /mongo                -> { uri, db }: where the data is (the in-memory replica set, never a real server)
 *
 *   OLD_APP_PORT=4710 node server.cjs        (control server on OLD_APP_PORT + 1)
 * Never reads a .env file and never connects to anything but the in-memory replica set it starts.
 */
const path = require('node:path');
const { createRequire } = require('node:module');

const { oldAppDir: backendDir } = require('../../old-app-dir.cjs');
const breq = createRequire(path.join(backendDir, 'app.js'));

breq('./__tests__/helpers/env');
// The parity scenarios run Quotation Review as production does (no settings row: the review is required)
delete process.env.QUOTATION_REVIEW_DEFAULT;
const PORT = Number(process.env.OLD_APP_PORT || 4710);
process.env.FRONTEND_URL = `http://localhost:${PORT - 1000}`;
process.env.PUBLIC_APP_URL = `http://localhost:${PORT}`;
// Nothing leaves the machine: no SMTP, no WhatsApp
delete process.env.SMTP_HOST;
delete process.env.WHATSAPP_ACCESS_TOKEN;
process.env.WHATSAPP_ENABLED = 'false';

const express = breq('express');
const mongoose = breq('mongoose');
const jwt = breq('jsonwebtoken');
const { MongoMemoryReplSet } = breq('mongodb-memory-server');

const DB = 'parthoffset_test';
let replSet = null;
let session = null;

const connect = async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  const uri = replSet.getUri();
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri)) throw new Error(`Not a local in-memory server: ${uri}`);
  await mongoose.connect(uri, { dbName: DB });
  // The app's modules register their models when loaded
  breq('./app');
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes().catch(() => {})));
};

const clear = async () => {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
};

const seed = async () => {
  const fx = breq('./__tests__/helpers/fixtures');
  const { User, Role } = breq('./core/models');
  const Supplier = breq('./modules/master/models/supplier.model');
  const { Department, Designation } = breq('./modules/master/models');
  // A stored password is a bcrypt hash, as the app's own user screens save it
  const password = await breq('bcrypt').hash('x', 4);
  const role = await Role.create({ roleId: 1, roleName: 'Super Admin', permissions: [], status: 1 });
  const user = await User.create({ name: 'E2E Admin', email: 'patelaryan2707+e2e@gmail.com', userName: 'e2e', password, roles: [role._id], status: 1, tokenVersion: 1 });
  const token = jwt.sign({ id: String(user._id), tokenVersion: 1 }, process.env.JWT_SECRET, { expiresIn: '12h' });
  const approver = await User.create({ name: 'E2E Approver', email: 'hetnpatel2004+approver@gmail.com', userName: 'approver', password, roles: [role._id], status: 1, tokenVersion: 1 });
  // The departments the MRs name (a Job Card MR asks for Production), as the master screens keep them
  for (const name of ['Production', 'Store', 'Pre-Press']) await Department.create({ name, status: 1, createdBy: user._id });
  await Designation.create({ name: 'Supervisor', status: 1, createdBy: user._id });
  const approverToken = jwt.sign({ id: String(approver._id), tokenVersion: 1 }, process.env.JWT_SECRET, { expiresIn: '12h' });
  const supplier = await Supplier.create({ supplierName: 'Shree Paper Mart', email: 'patelaryan2707+shree-paper-mart@gmail.com', phoneNo: '9876543210', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  const bin = await fx.location({ fullName: 'Main Store', locationCode: 'MAIN', locationType: 'warehouse' });
  await fx.setting('po_approval_threshold', 1000000, 'procurement');
  session = { token, user: { id: String(user._id), name: user.name }, approver: { id: String(approver._id), name: approver.name, token: approverToken }, supplier: { id: String(supplier._id), name: supplier.supplierName }, bin: { id: String(bin._id), name: bin.fullName } };
  return session;
};

/** Every collection of the working database copied into database `name` (emptied first) */
const snapshot = async (name) => {
  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(name)) throw new Error(`Not a snapshot name: ${name}`);
  const client = mongoose.connection.getClient();
  const from = client.db(DB);
  const to = client.db(name);
  await to.dropDatabase();
  const collections = await from.listCollections({}, { nameOnly: true }).toArray();
  let docs = 0;
  for (const { name: coll } of collections) {
    if (coll.startsWith('system.')) continue;
    const rows = await from.collection(coll).find({}).toArray();
    docs += rows.length;
    await to.createCollection(coll).catch(() => {});
    if (rows.length) await to.collection(coll).insertMany(rows, { ordered: true });
  }
  return { name, collections: collections.length, docs };
};

const control = express();
control.use(express.json());
control.get('/session', (req, res) => res.json(session));
control.get('/mongo', (req, res) => res.json({ uri: replSet.getUri(), db: DB }));
control.post('/reset', async (req, res, next) => {
  try { await clear(); res.json(await seed()); } catch (e) { next(e); }
});
control.post('/snapshot', async (req, res, next) => {
  try { res.json(await snapshot(String(req.body && req.body.name))); } catch (e) { next(e); }
});
control.use((err, req, res, next) => res.status(500).json({ message: err.message })); // eslint-disable-line no-unused-vars

(async () => {
  await connect();
  await seed();
  const app = breq('./app');
  app.listen(PORT, '127.0.0.1');
  control.listen(PORT + 1, '127.0.0.1', () => console.log(`old app on http://127.0.0.1:${PORT}, control on ${PORT + 1}`));
  const stop = async () => { try { await mongoose.disconnect(); await replSet.stop(); } finally { process.exit(0); } };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
})().catch((e) => { console.error(e); process.exit(1); });
