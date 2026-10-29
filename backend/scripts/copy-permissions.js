/**
 * Gives a test database the real system's permission records, and its Super Admin role all of them, so every page
 * shows its Add / Edit / Delete buttons as on the real system (most list pages check `paper_create` and the like
 * directly, without a Super Admin bypass). The real database is only read; nothing is ever deleted.
 *
 *   node scripts/copy-permissions.js --db=parthoffset_live_test                                     dry run
 *   node scripts/copy-permissions.js --db=parthoffset_live_test --apply --confirm=parthoffset_live_test
 *
 * Refused when the target is the database MONGO_URI uses (the real one). seed-live-test.js runs the same step.
 */
const path = require('path');

if (!process.env.SEED_SKIP_DOTENV) require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const mongoose = require('mongoose');
const { dbNameOf } = require('./seedGuard');

/**
 * Copies the permission records the target lacks (by permissionValue, same _id) and sets every Super Admin role
 * of the target to hold all of them.
 * @param {import('mongodb').Db} source - the real database (read only)
 * @param {import('mongodb').Db} target - the test database
 * @returns {Promise<{ source: number, added: number, roles: Array<{ roleName: string, before: number, after: number }> }>}
 */
const copyPermissions = async (source, target, { apply = false } = {}) => {
  const all = await source.collection('permissions').find({ status: { $ne: 2 } }).toArray();
  const have = new Set((await target.collection('permissions').find({}, { projection: { permissionValue: 1 } }).toArray()).map((p) => p.permissionValue));
  const missing = all.filter((p) => !have.has(p.permissionValue));
  if (apply && missing.length) await target.collection('permissions').insertMany(missing);
  // A role holds permission names ("paper_create"), as the pages read them (role.model.js: permissions: [String])
  const names = [...new Set((apply ? await target.collection('permissions').find({ status: { $ne: 2 } }, { projection: { permissionValue: 1 } }).toArray() : all).map((p) => p.permissionValue).filter(Boolean))];
  const roles = await target.collection('roles').find({ roleName: 'Super Admin' }).toArray();
  if (apply) {
    await target.collection('roles').updateMany({ roleName: 'Super Admin' }, { $set: { permissions: names, updatedAt: new Date() } });
  }
  return { source: all.length, added: missing.length, roles: roles.map((r) => ({ roleName: r.roleName, before: (r.permissions || []).length, after: names.length })) };
};

const fail = (message) => {
  console.error(`Refused: ${message}`);
  process.exit(1);
};

if (require.main === module) {
  (async () => {
    const apply = process.argv.includes('--apply');
    const dbName = (process.argv.find((a) => a.startsWith('--db=')) || '').slice('--db='.length).trim();
    const realUri = process.env.MONGO_URI;
    if (!realUri) fail('MONGO_URI is not set in backend/.env.');
    const realDb = dbNameOf(realUri) || 'test';
    if (!dbName) fail('give the test database: node scripts/copy-permissions.js --db=parthoffset_live_test');
    if (dbName === realDb) fail(`"${dbName}" is the database MONGO_URI uses, the real one.`);
    if (apply && (process.argv.find((a) => a.startsWith('--confirm=')) || '').slice('--confirm='.length) !== dbName) fail(`pass --confirm=${dbName} to write.`);

    await mongoose.connect(realUri);
    const source = mongoose.connection.useDb(realDb).db;
    const target = mongoose.connection.useDb(dbName).db;
    if (!(await target.listCollections({ name: 'roles' }).toArray()).length) {
      await mongoose.disconnect();
      fail(`"${dbName}" has no roles: seed it first (scripts/seed-live-test.js).`);
    }
    const result = await copyPermissions(source, target, { apply });
    await mongoose.disconnect();
    console.log(`${apply ? '' : 'Dry run: '}${result.source} permission records in "${realDb}" (read only); ${result.added} ${apply ? 'added to' : 'to add to'} "${dbName}".`);
    result.roles.forEach((r) => console.log(`  role ${r.roleName}: ${r.before} -> ${r.after} permissions`));
    if (!apply) console.log(`To write: node scripts/copy-permissions.js --db=${dbName} --apply --confirm=${dbName}`);
  })().catch(async (e) => {
    console.error(e);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
}

module.exports = { copyPermissions };
