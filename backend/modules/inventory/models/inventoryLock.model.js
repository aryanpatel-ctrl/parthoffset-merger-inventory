const mongoose = require('mongoose');

/**
 * A row per business key that must be checked one request at a time (e.g. "one open MR per Sales Order").
 * Inside a transaction, the request first bumps the row of its key: a second request for the same key at the
 * same moment then conflicts and is retried after the first one committed, so it sees what the first created.
 */
const inventoryLockSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    count: { type: Number, default: 0 },
  },
  { timestamps: true }
);

/** Take the lock of a key inside the session's transaction */
inventoryLockSchema.statics.take = function (key, session) {
  return this.updateOne({ key }, { $inc: { count: 1 } }, { upsert: true, session });
};

module.exports = mongoose.model('InventoryLock', inventoryLockSchema);
