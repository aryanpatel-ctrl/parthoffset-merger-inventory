const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const paperTypeSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    code: {
      type: String,
      trim: true,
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

paperTypeSchema.plugin(auditPlugin, { modelName: 'PaperType' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
paperTypeSchema.index({ status: 1, updatedAt: -1 });

const PaperType = mongoose.model("PaperType", paperTypeSchema);

module.exports = PaperType;
