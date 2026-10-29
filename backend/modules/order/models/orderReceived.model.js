//orderReceived.model.js//
const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

// Helper function to safely convert "MM/YYYY" to Date
function parseMonthYear(value) {
  if (!value || typeof value !== "string") return undefined;

  const [mm, yyyy] = value.split("/").map(Number);
  if (!mm || !yyyy || mm < 1 || mm > 12) return undefined;

  return new Date(yyyy, mm - 1, 1); // first day of the month
}

const batchSchema = new mongoose.Schema({
  batchName: {
    type: String,
  },
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Product",
  },
  qty: {
    type: Number,
  },
  mfgDate: {
    type: Date,
  },
  expDate: {
    type: Date,
  },
  duration: {
    type: String,
    default: "",
  },
});

const orderReceivedSchema = new mongoose.Schema(
  {
    orderNo: {
      type: String,
    },
    date: {
      type: Date,
      validate: {
        validator: function (v) {
          return v <= new Date();
        },
        message: props => `${props.value} is a future date!`
      }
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
      validate: {
        validator: function (v) {
          return v <= new Date();
        },
        message: props => `${props.value} is a future date!`
      }
    },
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Client",
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
    },
    products: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
    }],
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
    },
    paperType: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PaperType",
    },
    gsm: {
      type: Number,
    },
    noOfBatches: {
      type: Number,
    },
    batches: [batchSchema],
    deliveryAt: {
      type: String,
    },
    deliveryAtAddress: {
      type: String,
    },
    totalQuantity: {
      type: Number,
    },
    rate: {
      type: Number,
    },
    rateChangeReason: {
      type: String,
      default: null,
    },
    rateEffectiveDate: {
      type: Date,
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
    extraNotes: {
      type: String,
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
    batchCreationMode: {
      type: String,
      default: "auto",
    },
    orderReceivedStatus: {
      type: String,
    },
      etc: {
      type: Number,
      min: [1, "ETC must be at least 1"],
      max: [99, "ETC cannot exceed 99"],
      default: 15,
    },
    status: {
      type: Number,
      required: true,
    },
    artWork: {
      type: String,
      default: "new",
    },
    artWorkNumber: {
      type: String,
      maxlength: [20, "maximum 20 characters allowed"],
      // Not unique: a repeat job reuses its artwork number (duplicates are checked in the Artwork module)
      trim: true,
    },
    comment: {
      type: String,
      maxlength: [1000, "maximum 1000 characters allowed"],
    },
    cancelReason: {
      type: String,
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

orderReceivedSchema.index({ status: 1, createdAt: -1 });
orderReceivedSchema.index({ status: 1, updatedAt: -1 });
orderReceivedSchema.index({ orderNo: 1 });
orderReceivedSchema.index({ client: 1, status: 1 });
orderReceivedSchema.index({ product: 1, status: 1 });
orderReceivedSchema.index({ status: 1, orderReceivedStatus: 1 });

orderReceivedSchema.plugin(auditPlugin, { modelName: 'OrderReceived' });

// Order number is issued by a counter: unique among rows that are not deleted (the plain orderNo index above
// serves lookups that do not filter on status)
orderReceivedSchema.index({ orderNo: 1 }, { unique: true, partialFilterExpression: { status: { $lt: 2 }, orderNo: { $gt: '' } }, name: 'orderNo_unique_not_deleted' });

const OrderReceived = mongoose.model("OrderReceived", orderReceivedSchema);

module.exports = OrderReceived;
