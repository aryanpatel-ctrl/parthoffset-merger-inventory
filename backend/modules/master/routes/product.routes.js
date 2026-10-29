const express = require('express');
const router = express.Router();
const productController = require('../controllers/product.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createProductSchema, updateProductSchema } = require('../validators/product.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const productService = require('../services/product.service');

router.post('/',
  checkPermission('product_create'),
  validate(createProductSchema),
  productController.create
);

router.get('/next-code',
  checkPermission('authenticated'),
  productController.getNextCode
);

router.get('/rate-gsm-history',
  checkPermission('authenticated'),
  productController.getRateGsmHistory
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(productService, 'Products')
);

router.get('/',
  checkPermission('authenticated'),
  productController.getAll
);

router.get('/:id',
  checkPermission('product_read'),
  validateParams(idParamSchema),
  productController.getById
);

router.put('/:id',
  checkPermission('product_update'),
  validateParams(idParamSchema),
  validate(updateProductSchema),
  productController.update
);

router.patch('/:id',
  checkPermission('product_update'),
  validateParams(idParamSchema),
  validate(updateProductSchema),
  productController.update
);

router.delete('/:id',
  checkPermission('product_delete'),
  validateParams(idParamSchema),
  productController.delete
);

module.exports = router;

