const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const offsetDieSchema = new mongoose.Schema(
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
    dieType: {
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

offsetDieSchema.plugin(auditPlugin, { modelName: 'OffsetDie' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
offsetDieSchema.index({ status: 1, updatedAt: -1 });

const OffsetDie = mongoose.model("OffsetDie", offsetDieSchema);
module.exports = OffsetDie;
