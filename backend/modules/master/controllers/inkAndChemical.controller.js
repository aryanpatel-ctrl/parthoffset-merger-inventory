const inkAndChemicalService = require('../services/inkAndChemical.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.create = asyncHandler(async (req, res) => {
  const inkAndChemical = await inkAndChemicalService.create(req.body, req.user);
  ApiResponse.created('Ink and chemical created successfully', inkAndChemical).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  const result = await inkAndChemicalService.getAll(req.query);
  ApiResponse.success('Ink and chemicals fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const inkAndChemical = await inkAndChemicalService.getById(req.params.id);
  ApiResponse.success('Ink and chemical fetched successfully', inkAndChemical).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const inkAndChemical = await inkAndChemicalService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Ink and chemical updated successfully', inkAndChemical).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  await inkAndChemicalService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Ink and chemical deleted successfully').send(res);
});
