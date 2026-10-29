const express = require('express');
const router = express.Router();
const laminationController = require('../controllers/lamination.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createLaminationSchema, updateLaminationSchema } = require('../validators/lamination.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const laminationService = require('../services/lamination.service');

/**
 * Lamination Routes
 * Base path: /admin/lamination
 */

router.post('/',
  checkPermission('lamination_create'),
  validate(createLaminationSchema),
  laminationController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(laminationService, 'Laminations')
);

router.get('/',
  checkPermission('authenticated'),
  laminationController.getAll
);

router.get('/:id',
  checkPermission('lamination_read'),
  validateParams(idParamSchema),
  laminationController.getById
);

router.put('/:id',
  checkPermission('lamination_update'),
  validateParams(idParamSchema),
  validate(updateLaminationSchema),
  laminationController.update
);

router.patch('/:id',
  checkPermission('lamination_update'),
  validateParams(idParamSchema),
  validate(updateLaminationSchema),
  laminationController.update
);

router.delete('/:id',
  checkPermission('lamination_delete'),
  validateParams(idParamSchema),
  laminationController.delete
);

module.exports = router;
