const bindingService = require('../services/binding.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.create = asyncHandler(async (req, res) => {
  const binding = await bindingService.create(req.body, req.user);
  ApiResponse.created('Binding created successfully', binding).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  const result = await bindingService.getAll(req.query);
  ApiResponse.success('Bindings fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const binding = await bindingService.getById(req.params.id);
  ApiResponse.success('Binding fetched successfully', binding).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const binding = await bindingService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Binding updated successfully', binding).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  await bindingService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Binding deleted successfully').send(res);
});
