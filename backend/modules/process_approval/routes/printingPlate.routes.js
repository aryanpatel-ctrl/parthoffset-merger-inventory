const express = require('express');
const router = express.Router();
const printingPlateController = require('../controllers/printingPlate.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createPrintingPlateSchema, updatePrintingPlateSchema } = require('../validators/printingPlate.validator');
const { idParamSchema } = require('../../../validators');

router.post('/',
  checkPermission('printingPlate_create'),
  validate(createPrintingPlateSchema),
  printingPlateController.create
);

router.get('/',
  checkPermission(['printingPlate_read', 'printingPlateReport_read']),
  printingPlateController.getAll
);

router.get('/:id',
  checkPermission('printingPlate_read'),
  validateParams(idParamSchema),
  printingPlateController.getById
);

router.put('/:id',
  checkPermission('printingPlate_update'),
  validateParams(idParamSchema),
  validate(updatePrintingPlateSchema),
  printingPlateController.update
);

router.patch('/:id',
  checkPermission('printingPlate_update'),
  validateParams(idParamSchema),
  validate(updatePrintingPlateSchema),
  printingPlateController.update
);

router.delete('/:id',
  checkPermission('printingPlate_delete'),
  validateParams(idParamSchema),
  printingPlateController.delete
);

router.put('/cancel-pending/:id',
  checkPermission('printingPlate_delete'),
  validateParams(idParamSchema),
  printingPlateController.cancelPending
);

const { sendPlateSchema } = require('../validators/printingPlate.validator');

router.post('/:id/send-plate',
  checkPermission('printingPlate_update'),
  validateParams(idParamSchema),
  validate(sendPlateSchema),
  printingPlateController.sendPlate
);

module.exports = router;
