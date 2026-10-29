const supplierService = require('../services/supplier.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.create = asyncHandler(async (req, res) => {
  const supplier = await supplierService.create(req.body, req.user);
  ApiResponse.created('Supplier created successfully', supplier).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  const result = await supplierService.getAll(req.query);
  ApiResponse.success('Suppliers fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const supplier = await supplierService.getById(req.params.id);
  ApiResponse.success('Supplier fetched successfully', supplier).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const supplier = await supplierService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Supplier updated successfully', supplier).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  await supplierService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Supplier deleted successfully').send(res);
});

/**
 * Get suppliers by item types
 * GET /admin/supplier/by-item-types?itemTypes=paper,ink
 */
exports.getByItemTypes = asyncHandler(async (req, res) => {
  // Parse itemTypes from query - can be comma-separated string or array
  let itemTypes = req.query.itemTypes;
  if (typeof itemTypes === 'string') {
    itemTypes = itemTypes.split(',').map(t => t.trim()).filter(Boolean);
  }

  const suppliers = await supplierService.getByItemTypes(itemTypes, req.query);
  ApiResponse.success('Suppliers fetched by item types', suppliers).send(res);
});

/**
 * Next supplier ID, shown on the new-supplier form
 * GET /admin/supplier/next-code
 */
exports.getNextCode = asyncHandler(async (req, res) => {
  const code = await supplierService.generateNextSupplierCode();
  ApiResponse.success('Next supplier ID generated successfully', { supplierCode: code }).send(res);
});

/**
 * Suppliers that look like the one being entered (same GST = blocking; PAN / name / phone / email = warning)
 * POST /admin/supplier/check-duplicates { ...supplier fields, excludeId? }
 */
exports.checkDuplicates = asyncHandler(async (req, res) => {
  const { excludeId, ...data } = req.body || {};
  const result = await supplierService.findDuplicates(data, excludeId || null);
  ApiResponse.success('Duplicate check', result).send(res);
});
