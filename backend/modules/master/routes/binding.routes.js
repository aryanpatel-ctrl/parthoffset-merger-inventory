const express = require('express');
const router = express.Router();
const bindingController = require('../controllers/binding.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createBindingSchema, updateBindingSchema } = require('../validators/binding.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const bindingService = require('../services/binding.service');

router.post('/',
  checkPermission('binding_create'),
  validate(createBindingSchema),
  bindingController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(bindingService, 'Bindings')
);

router.get('/',
  checkPermission('authenticated'),
  bindingController.getAll
);

router.get('/:id',
  checkPermission('binding_read'),
  validateParams(idParamSchema),
  bindingController.getById
);

router.put('/:id',
  checkPermission('binding_update'),
  validateParams(idParamSchema),
  validate(updateBindingSchema),
  bindingController.update
);

router.patch('/:id',
  checkPermission('binding_update'),
  validateParams(idParamSchema),
  validate(updateBindingSchema),
  bindingController.update
);

router.delete('/:id',
  checkPermission('binding_delete'),
  validateParams(idParamSchema),
  bindingController.delete
);

module.exports = router;
