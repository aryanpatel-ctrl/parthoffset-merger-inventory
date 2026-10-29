const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const designationSchema = new mongoose.Schema({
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
}, {
  timestamps: true,
});

designationSchema.plugin(auditPlugin, { modelName: 'Designation' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
designationSchema.index({ status: 1, updatedAt: -1 });

const Designation = mongoose.model("Designation", designationSchema);

module.exports = Designation;
