//product.model.js//
const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

// Define batch schema first


// Then use batchSchema inside productSchema
const productSchema = new mongoose.Schema(
  {
    productCode: {
      type: String,
      required: true,
      unique: true,
    },
    productName: {
      type: String,
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      default: null, 
    },
    gsm: {
      type: Number,
      default: null,
    },
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Client",
      default: null,
    },
    size: { 
      type: String
    },
    artWork: {
      type: String,
    },
    rate: {
      type: Number,
      default: null,
    },
    rateChangeReason: {
      type: String,
      default: null,
    },
    rateEffectiveDate: {
      type: Date,
      default: null,
    },
    rateChangeSource: {
      type: String,
      enum: ["Product Master", "Sales Order Booking", "Order Received", null],
      default: null,
    },
    rateChangeRef: {
      type: String,
      default: null,
    },
    gsmChangeReason: {
      type: String,
      default: null,
    },
    gsmEffectiveDate: {
      type: Date,
      default: null,
    },
    gsmChangeSource: {
      type: String,
      enum: ["Product Master", "Sales Order Booking", "Order Received", null],
      default: null,
    },
    gsmChangeRef: {
      type: String,
      default: null,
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
  },
  {
    timestamps: true,
  }
);

productSchema.plugin(auditPlugin, { modelName: 'Product' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
productSchema.index({ status: 1, updatedAt: -1 });

const Product = mongoose.model("Product", productSchema);
module.exports = Product;
