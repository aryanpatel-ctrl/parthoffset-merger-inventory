const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const departmentSchema = new mongoose.Schema(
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

departmentSchema.plugin(auditPlugin, { modelName: 'Department' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
departmentSchema.index({ status: 1, updatedAt: -1 });

const Department = mongoose.model("Department", departmentSchema);

module.exports = Department;
