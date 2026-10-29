const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const Counter = require('../../../core/models').Counter;
const auditPlugin = require("../../../utils/auditPlugin");
const { supplierSnapshotDef, supplierSnapshot } = require('../services/partySnapshot');

/**
 * Vendor Quote Schema
 * For storing vendor responses to RFQs
 */
const vendorQuoteSchema = new mongoose.Schema(
  {
    // Auto-generated: QT-2024-0001
    quoteNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Reference to RFQ
    vendorRFQ: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'VendorRFQ',
      required: true,
    },

    // Supplier details
    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Supplier',
      required: true,
    },
    // The supplier as it was when the quotation was recorded (partySnapshot; older quotes: none, the master is shown)
    supplierSnapshot: supplierSnapshotDef,
    // Supplier in another state: IGST (from the tax basis below)
    isInterState: { type: Boolean },
    // Tax basis the quotation was priced on (point-in-time rule, 2026-10-24): taken from the supplier master and the GST
    // settings when the quote is recorded, then frozen. A later save (a validity extension, a staff correction, the
    // supplier's own revision) re-prices only from this basis, never from today's master / settings.
    // Older quotes have none: they get one the first time their lines or charges change.
    taxBasis: {
      placeOfSupply: { type: String },
      isInterState: { type: Boolean },
      gstRegistrationType: { type: String },
      gstNo: { type: String },
      chargesGst: { type: Boolean },
      itcEligible: { type: Boolean },
      known: { type: Boolean },
      // Inventory settings then: input tax credit available (gst_input_credit_available), GST rounded (round_off_gst_values)
      gstCreditable: { type: Boolean },
      roundOff: { type: Boolean },
      at: { type: Date },
    },

    // Supplier's reference number
    supplierRefNumber: {
      type: String,
      trim: true,
    },

    // Quote dates
    quoteDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    validUntil: {
      type: Date,
      required: true,
    },

    // Quoted items
    items: [
      {
        // Reference to RFQ item index
        rfqItemIndex: {
          type: Number,
        },
        // Unit of measure (#36): the line's unit, and its factor to the item's stock unit (quantity × factor = stock qty)
        conversionFactor: { type: Number, default: 1, min: 0 },
        stockUom: { type: String, trim: true },
        // Unit cost delivered: rate + share of charges + GST that cannot be claimed back (#11)
        landedUnitCost: { type: Number },
        // GST classification, from the RFQ line (B6)
        hsnCode: { type: String, trim: true },
        // _id of the RFQ line this answers (the index is kept for older quotes and the supplier page)
        rfqItemId: {
          type: mongoose.Schema.Types.ObjectId,
        },

        // Item details (copied from RFQ)
        itemType: {
          type: String,
          enum: ['paper', 'ink', 'films', 'packing', 'other'],
        },
        itemName: {
          type: String,
          required: true,
          trim: true,
        },
        itemCode: {
          type: String,
          trim: true,
        },
        specification: {
          type: String,
          trim: true,
        },

        // Requested specification fields (copied from RFQ for reference)
        requestedGsm: {
          type: Number,
        },
        requestedSizeLength: {
          type: String,
          trim: true,
        },
        requestedSizeWidth: {
          type: String,
          trim: true,
        },

        // Alternate specification fields (if vendor offers different spec)
        hasAlternateSpec: {
          type: Boolean,
          default: false,
        },
        offeredGsm: {
          type: Number,
        },
        offeredSizeLength: {
          type: String,
          trim: true,
        },
        offeredSizeWidth: {
          type: String,
          trim: true,
        },
        alternateSpecReason: {
          type: String,
          trim: true,
        },

        // Requested quantity
        requestedQty: {
          type: Number,
          min: 0,
        },

        // Quoted quantity (may differ from requested)
        quotedQty: {
          type: Number,
          required: true,
          min: 0,
        },
        unit: {
          type: String,
          required: true,
          trim: true,
        },

        // Pricing
        rate: {
          type: Number,
          required: true,
          min: 0,
        },
        gstPercent: {
          type: Number,
          default: 18,
          min: 0,
        },
        amount: {
          type: Number,
          default: 0,
        }, // quotedQty * rate
        gstAmount: {
          type: Number,
          default: 0,
        },
        totalAmount: {
          type: Number,
          default: 0,
        }, // amount + gstAmount

        // Delivery
        deliveryDays: {
          type: Number,
          min: 0,
        },
        deliveryDate: {
          type: Date,
        },

        // Availability
        isAvailable: {
          type: Boolean,
          default: true,
        },

        // Remarks
        remarks: {
          type: String,
          trim: true,
        },
      },
    ],

    // Summary financials
    subtotal: {
      type: Number,
      default: 0,
    },
    totalGst: {
      type: Number,
      default: 0,
    },
    grandTotal: {
      type: Number,
      default: 0,
    },

    // Additional charges
    freightCharges: {
      type: Number,
      default: 0,
    },
    packingCharges: {
      type: Number,
      default: 0,
    },
    otherCharges: {
      type: Number,
      default: 0,
    },

    // Terms
    paymentTerms: {
      type: String,
      trim: true,
    },
    deliveryTerms: {
      type: String,
      trim: true,
    },
    warrantyTerms: {
      type: String,
      trim: true,
    },

    // Quote status
    quoteStatus: {
      type: String,
      enum: ['pending', 'received', 'selected', 'rejected', 'expired'],
      default: 'received',
    },

    // Selection details
    selectionReason: {
      type: String,
      trim: true,
    },
    rejectionReason: {
      type: String,
      trim: true,
    },

    // Comparison notes (internal use)
    comparisonNotes: {
      type: String,
      trim: true,
    },

    // Attachments (quote documents)
    attachments: [
      {
        fileName: {
          type: String,
          trim: true,
        },
        fileUrl: {
          type: String,
          trim: true,
        },
        fileType: {
          type: String,
          trim: true,
        },
        // Where the file is (core/utils/fileStorage): Cloudinary on the live system; none = on the server disk (fileUrl)
        provider: { type: String, enum: ['cloudinary', 'disk'] },
        key: { type: String },
        size: { type: Number },
        uploadedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],

    // General remarks
    remarks: {
      type: String,
      trim: true,
    },

    // Soft delete (0=inactive, 1=active, 2=deleted)
    status: {
      type: Number,
      default: 1,
      enum: [0, 1, 2],
    },

    // How the quote reached us: typed in by staff, or submitted by the supplier on its quotation link
    submittedVia: {
      type: String,
      enum: ['manual', 'vendor_link'],
      default: 'manual',
    },
    // Supplier contact who submitted it through the link
    submittedBy: {
      name: { type: String, trim: true },
      email: { type: String, trim: true },
      phone: { type: String, trim: true },
    },
    // Times the supplier changed the quote before the deadline (0 = first version)
    // Supplier tax profile when quoted (R2, #15) and the delivered total for comparison (#11)
    itcEligible: { type: Boolean, default: true },
    placeOfSupplyKnown: { type: Boolean, default: true },
    landedTotal: { type: Number },
    revision: { type: Number, default: 0 },
    // Validity extensions (#12): by the supplier on its quotation page, or recorded by the buyer with a note
    validityHistory: [
      {
        _id: false,
        from: { type: Date },
        to: { type: Date, required: true },
        at: { type: Date, default: Date.now },
        by: { type: String, enum: ['supplier', 'buyer'], required: true },
        byUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        byName: { type: String, trim: true },
        note: { type: String, trim: true },
      },
    ],
    lastRevisedAt: { type: Date },
    // Its award was released after the supplier's PO from this RFQ was cancelled (vendorRFQ.service dropAward): the
    // supplier is never selected again on this RFQ (the Re-award rule: never the same supplier)
    awardWithdrawn: {
      at: { type: Date },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      purchaseOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' },
      reason: { type: String, trim: true },
    },
    // Audit trail (no staff user when the supplier submitted it through the link)
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: function () {
        return this.submittedVia !== 'vendor_link';
      },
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

// Indexes for efficient queries
vendorQuoteSchema.index({ quoteStatus: 1, status: 1 });
// One LIVE quotation per supplier per RFQ: a removed (soft-deleted, status 2) one does not hold the slot, so a correct
// quotation can be entered again. Partial filters cannot use $ne, hence status < 2 (status is always 0 / 1 / 2).
// Own name: an existing database keeps the old full index until scripts/fix-vendor-quote-index.js replaces it
// (Mongoose autoIndex never drops an index).
vendorQuoteSchema.index({ vendorRFQ: 1, supplier: 1 }, { unique: true, name: 'vendorRFQ_1_supplier_1_live', partialFilterExpression: { status: { $lt: 2 } } });
vendorQuoteSchema.index({ supplier: 1 });
vendorQuoteSchema.index({ quoteDate: -1 });
vendorQuoteSchema.index({ validUntil: 1 });

// Pre-save: amounts by the GST engine, the same calculation the PO made from this quote will use
// (lines the supplier cannot supply count 0; IGST for a supplier in another state)
// Paths that change the money: anything else (validity, status, attachments) keeps the figures as recorded
const MONEY_PATHS = ['items', 'freightCharges', 'packingCharges', 'otherCharges'];
const isOff = (value) => value === false || value === 'false';

/** The tax basis now: the supplier master (R2, #15) and the GST settings; stored on the quote and then kept */
vendorQuoteSchema.methods.takeTaxBasis = async function () {
  const supplier = await mongoose.model('Supplier').findById(this.supplier)
    .select('supplierName state gstNo gstRegistrationType officeAddress city pincode email').lean();
  const profile = require('../services/supplierTax').taxProfileOf(supplier);
  const creditSetting = await mongoose.model('InventorySettings').findOne({ settingKey: 'gst_input_credit_available', status: { $ne: 2 } }).select('settingValue').lean();
  const at = new Date();
  this.taxBasis = {
    placeOfSupply: profile.placeOfSupply || undefined,
    isInterState: profile.isInterState,
    gstRegistrationType: profile.type,
    gstNo: supplier?.gstNo || undefined,
    chargesGst: profile.chargesGst !== false,
    itcEligible: profile.itcEligible,
    known: profile.known,
    gstCreditable: !(creditSetting && isOff(creditSetting.settingValue)),
    roundOff: await require('../services/gstSettings').roundOffGst(),
    at,
  };
  if (supplier) this.supplierSnapshot = supplierSnapshot(supplier, {}, at);
};

vendorQuoteSchema.pre('save', async function () {
  const moneyChanged = this.isNew || MONEY_PATHS.some((p) => this.isModified(p));
  // A new quotation, or an older quote re-priced for the first time: the basis is taken now. Otherwise the stored one
  // is used, also when the supplier revises its quotation (like an amended document in ERPNext: same party details)
  const retake = this.isNew || (moneyChanged && !this.taxBasis?.at);
  if (!moneyChanged && !retake) return;
  if (retake) await this.takeTaxBasis();
  const basis = this.taxBasis;
  this.isInterState = basis.isInterState;
  this.itcEligible = basis.itcEligible;
  this.placeOfSupplyKnown = basis.known;
  if (basis.chargesGst === false) this.items.forEach((item) => { item.gstPercent = 0; });
  const { calculateDocument } = require('../services/gstEngine');
  const money = calculateDocument({
    items: this.items.map((item) => ({
      quantity: item.isAvailable === false ? 0 : item.quotedQty,
      rate: item.rate,
      gstPercent: item.gstPercent,
    })),
    freightCharges: this.freightCharges,
    packingCharges: this.packingCharges,
    otherCharges: this.otherCharges,
    isInterState: this.isInterState,
    roundOff: !!basis.roundOff,
  });
  this.items.forEach((item, i) => {
    const line = money.items[i];
    item.amount = line.taxableAmount;
    item.gstAmount = line.gstAmount;
    item.totalAmount = line.amount;
  });
  this.subtotal = money.taxableAmount;
  this.totalGst = money.totalGstAmount;
  this.grandTotal = money.totalAmount;
  // Landed cost (#11): what each line really costs delivered, for comparing quotations fairly
  const { landedLines } = require('../services/landedCost');
  const gstCreditable = basis.gstCreditable !== false && basis.itcEligible !== false;
  const landed = landedLines(money.items.map((l, i) => ({ quantity: this.items[i].isAvailable === false ? 0 : this.items[i].quotedQty, taxable: l.taxableAmount, gst: l.gstAmount })), { charges: money.chargesAmount, gstCreditable });
  this.items.forEach((item, i) => { item.landedUnitCost = landed[i].unitCost; });
  this.landedTotal = Math.round(landed.reduce((t, l) => t + l.total, 0) * 100) / 100;
});

// Static method to generate quote number
vendorQuoteSchema.statics.generateQuoteNumber = async function (session) {
  const year = new Date().getFullYear();
  const prefix = `QT-${year}-`;

  const counter = await Counter.findOneAndUpdate(
    { name: `vendorQuote_${year}` },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const sequenceNumber = String(counter.seq).padStart(4, '0');
  return `${prefix}${sequenceNumber}`;
};

// Virtual for is expired
vendorQuoteSchema.virtual('isExpired').get(function () {
  return this.validUntil ? new Date() > this.validUntil : false;
});

// Virtual for average rate
vendorQuoteSchema.virtual('averageRate').get(function () {
  // Safe when the quote was loaded with only a few fields (e.g. just its number)
  if (!this.items || this.items.length === 0) return 0;
  const totalRate = this.items.reduce((sum, item) => sum + (item.rate || 0), 0);
  return (totalRate / this.items.length).toFixed(2);
});

// Ensure virtuals are included in JSON
vendorQuoteSchema.set('toJSON', { virtuals: true });
vendorQuoteSchema.set('toObject', { virtuals: true });

vendorQuoteSchema.plugin(auditPlugin, { modelName: 'VendorQuote' });

module.exports = mongoose.model('VendorQuote', vendorQuoteSchema);
