/**
 * Reorder level of one item (ERPNext "Item Reorder", user decision 2026-10-26): when the item's PROJECTED stock
 * (services/projectedStock.service.js) is at or below `reorderLevel`, Stock › Low stock suggests buying `reorderQty`.
 * Nothing is bought by itself: the buyer ticks the items and a draft advance-purchase MR is made, which goes through
 * the owner's approval like any MR.
 *
 * One rule per item for the whole factory (owner's choice): the item master when the item has one, else type + name.
 * Quantities are in the item's STOCK unit (Sheets for paper, the ink's unit symbol, ...), the unit stock rows keep.
 */
const mongoose = require('mongoose');
const auditPlugin = require('../../../utils/auditPlugin');

/** The one-rule-per-item key: the master id, else type + the name in lower case with single spaces */
const normalizeName = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
const ruleKeyOf = ({ item, itemType, itemName }) => {
  const id = item && (item._id || item);
  return id ? `item:${String(id)}` : `name:${itemType || 'other'}:${normalizeName(itemName)}`;
};

const itemReorderRuleSchema = new mongoose.Schema(
  {
    itemType: { type: String, enum: ['paper', 'ink', 'films', 'packing', 'other'], required: true },
    item: { type: mongoose.Schema.Types.ObjectId, refPath: 'itemModel' },
    itemModel: { type: String, enum: ['Paper', 'InkAndChemical', null] },
    itemName: { type: String, required: true, trim: true },
    itemCode: { type: String, trim: true },
    // The item's stock unit (the master's stockUom; for an item without a master, the unit its stock rows keep)
    unit: { type: String, required: true, trim: true },
    // At or below this projected stock the item is "low"
    reorderLevel: { type: Number, required: true, min: 0 },
    // What to buy then (ERPNext: more when even that leaves the item at or below the level)
    reorderQty: { type: Number, required: true, min: 0 },
    // Days a supplier needs: the MR's "Required by" is today + the longest lead time of its items
    leadTimeDays: { type: Number, min: 0, max: 365, default: 7 },
    // Set by the save hook from item / type + name: one live rule per item (unique index below)
    ruleKey: { type: String, required: true },
    status: { type: String, enum: ['active', 'deleted'], default: 'active' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

itemReorderRuleSchema.pre('validate', function setKey(next) {
  this.ruleKey = ruleKeyOf(this);
  next();
});

// One live rule per item (a deleted rule keeps its row for the audit trail)
itemReorderRuleSchema.index({ ruleKey: 1 }, { unique: true, partialFilterExpression: { status: 'active' } });
itemReorderRuleSchema.index({ status: 1, itemName: 1 });

itemReorderRuleSchema.plugin(auditPlugin, { modelName: 'ItemReorderRule' });

const ItemReorderRule = mongoose.model('ItemReorderRule', itemReorderRuleSchema);

module.exports = ItemReorderRule;
module.exports.ruleKeyOf = ruleKeyOf;
module.exports.normalizeName = normalizeName;
