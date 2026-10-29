const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const shippingLabelSchema = new mongoose.Schema(
  {
    companyName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    senderCompanyName: {
      type: String,
      trim: true,
      default: 'PARTHOFFSET',
    },
    contact: {
      type: String,
      required: false,
      trim: true,
    },
    productName: {
      type: String,
      trim: true,
    },
    packing: {
      type: String,
      trim: true,
    },
    quantity: {
      type: String,
      trim: true,
    },
    nos: {
      type: Number,
      min: 0,
      default: null,
    },
    bundle: {
      type: Number,
      min: 0,
      default: null,
    },
    shipperDimension: {
      type: String,
      trim: true,
      default: '',
    },
    netWt: {
      type: String,
      trim: true,
      default: '',
    },
    grossWt: {
      type: String,
      trim: true,
      default: '',
    },
    shippingAddress: {
      type: String,
      required: true,
    },
    deliveryAtType: {
      type: String,
      default: 'office',
      trim: true,
    },
    consigneeName: {
      type: String,
      trim: true,
      default: '',
    },
    consigneeAddress: {
      type: String,
      trim: true,
      default: '',
    },
    consigneeGst: {
      type: String,
      trim: true,
      default: '',
    },
    billingAddress: {
      type: String,
      required: true,
      default: `Block no. 68/4, Nr. Gangotri Hotel,\nKhatraj Kalol Rd, Ta, Kalol, Gujarat 382722`,
    },
    totalBoxes: {
      type: Number,
      required: true,
      min: 1,
    },
    partialShipperHandling: {
      type: String,
      enum: ['separate', 'add_to_last', ''],
      default: '',
      trim: true,
    },
    status: {
      type: Number,
      default: 1,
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

shippingLabelSchema.index({ createdAt: -1 });

try {
  shippingLabelSchema.plugin(auditPlugin, { modelName: 'ShippingLabel' });
} catch (e) {
  // Fallback if auditPlugin setup differs slightly
}

const ShippingLabel = mongoose.model("ShippingLabel", shippingLabelSchema);

module.exports = ShippingLabel;
