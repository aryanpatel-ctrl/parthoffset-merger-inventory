const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const paperSchema = new mongoose.Schema(
  {
    quality: {
      type: String,
    },
    // GST classification of this material (copied to every document line made for it, B6)
    hsnCode: { type: String, trim: true },
    // Stock unit and purchase units with their factor to it (#36): 1 Ream = 500 Sheets → { uom: 'Ream', conversionFactor: 500 }
    stockUom: { type: String, trim: true, default: 'Sheets' },
    purchaseUoms: [{ _id: false, uom: { type: String, trim: true, required: true }, conversionFactor: { type: Number, required: true, min: 0 } }],
    gsm: {
      type: Number,
    },
    mill: {
      type: String,
    },
    finish: {
      type: String,
    },
    sizeWidth: {
      type: String,
    },
    sizeLength: {
      type: String,
    },
    caliper: {
      type: String,
    },
    packing: {
      type: String,
    },
    unitPerPacking: {
      type: String,
    },
    purchaseRate: {
      type: String,
    },
    purchaseRateType: {
      type: String,
    },
    // The unit the purchase rate is for (one of the item's units: stock unit, a purchase unit, or Kg by weight).
    // A PO line made from an MR takes this unit (locked) and this rate.
    purchaseRateUom: { type: String, trim: true },
    rateToCharge: {
      type: String,
    },
    otherStockCode: {
      type: String,
    },
    reOrderQty: {
      type: String,
    },
    isStandardPaper: {
      type: String,
    },
    minimumStockLevel: {
      type: String,
    },
    productGroupName: {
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
  },
  {
    timestamps: true,
  }
);

paperSchema.plugin(auditPlugin, { modelName: 'Paper' });

// Explicitly set collection name to 'paper' (singular) to match existing data
// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
paperSchema.index({ status: 1, updatedAt: -1 });

const Paper = mongoose.model("Paper", paperSchema, "paper");
module.exports = Paper;
