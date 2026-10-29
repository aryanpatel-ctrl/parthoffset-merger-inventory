const express = require('express');
const router = express.Router();
const foilsController = require('../controllers/foils.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createFoilsSchema, updateFoilsSchema } = require('../validators/foils.validator');
const { idParamSchema } = require('../../../validators');

router.post('/',
  checkPermission('foils_create'),
  validate(createFoilsSchema),
  foilsController.create
);

router.get('/',
  checkPermission(['foils_read', 'foilsReport_read']),
  foilsController.getAll
);

router.get('/:id',
  checkPermission('foils_read'),
  validateParams(idParamSchema),
  foilsController.getById
);

router.put('/:id',
  checkPermission('foils_update'),
  validateParams(idParamSchema),
  validate(updateFoilsSchema),
  foilsController.update
);

router.patch('/:id',
  checkPermission('foils_update'),
  validateParams(idParamSchema),
  validate(updateFoilsSchema),
  foilsController.update
);

router.delete('/:id',
  checkPermission('foils_delete'),
  validateParams(idParamSchema),
  foilsController.delete
);

router.put('/cancel-pending/:id',
  checkPermission('foils_delete'),
  validateParams(idParamSchema),
  foilsController.cancelPending
);

const { sendPlateSchema } = require('../validators/foils.validator');

router.post('/:id/send-plate',
  checkPermission('foils_update'),
  validateParams(idParamSchema),
  validate(sendPlateSchema),
  foilsController.sendPlate
);

module.exports = router;
