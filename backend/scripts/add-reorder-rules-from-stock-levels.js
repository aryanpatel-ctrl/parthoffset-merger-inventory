/**
 * Reorder levels (ItemReorderRule, Stock › Low stock, 2026-10-26) proposed from the old per-stock-row levels: a stock
 * row's reorderLevel (or its minLevel when it has no reorder level) was the old "low stock" mark. One rule per item
 * (its master, else type + name, the rule's own key), in the item's stock unit:
 *   reorder level     the largest level on the item's rows
 *   reorder quantity  maxLevel − reorder level when a row has a larger maxLevel, else the reorder level itself
 *   lead time         7 days
 * Items that already have a live rule are left alone. The stock rows are not changed.
 *
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/add-reorder-rules-from-stock-levels.js            # dry run: prints the rules
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/add-reorder-rules-from-stock-levels.js --apply --confirm=<database>   # writes them
 *
 * Safe to run again: an item with a rule is skipped.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { connectScriptDb, failScript } = require('./scriptDb');
const InventoryStock = require('../modules/inventory/models/inventoryStock.model');
const ItemReorderRule = require('../modules/inventory/models/itemReorderRule.model');
const uom = require('../modules/inventory/services/uom');

// Set from the command line by connectScriptDb (--apply needs --confirm=<database> too), or by run({ write })
let apply = false;
const num = (v) => Number(v) || 0;
const round = (v) => Math.round(num(v) * 1e6) / 1e6;

/**
 * The proposed rules
 * @param {Object} [options] - write: true writes (default: the command line's --apply, once confirmed); log: printer
 * @returns {Promise<{ proposed: Array, skipped: number, written: number }>}
 */
const run = async ({ write, log = console.log } = {}) => {
  if (write !== undefined) apply = write;
  const rows = await InventoryStock.find({
    status: { $ne: 2 },
    $or: [{ reorderLevel: { $gt: 0 } }, { minLevel: { $gt: 0 } }],
  }).select('itemType item itemModel itemName itemCode unit stockUom reorderLevel minLevel maxLevel').lean();
  const byKey = new Map();
  rows.forEach((r) => {
    const key = ItemReorderRule.ruleKeyOf(r);
    const level = num(r.reorderLevel) || num(r.minLevel);
    const it = byKey.get(key) || {
      itemType: r.itemType === 'chemical' ? 'ink' : r.itemType, item: r.item || null, itemModel: r.item ? r.itemModel || null : null,
      itemName: String(r.itemName || '').trim(), itemCode: r.itemCode || '', unit: uom.normalizeUom(r.stockUom || r.unit), level: 0, max: 0,
    };
    it.level = Math.max(it.level, level);
    it.max = Math.max(it.max, num(r.maxLevel));
    byKey.set(key, it);
  });
  const existing = new Set((await ItemReorderRule.find({ status: 'active', ruleKey: { $in: [...byKey.keys()] } }).select('ruleKey').lean()).map((r) => r.ruleKey));
  const proposed = [];
  let skipped = 0;
  let written = 0;
  for (const [key, it] of byKey) {
    if (existing.has(key)) {
      skipped += 1;
      log(`SKIP ${it.itemName}: already has a reorder level`);
      continue;
    }
    const rule = {
      itemType: it.itemType, item: it.item, itemModel: it.itemModel, itemName: it.itemName, itemCode: it.itemCode, unit: it.unit || 'Pcs',
      reorderLevel: round(it.level), reorderQty: round(it.max > it.level ? it.max - it.level : it.level), leadTimeDays: 7, status: 'active',
    };
    proposed.push(rule);
    log(`${apply ? 'ADD' : 'WOULD ADD'} ${rule.itemName}: reorder at ${rule.reorderLevel} ${rule.unit}, buy ${rule.reorderQty} ${rule.unit}, lead time 7 days`);
    if (apply) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await ItemReorderRule.create(rule);
        written += 1;
      } catch (error) {
        log(`NOT ADDED ${rule.itemName}: ${error.code === 11000 ? 'a rule was added in the meantime' : error.message}`);
      }
    }
  }
  log(`${proposed.length} rule(s) ${apply ? `proposed, ${written} written` : 'proposed'}; ${skipped} item(s) already had one.${apply ? '' : ' Dry run: add --apply --confirm=<database> to write.'}`);
  return { proposed, skipped, written };
};

module.exports = { run };

if (require.main === module) {
  (async () => {
    const db = await connectScriptDb();
    await run({ write: db.apply });
    await mongoose.disconnect();
  })().catch((e) => failScript(e));
}
