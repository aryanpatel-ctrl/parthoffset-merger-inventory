const vendorService = require('../services/vendor.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.create = asyncHandler(async (req, res) => {
  const vendor = await vendorService.create(req.body, req.user);
  ApiResponse.created('Vendor created successfully', vendor).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  const result = await vendorService.getAll(req.query);
  ApiResponse.success('Vendors fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const vendor = await vendorService.getById(req.params.id);
  ApiResponse.success('Vendor fetched successfully', vendor).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const vendor = await vendorService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Vendor updated successfully', vendor).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  await vendorService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Vendor deleted successfully').send(res);
});

// Get vendors for dropdown (active vendors only)
exports.getDropdown = asyncHandler(async (req, res) => {
  const vendors = await vendorService.getDropdown(req.query);
  ApiResponse.success('Vendors fetched for dropdown', vendors).send(res);
});

exports.getNextCode = asyncHandler(async (req, res) => {
  const code = await vendorService.generateNextVendorCode();
  ApiResponse.success('Next vendor ID generated successfully', { vendorCode: code }).send(res);
});
