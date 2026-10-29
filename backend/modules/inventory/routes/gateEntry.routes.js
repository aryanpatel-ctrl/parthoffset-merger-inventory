const express = require('express');
const router = express.Router();
const { Joi } = require('../../../validators');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const service = require('../services/gateEntry.service');

// Base path: /admin/inventory/gate-entries (#29 gate entry, #34 unordered deliveries)
const objectId = Joi.string().pattern(/^[0-9a-fA-F]{24}$/);
const idParam = Joi.object({ id: objectId.required() });
const line = Joi.object({ poItemId: objectId.allow(null, ''), itemName: Joi.string().trim().max(200).allow('', null), unit: Joi.string().trim().max(20).allow('', null), challanQty: Joi.number().min(0).max(1e7).required().messages({ 'number.max': 'A challan quantity cannot be more than 10,000,000; check the quantity' }) });
const header = {
  supplier: objectId.allow(null, ''), supplierName: Joi.string().trim().max(200).allow('', null), purchaseOrder: objectId.allow(null, ''),
  gateInAt: Joi.date().iso(), vehicleNumber: Joi.string().trim().max(30).allow('', null), driverName: Joi.string().trim().max(100).allow('', null),
  driverPhone: Joi.string().trim().max(20).allow('', null), transporterName: Joi.string().trim().max(100).allow('', null), lrNumber: Joi.string().trim().max(50).allow('', null),
  challanNumber: Joi.string().trim().max(50).allow('', null), challanDate: Joi.date().iso().allow(null, ''), supplierInvoiceNo: Joi.string().trim().max(50).allow('', null),
  supplierInvoiceDate: Joi.date().iso().allow(null, ''), numberOfPackages: Joi.number().integer().min(0).allow(null), remarks: Joi.string().trim().max(500).allow('', null),
};
// clientRequestId: optional, one id per form submission, so a double click / retry returns the entry already recorded
const create = Joi.object({ ...header, items: Joi.array().items(line).min(1).required(), clientRequestId: Joi.string().trim().max(64).allow(null, '') });
const update = Joi.object({ ...header, items: Joi.array().items(line).min(1) });
const reason = Joi.object({ reason: Joi.string().trim().min(5).max(500).required() });
const link = Joi.object({ purchaseOrder: objectId.required(), items: Joi.array().items(line).min(1) });
const ok = (res, msg, data, code = 200) => res.status(code).json(ApiResponse.success(msg, data));

router.post('/', checkPermission('grn_create'), validate(create), asyncHandler(async (req, res) => ok(res, 'Gate entry recorded', await service.create(req.body, req.user._id), 201)));
router.get('/', checkPermission('grn_read'), asyncHandler(async (req, res) => ok(res, 'Gate entries', await service.getAll(req.query))));
// Counts per status for the list's status buttons
router.get('/counts', checkPermission('grn_read'), asyncHandler(async (req, res) => ok(res, 'Gate entry counts', await service.counts())));
router.get('/:id', checkPermission('grn_read'), validateParams(idParam), asyncHandler(async (req, res) => ok(res, 'Gate entry', await service.getById(req.params.id))));
router.put('/:id', checkPermission('grn_update'), validateParams(idParam), validate(update), asyncHandler(async (req, res) => ok(res, 'Gate entry updated', await service.update(req.params.id, req.body, req.user._id))));
router.post('/:id/link-po', checkPermission('grn_update'), validateParams(idParam), validate(link), asyncHandler(async (req, res) => ok(res, 'Linked to the purchase order', await service.linkPo(req.params.id, req.body, req.user._id))));
router.post('/:id/return', checkPermission('grn_update'), validateParams(idParam), validate(reason), asyncHandler(async (req, res) => ok(res, 'Delivery sent back at the gate', await service.returnAtGate(req.params.id, req.body.reason, req.user._id))));
router.post('/:id/cancel', checkPermission('grn_update'), validateParams(idParam), validate(reason), asyncHandler(async (req, res) => ok(res, 'Gate entry cancelled', await service.cancel(req.params.id, req.body.reason, req.user._id))));

module.exports = router;
