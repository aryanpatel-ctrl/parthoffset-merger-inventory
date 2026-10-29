const express = require('express');
const router = express.Router();
const pestingController = require('../controllers/pesting.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createPestingSchema, updatePestingSchema } = require('../validators/pesting.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const pestingService = require('../services/pesting.service');

router.post('/',
  checkPermission('pesting_create'),
  validate(createPestingSchema),
  pestingController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(pestingService, 'Pestings')
);

router.get('/',
  checkPermission('authenticated'),
  pestingController.getAll
);

router.get('/:id',
  checkPermission('pesting_read'),
  validateParams(idParamSchema),
  pestingController.getById
);

router.put('/:id',
  checkPermission('pesting_update'),
  validateParams(idParamSchema),
  validate(updatePestingSchema),
  pestingController.update
);

router.patch('/:id',
  checkPermission('pesting_update'),
  validateParams(idParamSchema),
  validate(updatePestingSchema),
  pestingController.update
);

router.delete('/:id',
  checkPermission('pesting_delete'),
  validateParams(idParamSchema),
  pestingController.delete
);

module.exports = router;
