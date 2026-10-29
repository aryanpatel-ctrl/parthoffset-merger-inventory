const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const supplierSchema = new mongoose.Schema(
  {
    supplierCode: {
      type: String,
      required: true,
      unique: true,
    },
    supplierName: {
      type: String,
    },
    mailingName: { type: String },
    phoneNo: { type: String },
    officeAddress: { type: String },
    factoryAddress: { type: String },
    address: {
      type: String,
    },
    country: {
      type: Object,
    },
    state: {
      type: Object,
    },
    city: {
      type: Object,
    },
    pincode: {
      type: String,
    },
    email: {
      type: String,
    },
    website: {
      type: String,
    },
    pan: {
      type: String,
    },
    gstNo: {
      type: String,
    },
    // How GST applies to purchases from this supplier (R2, #15; see inventory/services/supplierTax.js)
    gstRegistrationType: { type: String, enum: ['registered', 'composition', 'unregistered', 'sez', 'overseas'], default: 'registered' },
    concernPersonName: {
      type: String,
    },
    concernPersonPhoneNo: {
      type: String,
    },
    concernPersonEmail: {
      type: String,
    },
    paymentTerms: {
      type: String,
    },
    // Item types this supplier deals with
    // WhatsApp for RFQs / POs: number as country code + number, digits only (e.g. 919825012345)
    whatsappNumber: { type: String, trim: true },
    // The supplier agreed to receive business messages on WhatsApp (who recorded it and when)
    whatsappConsent: {
      given: { type: Boolean, default: false },
      at: { type: Date },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    },
    itemTypes: [{
      type: String,
      enum: ['paper', 'ink', 'films', 'packing', 'other'],
    }],
    status: {
      type: Number,
      required: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  },
  {
    timestamps: true,
  }
);

// One supplier per code, whatever the letter case (codes are issued by the system; old ones were typed)
supplierSchema.index(
  { supplierCode: 1 },
  { unique: true, partialFilterExpression: { supplierCode: { $gt: '' } }, collation: { locale: 'en', strength: 2 }, name: 'supplierCode_unique' }
);

supplierSchema.plugin(auditPlugin, { modelName: 'Supplier' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
supplierSchema.index({ status: 1, updatedAt: -1 });

const Supplier = mongoose.model("Supplier", supplierSchema);

module.exports = Supplier;
