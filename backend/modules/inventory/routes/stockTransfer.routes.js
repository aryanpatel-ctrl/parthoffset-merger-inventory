const express = require('express');
const router = express.Router();
const controller = require('../controllers/stockTransfer.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const v = require('../validators/stockTransfer.validator');

// Base path: /admin/inventory/stock-transfers (#58: putaway, transfer, release from quarantine, scrap)
router.post('/', checkPermission('stockTransfer_create'), validate(v.createSchema), controller.create);
router.get('/', checkPermission('stockTransfer_read'), controller.getAll);
// Counts per status for the list's status buttons
router.get('/counts', checkPermission('stockTransfer_read'), controller.getCounts);
router.get('/:id', checkPermission('stockTransfer_read'), validateParams(v.idParamSchema), controller.getById);
router.put('/:id', checkPermission('stockTransfer_update'), validateParams(v.idParamSchema), validate(v.updateSchema), controller.update);
router.delete('/:id', checkPermission('stockTransfer_delete'), validateParams(v.idParamSchema), controller.remove);
router.post('/:id/submit', checkPermission('stockTransfer_post'), validateParams(v.idParamSchema), controller.submit);
router.post('/:id/cancel', checkPermission('stockTransfer_post'), validateParams(v.idParamSchema), validate(v.cancelSchema), controller.cancel);

module.exports = router;
