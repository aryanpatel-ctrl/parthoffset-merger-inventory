const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const batchSchema = new mongoose.Schema({
  batchName: {
    type: String,
  },
  qty: {
    type: Number,
    required: true,
  },
  mfgDate: {
    type: Date,
  },
  expDate: {
    type: Date,
  },
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Product",
  },
});

const quantityLogSchema = new mongoose.Schema({
  previousQuantity: { type: Number },
  newQuantity: { type: Number },
  batchBreakdown: [{
    batchId: String,
    batchName: String,
    previousQty: Number,
    newQty: Number
  }],
  reason: { type: String, default: "" },
  remark: { type: String, default: "" },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  updatedByName: { type: String, default: "" },
  updatedAt: { type: Date, default: Date.now }
});

const processSelectionLogSchema = new mongoose.Schema({
  processName: { type: String, default: "" },
  action: { type: String, default: "Updated" },
  reason: { type: String, default: "" },
  otherReasonText: { type: String, default: "" },
  previousSelection: [{ type: String }],
  newSelection: [{ type: String }],
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  updatedByName: { type: String, default: "" },
  updatedAt: { type: Date, default: Date.now }
});

const salesOrderBookingSchema = new mongoose.Schema(
  {
    processSelectionLogs: [processSelectionLogSchema],
    orderNo: {
      type: String,
    },
    sobNo: {
      type: String,
      index: true,
    },
    date: {
      type: Date,
    },
    orderMode: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "OrderMode",
    },
    poNo: {
      type: String,
    },
    poDate: {
      type: Date,
    },
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Client",
    },
    gsm: {
      type: Number,
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
    },
    products: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
    }],
    totalQuantity: {
      type: Number,
    },
    paperType: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PaperType",
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
    },
    boxStyle: {
      type: String,
      enum: ["RTI", "Auto Lock Bottom", "Crash Lock Bottom", "Universal", "Mailer Box", "Other", ""],
      default: "",
    },
    processSide: {
      type: String,
      enum: ["front", "back", "both", ""],
      default: "",
    },
    artWork: {
      type: String,
    },
    referenceId: {
      type: String,
    },
    artWorkNumber: {
      type: String,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    rate: {
      type: Number,
    },
    rateChangeReason: {
      type: String,
    },
    rateEffectiveDate: {
      type: Date,
    },
    gsmChangeReason: {
      type: String,
    },
    gsmEffectiveDate: {
      type: Date,
    },
    sizeInMm: {
      type: String,
    },
    type: {
      type: String,
    },
    printingFrontSide: {
      colors: {
        c: { type: Boolean, default: false },
        m: { type: Boolean, default: false },
        y: { type: Boolean, default: false },
        k: { type: Boolean, default: false },
        pantone: { type: Boolean, default: false },
      },
      pantoneInkCodes: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InkAndChemical",
        },
      ],
    },
    frontCoating: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: "Coating",
    }],
    frontLamination: [{
      type: String,
    }],
    foilsFrontSide: {
      type: String,
    },
    spotUvFrontSide: {
      type: String,
    },
    frontPages: {
      type: String,
      validate: [
        {
          validator: function (v) {
            return !v || v.length >= 3;
          },
          message: "Front Pages must be at least 3 characters."
        },
        {
          validator: function (v) {
            return !v || v.length <= 15;
          },
          message: "Front Pages cannot exceed 15 characters."
        }
      ],
      validate: {
        validator: function (v) {
          return !v || /^[a-zA-Z0-9]+$/.test(v);
        },
        message: props => `${props.value} is not a valid alphanumeric string!`
      }
    },
    foilsFrontSideDetails: [{
      type: String,
    }],
    printingBackSide: {
      colors: {
        c: { type: Boolean, default: false },
        m: { type: Boolean, default: false },
        y: { type: Boolean, default: false },
        k: { type: Boolean, default: false },
        pantone: { type: Boolean, default: false },
      },
      pantoneInkCodes: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InkAndChemical",
        },
      ],
    },
    backCoating: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: "Coating",
    }],
    backLamination: [{
      type: String,
    }],
    foilsBackSide: {
      type: String,
    },
    spotUvBackSide: {
      type: String,
    },
    backPages: {
      type: String,
      validate: [
        {
          validator: function (v) {
            return !v || v.length >= 3;
          },
          message: "Back Pages must be at least 3 characters."
        },
        {
          validator: function (v) {
            return !v || v.length <= 15;
          },
          message: "Back Pages cannot exceed 15 characters."
        }
      ],
      validate: {
        validator: function (v) {
          return !v || /^[a-zA-Z0-9]+$/.test(v);
        },
        message: props => `${props.value} is not a valid alphanumeric string!`
      }
    },
    foilsBackSideDetails: [{
      type: String,
    }],
    dieCut: {
      type: String,
    },
    emboss: {
      type: String,
    },
    dieCutEmboss: {
      type: String,
    },
    cutting: {
      type: String,
    },
    folding: {
      type: String,
    },
    binding: {
      type: String,
    },
    pesting: {
      type: String,
    },
    backToBackPesting: {
      type: String,
    },
    windowPesting: {
      type: String,
    },
    deliveryAt: {
      type: String,
    },
    deliveryAtAddress: {
      type: String,
    },
    extraNotes: {
      type: String,
    },
    comment: {
      type: String,
      maxlength: [1000, "maximum 1000 characters allowed"],
    },
    consigneeName: {
      type: String,
    },
    consigneeAddress: {
      type: String,
    },
    consigneeGst: {
      type: String,
    },
    isBatchRequired: {
      type: String,
    },
    salesOrderBookingStatus: {
      type: String,
    },
      completedAt: {
      type: Date,
    },
    batches: [batchSchema],
    orderReceivedId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "OrderReceived",
    },
    quantityLogs: [quantityLogSchema],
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

salesOrderBookingSchema.index({ status: 1, createdAt: -1 });
salesOrderBookingSchema.index({ status: 1, updatedAt: -1 });
salesOrderBookingSchema.index({ orderNo: 1 });
salesOrderBookingSchema.index({ client: 1, status: 1 });
salesOrderBookingSchema.index({ orderReceivedId: 1 });
salesOrderBookingSchema.index({ sobNo: 1 });
salesOrderBookingSchema.index({ status: 1, salesOrderBookingStatus: 1 });

salesOrderBookingSchema.plugin(auditPlugin, { modelName: 'SalesOrderBooking' });

// SOB number is issued by a counter: unique among rows that are not deleted
salesOrderBookingSchema.index({ sobNo: 1 }, { unique: true, partialFilterExpression: { status: { $lt: 2 }, sobNo: { $gt: '' } }, name: 'sobNo_unique_not_deleted' });

const SalesOrderBooking = mongoose.model(
  "SalesOrderBooking",
  salesOrderBookingSchema
);

module.exports = SalesOrderBooking;
