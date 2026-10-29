const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const machineSchema = new mongoose.Schema(
  {
    machineIdentifier: {
      type: String,
      trim: true,
    },
    machineName: {
      type: String,
    },
    machineType: {
      type: String,
    },
    plateType: {
      type: String,
    },
    underDepartment: {
      type: String,
    },
    machineSpeed: {
      type: String,
    },
    machineOperator: {
      type: String,
    },
    assistantOperator: {
      type: String,
    },
    // For Printing machine - User List (stores user ID)
    userList: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    // For Printing machine - Plate Size
    plateSizeLength: {
      type: String,
    },
    plateSizeWidth: {
      type: String,
    },
    gripper: {
      type: String,
    },
    makeReadyTime: {
      type: String,
    },
    jobChangeOverTime: {
      type: String,
    },
    costPerHour: {
      type: String,
    },
    maximumSheetSizeLength: {
      type: String,
    },
    maximumSheetSizeWidth: {
      type: String,
    },
    minimumSheetSizeLength: {
      type: String,
    },
    minimumSheetSizeWidth: {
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

machineSchema.plugin(auditPlugin, { modelName: 'Machine' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
machineSchema.index({ status: 1, updatedAt: -1 });

const Machine = mongoose.model("Machine", machineSchema);
module.exports = Machine;
