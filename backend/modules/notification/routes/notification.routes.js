const express = require('express');
const router = express.Router();
const notificationController = require('../controllers/notification.controller');

// GET /api/admin/notification
router.get('/', notificationController.getAllNotifications);

// PATCH /api/admin/notification/read-all
router.patch('/read-all', notificationController.markAllAsRead);

// PATCH /api/admin/notification/:id/read
router.patch('/:id/read', notificationController.markAsRead);

module.exports = router;
