const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const foilsBlockSchema = new mongoose.Schema(
  {
    clientName: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Client",
    },
    toolCode: {
      type: String,
    },
    toolName: {
      type: String,
    },
    vendorName: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
    },
    totalUps: {
      type: String,
      validate: {
        validator: function(v) {
          if (!v) return true;
          return /^[1-9]\d*$/.test(String(v).trim());
        },
        message: 'Total Ups must be a positive whole number.'
      }
    },
    jobCardNo: {
      type: String,
    },
    ref: {
      type: String,
    },
    remark: {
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
  { timestamps: true }
);

foilsBlockSchema.plugin(auditPlugin, { modelName: 'FoilsBlock' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
foilsBlockSchema.index({ status: 1, updatedAt: -1 });

const FoilsBlock = mongoose.model("FoilsBlock", foilsBlockSchema);
module.exports = FoilsBlock;
