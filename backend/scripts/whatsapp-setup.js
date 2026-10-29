/*
 * WhatsApp set-up from the command line (uses backend/.env):
 *   node scripts/whatsapp-setup.js status          connection, templates, this month's usage
 *   node scripts/whatsapp-setup.js test 9825012345 send Meta's "hello_world" test message
 *   node scripts/whatsapp-setup.js templates       submit the ERP's message templates to Meta
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');

(async () => {
  const [cmd, arg] = process.argv.slice(2);
  // The same database as the app (db/connect.js): MONGO_DB_NAME when it is set (e.g. the live test database), never
  // the URI's default database behind its back
  const dbName = process.env.MONGO_DB_NAME || undefined;
  await mongoose.connect(process.env.MONGO_URI, dbName ? { dbName } : {});
  console.error(`Database: ${mongoose.connection.name}`);
  require('../modules/inventory/models');
  const setup = require('../modules/inventory/services/whatsappSetup.service');
  let out;
  if (cmd === 'test') out = await setup.sendTest(arg);
  else if (cmd === 'templates') out = await setup.submitTemplates();
  else out = await setup.overview();
  console.log(JSON.stringify(out, null, 2));
  await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
