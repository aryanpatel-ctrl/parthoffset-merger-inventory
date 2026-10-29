const embossService = require('../services/emboss.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

const create = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const emboss = await embossService.create(req.body, userId);
  ApiResponse.created('Emboss created successfully', emboss).send(res);
});

const getAll = asyncHandler(async (req, res) => {
  const result = await embossService.getAll(req.query);
  ApiResponse.success('Emboss records fetched successfully', result).send(res);
});

const getById = asyncHandler(async (req, res) => {
  const emboss = await embossService.getById(req.params.id);
  ApiResponse.success('Emboss fetched successfully', emboss).send(res);
});

const update = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const emboss = await embossService.update(req.params.id, req.body, userId);
  ApiResponse.success('Emboss updated successfully', emboss).send(res);
});

const deleteEmboss = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const emboss = await embossService.delete(req.params.id, userId, reason);
  ApiResponse.success('Emboss deleted successfully', { _id: emboss._id }).send(res);
});

const sendPlate = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const emboss = await embossService.sendPlate(req.params.id, req.body, userId);
  ApiResponse.success("Plate sent to vendor successfully", emboss).send(res);
});

const trackPlateView = asyncHandler(async (req, res) => {
  const { id, token } = req.params;
  let fileUrl = await embossService.trackPlateView(id, token);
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
  const emboss = await embossService.cancelPending(req.params.id, userId, reason);
  ApiResponse.success('Emboss pending task cancelled successfully', emboss).send(res);
});

module.exports = { create, getAll, getById, update, delete: deleteEmboss, sendPlate, trackPlateView, cancelPending };
