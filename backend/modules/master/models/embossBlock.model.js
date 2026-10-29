const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const embossBlockSchema = new mongoose.Schema(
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

embossBlockSchema.plugin(auditPlugin, { modelName: 'EmbossBlock' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
embossBlockSchema.index({ status: 1, updatedAt: -1 });

const EmbossBlock = mongoose.model("EmbossBlock", embossBlockSchema);
module.exports = EmbossBlock;
