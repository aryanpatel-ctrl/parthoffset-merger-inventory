const express = require('express');
const router = express.Router();
const supplierController = require('../controllers/supplier.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createSupplierSchema, updateSupplierSchema, checkDuplicatesSchema } = require('../validators/supplier.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const supplierService = require('../services/supplier.service');

router.post('/',
  checkPermission('supplier_create'),
  validate(createSupplierSchema),
  supplierController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(supplierService, 'Suppliers')
);

router.get('/',
  checkPermission('authenticated'),
  supplierController.getAll
);

// Possible duplicates of a supplier being created / edited
router.post('/check-duplicates',
  checkPermission('authenticated'),
  validate(checkDuplicatesSchema),
  supplierController.checkDuplicates
);

// Get suppliers filtered by item types
router.get('/by-item-types',
  checkPermission('authenticated'),
  supplierController.getByItemTypes
);

router.get('/next-code',
  checkPermission('authenticated'),
  supplierController.getNextCode
);

router.get('/:id',
  checkPermission('supplier_read'),
  validateParams(idParamSchema),
  supplierController.getById
);

router.put('/:id',
  checkPermission('supplier_update'),
  validateParams(idParamSchema),
  validate(updateSupplierSchema),
  supplierController.update
);

router.patch('/:id',
  checkPermission('supplier_update'),
  validateParams(idParamSchema),
  validate(updateSupplierSchema),
  supplierController.update
);

router.delete('/:id',
  checkPermission('supplier_delete'),
  validateParams(idParamSchema),
  supplierController.delete
);

module.exports = router;
