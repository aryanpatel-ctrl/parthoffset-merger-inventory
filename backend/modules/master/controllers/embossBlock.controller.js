const embossBlockService = require('../services/embossBlock.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

const create = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const embossBlock = await embossBlockService.create(req.body, userId);
  ApiResponse.created('Emboss Block created successfully', embossBlock).send(res);
});

const getAll = asyncHandler(async (req, res) => {
  const result = await embossBlockService.getAll(req.query);
  ApiResponse.success('Emboss Blocks fetched successfully', result).send(res);
});

const getById = asyncHandler(async (req, res) => {
  const embossBlock = await embossBlockService.getById(req.params.id);
  ApiResponse.success('Emboss Block fetched successfully', embossBlock).send(res);
});

const update = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const embossBlock = await embossBlockService.update(req.params.id, req.body, userId);
  ApiResponse.success('Emboss Block updated successfully', embossBlock).send(res);
});

const deleteEmbossBlock = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const embossBlock = await embossBlockService.delete(req.params.id, userId, reason);
  ApiResponse.success('Emboss Block deleted successfully', { _id: embossBlock._id }).send(res);
});

module.exports = {
  create,
  getAll,
  getById,
  update,
  delete: deleteEmbossBlock,
};
