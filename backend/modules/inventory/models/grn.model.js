const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const auditPlugin = require("../../../utils/auditPlugin");
const { lifecycleFields } = require('../../../core/utils/docLifecycle');
const { supplierSnapshotDef } = require('../services/partySnapshot');

/**
 * GRN (Goods Receipt Note) Schema
 * Receiving goods from vendor against Purchase Order
 * Workflow: Draft → Pending QC → QC Passed/Failed → Posted to Inventory
 */
const grnSchema = new mongoose.Schema(
  {
    // Auto-generated: GRN-2024-0001
    grnNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Reference to Purchase Order
    purchaseOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PurchaseOrder',
      required: true,
    },
    // The PO version (revision number) the supplier had when the goods were received: the receipt, its stock value
    // and its purchase return are priced at that version, never at a revision being prepared (landedCost.poVersionAt)
    poRevision: {
      type: Number,
    },

    // Supplier (denormalized from PO)
    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Supplier',
      required: true,
    },
    // The supplier as when the goods were received (shown on the GRN / Quality Check, not the master as it is now)
    supplierSnapshot: supplierSnapshotDef,

    // Receipt details
    receiptDate: {
      type: Date,
      required: true,
    },
    // Supplier DC (Delivery Challan)
    challanNumber: {
      type: String,
      trim: true,
    },
    challanDate: {
      type: Date,
    },
    // Supplier Invoice (separate from DC)
    supplierInvoiceNo: {
      type: String,
      trim: true,
    },
    supplierInvoiceDate: {
      type: Date,
    },
    // Transport details
    vehicleNumber: {
      type: String,
      trim: true,
    },
    transporterName: {
      type: String,
      trim: true,
    },
    driverName: {
      type: String,
      trim: true,
    },
    lrNumber: {
      type: String,
      trim: true,
    },
    lotNumber: {
      type: String,
      trim: true,
    },
    dcChallan: {
      name: { type: String },
      path: { type: String },
    },
    // Receiving details
    // Made from a gate entry (#29): header details and challan quantities came from it
    gateEntry: { type: mongoose.Schema.Types.ObjectId, ref: 'GateEntry' },
    receivingWarehouse: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryLocation',
    },
    numberOfPackages: {
      type: Number,
      default: 0,
    },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Received items
    items: [
      {
        // Reference to PO item
        poItemIndex: {
          type: Number,
          required: true,
        },
        // Unit of measure (#36): the line's unit, and its factor to the item's stock unit (quantity × factor = stock qty)
        conversionFactor: { type: Number, default: 1, min: 0 },
        stockUom: { type: String, trim: true },
        // Batch re-test date (#30 / #60): FEFO picking uses it after the expiry date
        retestDate: { type: Date },
        // GST classification, copied from the PO line (B6)
        hsnCode: { type: String, trim: true },
        // _id of the PO line (the link used for matching; poItemIndex is kept for GRNs made before it existed)
        poItemId: {
          type: mongoose.Schema.Types.ObjectId,
        },
        itemType: {
          type: String,
          enum: ['paper', 'ink', 'films', 'packing', 'other'],
          required: true,
        },
        item: {
          type: mongoose.Schema.Types.ObjectId,
          refPath: 'items.itemModel',
        },
        itemModel: {
          type: String,
          enum: ['Paper', 'InkAndChemical'],
        },
        itemCode: {
          type: String,
          trim: true,
        },
        itemName: {
          type: String,
          required: true,
          trim: true,
        },
        specification: {
          type: String,
          trim: true,
        },
        // Quantities
        orderedQty: {
          type: Number,
          required: true,
        },
        receivedQty: {
          type: Number,
          required: true,
          min: 0,
        },
        acceptedQty: {
          type: Number,
          required: true,
          min: 0,
        },
        rejectedQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        shortageQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        // Previously received qty (for partial deliveries against same PO item)
        previousReceivedQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        // Pending qty (orderedQty - previousReceivedQty - current receivedQty)
        pendingQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        // Weight verification (optional, for paper/heavy items)
        weight: {
          type: Number,
          default: 0,
        },
        weightUnit: {
          type: String,
          enum: ['kg', 'gm', 'ton'],
          default: 'kg',
        },
        rejectionReason: {
          type: String,
          trim: true,
        },
        rejectionReasonCode: {
          type: String,
          enum: [
            'gsm_not_matching',
            'size_incorrect',
            'physical_damage',
            'wrong_shade',
            'moisture_high',
            'poor_surface',
            'wrong_brand',
            'expired',
            'quantity_mismatch',
            'other',
          ],
        },
        // Batch & Storage
        batchNumber: {
          type: String,
          trim: true,
        },
        // Batch the rejected goods were put in quarantine under (set on posting: batchNumber, else "QC-<GRN no>")
        quarantineBatch: {
          type: String,
          trim: true,
        },
        expiryDate: {
          type: Date,
        },
        manufacturingDate: {
          type: Date,
        },
        storageLocation: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryLocation',
        },
        // The bin's name when the goods were put in (filled at receipt / posting): shown on the GRN, so renaming or
        // re-using the bin later does not change where this receipt says the goods went
        locationName: {
          type: String,
          trim: true,
        },
        // Pricing
        unit: {
          type: String,
          required: true,
          trim: true,
        },
        rate: {
          type: Number,
          required: true,
        },
        amount: {
          type: Number,
          required: true,
        },
        // QC details per item
        // What the supplier's challan says for this line (#35); a difference from receivedQty needs a reason
        challanQty: { type: Number, min: 0 },
        varianceReason: {
          code: { type: String, enum: ['transit_shortage', 'transit_damage', 'excess_supplied', 'counting_error', 'other'] },
          text: { type: String, trim: true },
        },
        // Consumed by the quality check itself (#42): received = accepted + rejected + sample destroyed
        sampleDestroyedQty: { type: Number, default: 0, min: 0 },
        qcStatus: {
          type: String,
          enum: ['pending', 'passed', 'failed', 'partial'],
          default: 'pending',
        },
        qcRemarks: {
          type: String,
          trim: true,
        },
      },
    ],

    // Financial summary
    subtotal: {
      type: Number,
      required: true,
    },
    totalGstAmount: {
      type: Number,
      default: 0,
    },
    totalAmount: {
      type: Number,
      required: true,
    },

    // Sent to Quality Check: who sent it and when (point-in-time; an amendment starts again without them)
    qcSubmittedAt: {
      type: Date,
    },
    qcSubmittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Quality Check
    qualityCheckRequired: {
      type: Boolean,
      default: true,
    },
    qualityCheckDone: {
      type: Boolean,
      default: false,
    },
    qualityCheckDate: {
      type: Date,
    },
    qualityCheckNotes: {
      type: String,
      trim: true,
    },
    qualityCheckedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // GRN Status
    grnStatus: {
      type: String,
      enum: ['draft', 'pending_qc', 'qc_passed', 'qc_failed', 'posted', 'cancelled'],
      default: 'draft',
    },

    // Posting to inventory
    postedToInventory: {
      type: Boolean,
      default: false,
    },
    postedAt: {
      type: Date,
    },
    postedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Transaction references (created when posting)
    inventoryTransactions: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'InventoryTransaction',
      },
    ],

    // Purchase Return reference (if created for rejected items)
    // Part of the rejected goods sent back to Quality Check for a retest (its purchase return holds the quantities)
    retestPending: { type: Boolean, default: false },
    purchaseReturn: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PurchaseReturn',
    },

    // General remarks
    remarks: {
      type: String,
      trim: true,
    },

    // Attachments (wireframe style - array of files)
    attachments: [
      {
        name: { type: String, trim: true },
        path: { type: String, trim: true },
      },
    ],

    // Soft delete pattern: 0=inactive, 1=active, 2=deleted
    status: {
      type: Number,
      default: 1,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

// Document lifecycle: docstatus 0 draft / 1 submitted / 2 cancelled, and the cancelled document an amendment replaces
grnSchema.add(lifecycleFields('GRN'));
grnSchema.index({ status: 1, docstatus: 1 });

// Indexes for faster queries
grnSchema.index({ grnStatus: 1, receiptDate: -1 });
grnSchema.index({ purchaseOrder: 1 });
grnSchema.index({ vendor: 1, createdAt: -1 });
grnSchema.index({ status: 1, grnStatus: 1 });
grnSchema.index({ postedToInventory: 1 });
// The same supplier challan cannot be received twice on live GRNs (#37)
grnSchema.index(
  { supplier: 1, challanNumber: 1 },
  { unique: true, partialFilterExpression: { challanNumber: { $type: 'string', $gt: '' }, status: 1, grnStatus: { $in: ['draft', 'pending_qc', 'qc_passed', 'qc_failed', 'posted'] } } }
);
// List pages: active records, latest change first
grnSchema.index({ status: 1, updatedAt: -1 });
// Quality Check › Retest: only the few GRNs waiting for a retest are indexed
grnSchema.index({ retestPending: 1 }, { partialFilterExpression: { retestPending: true } });

// Quantities match when they differ by less than this (QC records 6 decimals); money is kept in paise
const QTY_TOLERANCE = 1e-6;
const paise = (v) => Math.round((Number(v) || 0) * 100) / 100;

// Pre-save hook to calculate amounts and shortages
grnSchema.pre('save', function (next) {
  if (this.items && this.items.length > 0) {
    let subtotal = 0;

    this.items.forEach((item) => {
      // Calculate total received so far (previous + current)
      const totalReceivedSoFar = (item.previousReceivedQty || 0) + (item.receivedQty || 0);

      // Calculate pending qty (what's still remaining to be delivered)
      item.pendingQty = Math.max(0, (item.orderedQty || 0) - totalReceivedSoFar);

      // Calculate shortage (if received less than ordered in this GRN)
      item.shortageQty = Math.max(0, (item.orderedQty || 0) - (item.receivedQty || 0));

      // Ensure accepted + rejected = received. Compared with a small tolerance: in floating point 0.1 + 0.2 is not
      // 0.3, and an exact compare rewrote a correct accepted 0.1 to 0.09999…
      const accounted = (item.acceptedQty || 0) + (item.rejectedQty || 0) + (item.sampleDestroyedQty || 0);
      if (Math.abs(accounted - (item.receivedQty || 0)) > QTY_TOLERANCE) {
        // Auto-adjust if not matching (at the 6 decimals quantities are kept to)
        item.acceptedQty = Math.max(0, Math.round(((item.receivedQty || 0) - (item.rejectedQty || 0) - (item.sampleDestroyedQty || 0)) * 1e6) / 1e6);
      }

      // Amount based on accepted qty, in paise like the services write it (10.11 × 120 is 1213.1999… unrounded)
      item.amount = paise((item.acceptedQty || 0) * (item.rate || 0));
      subtotal += item.amount;
    });

    this.subtotal = paise(subtotal);
    // GST calculation would be done in service based on PO
    this.totalAmount = paise(subtotal + (this.totalGstAmount || 0));
  }
  next();
});

// Static method to generate GRN number
grnSchema.statics.generateGRNNumber = async function (session) {
  const Counter = require('../../../core/models').Counter;
  const year = new Date().getFullYear();
  const counterName = `grn_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { name: counterName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const paddedSeq = String(counter.seq).padStart(4, '0');
  return `GRN-${year}-${paddedSeq}`;
};

// Virtual to get total accepted quantity
grnSchema.virtual('totalAcceptedQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.acceptedQty || 0), 0);
});

// Virtual to get total rejected quantity
grnSchema.virtual('totalRejectedQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.rejectedQty || 0), 0);
});

// Virtual to check if all items passed QC
grnSchema.virtual('allItemsPassed').get(function () {
  if (!this.items || this.items.length === 0) return false;
  return this.items.every((item) => item.qcStatus === 'passed' || item.qcStatus === 'partial');
});

// Ensure virtuals are included in JSON
grnSchema.set('toJSON', { virtuals: true });
grnSchema.set('toObject', { virtuals: true });

grnSchema.plugin(auditPlugin, { modelName: 'GRN' });

// Keep model name as 'GRN' for consistency
const GRN = mongoose.model('GRN', grnSchema);

module.exports = GRN;
