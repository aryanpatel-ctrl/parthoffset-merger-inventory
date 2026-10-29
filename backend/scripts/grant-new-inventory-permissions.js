/**
 * One-off: give the new inventory permissions (2026-10-18) to the roles that already hold the related right,
 * so nobody loses a button at deploy. Idempotent; prints what it did and what to review.
 *
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/grant-new-inventory-permissions.js            (dry run)
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/grant-new-inventory-permissions.js --apply --confirm=<database>
 *
 * New permissions (seed_inventory_permissions.js creates them; run that first):
 *   materialRequisition_cancel  cancel an MR, also an approved one          → roles with materialRequisition_approve
 *   purchaseOrder_send          send / resend / revise / reopen a PO         → roles with purchaseOrder_update
 *   purchaseOrder_cancel        cancel a PO, also one sent to the supplier   → roles with purchaseOrder_approve
 *   vendorRFQ_cancel            cancel an RFQ, also one sent to suppliers    → roles with vendorRFQ_approve
 *   materialIssue_issue         confirm an issue / take a return             → roles with grn_post (store keepers)
 *   materialIssue_cancel        cancel an issue, also an issued one          → roles with grn_post
 * Super Admin roles need nothing (they bypass permission checks).
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { connectScriptDb, failScript } = require('./scriptDb');
const Role = require('../core/models/role.model');
const Permission = require('../core/models/permission.model');

const GRANTS = [
  { when: 'materialRequisition_approve', give: ['materialRequisition_cancel'] },
  { when: 'purchaseOrder_update', give: ['purchaseOrder_send'] },
  { when: 'purchaseOrder_approve', give: ['purchaseOrder_cancel'] },
  { when: 'vendorRFQ_approve', give: ['vendorRFQ_cancel'] },
  { when: 'grn_post', give: ['materialIssue_issue', 'materialIssue_cancel'] },
];
const NEW_KEYS = [...new Set(GRANTS.flatMap((g) => g.give))];

const main = async () => {
  // MONGO_DB_NAME applied (MONGO_URI alone is the cluster's default database), database printed; writes only with
  // --apply --confirm=<database> (scriptDb.js)
  const { apply, applyFlags } = await connectScriptDb();

  const known = new Set((await Permission.find({ permissionValue: { $in: NEW_KEYS } }).select('permissionValue').lean()).map((p) => p.permissionValue));
  const missing = NEW_KEYS.filter((k) => !known.has(k));
  if (missing.length) {
    console.error(`Permissions not seeded yet: ${missing.join(', ')}. Run node seed_inventory_permissions.js first.`);
    process.exit(1);
  }

  const roles = await Role.find({ status: { $ne: 2 } }).lean();
  for (const role of roles) {
    const has = new Set(role.permissions || []);
    const isSuperAdmin = String(role.roleName || '').toLowerCase().replace(/\s/g, '').includes('superadmin');
    if (isSuperAdmin) continue;
    const add = [...new Set(GRANTS.filter((g) => has.has(g.when)).flatMap((g) => g.give).filter((k) => !has.has(k)))];
    if (!add.length) continue;
    console.log(`${apply ? 'Granting' : 'Would grant'} ${role.roleName}: ${add.join(', ')}`);
    if (apply) {
      // eslint-disable-next-line no-await-in-loop
      await Role.updateOne({ _id: role._id }, { $addToSet: { permissions: { $each: add } } });
    }
  }

  // Roles that could edit issues but will no longer be able to confirm them: an admin should look at these
  const review = roles.filter((r) => (r.permissions || []).includes('materialIssue_update') && !(r.permissions || []).includes('grn_post'));
  if (review.length) {
    console.log('\nReview: these roles edit material issues but do not post stock, so they get no materialIssue_issue:');
    review.forEach((r) => console.log(`  - ${r.roleName}`));
  }
  if (!apply) console.log(`\nDry run. Add ${applyFlags} to write.`);
  await mongoose.disconnect();
};

main().catch((e) => failScript(e));
