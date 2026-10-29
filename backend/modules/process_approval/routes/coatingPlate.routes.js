const express = require('express');
const router = express.Router();
const coatingPlateController = require('../controllers/coatingPlate.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createCoatingPlateSchema, updateCoatingPlateSchema } = require('../validators/coatingPlate.validator');
const { idParamSchema } = require('../../../validators');

router.post('/',
  checkPermission('coatingPlate_create'),
  validate(createCoatingPlateSchema),
  coatingPlateController.create
);

router.get('/',
  checkPermission(['coatingPlate_read', 'coatingPlateReport_read']),
  coatingPlateController.getAll
);

router.get('/:id',
  checkPermission('coatingPlate_read'),
  validateParams(idParamSchema),
  coatingPlateController.getById
);

router.put('/:id',
  checkPermission('coatingPlate_update'),
  validateParams(idParamSchema),
  validate(updateCoatingPlateSchema),
  coatingPlateController.update
);

router.patch('/:id',
  checkPermission('coatingPlate_update'),
  validateParams(idParamSchema),
  validate(updateCoatingPlateSchema),
  coatingPlateController.update
);

router.delete('/:id',
  checkPermission('coatingPlate_delete'),
  validateParams(idParamSchema),
  coatingPlateController.delete
);

router.put('/cancel-pending/:id',
  checkPermission('coatingPlate_delete'),
  validateParams(idParamSchema),
  coatingPlateController.cancelPending
);

const { sendPlateSchema } = require('../validators/coatingPlate.validator');

router.post('/:id/send-plate',
  checkPermission('coatingPlate_update'),
  validateParams(idParamSchema),
  validate(sendPlateSchema),
  coatingPlateController.sendPlate
);

module.exports = router;
