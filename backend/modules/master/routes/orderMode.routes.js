const express = require('express');
const router = express.Router();
const orderModeController = require('../controllers/orderMode.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createOrderModeSchema, updateOrderModeSchema } = require('../validators/orderMode.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const orderModeService = require('../services/orderMode.service');

/**
 * OrderMode Routes
 * Base path: /admin/order-mode
 */

router.post('/',
  checkPermission('orderMode_create'),
  validate(createOrderModeSchema),
  orderModeController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(orderModeService, 'Order modes')
);

router.get('/',
  checkPermission('authenticated'),
  orderModeController.getAll
);

router.get('/:id',
  checkPermission('orderMode_read'),
  validateParams(idParamSchema),
  orderModeController.getById
);

router.put('/:id',
  checkPermission('orderMode_update'),
  validateParams(idParamSchema),
  validate(updateOrderModeSchema),
  orderModeController.update
);

router.patch('/:id',
  checkPermission('orderMode_update'),
  validateParams(idParamSchema),
  validate(updateOrderModeSchema),
  orderModeController.update
);

router.delete('/:id',
  checkPermission('orderMode_delete'),
  validateParams(idParamSchema),
  orderModeController.delete
);

module.exports = router;
