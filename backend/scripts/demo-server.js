/**
 * A local test system for walking the inventory flows by hand in the browser, on its own database:
 *
 *   cd backend && node scripts/demo-server.js          # API on http://localhost:4204
 *   cd frontend && npm run demo                         # app on http://localhost:3204, talking to that API
 *
 * Its own ports (4204 / 3204), so it never mixes with the normal backend on 4004 and its database.
 *
 *   node scripts/demo-server.js --reset                 # wipe the test database and seed it again
 *   node scripts/demo-server.js --strict                # someone else must approve a PO (role testing)
 *
 * By default one user may approve their own PO (setting po_allow_self_approval on), so every flow can be walked with
 * one all-access user first; --strict switches that off for the permissions round. Own MR / quotation review / QC /
 * adjustment are role rights ("Approve own MR" etc., 2026-10-25): the seeded users are Super Admins and hold them.
 *
 * Safety:
 *  - never connects to MONGO_URI / Atlas: it starts its own MongoDB (a single-node replica set, needed for the
 *    transactions) with its files in backend/.demo-db, so the data stays between restarts
 *  - does NOT read backend/.env, so no SMTP or WhatsApp settings are loaded: nothing is ever emailed or sent;
 *    PO / RFQ / return links are shown on screen to open yourself (http://localhost:4204/...)
 *
 * Seeded once (first start or --reset): two users (store / buyer and approver, password Demo@1234), three GST-registered
 * suppliers (one in Gujarat, two in Maharashtra for IGST), four bins, paper and ink masters, two Job Cards with their
 * materials, and some opening stock.
 */
const path = require('path');
const fs = require('fs');

// Settings of this test system only (backend/.env is not read)
Object.assign(process.env, {
  NODE_ENV: 'development',
  PORT: '4204',
  JWT_SECRET: 'REMOVED',
  REFRESH_TOKEN_SECRET: 'REMOVED',
  ENCRYPTION_SECRET: 'REMOVED',
  FRONTEND_URL: 'http://localhost:3204',
  PUBLIC_APP_URL: 'http://localhost:4204',
  LOG_LEVEL: process.env.LOG_LEVEL || 'warn',
});
['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMPT_MAIL', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'MONGO_URI'].forEach((k) => { delete process.env[k]; });

const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const DB_DIR = path.join(__dirname, '..', '.demo-db');
const reset = process.argv.includes('--reset');
const strict = process.argv.includes('--strict');
const { seedFixtures, setSelfApproval } = require('./seedFixtures');

(async () => {
  if (reset && fs.existsSync(DB_DIR)) fs.rmSync(DB_DIR, { recursive: true, force: true });
  fs.mkdirSync(DB_DIR, { recursive: true });
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger', name: 'demo' },
    instanceOpts: [{ dbPath: DB_DIR, port: 27118 }],
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'parthoffset_demo' });
  // The app first: it registers every model the seed and the stock ledger use
  const app = require('../app');
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes().catch(() => {})));
  const { User } = require('../core/models');
  if (!(await User.countDocuments())) {
    await seedFixtures({ password: 'Demo@1234', openingStock: true });
    console.log('Seeded: users store / approver (password Demo@1234), 3 suppliers, 4 bins, 2 Job Cards (JC-0101, JC-0102), opening stock.');
  }
  // One-user testing (default) or role testing (--strict): who may approve their own documents
  await setSelfApproval(!strict);

  require('../core/utils/outbox').startWorker({ intervalMs: 5000 });
  const server = app.listen(4204, () => {
    console.log('\nTest system ready (own database in backend/.demo-db, nothing is emailed or sent).');
    console.log('  API:   http://localhost:4204');
    console.log('  App:   run  cd frontend && npm run demo   then open http://localhost:3204');
    console.log('  Login: store / Demo@1234   (second user: approver / Demo@1234)');
    console.log(`  Approvals: ${strict ? 'someone else must approve (--strict)' : 'one user may approve their own MR / PO / adjustment'}\n`);
  });
  server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? 'Port 4204 is in use: is the test system already running?' : e); process.exit(1); });
  const stop = async () => { await mongoose.disconnect(); await replSet.stop({ doCleanup: false }); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch((e) => { console.error(e); process.exit(1); });
