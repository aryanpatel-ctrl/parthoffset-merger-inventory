const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const pestingSchema = new mongoose.Schema(
  {
    name: {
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

pestingSchema.plugin(auditPlugin, { modelName: 'Pesting' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
pestingSchema.index({ status: 1, updatedAt: -1 });

const Pesting = mongoose.model("Pesting", pestingSchema);

module.exports = Pesting;
