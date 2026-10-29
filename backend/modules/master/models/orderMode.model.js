const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const orderModeSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    status:{
      type: Number,
      required: true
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

orderModeSchema.plugin(auditPlugin, { modelName: 'OrderMode' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
orderModeSchema.index({ status: 1, updatedAt: -1 });

const OrderMode = mongoose.model("OrderMode", orderModeSchema);

module.exports = OrderMode;
