const express = require('express');
const router = express.Router();
const coatingController = require('../controllers/coating.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createCoatingSchema, updateCoatingSchema } = require('../validators/coating.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const coatingService = require('../services/coating.service');

/**
 * Coating Routes
 * Base path: /admin/coating
 */

router.post('/',
  checkPermission('coating_create'),
  validate(createCoatingSchema),
  coatingController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(coatingService, 'Coatings')
);

router.get('/',
  checkPermission('authenticated'),
  coatingController.getAll
);

router.get('/:id',
  checkPermission('coating_read'),
  validateParams(idParamSchema),
  coatingController.getById
);

router.put('/:id',
  checkPermission('coating_update'),
  validateParams(idParamSchema),
  validate(updateCoatingSchema),
  coatingController.update
);

router.patch('/:id',
  checkPermission('coating_update'),
  validateParams(idParamSchema),
  validate(updateCoatingSchema),
  coatingController.update
);

router.delete('/:id',
  checkPermission('coating_delete'),
  validateParams(idParamSchema),
  coatingController.delete
);

module.exports = router;
