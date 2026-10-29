const express = require('express');
const router = express.Router();

// Controller
const jobWorkChallanController = require('../controllers/jobWorkChallan.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const jobWorkChallanValidator = require('../validators/jobWorkChallan.validator');

// ============================================
// JOB WORK CHALLAN ROUTES
// Base path: /admin/manufacturing/job-work
// ============================================

// Get pending outward challans
router.get('/pending-outward',
  checkPermission('jobWork_read'),
  jobWorkChallanController.getPendingOutward
);

// Get challans ready for inward
router.get('/ready-for-inward',
  checkPermission('jobWork_read'),
  jobWorkChallanController.getReadyForInward
);

// Get challans by vendor
router.get('/by-vendor/:vendorId',
  checkPermission('jobWork_read'),
  validateParams(jobWorkChallanValidator.vendorIdParamSchema),
  jobWorkChallanController.getByVendor
);

// Get challans by Job Card
router.get('/by-job-card/:jobCardId',
  checkPermission('jobWork_read'),
  validateParams(jobWorkChallanValidator.jobCardIdParamSchema),
  jobWorkChallanController.getByJobCard
);

// ============================================
// JOB WORK RESERVATION SYSTEM ROUTES (NEW)
// ============================================

// Get Job Cards that have available items (for dropdown)
// Only returns Job Cards with confirmed Material Issues that have unsent items
router.get('/job-cards-with-items',
  checkPermission('jobWork_read'),
  jobWorkChallanController.getJobCardsWithAvailableItems
);

// Get available items for job work outward from job card
// Returns material issues with items that can still be sent
router.get('/available-items/:jobCardId',
  checkPermission('jobWork_read'),
  validateParams(jobWorkChallanValidator.jobCardIdParamSchema),
  jobWorkChallanController.getAvailableItemsForOutward
);

// Get material issues for job card that have available items
router.get('/material-issues/:jobCardId',
  checkPermission('jobWork_read'),
  validateParams(jobWorkChallanValidator.jobCardIdParamSchema),
  jobWorkChallanController.getMaterialIssuesForJobCard
);

// ============================================
// END RESERVATION SYSTEM ROUTES
// ============================================

// Create outward challan
router.post('/outward',
  checkPermission('jobWork_create'),
  validate(jobWorkChallanValidator.createOutwardSchema),
  jobWorkChallanController.createOutward
);

// Create inward challan
router.post('/inward',
  checkPermission('jobWork_create'),
  validate(jobWorkChallanValidator.createInwardSchema),
  jobWorkChallanController.createInward
);

// Standard CRUD
router.get('/',
  checkPermission('jobWork_read'),
  jobWorkChallanController.getAll
);

router.get('/:id',
  checkPermission('jobWork_read'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  jobWorkChallanController.getById
);

router.put('/:id',
  checkPermission('jobWork_update'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  validate(jobWorkChallanValidator.updateSchema),
  jobWorkChallanController.update
);

router.delete('/:id',
  checkPermission('jobWork_update'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  jobWorkChallanController.remove
);

// Outward workflow
router.post('/:id/send',
  checkPermission('jobWork_update'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  jobWorkChallanController.sendOutward
);

// Validate outward items before sending (check available quantities)
router.post('/:id/validate',
  checkPermission('jobWork_read'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  jobWorkChallanController.validateOutwardItems
);

router.post('/:id/acknowledge',
  checkPermission('jobWork_update'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  jobWorkChallanController.acknowledgeOutward
);

router.post('/:id/update-status',
  checkPermission('jobWork_update'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  validate(jobWorkChallanValidator.updateStatusSchema),
  jobWorkChallanController.updateOutwardStatus
);

// Inward workflow
router.post('/:id/receive',
  checkPermission('jobWork_update'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  jobWorkChallanController.receiveInward
);

router.post('/:id/close',
  checkPermission('jobWork_update'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  jobWorkChallanController.closeInward
);

router.post('/:id/cancel',
  checkPermission('jobWork_update'),
  validateParams(jobWorkChallanValidator.idParamSchema),
  validate(jobWorkChallanValidator.cancelSchema),
  jobWorkChallanController.cancel
);

module.exports = router;
