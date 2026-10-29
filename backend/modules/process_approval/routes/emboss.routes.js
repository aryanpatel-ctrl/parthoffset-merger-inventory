const express = require('express');
const router = express.Router();
const embossController = require('../controllers/emboss.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createEmbossSchema, updateEmbossSchema } = require('../validators/emboss.validator');
const { idParamSchema } = require('../../../validators');

router.post('/',
  checkPermission('emboss_create'),
  validate(createEmbossSchema),
  embossController.create
);

router.get('/',
  checkPermission(['emboss_read', 'embossReport_read']),
  embossController.getAll
);

router.get('/:id',
  checkPermission('emboss_read'),
  validateParams(idParamSchema),
  embossController.getById
);

router.put('/:id',
  checkPermission('emboss_update'),
  validateParams(idParamSchema),
  validate(updateEmbossSchema),
  embossController.update
);

router.patch('/:id',
  checkPermission('emboss_update'),
  validateParams(idParamSchema),
  validate(updateEmbossSchema),
  embossController.update
);

router.delete('/:id',
  checkPermission('emboss_delete'),
  validateParams(idParamSchema),
  embossController.delete
);

router.put('/cancel-pending/:id',
  checkPermission('emboss_delete'),
  validateParams(idParamSchema),
  embossController.cancelPending
);

const { sendPlateSchema } = require('../validators/emboss.validator');

router.post('/:id/send-plate',
  checkPermission('emboss_update'),
  validateParams(idParamSchema),
  validate(sendPlateSchema),
  embossController.sendPlate
);

module.exports = router;
