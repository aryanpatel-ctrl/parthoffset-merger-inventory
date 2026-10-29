const express = require('express');
const router = express.Router();
const foilsBlockController = require('../controllers/foilsBlock.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createFoilsBlockSchema, updateFoilsBlockSchema } = require('../validators/foilsBlock.validator');
const { idParamSchema } = require('../../../validators');

router.post('/',
  checkPermission('foilsBlock_create'),
  validate(createFoilsBlockSchema),
  foilsBlockController.create
);

router.get('/',
  checkPermission('authenticated'),
  foilsBlockController.getAll
);

router.get('/:id',
  checkPermission('foilsBlock_read'),
  validateParams(idParamSchema),
  foilsBlockController.getById
);

router.put('/:id',
  checkPermission('foilsBlock_update'),
  validateParams(idParamSchema),
  validate(updateFoilsBlockSchema),
  foilsBlockController.update
);

router.patch('/:id',
  checkPermission('foilsBlock_update'),
  validateParams(idParamSchema),
  validate(updateFoilsBlockSchema),
  foilsBlockController.update
);

router.delete('/:id',
  checkPermission('foilsBlock_delete'),
  validateParams(idParamSchema),
  foilsBlockController.delete
);

module.exports = router;
