const express = require('express');
const router = express.Router();
const machineController = require('../controllers/machine.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createMachineSchema, updateMachineSchema } = require('../validators/machine.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const machineService = require('../services/machine.service');

/**
 * Machine Routes
 * Base path: /admin/machine
 */

router.post('/',
  checkPermission('machine_create'),
  validate(createMachineSchema),
  machineController.create
);

// Get machines for dropdown (active machines only)
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(machineService, 'Machines')
);

router.get('/',
  checkPermission('authenticated'),
  machineController.getAll
);

router.get('/:id',
  checkPermission('machine_read'),
  validateParams(idParamSchema),
  machineController.getById
);

router.put('/:id',
  checkPermission('machine_update'),
  validateParams(idParamSchema),
  validate(updateMachineSchema),
  machineController.update
);

router.patch('/:id',
  checkPermission('machine_update'),
  validateParams(idParamSchema),
  validate(updateMachineSchema),
  machineController.update
);

router.delete('/:id',
  checkPermission('machine_delete'),
  validateParams(idParamSchema),
  machineController.delete
);

module.exports = router;
