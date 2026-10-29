const mongoose = require("mongoose");
const auditPlugin = require("../../utils/auditPlugin");

const permissionSchema = new mongoose.Schema(
  {
    // LOCKED FIELDS - Cannot be edited after creation
    permissionName: {
      type: String,
      required: true,
      unique: true,
      immutable: true, // Cannot be edited after creation
    },
    permissionValue: {
      type: String,
      required: true,
      unique: true,
      immutable: true, // Cannot be edited after creation
    },
    moduleName: {
      type: String,
      required: true,
      immutable: true, // Cannot be edited after creation
    },
    actionType: {
      type: String,
      enum: ["read", "create", "update", "delete"],
      required: true,
      immutable: true, // Cannot be edited after creation
    },
    permissionCategory: {
      type: String,
      enum: ["general", "inventory"],
      required: true,
      default: "general",
      immutable: true, // Cannot be edited after creation
    },

    // EDITABLE FIELDS
    description: {
      type: String,
      default: "",
    },
    isActive: {
      type: Boolean,
      default: true,
    },

    // Legacy fields for backward compatibility
    name: {
      type: String,
      unique: false,
    },
    value: {
      type: String,
    },
    status: {
      type: Number,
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

// Pre-save middleware to prevent direct editing of locked fields
permissionSchema.pre("findByIdAndUpdate", function (next) {
  const update = this.getUpdate();
  
  // Block editing of locked fields
  const lockedFields = ["permissionName", "permissionValue", "moduleName", "actionType", "permissionCategory"];
  for (const field of lockedFields) {
    if (update.$set && update.$set[field]) {
      throw new Error(`Cannot edit locked field: ${field}`);
    }
    if (update[field]) {
      throw new Error(`Cannot edit locked field: ${field}`);
    }
  }
  next();
});

permissionSchema.plugin(auditPlugin, { modelName: 'Permission' });

const Permission = mongoose.model("Permission", permissionSchema);

module.exports = Permission;
