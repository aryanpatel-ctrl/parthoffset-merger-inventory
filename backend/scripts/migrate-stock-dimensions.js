/**
 * Phase 2a migration (idempotent, additive): stock rows get stockUom (= unit), locations get locationType
 * 'warehouse', ledger rows get movementType / postingDate / stockUom / docQty from their existing fields, and a
 * Quarantine location exists. Nothing is recounted, wiped or renamed.
 *
 *   node scripts/migrate-stock-dimensions.js                          dry run: counts only, nothing written
 *   node scripts/migrate-stock-dimensions.js --apply --confirm=<db>   writes
 * (--dry is still accepted: it is the default now.)
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 * Do NOT run on the shared Atlas database without approval.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb, failScript } = require('./scriptDb');
require('../modules/inventory/models');

const MOVEMENT_OF = { grn: 'receipt', issue: 'issue', return: 'issue_return', adjustment: 'adjustment', job_work_out: 'job_work_out', job_work_in: 'job_work_in', transfer: 'transfer', opening: 'opening' };

(async () => {
  const { apply, applyFlags } = await connectScriptDb();
  const Stock = mongoose.model('InventoryStock');
  const Loc = mongoose.model('InventoryLocation');
  const Txn = mongoose.model('InventoryTransaction');

  const stocks = await Stock.countDocuments({ stockUom: { $in: [null, ''] } });
  const locs = await Loc.countDocuments({ locationType: { $in: [null, ''] } });
  const txns = await Txn.countDocuments({ movementType: { $in: [null, ''] } });
  console.log(`stock rows without stockUom: ${stocks} · locations without type: ${locs} · ledger rows without movementType: ${txns}${apply ? '' : ' (dry run, nothing written)'}`);
  if (apply) {
    await Stock.updateMany({ stockUom: { $in: [null, ''] } }, [{ $set: { stockUom: '$unit' } }]);
    await Loc.updateMany({ locationType: { $in: [null, ''] } }, { $set: { locationType: 'warehouse' } });
    for (const [type, movement] of Object.entries(MOVEMENT_OF)) {
      // eslint-disable-next-line no-await-in-loop
      await Txn.updateMany({ transactionType: type, movementType: { $in: [null, ''] } }, [{ $set: { movementType: movement, postingDate: { $ifNull: ['$postingDate', '$transactionDate'] }, stockUom: { $ifNull: ['$stockUom', '$unit'] }, docQty: { $ifNull: ['$docQty', '$quantity'] }, docUom: { $ifNull: ['$docUom', '$unit'] }, conversionFactor: { $ifNull: ['$conversionFactor', 1] }, valuationRate: { $ifNull: ['$valuationRate', '$rate'] } } }]);
    }
    const quarantine = await require('../modules/inventory/services/inventoryLocation.service').ensureQuarantine();
    console.log(`quarantine location: ${quarantine.locationCode} (${quarantine._id})`);
  } else {
    console.log(`Dry run. Add ${applyFlags} to write (the Quarantine location is also made then, when missing).`);
  }
  await mongoose.disconnect();
  console.log('done');
})().catch((e) => failScript(e));
