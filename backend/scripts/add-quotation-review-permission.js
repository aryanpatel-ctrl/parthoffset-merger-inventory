/**
 * One-off (2026-10-25): Quotation Review (comparative statement, CS). The supplier of an RFQ is now selected by a
 * reviewer on the CS (permission quotationReview_approve), not by the buyer on the RFQ. Dry run by default: nothing
 * is written.
 *
 *   node scripts/add-quotation-review-permission.js                                  show what would change
 *   node scripts/add-quotation-review-permission.js --roles "Purchase Manager"       ...and which roles would get it
 *   node scripts/add-quotation-review-permission.js --roles "Purchase Manager,Owner" --apply    write it  (+ --confirm=<database>)
 *
 * What it does:
 *   1. lists every role that holds vendorRFQ_approve today (they select suppliers on the RFQ now; once the review
 *      is on, only quotationReview_approve can), and which also send RFQs (vendorRFQ_update: the buyers);
 *   2. creates the permission records quotationReview_read and quotationReview_approve when missing (so they can be
 *      ticked on the Roles page);
 *   3. gives the roles named with --roles (exact role names, comma separated) both permissions, and every role with
 *      vendorRFQ_read the read permission (buyers see where their RFQ is);
 *   4. creates the settings quotation_review_required (on) and qr_allow_self_review (off) when missing, so they can
 *      be changed on the Settings page (without a row the server already applies these defaults).
 * Super Admin roles need nothing (they bypass permission checks). The person rule (whoever sent the CS decides on it
 * only with the own right quotationReview_approveOwn, scripts/add-own-rights.js; qr_allow_self_review is no longer read).
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * --apply writes only with --confirm=<database name> as well.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb } = require('./scriptDb');

const READ = 'quotationReview_read';
const APPROVE = 'quotationReview_approve';
const PERMISSIONS = [
  { permissionName: READ, permissionValue: READ, moduleName: 'Inventory', actionType: 'read', description: 'View quotation reviews (comparative statements)', status: 1 },
  { permissionName: APPROVE, permissionValue: APPROVE, moduleName: 'Inventory', actionType: 'update', description: 'Review quotations: select the supplier, undo, send for PO, send back, cancel, re-award / release after a cancelled PO', status: 1 },
];
const SETTINGS = [
  { settingKey: 'quotation_review_required', settingValue: true, category: 'approval', valueType: 'boolean', isEditable: true, status: 1, description: 'The supplier of an RFQ is selected in Quotation Review (comparative statement) by a reviewer, who also sends the award for PO; off: the buyer selects on the RFQ' },
  { settingKey: 'qr_allow_self_review', settingValue: false, category: 'approval', valueType: 'boolean', isEditable: true, status: 1, description: 'The person who sent an RFQ for Quotation Review may also select the supplier and send it for PO (off: someone else reviews)' },
];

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

  // 1. Who selects suppliers today
  const selectors = roles.filter((r) => !isSuperAdmin(r) && (r.permissions || []).includes('vendorRFQ_approve'));
  console.log(`\nRoles with vendorRFQ_approve (they select suppliers on the RFQ today): ${selectors.length}`);
  selectors.forEach((r) => {
    const has = new Set(r.permissions || []);
    console.log(`  - ${r.roleName}${has.has('vendorRFQ_update') ? '  (also sends RFQs: vendorRFQ_update)' : ''}${has.has(APPROVE) ? `  [already has ${APPROVE}]` : ''}`);
  });

  // 2. The permission records
  for (const perm of PERMISSIONS) {
    // eslint-disable-next-line no-await-in-loop
    const exists = await db.collection('permissions').findOne({ $or: [{ permissionValue: perm.permissionValue }, { permissionName: perm.permissionName }] });
    if (exists) console.log(`\nPermission ${perm.permissionName}: exists`);
    else {
      console.log(`\nPermission ${perm.permissionName}: missing, ${apply ? 'creating it' : 'would be created'}`);
      // eslint-disable-next-line no-await-in-loop
      if (apply) await db.collection('permissions').insertOne({ ...perm, createdAt: new Date(), updatedAt: new Date() });
    }
  }

  // 3. The roles: reviewers named with --roles get both; RFQ readers get the read permission
  if (named.length) {
    const unknown = named.filter((n) => !roles.some((r) => r.roleName === n));
    if (unknown.length) {
      console.error(`\nNo role named: ${unknown.join(', ')}. Nothing was given (check the exact names above).`);
      process.exitCode = 1;
    } else {
      console.log('\nReviewers:');
      for (const name of named) {
        const role = roles.find((r) => r.roleName === name);
        const add = [READ, APPROVE].filter((k) => !(role.permissions || []).includes(k));
        if (!add.length) { console.log(`  ${name}: already has both`); continue; }
        console.log(`  ${name}: ${apply ? 'given' : 'would get'} ${add.join(', ')}`);
        // eslint-disable-next-line no-await-in-loop
        if (apply) await db.collection('roles').updateOne({ _id: role._id }, { $addToSet: { permissions: { $each: add } }, $set: { updatedAt: new Date() } });
      }
    }
  } else {
    console.log(`\nNo --roles given: no role gets ${APPROVE}. Name the reviewer roles with --roles "Role A,Role B".`);
  }
  const readers = roles.filter((r) => !isSuperAdmin(r) && (r.permissions || []).includes('vendorRFQ_read') && !(r.permissions || []).includes(READ) && !named.includes(r.roleName));
  if (readers.length) {
    console.log(`\nRoles with vendorRFQ_read ${apply ? 'given' : 'that would get'} ${READ}: ${readers.map((r) => r.roleName).join(', ')}`);
    if (apply && !process.exitCode) await db.collection('roles').updateMany({ _id: { $in: readers.map((r) => r._id) } }, { $addToSet: { permissions: READ }, $set: { updatedAt: new Date() } });
  }

  // 4. The settings rows
  for (const setting of SETTINGS) {
    // eslint-disable-next-line no-await-in-loop
    const exists = await db.collection('inventorysettings').findOne({ settingKey: setting.settingKey });
    if (exists) console.log(`\nSetting ${setting.settingKey}: exists (${JSON.stringify(exists.settingValue)})`);
    else {
      console.log(`\nSetting ${setting.settingKey}: missing, ${apply ? 'creating it' : 'would be created'} (${JSON.stringify(setting.settingValue)})`);
      // eslint-disable-next-line no-await-in-loop
      if (apply) await db.collection('inventorysettings').insertOne({ ...setting, createdAt: new Date(), updatedAt: new Date() });
    }
  }
  if (!apply) console.log(`\nDry run. Add ${applyFlags} to write.`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
