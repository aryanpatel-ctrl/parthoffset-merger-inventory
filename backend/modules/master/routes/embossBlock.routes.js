const express = require('express');
const router = express.Router();
const embossBlockController = require('../controllers/embossBlock.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createEmbossBlockSchema, updateEmbossBlockSchema } = require('../validators/embossBlock.validator');
const { idParamSchema } = require('../../../validators');

router.post('/',
  checkPermission('embossBlock_create'),
  validate(createEmbossBlockSchema),
  embossBlockController.create
);

router.get('/',
  checkPermission('authenticated'),
  embossBlockController.getAll
);

router.get('/:id',
  checkPermission('embossBlock_read'),
  validateParams(idParamSchema),
  embossBlockController.getById
);

router.put('/:id',
  checkPermission('embossBlock_update'),
  validateParams(idParamSchema),
  validate(updateEmbossBlockSchema),
  embossBlockController.update
);

router.patch('/:id',
  checkPermission('embossBlock_update'),
  validateParams(idParamSchema),
  validate(updateEmbossBlockSchema),
  embossBlockController.update
);

router.delete('/:id',
  checkPermission('embossBlock_delete'),
  validateParams(idParamSchema),
  embossBlockController.delete
);

module.exports = router;
