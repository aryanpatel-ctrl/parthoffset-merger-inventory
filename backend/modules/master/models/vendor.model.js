const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const vendorSchema = new mongoose.Schema(
  {
    vendorCode: {
      type: String,
      required: true,
      unique: true,
    },
    vendorName: {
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
    machineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Machine",
    },
  },
  {
    timestamps: true,
  }
);

// Apply audit plugin for automatic CREATE/UPDATE/DELETE logging
vendorSchema.plugin(auditPlugin, { modelName: 'Vendor' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
vendorSchema.index({ status: 1, updatedAt: -1 });

const Vendor = mongoose.model("Vendor", vendorSchema);

module.exports = Vendor;
