const express = require('express');
const router = express.Router();
const jobSheetPreparationController = require('../controllers/jobSheetPreparation.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const {
  createJobSheetPreparationSchema,
  updateJobSheetPreparationSchema,
  sendToProcessApprovalSchema,
} = require('../validators/jobSheetPreparation.validator');
const { idParamSchema } = require('../../../validators');

// Standard CRUD routes
router.post('/',
  checkPermission('jobSheetPreparation_create'),
  validate(createJobSheetPreparationSchema),
  jobSheetPreparationController.create
);

router.get('/',
  checkPermission(['jobSheetPreparation_read', 'jobSheetPreparationReport_read']),
  jobSheetPreparationController.getAll
);

router.get('/:id',
  checkPermission('jobSheetPreparation_read'),
  validateParams(idParamSchema),
  jobSheetPreparationController.getById
);

router.put('/:id',
  checkPermission('jobSheetPreparation_update'),
  validateParams(idParamSchema),
  validate(updateJobSheetPreparationSchema),
  jobSheetPreparationController.update
);

router.patch('/:id',
  checkPermission('jobSheetPreparation_update'),
  validateParams(idParamSchema),
  validate(updateJobSheetPreparationSchema),
  jobSheetPreparationController.update
);

router.delete('/:id',
  checkPermission('jobSheetPreparation_delete'),
  validateParams(idParamSchema),
  jobSheetPreparationController.delete
);

// Custom endpoints
router.post('/create-job-card/:id',
  checkPermission('jobSheetPreparation_update'),
  validateParams(idParamSchema),
  jobSheetPreparationController.createJobCard
);

router.post('/send-to-process-approval/:id',
  checkPermission('jobSheetPreparation_update'),
  validateParams(idParamSchema),
  validate(sendToProcessApprovalSchema),
  jobSheetPreparationController.sendToProcessApproval
);

module.exports = router;
