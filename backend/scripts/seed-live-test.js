/**
 * Seeds a NEW, EMPTY database for testing the flows on the live setup (the 4004 server), leaving the factory's
 * real database untouched. Nothing is ever deleted: the script refuses a database that already holds data.
 *
 * The new database sits on the same cluster as MONGO_URI; only its name differs (no second connection string):
 *   1. node scripts/seed-live-test.js --db=parthoffset_live_test                                  dry run: checks only
 *   2. node scripts/seed-live-test.js --db=parthoffset_live_test --apply --confirm=parthoffset_live_test   seeds it
 *   3. Point the server at it: add MONGO_DB_NAME=parthoffset_live_test to backend/.env and restart the 4004 server
 *      (type rs in its nodemon window). Remove that line to go back to the real database.
 * (LIVE_TEST_URI=<full connection string> in backend/.env still works instead of --db, for another cluster.)
 *
 * Refused when: no target is given, the target is the database MONGO_URI uses (the real one), the database already
 * has documents, or --confirm does not name it.
 *
 * Seeds (scripts/seedFixtures.js): users store / approver (password SEED_PASSWORD, default Demo@1234), Super Admin
 * role holding the real system's permission records (copied read-only, scripts/copy-permissions.js), 3 suppliers (two with the owner's own e-mails), 4 bins, Art Card + Process Black masters, Job Cards
 * JC-0101 (1,000 sheets) and JC-0102 (500 sheets) with their paper, self-approval on for one-user testing.
 * No stock: the first stock comes from a GRN. Indexes are built for every model.
 */
const path = require('path');

if (!process.env.SEED_SKIP_DOTENV) require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const mongoose = require('mongoose');
const { dbNameOf } = require('./seedGuard');

// "host/db" of a connection string, without the credentials
const targetOf = (uri) => {
  const m = String(uri || '').match(/^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)\/([^?]*)/);
  return m ? `${m[1].toLowerCase()}/${decodeURIComponent(m[2])}` : '';
};

const fail = (message) => {
  console.error(`Refused: ${message}`);
  process.exit(1);
};

(async () => {
  const apply = process.argv.includes('--apply');
  const dbArg = process.argv.find((a) => a.startsWith('--db='));
  const realUri = process.env.MONGO_URI;
  // The real database: the one in MONGO_URI's path (MongoDB's default "test" when it names none)
  const realDb = dbNameOf(realUri) || 'test';
  let uri;
  let dbName;
  if (dbArg) {
    dbName = dbArg.slice('--db='.length).trim();
    if (!realUri) fail('MONGO_URI is not set in backend/.env.');
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(dbName)) fail(`"${dbName}" is not a usable database name (letters, digits, _ and - only).`);
    uri = realUri;
  } else {
    uri = process.env.LIVE_TEST_URI;
    if (!uri) fail('give the new database\'s name: node scripts/seed-live-test.js --db=parthoffset_live_test');
    dbName = dbNameOf(uri);
    if (!dbName) fail('LIVE_TEST_URI names no database. Put the database name after the host: ...mongodb.net/parthoffset_live_test?...');
  }
  if (realUri && (dbName === realDb || (!dbArg && targetOf(uri) === targetOf(realUri)))) {
    fail(`"${dbName}" is the database MONGO_URI uses, the real one. Use a new database name.`);
  }

  await mongoose.connect(uri, { dbName });
  const collections = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
  const used = [];
  for (const { name } of collections) {
    if (name.startsWith('system.')) continue;
    // eslint-disable-next-line no-await-in-loop
    const count = await mongoose.connection.db.collection(name).estimatedDocumentCount();
    if (count > 0) used.push(`${name} (${count})`);
  }
  if (used.length) {
    await mongoose.disconnect();
    fail(`database "${dbName}" already holds data: ${used.slice(0, 8).join(', ')}${used.length > 8 ? ', ...' : ''}. This script never deletes; choose a new, empty database name.`);
  }
  console.log(`Database "${dbName}" is empty.`);

  if (!apply) {
    console.log(`Dry run: nothing written. To seed it: node scripts/seed-live-test.js ${dbArg ? `${dbArg} ` : ''}--apply --confirm=${dbName}`);
    await mongoose.disconnect();
    return;
  }
  const confirmArg = process.argv.find((a) => a.startsWith('--confirm='));
  if (!confirmArg || confirmArg.slice('--confirm='.length) !== dbName) {
    await mongoose.disconnect();
    fail(`pass --confirm=${dbName} to seed this database.`);
  }

  // The app registers every model; requiring it does not start a server or read .env by itself
  console.log('Loading the app models...');
  require('../app');
  console.log('Building indexes...');
  // One model at a time: building every index at once overloads the connection (seen as pool timeouts)
  const failed = [];
  for (const m of Object.values(mongoose.models)) {
    // eslint-disable-next-line no-await-in-loop
    await m.syncIndexes().catch((e) => failed.push(`${m.modelName}: ${e.message}`));
  }
  if (failed.length) {
    await mongoose.disconnect();
    fail(`could not build the indexes of ${failed.length} model(s); nothing was seeded. Run it again.\n  ${failed.join('\n  ')}`);
  }
  const { seedFixtures, setSelfApproval } = require('./seedFixtures');
  const password = process.env.SEED_PASSWORD || 'Demo@1234';
  console.log('Seeding...');
  await seedFixtures({ password, openingStock: false });
  await setSelfApproval(true);
  // The real system's permission records (read only) and all of them on the Super Admin role: most list pages
  // check e.g. paper_create directly, so without them Add / Edit / Delete are hidden. Same cluster only (--db).
  if (dbArg) {
    const { copyPermissions } = require('./copy-permissions');
    const copied = await copyPermissions(mongoose.connection.useDb(realDb).db, mongoose.connection.db, { apply: true });
    console.log(`Permissions: ${copied.added} copied from "${realDb}" (read only), all on the Super Admin role.`);
  } else {
    console.log('Permissions: not copied (LIVE_TEST_URI is another cluster); run scripts/copy-permissions.js there.');
  }
  await mongoose.disconnect();

  console.log(`\nSeeded "${dbName}":`);
  console.log(`  Login: store / ${process.env.SEED_PASSWORD ? '(SEED_PASSWORD)' : 'Demo@1234'}   (second user: approver)`);
  console.log('  3 suppliers, 4 bins, Art Card + ink masters, Job Cards JC-0101 (1,000 sheets) and JC-0102 (500 sheets), no stock.');
  console.log(`  Next: add MONGO_DB_NAME=${dbName} to backend/.env${dbArg ? '' : ' (or set MONGO_URI to LIVE_TEST_URI)'}, then restart the 4004 server.`);
  // Loading the app starts timers (caches, rate limits) that would keep the process open
  process.exit(0);
})().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
