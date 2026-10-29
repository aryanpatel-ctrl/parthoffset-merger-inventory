const mongoose = require('mongoose');
const Notification = require('../models/notification.model');
const { User } = require('../../../core/models');

// In-memory cache for notification lists (invalidated on any create/update/delete)
const _notificationCache = new Map();
const CACHE_TTL_MS = 25000; // 25 seconds TTL

function clearNotificationCache() {
  _notificationCache.clear();
}

class NotificationService {
  async _resolveRecipientUserId(data = {}) {
    if (data.recipientUserId) {
      const recipientValue = data.recipientUserId.toString();
      if (/^[0-9a-fA-F]{24}$/.test(recipientValue)) {
        return data.recipientUserId;
      }
    }

    const createdBy = typeof data.createdBy === 'string' ? data.createdBy.trim() : '';
    if (!createdBy) {
      return null;
    }

    const isValidObjectId = /^[0-9a-fA-F]{24}$/.test(createdBy);
    const userQuery = {
      $or: [
        ...(isValidObjectId ? [{ _id: new mongoose.Types.ObjectId(createdBy) }] : []),
        { name: createdBy },
        { userName: createdBy },
        { email: createdBy },
      ],
      status: 1,
    };

    const user = await User.findOne(userQuery).select('_id').lean();

    return user?._id || null;
  }

  /**
   * Create a new notification
   * @param {Object} data - { artWorkId, type, message, createdBy, recipientUserId }
   */
  async createNotification(data) {
    let recipientUserId = data.recipientUserId;
    // If recipientUserId is not provided, try to resolve it
    if (!recipientUserId) {
      recipientUserId = await this._resolveRecipientUserId(data);
    }
    const notification = new Notification({ ...data, recipientUserId });
    const saved = await notification.save();
    clearNotificationCache();
    return saved;
  }

  /**
   * Get all notifications
   * @param {Object} query - Optional query parameters
   * @param {Object} userContext - { userId, isSuperAdmin }
   */
  async getAllNotifications(query = {}, userContext = {}) {
    const { userId, isSuperAdmin } = userContext;
    const filter = {};

    const isUnreadOnly = query.unreadOnly === 'true' || query.unreadOnly === true;
    if (isUnreadOnly) {
      filter.isRead = false;
    }

    // Cache key based on user context and query
    const cacheKey = `${query.userFilter || (isSuperAdmin ? '__superadmin__' : String(userId || 'all'))}_${isUnreadOnly ? 'unread' : 'all'}`;

    if (!query.bypassCache) {
      const cached = _notificationCache.get(cacheKey);
      const now = Date.now();
      if (cached && (now - cached.timestamp < CACHE_TTL_MS)) {
        return cached.data;
      }
    }

    // Notification visibility rules:
    // - If userFilter is provided (Super Admin filtering by specific user)
    // - If Super Admin (no filter): sees all notifications
    // - Regular user: sees only their own notifications
    if (query.userFilter) {
      const filterUserId = query.userFilter;
      const normalizedRecipientUserId = /^[0-9a-fA-F]{24}$/.test(String(filterUserId))
        ? new mongoose.Types.ObjectId(filterUserId.toString())
        : filterUserId;

      filter.recipientUserId = normalizedRecipientUserId;
    } else if (userId && !isSuperAdmin) {
      const normalizedRecipientUserId = /^[0-9a-fA-F]{24}$/.test(String(userId))
        ? new mongoose.Types.ObjectId(userId.toString())
        : userId;

      filter.recipientUserId = normalizedRecipientUserId;
    }
    // Note: When isSuperAdmin is true and no userFilter is set, filter has no recipientUserId restriction,
    // allowing MongoDB to cleanly use idx_isRead_createdAt or idx_createdAt without redundant $or evaluation.

    const notifications = await Notification.find(filter)
      .select('artWorkId type message isRead createdBy recipientUserId createdAt')
      .populate({
        path: 'artWorkId',
        select: 'artWorkNumber artWorkNo product',
        populate: {
          path: 'product',
          select: 'productName',
        },
      })
      .sort({ createdAt: -1 })
      .lean();

    // Cache result
    if (_notificationCache.size > 200) {
      _notificationCache.clear();
    }
    _notificationCache.set(cacheKey, { timestamp: Date.now(), data: notifications });

    return notifications;
  }

  /**
   * Mark a specific notification as read
   * @param {string} id - Notification ID
   */
  async markAsRead(id) {
    const updated = await Notification.findByIdAndUpdate(
      id,
      { isRead: true },
      { new: true }
    );
    clearNotificationCache();
    return updated;
  }

  /**
   * Mark all notifications as read
   */
  async markAllAsRead() {
    const result = await Notification.updateMany(
      { isRead: false },
      { $set: { isRead: true } }
    );
    clearNotificationCache();
    return result;
  }
  
  /**
   * Delete notifications by artwork ID (for cascading deletes)
   * @param {string} artWorkId
   */
  async deleteByArtWork(artWorkId) {
    const result = await Notification.deleteMany({ artWorkId });
    clearNotificationCache();
    return result;
  }
}

module.exports = new NotificationService();
