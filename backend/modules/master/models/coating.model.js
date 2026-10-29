const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const coatingSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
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

coatingSchema.plugin(auditPlugin, { modelName: 'Coating' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
coatingSchema.index({ status: 1, updatedAt: -1 });

const Coating = mongoose.model("Coating", coatingSchema);

module.exports = Coating;
