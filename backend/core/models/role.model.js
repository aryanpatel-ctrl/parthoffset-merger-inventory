const mongoose = require("mongoose");
const auditPlugin = require("../../utils/auditPlugin");

const roleSchema = new mongoose.Schema(
  {
    roleId: {
      type: Number,
      required: true,
      unique: true,
    },
    roleName: {
      type: String,
      required: true,
      unique: true,
    },
    permissions: [
      {
        type: String,
      },
    ],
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

roleSchema.plugin(auditPlugin, { modelName: 'Role' });
// Logged-in user cache (authJWT / permissions) is cleared on any change
roleSchema.plugin(require('../utils/authCache').clearAuthCachePlugin);

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
roleSchema.index({ status: 1, updatedAt: -1 });

const Role = mongoose.model("Role", roleSchema);
module.exports = Role;
