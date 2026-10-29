const productService = require('../services/product.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.create = asyncHandler(async (req, res) => {
  const product = await productService.create(req.body, req.user);
  ApiResponse.created('Product created successfully', product).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  const result = await productService.getAll(req.query);
  ApiResponse.success('Products fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const product = await productService.getById(req.params.id);
  ApiResponse.success('Product fetched successfully', product).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const product = await productService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Product updated successfully', product).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  await productService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Product deleted successfully').send(res);
});

exports.getNextCode = asyncHandler(async (req, res) => {
  const code = await productService.generateNextProductCode(req.query.category);
  ApiResponse.success('Next product ID generated successfully', { productCode: code }).send(res);
});

exports.getRateGsmHistory = asyncHandler(async (req, res) => {
  const result = await productService.getProductRateGsmHistory(req.query);
  ApiResponse.success('Product Rate/GSM history fetched successfully', result).send(res);
});
