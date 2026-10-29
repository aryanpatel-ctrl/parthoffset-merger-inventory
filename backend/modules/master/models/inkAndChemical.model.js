const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const inkAndChemicalSchema = new mongoose.Schema(
  {
    materialName: {
      type: String,
    },
    // GST classification of this material (copied to every document line made for it, B6)
    hsnCode: { type: String, trim: true },
    // Stock unit (defaults to unitSymbol) and purchase units with their factor to it (#36)
    stockUom: { type: String, trim: true },
    purchaseUoms: [{ _id: false, uom: { type: String, trim: true, required: true }, conversionFactor: { type: Number, required: true, min: 0 } }],
    materialQuality: {
      type: String,
    },
    packing: {
      type: String,
    },
    unitSymbol: {
      type: String,
    },
    supplierName: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Supplier",
    },
    density: {
      type: String,
    },
    itemCode: {
      type: String,
    },
    purchaseRate: {
      type: String,
    },
    // The unit the purchase rate is for (the stock unit or a purchase unit); a PO line made from an MR takes it
    purchaseRateUom: { type: String, trim: true },
    purchaseUnit: {
      type: String,
    },
    estimatedRate: {
      type: String,
    },
    reOrderQuantity: {
      type: String,
    },
    minimumStockLevel: {
      type: String,
    },
    productGroupName: {
      type: String,
    },
    otherStockCode: {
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

inkAndChemicalSchema.plugin(auditPlugin, { modelName: 'InkAndChemical' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
inkAndChemicalSchema.index({ status: 1, updatedAt: -1 });

const InkAndChemical = mongoose.model("InkAndChemical", inkAndChemicalSchema);

module.exports = InkAndChemical;
