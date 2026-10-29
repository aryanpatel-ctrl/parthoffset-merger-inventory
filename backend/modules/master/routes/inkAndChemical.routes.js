const express = require('express');
const router = express.Router();
const inkAndChemicalController = require('../controllers/inkAndChemical.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createInkAndChemicalSchema, updateInkAndChemicalSchema } = require('../validators/inkAndChemical.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const inkAndChemicalService = require('../services/inkAndChemical.service');

router.post('/',
  checkPermission('inkAndChemical_create'),
  validate(createInkAndChemicalSchema),
  inkAndChemicalController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(inkAndChemicalService, 'Inks and chemicals')
);

router.get('/',
  checkPermission('authenticated'),
  inkAndChemicalController.getAll
);

router.get('/:id',
  checkPermission('inkAndChemical_read'),
  validateParams(idParamSchema),
  inkAndChemicalController.getById
);

router.put('/:id',
  checkPermission('inkAndChemical_update'),
  validateParams(idParamSchema),
  validate(updateInkAndChemicalSchema),
  inkAndChemicalController.update
);

router.patch('/:id',
  checkPermission('inkAndChemical_update'),
  validateParams(idParamSchema),
  validate(updateInkAndChemicalSchema),
  inkAndChemicalController.update
);

router.delete('/:id',
  checkPermission('inkAndChemical_delete'),
  validateParams(idParamSchema),
  inkAndChemicalController.delete
);

module.exports = router;
