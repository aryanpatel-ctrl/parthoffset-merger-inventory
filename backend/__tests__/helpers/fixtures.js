/**
 * Small builders for integration tests. Everything is created straight in the database; the services under
 * test are the only code that moves stock.
 */
const mongoose = require('mongoose');
const models = require('../../modules/inventory/models');

const { InventoryLocation, InventoryStock, InventorySettings, InventoryTransaction } = models;

const userId = () => new mongoose.Types.ObjectId();

/** A real user with one role holding exactly these rights (service rules that read the user's rights): its id */
let roleSeq = 0;
const userWith = async (permissions = []) => {
  const { User, Role } = require('../../core/models');
  roleSeq += 1;
  const role = await Role.create({ roleId: 5000 + roleSeq + Math.floor(Math.random() * 1e6), roleName: `Fixture role ${roleSeq}`, permissions, status: 1 });
  const user = await User.create({ name: `Fixture user ${roleSeq}`, email: `fixture${roleSeq}.${Date.now()}@test.local`, userName: `fixture${roleSeq}${Date.now()}`, password: 'x', roles: [role._id], status: 1, tokenVersion: 1 });
  return user._id;
};

let locationSeq = 0;
const location = async (overrides = {}) => {
  locationSeq += 1;
  const code = overrides.locationCode || `T-LOC-${locationSeq}`;
  return InventoryLocation.create({
    locationCode: code,
    warehouse: overrides.warehouse || 'Test Store',
    zone: overrides.zone || 'A',
    rack: overrides.rack || String(locationSeq),
    fullName: overrides.fullName || `Test Store - A - ${locationSeq}`,
    locationType: overrides.locationType || 'warehouse',
    isActive: true,
    status: 1,
    ...overrides,
  });
};

/**
 * A stock row as the ledger would create it (quantity 0) or with a legacy balance (quantity > 0 and no ledger
 * rows: a row from before the stock ledger existed).
 */
const stock = async (overrides = {}) => {
  const loc = overrides.location ? null : await location();
  const quantity = overrides.quantity || 0;
  const rate = overrides.rate || 0;
  return InventoryStock.create({
    itemType: overrides.itemType || 'other',
    itemName: overrides.itemName || 'Test item',
    itemCode: overrides.itemCode || 'TI-1',
    location: overrides.location || loc._id,
    locationName: overrides.locationName || (loc ? loc.fullName : undefined),
    batchNumber: overrides.batchNumber,
    expiryDate: overrides.expiryDate,
    retestDate: overrides.retestDate,
    lastInDate: overrides.lastInDate,
    quantity,
    reservedQty: overrides.reservedQty || 0,
    availableQty: Math.max(0, quantity - (overrides.reservedQty || 0)),
    unit: overrides.unit || 'kg',
    stockUom: overrides.unit || 'kg',
    rate,
    value: quantity * rate,
    status: 1,
  });
};

const setting = async (settingKey, settingValue, category = 'stock') => {
  const valueType = typeof settingValue === 'number' ? 'number' : typeof settingValue === 'boolean' ? 'boolean' : 'string';
  return InventorySettings.findOneAndUpdate(
    { settingKey },
    { settingKey, settingValue, category, valueType, status: 1 },
    { upsert: true, new: true }
  );
};

/** All ledger rows of a stock row, oldest first */
const ledgerOf = (stockId) => InventoryTransaction.find({ inventoryStock: stockId }).sort({ createdAt: 1 }).lean();

const reload = (stockId) => InventoryStock.findById(stockId).lean();

module.exports = { userId, userWith, location, stock, setting, ledgerOf, reload, models };
