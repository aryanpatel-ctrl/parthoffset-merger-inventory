const mongoose = require('mongoose');

/**
 * AuditLog Model
 * Comprehensive audit trail for all CRUD operations across the system
 * Automatically populated via auditPlugin.js
 */
const auditLogSchema = new mongoose.Schema(
  {
    // What happened
    action: {
      type: String,
      enum: ['CREATE', 'UPDATE', 'DELETE', 'CANCEL'],
      required: true,
      index: true,
    },
    moduleName: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },

    // What changed
    previousData: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    newData: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    changedFields: {
      type: [String],
      default: [],
    },

    // Who did it
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true,
    },
    userName: {
      type: String,
      trim: true,
    },

    // Context
    reason: {
      type: String,
      trim: true,
      default: null,
    },
    ipAddress: {
      type: String,
      trim: true,
    },
    userAgent: {
      type: String,
      trim: true,
    },

    // Status
    status: {
      type: Number,
      default: 1, // 1=active, 2=deleted
      index: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// ADDED: Pre-save hook to format Artwork CREATE logs
auditLogSchema.pre('save', function (next) {
  if (this.action === 'CREATE' && this.moduleName === 'ArtWork' && this.newData) {
    const originalNewData = this.newData;
    const formattedData = {};

    const whitelist = [
      { path: 'date', label: 'Date' },
      { path: 'poDate', label: 'P.O. Date' },
      { path: 'orderMode', label: 'Order Mode' },
      { path: 'poNo', label: 'P.O. No' },
      { path: 'client', label: 'Client Name' },
      { path: 'gsm', label: 'GSM' },
      { path: 'paperType', label: 'Paper Type' },
      { path: 'category', label: 'Category' },
      { path: 'artWorkNumber', label: 'Artwork Number' },
      { path: 'product', label: 'Product' },
      { path: 'totalQuantity', label: 'Total Quantity' },
      { path: 'artWork', label: 'Artwork' },
      { path: 'clientArtWorkNumber', label: 'Client Artwork Number' },
      { path: 'nvz', label: 'NVZ' },
      { path: 'sendForApproval.status', label: 'Send For Approval' },
      { path: 'sendForApproval.designerName', label: 'Designer Name' },
      { path: 'sendForApproval.email', label: 'Email' },
      { path: 'sendForApproval.googleDriveLink', label: 'Google Drive Link' },
      { path: 'sendForApproval.dateAndTime', label: 'Date & Time' },
      { path: 'artWorkStatus', label: 'Art Work Status' },
      { path: 'status', label: 'Status' },
      { path: 'extraNotes', label: 'Extra Notes' },
      { path: 'comment', label: 'Comment' },
      { path: 'artworkImage', label: 'Artwork Image' }
    ];

    const getValueByPath = (obj, path) => {
      if (!obj) return undefined;
      const parts = path.split('.');
      let current = obj;
      for (const part of parts) {
        if (current === null || current === undefined) return undefined;
        current = current[part];
      }
      return current;
    };

    const isEmptyValue = (val) => {
      if (val === null || val === undefined) return true;
      if (typeof val === 'string' && val.trim() === '') return true;
      if (Array.isArray(val) && val.length === 0) return true;
      return false;
    };

    for (const item of whitelist) {
      const val = getValueByPath(originalNewData, item.path);
      if (!isEmptyValue(val)) {
        formattedData[item.label] = val;
      }
    }

    this.newData = formattedData;
  }
  next();
});

// Compound indexes for common queries & ultra-fast pagination
auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ status: 1, createdAt: -1 });
auditLogSchema.index({ status: 1, moduleName: 1, createdAt: -1 });
auditLogSchema.index({ status: 1, action: 1, createdAt: -1 });
auditLogSchema.index({ status: 1, userId: 1, createdAt: -1 });
auditLogSchema.index({ status: 1, documentId: 1, createdAt: -1 });
auditLogSchema.index({ moduleName: 1, createdAt: -1 });
auditLogSchema.index({ documentId: 1, createdAt: -1 });
auditLogSchema.index({ userId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });

// Text index for searching
auditLogSchema.index({ moduleName: 'text', userName: 'text', reason: 'text' });

/**
 * Static method to get document history
 * @param {ObjectId} documentId - The document to get history for
 * @returns {Promise<Array>} Array of audit logs for the document
 */
auditLogSchema.statics.getDocumentHistory = function (documentId) {
  return this.find({ documentId, status: 1 })
    .sort({ createdAt: -1 })
    .populate('userId', 'name userName email')
    .lean();
};

/**
 * Static method to get recent activity by module
 * @param {String} moduleName - Module name to filter by
 * @param {Number} limit - Number of records to return
 * @returns {Promise<Array>}
 */
auditLogSchema.statics.getModuleActivity = function (moduleName, limit = 50) {
  return this.find({ moduleName, status: 1 })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('userId', 'name userName email')
    .lean();
};

/**
 * Static method to get user activity
 * @param {ObjectId} userId - User ID to filter by
 * @param {Number} limit - Number of records to return
 * @returns {Promise<Array>}
 */
auditLogSchema.statics.getUserActivity = function (userId, limit = 50) {
  return this.find({ userId, status: 1 })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
};

const AuditLog = mongoose.model('AuditLog', auditLogSchema);

module.exports = AuditLog;
