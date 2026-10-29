const express = require('express');
const router = express.Router();
const vendorController = require('../controllers/vendor.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createVendorSchema, updateVendorSchema } = require('../validators/vendor.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const vendorService = require('../services/vendor.service');

router.post('/',
  checkPermission('vendor_create'),
  validate(createVendorSchema),
  vendorController.create
);

// Get vendors for dropdown (active vendors only)
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(vendorService, 'Vendors')
);

router.get('/next-code',
  checkPermission('authenticated'),
  vendorController.getNextCode
);

router.get('/',
  checkPermission('authenticated'),
  vendorController.getAll
);

router.get('/:id',
  checkPermission('vendor_read'),
  validateParams(idParamSchema),
  vendorController.getById
);

router.put('/:id',
  checkPermission('vendor_update'),
  validateParams(idParamSchema),
  validate(updateVendorSchema),
  vendorController.update
);

router.patch('/:id',
  checkPermission('vendor_update'),
  validateParams(idParamSchema),
  validate(updateVendorSchema),
  vendorController.update
);

router.delete('/:id',
  checkPermission('vendor_delete'),
  validateParams(idParamSchema),
  vendorController.delete
);

module.exports = router;
