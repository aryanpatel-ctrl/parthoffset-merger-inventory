const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const categorySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    code: {
      type: String,
      trim: true,
    },
    allowedPaperTypes: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: "PaperType",
    }],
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

categorySchema.plugin(auditPlugin, { modelName: 'Category' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
categorySchema.index({ status: 1, updatedAt: -1 });

const Category = mongoose.model("Category", categorySchema);

module.exports = Category;
