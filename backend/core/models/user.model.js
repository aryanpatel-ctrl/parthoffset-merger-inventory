const mongoose = require("mongoose");
const auditPlugin = require("../../utils/auditPlugin");

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
    },
    email: {
      type: String,
    },
    userName: {
      type: String,
    },
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Company",
      default: null,
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Department",
    },
    designation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Designation",
    },
    number: {
      type: String,
    },
    password: {
      type: String,
    },
    status: {
      type: Number,
      default: 1,
    },
    profileImage: {
      type: String,
    },
    refreshToken: {
      type: String,
    },
    tokenVersion: {
      type: Number,
      required: true,
      default: 1,
    },
    resetToken: {
      type: String,
    },
    resetTokenExpiration: {
      type: Date,
    },
    isFirstLogin: {
      type: Boolean,
      default: true,
    },
    roles: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Role",
      },
    ],
    extraPermissions: [
      {
        type: String,
      },
    ],
    revokedPermissions: [
      {
        type: String,
      },
    ],
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  {
    timestamps: true,
  }
);

// Pre-save hook to ensure newly created users require password change by default
userSchema.pre('save', function (next) {
  if (this.isNew && this.isFirstLogin === undefined) {
    this.isFirstLogin = true;
  }
  next();
});

// Apply audit plugin for automatic CREATE/UPDATE/DELETE logging
userSchema.plugin(auditPlugin, { modelName: 'User' });
// Logged-in user cache (authJWT / permissions) is cleared on any change
userSchema.plugin(require('../utils/authCache').clearAuthCachePlugin);

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
userSchema.index({ status: 1, updatedAt: -1 });

const User = mongoose.model("User", userSchema);
module.exports = User;
