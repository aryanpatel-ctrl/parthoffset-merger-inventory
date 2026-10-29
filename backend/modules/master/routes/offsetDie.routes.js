const express = require('express');
const router = express.Router();
const offsetDieController = require('../controllers/offsetDie.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createOffsetDieSchema, updateOffsetDieSchema } = require('../validators/offsetDie.validator');
const { idParamSchema } = require('../../../validators');

router.post('/',
  checkPermission('offsetDie_create'),
  validate(createOffsetDieSchema),
  offsetDieController.create
);

router.get('/',
  checkPermission('authenticated'),
  offsetDieController.getAll
);

router.get('/:id',
  checkPermission('offsetDie_read'),
  validateParams(idParamSchema),
  offsetDieController.getById
);

router.put('/:id',
  checkPermission('offsetDie_update'),
  validateParams(idParamSchema),
  validate(updateOffsetDieSchema),
  offsetDieController.update
);

router.patch('/:id',
  checkPermission('offsetDie_update'),
  validateParams(idParamSchema),
  validate(updateOffsetDieSchema),
  offsetDieController.update
);

router.delete('/:id',
  checkPermission('offsetDie_delete'),
  validateParams(idParamSchema),
  offsetDieController.delete
);

module.exports = router;
