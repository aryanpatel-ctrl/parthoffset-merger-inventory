const express = require('express');
const router = express.Router();
const clientController = require('../controllers/client.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createClientSchema, updateClientSchema } = require('../validators/client.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const clientService = require('../services/client.service');

router.post('/',
  checkPermission('client_create'),
  validate(createClientSchema),
  clientController.create
);

router.get('/next-code',
  checkPermission('authenticated'),
  clientController.getNextCode
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(clientService, 'Clients')
);

router.get('/',
  checkPermission('authenticated'),
  clientController.getAll
);

router.get('/:id',
  checkPermission('client_read'),
  validateParams(idParamSchema),
  clientController.getById
);

router.put('/:id',
  checkPermission('client_update'),
  validateParams(idParamSchema),
  validate(updateClientSchema),
  clientController.update
);

router.patch('/:id',
  checkPermission('client_update'),
  validateParams(idParamSchema),
  validate(updateClientSchema),
  clientController.update
);

router.delete('/:id',
  checkPermission('client_delete'),
  validateParams(idParamSchema),
  clientController.delete
);

module.exports = router;
