const express = require('express');
const router = express.Router();
const { Joi } = require('../../../validators');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const service = require('../services/supplierTerms.service');

// Base path: /admin/inventory/supplier-terms (F5: item terms #14, rate contracts #27, vendor rating #23)
const objectId = Joi.string().pattern(/^[0-9a-fA-F]{24}$/);
const idParam = Joi.object({ id: objectId.required() });
const itemTerms = Joi.object({
  supplier: objectId.required(), itemType: Joi.string().valid('paper', 'ink', 'films', 'packing', 'other').default('other'),
  item: objectId.allow(null, ''), itemModel: Joi.string().valid('Paper', 'InkAndChemical').allow(null, ''), itemName: Joi.string().trim().min(1).max(200).required(),
  supplierItemCode: Joi.string().trim().max(50).allow('', null), uom: Joi.string().trim().max(20).required(),
  moq: Joi.number().min(0).default(0), packSize: Joi.number().min(0).default(0), leadTimeDays: Joi.number().integer().min(0).allow(null), remarks: Joi.string().trim().max(300).allow('', null),
});
const contractLine = Joi.object({
  _id: objectId, itemType: Joi.string().valid('paper', 'ink', 'films', 'packing', 'other').default('other'), item: objectId.allow(null, ''), itemModel: Joi.string().valid('Paper', 'InkAndChemical').allow(null, ''),
  itemName: Joi.string().trim().min(1).max(200).required(), unit: Joi.string().trim().max(20).required(), rate: Joi.number().min(0).required(), gstPercent: Joi.number().min(0).max(28).default(0), maxQty: Joi.number().min(0).default(0),
});
const contract = Joi.object({
  supplier: objectId.required(), supplierRef: Joi.string().trim().max(100).allow('', null), validFrom: Joi.date().iso().required(), validTo: Joi.date().iso().required(),
  items: Joi.array().items(contractLine).min(1).required(), remarks: Joi.string().trim().max(500).allow('', null),
});
const ok = (res, msg, data, code = 200) => res.status(code).json(ApiResponse.success(msg, data));

router.get('/items', checkPermission('purchaseOrder_read'), asyncHandler(async (req, res) => ok(res, 'Item terms', await service.listItemTerms(req.query))));
router.post('/items', checkPermission('supplierTerms_manage'), validate(itemTerms), asyncHandler(async (req, res) => ok(res, 'Item terms saved', await service.saveItemTerms(req.body, req.user._id), 201)));
router.put('/items/:id', checkPermission('supplierTerms_manage'), validateParams(idParam), validate(itemTerms), asyncHandler(async (req, res) => ok(res, 'Item terms saved', await service.saveItemTerms(req.body, req.user._id, req.params.id))));
router.delete('/items/:id', checkPermission('supplierTerms_manage'), validateParams(idParam), asyncHandler(async (req, res) => ok(res, 'Item terms deleted', await service.removeItemTerms(req.params.id, req.user._id))));

router.get('/contracts', checkPermission('purchaseOrder_read'), asyncHandler(async (req, res) => ok(res, 'Rate contracts', await service.listContracts(req.query))));
router.get('/contracts/:id', checkPermission('purchaseOrder_read'), validateParams(idParam), asyncHandler(async (req, res) => ok(res, 'Rate contract', await service.getContract(req.params.id))));
router.post('/contracts', checkPermission('supplierTerms_manage'), validate(contract), asyncHandler(async (req, res) => ok(res, 'Rate contract saved', await service.saveContract(req.body, req.user._id), 201)));
router.put('/contracts/:id', checkPermission('supplierTerms_manage'), validateParams(idParam), validate(contract), asyncHandler(async (req, res) => ok(res, 'Rate contract saved', await service.saveContract(req.body, req.user._id, req.params.id))));
router.post('/contracts/:id/activate', checkPermission('supplierTerms_approve'), validateParams(idParam), asyncHandler(async (req, res) => ok(res, 'Rate contract active', await service.activateContract(req.params.id, req.user._id))));
router.post('/contracts/:id/close', checkPermission('supplierTerms_approve'), validateParams(idParam), validate(Joi.object({ reason: Joi.string().trim().min(5).max(500).required() })), asyncHandler(async (req, res) => ok(res, 'Rate contract closed', await service.closeContract(req.params.id, req.body.reason, req.user._id))));

router.get('/rating', checkPermission('purchaseOrder_read'), asyncHandler(async (req, res) => {
  const ids = String(req.query.suppliers || '').split(',').map((s) => s.trim()).filter((s) => /^[0-9a-fA-F]{24}$/.test(s));
  ok(res, 'Vendor rating', await service.rating(ids));
}));

module.exports = router;
