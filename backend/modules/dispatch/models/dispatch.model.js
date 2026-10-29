//dispatch.model.js//
const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const dispatchLineSchema = new mongoose.Schema({
  sobNo: {
    type: String,
    trim: true,
    default: "",
  },
  productName: {
    type: String,
    trim: true,
    default: "",
  },
  batchNo: {
    type: String,
    trim: true,
    default: "",
  },
  ordered: {
    type: Number,
    default: 0,
  },
  produced: {
    type: Number,
    default: null,
  },
  alreadyDisp: {
    type: Number,
    default: 0,
  },
  balance: {
    type: Number,
    default: 0,
  },
  dispatchQty: {
    type: Number,
    default: 0,
  },
  uom: {
    type: String,
    trim: true,
    default: "PCS",
  },
  status: {
    type: String,
    trim: true,
    default: "Open",
  },
  source: {
    type: String,
    trim: true,
    default: "",
  },
});

const dispatchSchema = new mongoose.Schema(
  {
    challanNo: {
      type: String,
      required: true,
      trim: true,
    },
    challanDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    dispatchType: {
      type: String,
      trim: true,
      default: "standard",
    },
    client: {
      type: String,
      required: true,
      trim: true,
    },
    poNo: {
      type: String,
      trim: true,
      default: "",
    },
    shipToAddress: {
      type: String,
      trim: true,
      default: "",
    },
    transporter: {
      type: String,
      trim: true,
      default: "",
    },
    lrDocketNo: {
      type: String,
      trim: true,
      default: "",
    },
    vehicleNo: {
      type: String,
      trim: true,
      default: "",
    },
    eWayBillNo: {
      type: String,
      trim: true,
      default: "",
    },
    boxesCount: {
      type: Number,
      default: 0,
    },
    grossWeight: {
      type: Number,
      default: 0,
    },
    lines: [dispatchLineSchema],
    status: {
      type: mongoose.Schema.Types.Mixed,
      default: 1,
    },
    dispatchStatus: {
      type: String,
      default: "open",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

dispatchSchema.index({ challanNo: 1 });
dispatchSchema.index({ client: 1 });
dispatchSchema.index({ poNo: 1 });
dispatchSchema.index({ createdAt: -1 });

try {
  if (auditPlugin) {
    dispatchSchema.plugin(auditPlugin, { modelName: "Dispatch" });
  }
} catch (e) {
  // Fallback if auditPlugin setup differs slightly
}

const Dispatch = mongoose.model("Dispatch", dispatchSchema);

module.exports = Dispatch;
