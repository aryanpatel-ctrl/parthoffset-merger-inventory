/**
 * One-off (2026-10-24): the new permission grn_qc (complete / reset / skip the quality check of a GRN), apart from
 * grn_update (edit a GRN). Dry run by default: nothing is written.
 *
 *   node scripts/add-grn-qc-permission.js                                   show what would change
 *   node scripts/add-grn-qc-permission.js --roles "QC Inspector,Quality"    ...and which named roles would get grn_qc
 *   node scripts/add-grn-qc-permission.js --roles "QC Inspector" --apply --confirm=<database>    write it
 *
 * What it does:
 *   1. lists every role that holds grn_update today (until a role has grn_qc, grn_update still allows QC, so these
 *      are the roles that can pass goods at QC now), and whether it also records receipts (grn_create);
 *   2. creates the permission record grn_qc when it is missing (so it can be ticked on the Roles page);
 *   3. adds grn_qc to the roles named with --roles (exact role names, comma separated).
 * Super Admin roles need nothing (they bypass permission checks). The person rule (whoever received a GRN passes its
 * QC only with the own right grn_qcOwn, scripts/add-own-rights.js; qc_allow_receiver is no longer read).
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * --apply writes only with --confirm=<database name> as well.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb } = require('./scriptDb');

const KEY = 'grn_qc';
const PERMISSION = {
  permissionName: KEY,
  permissionValue: KEY,
  moduleName: 'Inventory',
  actionType: 'update',
  description: 'Quality check of goods receipts: complete, reset or skip QC (the receiver of a GRN does not inspect it)',
  status: 1,
};

const argValue = (name) => {
  const i = process.argv.indexOf(name);
  if (i === -1) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : '';
};

(async () => {
  const named = (argValue('--roles') || '').split(',').map((s) => s.trim()).filter(Boolean);
  // MONGO_DB_NAME applied, database printed; writes only with --apply --confirm=<database> (scriptDb.js)
  const { apply, db, applyFlags } = await connectScriptDb();
  const roles = await db.collection('roles').find({ status: { $ne: 2 } }).toArray();
  const isSuperAdmin = (r) => String(r.roleName || '').toLowerCase().replace(/\s/g, '').includes('superadmin');

  // 1. Who can pass goods at QC today
  const updaters = roles.filter((r) => !isSuperAdmin(r) && (r.permissions || []).includes('grn_update'));
  console.log(`\nRoles with grn_update (they can complete QC now, through grn_update): ${updaters.length}`);
  updaters.forEach((r) => {
    const has = new Set(r.permissions || []);
    console.log(`  - ${r.roleName}${has.has('grn_create') ? '  (also records receipts: grn_create)' : ''}${has.has(KEY) ? '  [already has grn_qc]' : ''}`);
  });

  // 2. The permission record
  const exists = await db.collection('permissions').findOne({ $or: [{ permissionValue: KEY }, { permissionName: KEY }] });
  if (exists) console.log(`\nPermission ${KEY}: exists`);
  else {
    console.log(`\nPermission ${KEY}: missing, ${apply ? 'creating it' : 'would be created'}`);
    if (apply) await db.collection('permissions').insertOne({ ...PERMISSION, createdAt: new Date(), updatedAt: new Date() });
  }

  // 3. The named roles
  if (named.length) {
    const unknown = named.filter((n) => !roles.some((r) => r.roleName === n));
    if (unknown.length) {
      console.error(`\nNo role named: ${unknown.join(', ')}. Nothing was given (check the exact names above).`);
      process.exitCode = 1;
    } else {
      for (const name of named) {
        const role = roles.find((r) => r.roleName === name);
        if ((role.permissions || []).includes(KEY)) { console.log(`  ${name}: already has ${KEY}`); continue; }
        console.log(`  ${name}: ${apply ? 'given' : 'would get'} ${KEY}`);
        // eslint-disable-next-line no-await-in-loop
        if (apply) await db.collection('roles').updateOne({ _id: role._id }, { $addToSet: { permissions: KEY }, $set: { updatedAt: new Date() } });
      }
    }
  } else {
    console.log('\nNo --roles given: no role gets grn_qc. Name the inspector roles with --roles "Role A,Role B".');
  }
  if (!apply) console.log(`\nDry run. Add ${applyFlags} to write.`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
