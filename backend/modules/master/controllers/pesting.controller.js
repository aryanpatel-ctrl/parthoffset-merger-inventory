const pestingService = require('../services/pesting.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.create = asyncHandler(async (req, res) => {
  const pesting = await pestingService.create(req.body, req.user);
  ApiResponse.created('Pesting created successfully', pesting).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  const result = await pestingService.getAll(req.query);
  ApiResponse.success('Pestings fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const pesting = await pestingService.getById(req.params.id);
  ApiResponse.success('Pesting fetched successfully', pesting).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const pesting = await pestingService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Pesting updated successfully', pesting).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  await pestingService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Pesting deleted successfully').send(res);
});
