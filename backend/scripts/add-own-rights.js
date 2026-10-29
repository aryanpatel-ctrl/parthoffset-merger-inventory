/**
 * One-off (2026-10-25): acting on your own document is decided by role, not by global settings. Four "own" rights
 * replace the settings mr_allow_self_approval, qr_allow_self_review, qc_allow_receiver, adjustment_allow_self_approval:
 *
 *   materialRequisition_approveOwn  "Approve own MR"          (with materialRequisition_approve)
 *   quotationReview_approveOwn      "Review own quotation"    (with quotationReview_approve)
 *   grn_qcOwn                       "QC own receipt"          (with grn_qc, or grn_update until grn_qc is given)
 *   stockAdjustment_approveOwn      "Approve own adjustment"  (with stockAdjustment_approve)
 *
 * Dry run by default: nothing is written.
 *
 *   node scripts/add-own-rights.js                                  show what would change (roles: "Super Admin")
 *   node scripts/add-own-rights.js --roles "Purchase Head,Store"    ...for these roles (exact names, comma separated)
 *   node scripts/add-own-rights.js --roles "Super Admin" --apply    write it  (+ --confirm=<database>)
 *
 * What it does:
 *   1. prints the four old settings as they are (a setting that was on let everyone act on their own documents; from
 *      now on only roles with the own right do: give it to the roles that need it);
 *   2. per own right, lists the roles that hold the base right today, and whether they already hold the own right;
 *   3. creates the four permission records when missing (so they can be ticked on the Roles page);
 *   4. adds all four own rights to the roles named with --roles (default "Super Admin"; a Super Admin role already holds
 *      every right, so giving them there only makes it visible on the Roles page).
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * --apply writes only with --confirm=<database name> as well.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb } = require('./scriptDb');

const RIGHTS = [
  { key: 'materialRequisition_approveOwn', base: ['materialRequisition_approve'], setting: 'mr_allow_self_approval', description: 'Approve own MR: approve, reject or change the decisions on an MR you requested yourself (with materialRequisition_approve)' },
  { key: 'quotationReview_approveOwn', base: ['quotationReview_approve'], setting: 'qr_allow_self_review', description: 'Review own quotation: select the supplier, send for PO, send back or cancel on a quotation review you sent yourself (with quotationReview_approve)' },
  { key: 'grn_qcOwn', base: ['grn_qc', 'grn_update'], setting: 'qc_allow_receiver', description: 'QC own receipt: record the quality check of a GRN you created or received yourself (with grn_qc)' },
  { key: 'stockAdjustment_approveOwn', base: ['stockAdjustment_approve'], setting: 'adjustment_allow_self_approval', description: 'Approve own adjustment: approve a stock adjustment you created yourself (with stockAdjustment_approve)' },
];

const argValue = (name) => {
  const i = process.argv.indexOf(name);
  if (i === -1) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : '';
};

(async () => {
  const given = argValue('--roles');
  const named = (given === null ? 'Super Admin' : given).split(',').map((s) => s.trim()).filter(Boolean);
  // MONGO_DB_NAME applied, database printed; writes only with --apply --confirm=<database> (scriptDb.js)
  const { apply, db, applyFlags } = await connectScriptDb();
  const roles = await db.collection('roles').find({ status: { $ne: 2 } }).toArray();
  const isSuperAdmin = (r) => String(r.roleName || '').toLowerCase().replace(/\s/g, '').includes('superadmin');

  // 1. The old settings (no longer read by the server)
  const settings = await db.collection('inventorysettings').find({ settingKey: { $in: RIGHTS.map((r) => r.setting) } }).toArray();
  console.log('\nOld settings (no longer used):');
  RIGHTS.forEach((r) => {
    const row = settings.find((s) => s.settingKey === r.setting);
    const on = !!row && (row.settingValue === true || row.settingValue === 'true');
    console.log(`  - ${r.setting}: ${row ? (on ? 'ON' : 'off') : 'missing'}${on ? `  -> everyone could act on their own documents; now only roles with ${r.key}` : ''}`);
  });

  // 2. Who holds the base rights today
  RIGHTS.forEach((r) => {
    const holders = roles.filter((role) => !isSuperAdmin(role) && (role.permissions || []).some((p) => r.base.includes(p)));
    console.log(`\nRoles with ${r.base.join(' or ')} (may act on other people's documents): ${holders.length}`);
    holders.forEach((role) => console.log(`  - ${role.roleName}${(role.permissions || []).includes(r.key) ? `  [already has ${r.key}]` : ''}`));
  });

  // 3. The permission records
  console.log('');
  for (const r of RIGHTS) {
    // eslint-disable-next-line no-await-in-loop
    const exists = await db.collection('permissions').findOne({ $or: [{ permissionValue: r.key }, { permissionName: r.key }] });
    if (exists) { console.log(`Permission ${r.key}: exists`); continue; }
    console.log(`Permission ${r.key}: missing, ${apply ? 'creating it' : 'would be created'}`);
    // eslint-disable-next-line no-await-in-loop
    if (apply) await db.collection('permissions').insertOne({ permissionName: r.key, permissionValue: r.key, moduleName: 'Inventory', actionType: 'update', description: r.description, isActive: true, status: 1, createdAt: new Date(), updatedAt: new Date() });
  }

  // 4. The named roles
  console.log(`\nRoles to get the own rights${given === null ? ' (default; name others with --roles "Role A,Role B")' : ''}: ${named.join(', ') || 'none'}`);
  const unknown = named.filter((n) => !roles.some((r) => r.roleName === n));
  if (unknown.length) {
    console.error(`No role named: ${unknown.join(', ')}. Nothing was given (check the exact names above).`);
    process.exitCode = 1;
  } else {
    for (const name of named) {
      const role = roles.find((r) => r.roleName === name);
      const missing = RIGHTS.map((r) => r.key).filter((k) => !(role.permissions || []).includes(k));
      if (!missing.length) { console.log(`  ${name}: already has all four`); continue; }
      console.log(`  ${name}: ${apply ? 'given' : 'would get'} ${missing.join(', ')}`);
      // eslint-disable-next-line no-await-in-loop
      if (apply) await db.collection('roles').updateOne({ _id: role._id }, { $addToSet: { permissions: { $each: missing } }, $set: { updatedAt: new Date() } });
    }
  }
  if (!apply) console.log(`\nDry run. Add ${applyFlags} to write.`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
