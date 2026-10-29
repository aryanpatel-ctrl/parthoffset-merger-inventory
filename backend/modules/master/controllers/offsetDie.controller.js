const offsetDieService = require('../services/offsetDie.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.create = asyncHandler(async (req, res) => {
  const offsetDie = await offsetDieService.create(req.body, req.user);
  ApiResponse.created('Offset die created successfully', offsetDie).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  const result = await offsetDieService.getAll(req.query);
  ApiResponse.success('Offset dies fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const offsetDie = await offsetDieService.getById(req.params.id);
  ApiResponse.success('Offset die fetched successfully', offsetDie).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const offsetDie = await offsetDieService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Offset die updated successfully', offsetDie).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  await offsetDieService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Offset die deleted successfully').send(res);
});
