const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
  {
    artWorkId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ArtWork',
      required: false,
    },
    type: {
      type: String,
      enum: ['Correction Required', 'Rejected', 'Approved', 'System Notification'],
      required: true,
    },
    message: {
      type: String,
      required: true,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    createdBy: {
      type: String, // E.g., 'System', Client Name, or Designer Name
      required: true,
    },
    recipientUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null, // Null means all admins can see it (for super admin visibility)
    },
  },
  {
    timestamps: true, // Automatically manages createdAt and updatedAt
  }
);

// Compound and single-field indexes for fast notification lookups & sorting
notificationSchema.index({ recipientUserId: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ isRead: 1, createdAt: -1 });
notificationSchema.index({ createdAt: -1 });
notificationSchema.index({ artWorkId: 1 });

module.exports = mongoose.model('Notification', notificationSchema);
