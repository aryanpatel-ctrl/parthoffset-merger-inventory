const foilsService = require('../services/foils.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

const create = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const foils = await foilsService.create(req.body, userId);
  ApiResponse.created('Foils created successfully', foils).send(res);
});

const getAll = asyncHandler(async (req, res) => {
  const result = await foilsService.getAll(req.query);
  ApiResponse.success('Foils fetched successfully', result).send(res);
});

const getById = asyncHandler(async (req, res) => {
  const foils = await foilsService.getById(req.params.id);
  ApiResponse.success('Foils fetched successfully', foils).send(res);
});

const update = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const foils = await foilsService.update(req.params.id, req.body, userId);
  ApiResponse.success('Foils updated successfully', foils).send(res);
});

const deleteFoils = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const foils = await foilsService.delete(req.params.id, userId, reason);
  ApiResponse.success('Foils deleted successfully', { _id: foils._id }).send(res);
});

const sendPlate = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const foils = await foilsService.sendPlate(req.params.id, req.body, userId);
  ApiResponse.success("Plate sent to vendor successfully", foils).send(res);
});

const trackPlateView = asyncHandler(async (req, res) => {
  const { id, token } = req.params;
  let fileUrl = await foilsService.trackPlateView(id, token);
  if (fileUrl) {
    if (!/^https?:\/\//i.test(fileUrl)) {
      fileUrl = `https://${fileUrl}`;
    }
    return res.redirect(fileUrl);
  }
  return res.status(404).json({ status: false, message: "File URL not found" });
});

const cancelPending = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const reason = req.query.reason || req.body?.cancelReason || req.body?.reason || req.body?.editReasons || 'No reason provided';
  const foils = await foilsService.cancelPending(req.params.id, userId, reason);
  ApiResponse.success('Foils pending task cancelled successfully', foils).send(res);
});

module.exports = { create, getAll, getById, update, delete: deleteFoils, sendPlate, trackPlateView, cancelPending };
