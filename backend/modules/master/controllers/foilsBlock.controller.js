const foilsBlockService = require('../services/foilsBlock.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

const create = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const foilsBlock = await foilsBlockService.create(req.body, userId);
  ApiResponse.created('Foils Block created successfully', foilsBlock).send(res);
});

const getAll = asyncHandler(async (req, res) => {
  const result = await foilsBlockService.getAll(req.query);
  ApiResponse.success('Foils Blocks fetched successfully', result).send(res);
});

const getById = asyncHandler(async (req, res) => {
  const foilsBlock = await foilsBlockService.getById(req.params.id);
  ApiResponse.success('Foils Block fetched successfully', foilsBlock).send(res);
});

const update = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const foilsBlock = await foilsBlockService.update(req.params.id, req.body, userId);
  ApiResponse.success('Foils Block updated successfully', foilsBlock).send(res);
});

const deleteFoilsBlock = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const foilsBlock = await foilsBlockService.delete(req.params.id, userId, reason);
  ApiResponse.success('Foils Block deleted successfully', { _id: foilsBlock._id }).send(res);
});

module.exports = {
  create,
  getAll,
  getById,
  update,
  delete: deleteFoilsBlock,
};
