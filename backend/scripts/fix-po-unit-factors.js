/**
 * One-off (2026-10-24): PO lines made by "Send for PO" before 2026-10-24 never got their unit factor (#36): a paper
 * line in Ream or Kg was saved with conversionFactor 1 and no stockUom, so the MR counted 10 Ream as 10 Sheets and a
 * GRN would book 100 Kg as 100 Sheets. Since the fix such a line is refused at GRN until the PO is revised; this
 * script finds them all and, with --apply, gives the open ones their factor. Dry run by default: nothing is written.
 *
 *   node scripts/fix-po-unit-factors.js            list the PO lines (and what their factor should be)
 *   node scripts/fix-po-unit-factors.js --apply    set conversionFactor + stockUom on the lines that received nothing,
 *                                                  then re-sum the MRs of the POs changed
 *
 * Only lines with a master item and no stockUom are looked at (a line saved with its stock unit is right). A line
 * whose unit IS the stock unit just gets stockUom (factor 1, nothing changes). A line that already received goods
 * (or has a GRN in progress) is only listed: its stock was booked 1 : 1 and is corrected by a stock adjustment, by
 * hand, after checking it. Cancelled and deleted POs are skipped.
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * --apply writes only with --confirm=<database name> as well.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb } = require('./scriptDb');

(async () => {
  // MONGO_DB_NAME applied, database printed; writes only with --apply --confirm=<database> (scriptDb.js)
  const { apply, applyFlags } = await connectScriptDb();
  // The models the unit rules and the MR re-sum read
  require('../modules/master/models');
  require('../modules/inventory/models');
  const uom = require('../modules/inventory/services/uom');
  const PurchaseOrder = mongoose.model('PurchaseOrder');
  const GRN = mongoose.model('GRN');

  const pos = await PurchaseOrder.find({
    status: { $ne: 2 }, poStatus: { $ne: 'cancelled' },
    items: { $elemMatch: { item: { $ne: null }, itemModel: { $ne: null }, $or: [{ stockUom: { $exists: false } }, { stockUom: null }, { stockUom: '' }] } },
  }).select('poNumber poStatus items materialRequisition materialRequisitions').lean();

  const changedPos = [];
  let toFix = 0; let received = 0; let unitOnly = 0; let noConversion = 0;
  for (const po of pos) {
    // eslint-disable-next-line no-await-in-loop
    const openGrnLines = new Set((await GRN.find({ purchaseOrder: po._id, status: { $ne: 2 }, grnStatus: { $nin: ['cancelled'] } }).select('items.poItemId').lean())
      .flatMap((g) => (g.items || []).map((l) => String(l.poItemId))));
    const sets = {};
    for (const [i, line] of po.items.entries()) {
      if (!line.item || !line.itemModel || line.stockUom) continue;
      const copy = [{ item: line.item, itemModel: line.itemModel, itemName: line.itemName, unit: line.unit }];
      try {
        // eslint-disable-next-line no-await-in-loop
        await uom.resolveLineFactors(copy);
      } catch (error) {
        noConversion += 1;
        console.log(`  ${po.poNumber || po._id} line ${i + 1} "${line.itemName}": ${error.message}  (fix by hand)`);
        continue;
      }
      const { stockUom, conversionFactor } = copy[0];
      const sameUnit = uom.sameUom(line.unit, stockUom);
      const hasReceipts = (Number(line.receivedQty) || 0) > 0 || openGrnLines.has(String(line._id));
      const label = `  ${po.poNumber || `draft ${po._id}`} (${po.poStatus}) line ${i + 1} "${line.itemName}": ${line.quantity} ${line.unit}, stocked in ${stockUom}`;
      if (sameUnit) {
        unitOnly += 1;
        sets[`items.${i}.stockUom`] = stockUom;
        continue;
      }
      if (hasReceipts) {
        received += 1;
        console.log(`${label}, factor should be ${conversionFactor} (now ${line.conversionFactor || 1}); ALREADY RECEIVED ${line.receivedQty || 0} ${line.unit} (or a GRN is in progress): stock was booked 1 : 1, correct it with a stock adjustment after checking. Not changed.`);
        continue;
      }
      toFix += 1;
      console.log(`${label}: factor ${line.conversionFactor || 1} → ${conversionFactor}${apply ? '  (set)' : ''}`);
      sets[`items.${i}.stockUom`] = stockUom;
      sets[`items.${i}.conversionFactor`] = conversionFactor;
    }
    if (Object.keys(sets).length && apply) {
      // eslint-disable-next-line no-await-in-loop
      await PurchaseOrder.collection.updateOne({ _id: po._id }, { $set: sets });
      changedPos.push(po);
    }
  }

  if (apply && changedPos.length) {
    const purchaseOrderService = require('../modules/inventory/services/purchaseOrder.service');
    for (const po of changedPos) {
      // eslint-disable-next-line no-await-in-loop
      await purchaseOrderService.recomputeMrsOf(po);
    }
    console.log(`\nMRs of ${changedPos.length} PO(s) re-summed.`);
  }
  console.log(`\nPOs looked at: ${pos.length}. Lines to convert: ${toFix}; same unit (stockUom only): ${unitOnly}; already received (by hand): ${received}; no known conversion (by hand): ${noConversion}.`);
  if (!apply) console.log(`Dry run. Add ${applyFlags} to write.`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
