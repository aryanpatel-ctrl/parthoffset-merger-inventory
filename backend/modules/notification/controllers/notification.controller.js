const notificationService = require('../services/notification.service');
const { ApiResponse, asyncHandler } = require('../../../core/utils');
const { User } = require('../../../core/models');

const _userSuperAdminCache = new Map();
const USER_ROLE_TTL_MS = 60000; // 60s cache for role check

class NotificationController {
  /**
   * Get all notifications
   * @route GET /api/admin/notification
   */
  getAllNotifications = asyncHandler(async (req, res) => {
    const userId = req.user; // User ID from authJWT middleware
    
    // Check if user is Super Admin (with 60s cache to avoid redundant queries during polling)
    let isSuperAdmin = false;
    if (userId) {
      const cached = _userSuperAdminCache.get(String(userId));
      const now = Date.now();
      if (cached && (now - cached.timestamp < USER_ROLE_TTL_MS)) {
        isSuperAdmin = cached.isSuperAdmin;
      } else {
        const user = await User.findById(userId)
          .select('roles')
          .populate({ path: 'roles', select: 'roleName' })
          .lean();

        isSuperAdmin = user?.roles?.some((role) => {
          const name = role?.roleName || '';
          return name.toLowerCase().replace(/\s/g, '').includes('superadmin');
        }) || false;

        _userSuperAdminCache.set(String(userId), { timestamp: now, isSuperAdmin });
      }
    }
    
    const notifications = await notificationService.getAllNotifications(req.query, { userId, isSuperAdmin });
    ApiResponse.success('Notifications fetched successfully', notifications).send(res);
  });

  /**
   * Mark a specific notification as read
   * @route PATCH /api/admin/notification/:id/read
   */
  markAsRead = asyncHandler(async (req, res) => {
    const notification = await notificationService.markAsRead(req.params.id);
    if (!notification) {
      return ApiResponse.error('Notification not found', 404).send(res);
    }
    ApiResponse.success('Notification marked as read', notification).send(res);
  });

  /**
   * Mark all notifications as read
   * @route PATCH /api/admin/notification/read-all
   */
  markAllAsRead = asyncHandler(async (req, res) => {
    const result = await notificationService.markAllAsRead();
    ApiResponse.success('All notifications marked as read', result).send(res);
  });
}

module.exports = new NotificationController();
