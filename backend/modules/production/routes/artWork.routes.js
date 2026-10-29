const express = require('express');
const router = express.Router();
const artWorkController = require('../controllers/artWork.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createArtWorkSchema, updateArtWorkSchema, cancelApprovalSchema } = require('../validators/artWork.validator');
const { idParamSchema } = require('../../../validators');

// Create ArtWork
router.post('/',
  checkPermission('artWork_create'),
  validate(createArtWorkSchema),
  artWorkController.create
);

// Get all ArtWorks (with pagination)
router.get('/',
  checkPermission(['artWork_read', 'artWorkReport_read']),
  artWorkController.getAll
);

// Get pending count (must be before /:id to avoid conflict)
router.get('/pending-count',
  checkPermission('artWork_read'),
  artWorkController.getPendingCount
);

// Get ArtWorks by client (must be before /:id to avoid conflict)
router.get('/by-client/:clientId',
  checkPermission('artWork_read'),
  artWorkController.getByClient
);

// Get ArtWork by SalesOrderBooking ID (must be before /:id to avoid conflict)
router.get('/by-sob/:sobId',
  checkPermission('artWork_read'),
  artWorkController.getBySalesOrderBookingId
);

// Get ArtWorks by status (must be before /:id to avoid conflict)
router.get('/by-status/:status',
  checkPermission('artWork_read'),
  artWorkController.getByStatus
);

// Check artwork number uniqueness (must be before /:id to avoid conflict)
router.get('/check-number-exists',
  checkPermission('artWork_read'),
  artWorkController.checkArtWorkNumberExists
);


// Optimized endpoint for Job Sheet Preparation "Select Artwork Batches" modal
// Server-side pagination + pending qty computation. MUST be before /:id to avoid conflict.
router.get('/batches-for-job-sheet',
  checkPermission(['artWork_read', 'jobSheetPreparation_read', 'jobSheetPreparation_create', 'jobSheetPreparation_update']),
  artWorkController.getBatchesForJobSheet
);

// Get ArtWork by ID
router.get('/:id',
  checkPermission('artWork_read'),
  validateParams(idParamSchema),
  artWorkController.getById
);

// Get ArtWork with workflow details (Foils, Emboss, Job Sheets)
router.get('/:id/workflow',
  checkPermission('artWork_read'),
  validateParams(idParamSchema),
  artWorkController.getWithWorkflowDetails
);

// Update ArtWork (PUT - full update)
router.put('/:id',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  validate(updateArtWorkSchema),
  artWorkController.update
);

// Update ArtWork (PATCH - partial update)
router.patch('/:id',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  validate(updateArtWorkSchema),
  artWorkController.update
);

// Delete ArtWork (soft delete with cascading cleanup)
router.delete('/:id',
  checkPermission('artWork_delete'),
  validateParams(idParamSchema),
  artWorkController.delete
);

// Send Google Drive link to client
router.post('/:id/send-link',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  artWorkController.sendLink
);

// Send Reminder for ArtWork approval
router.post('/:id/send-reminder',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  artWorkController.sendReminder
);

// Sync Google Drive links (without sending email)
router.post('/:id/sync-links',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  artWorkController.syncLinks
);

// Delete the last version of an ArtWork
router.delete('/:id/version',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  artWorkController.deleteVersion
);

// Revert approved ArtWork back to Approval Pending (Admin / Super Admin)
router.post('/:id/revert-approval',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  artWorkController.revertApproval
);

// Mark notification as read
router.patch('/:id/read-notification',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  artWorkController.markNotificationAsRead
);

// View feedback images HTML
router.get('/:id/feedback-images/:version',
  artWorkController.viewFeedbackImages
);

// Cancel approval of an ArtWork (Super Admin / Admin)
router.post('/:id/cancel-approval',
  checkPermission('artWork_update'),
  validateParams(idParamSchema),
  validate(cancelApprovalSchema),
  artWorkController.cancelApproval
);

module.exports = router;
