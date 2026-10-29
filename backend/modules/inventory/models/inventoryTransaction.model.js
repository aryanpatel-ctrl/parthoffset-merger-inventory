const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');

/**
 * Inventory Transaction Schema
 * Audit log for all stock movements
 * Every stock change must create a transaction record
 */
const inventoryTransactionSchema = new mongoose.Schema(
  {
    // Transaction ID: TXN-2024-0001
    transactionId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Transaction type
    transactionType: {
      type: String,
      enum: ['grn', 'issue', 'return', 'adjustment', 'job_work_out', 'job_work_in', 'transfer', 'opening'],
      required: true,
    },
    // What physically happened (ERPNext / SAP movement type); transactionType is kept for older readers
    movementType: {
      type: String,
      enum: ['receipt', 'putaway', 'issue', 'issue_return', 'transfer', 'to_quarantine', 'from_quarantine', 'qc_sample_destroyed', 'scrap', 'return_to_supplier', 'adjustment', 'opening', 'job_work_out', 'job_work_in'],
    },
    // Dimensions (#36, #39): the bin the balance lives in, the document's own quantity and unit, the stock unit
    location: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation' },
    docQty: { type: Number },
    docUom: { type: String, trim: true },
    conversionFactor: { type: Number },
    stockUom: { type: String, trim: true },
    // The document's date (reporting, period lock); the ledger order itself is createdAt
    postingDate: { type: Date },
    valuationRate: { type: Number },

    // Reference document
    referenceType: {
      type: String,
      enum: ['GRN', 'GoodsReceiptNote', 'MaterialIssue', 'JobWorkChallan', 'StockAdjustment', 'InventoryAudit', 'Opening', 'StockTransfer', 'PurchaseReturn'],
    },
    referenceId: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'referenceType',
    },
    referenceNumber: {
      type: String,
      trim: true,
    },

    // Item details
    inventoryStock: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryStock',
    },
    itemType: {
      type: String,
      trim: true,
    },
    itemName: {
      type: String,
      trim: true,
    },
    batchNumber: {
      type: String,
      trim: true,
    },

    // Location (for transfers, we have from and to)
    fromLocation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryLocation',
    },
    fromLocationName: {
      type: String,
      trim: true,
    },
    toLocation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryLocation',
    },
    toLocationName: {
      type: String,
      trim: true,
    },

    // Quantity movement (Positive for IN, Negative for OUT)
    quantity: {
      type: Number,
      required: true,
    },
    unit: {
      type: String,
      trim: true,
    },

    // Balance tracking
    balanceBefore: {
      type: Number,
    },
    balanceAfter: {
      type: Number,
    },

    // Valuation
    rate: {
      type: Number,
    },
    value: {
      type: Number,
    },

    // Transaction details
    transactionDate: {
      type: Date,
      required: true,
    },
    transactionBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    // Remarks
    remarks: {
      type: String,
      trim: true,
    },

    // ===== Stock ledger (see services/stockLedger.service.js) =====
    // One key per posted line (e.g. GRN:<id>:line-2): a movement whose key is already here is not posted again
    idempotencyKey: {
      type: String,
      trim: true,
    },
    // Reversed: this row and its reversing row (reversalOf) are both marked; they add up to zero
    isCancelled: {
      type: Boolean,
      default: false,
    },
    reversalOf: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryTransaction',
    },
    cancelledAt: {
      type: Date,
    },
    cancelReason: {
      type: String,
      trim: true,
    },
    // Stock on hand when the ledger started (scripts/ledger-opening-balance.js); the balance counts from here
    isOpening: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for faster queries
// Note: transactionId already has unique index from schema definition
inventoryTransactionSchema.index({ inventoryStock: 1, transactionDate: -1 });
inventoryTransactionSchema.index({ transactionType: 1, transactionDate: -1 });
inventoryTransactionSchema.index({ referenceType: 1, referenceId: 1 });
inventoryTransactionSchema.index({ transactionDate: -1 });
inventoryTransactionSchema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } }, name: 'idempotencyKey_unique' }
);
inventoryTransactionSchema.index({ inventoryStock: 1, createdAt: 1 });

// Static method to generate transaction ID
inventoryTransactionSchema.statics.generateTransactionId = async function (session) {
  const Counter = require('../../../core/models').Counter;
  const year = new Date().getFullYear();
  const counterName = `inventory_transaction_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { name: counterName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const paddedSeq = String(counter.seq).padStart(5, '0');
  return `TXN-${year}-${paddedSeq}`;
};

// No audit plugin: the stock ledger (InventoryTransaction) is the audit trail for stock, and auditing
// every stock write doubled the database work of each receipt / issue

const InventoryTransaction = mongoose.model('InventoryTransaction', inventoryTransactionSchema);

module.exports = InventoryTransaction;
