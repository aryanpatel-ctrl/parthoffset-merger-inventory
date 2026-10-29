const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const laminationSchema = new mongoose.Schema(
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

laminationSchema.plugin(auditPlugin, { modelName: 'Lamination' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
laminationSchema.index({ status: 1, updatedAt: -1 });

const Lamination = mongoose.model("Lamination", laminationSchema);

module.exports = Lamination;
