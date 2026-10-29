const clientService = require('../services/client.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.create = asyncHandler(async (req, res) => {
  const client = await clientService.create(req.body, req.user);
  ApiResponse.created('Client created successfully', client).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  const result = await clientService.getAll(req.query);
  ApiResponse.success('Clients fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const client = await clientService.getById(req.params.id);
  ApiResponse.success('Client fetched successfully', client).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const client = await clientService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Client updated successfully', client).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  await clientService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Client deleted successfully').send(res);
});

exports.getNextCode = asyncHandler(async (req, res) => {
  const code = await clientService.generateNextClientCode();
  ApiResponse.success('Next client ID generated successfully', { clientCode: code }).send(res);
});
