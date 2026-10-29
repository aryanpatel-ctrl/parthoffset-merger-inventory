const coatingPlateService = require('../services/coatingPlate.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

const create = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const coatingPlate = await coatingPlateService.create(req.body, userId);
  ApiResponse.created('CoatingPlate created successfully', coatingPlate).send(res);
});

const getAll = asyncHandler(async (req, res) => {
  const result = await coatingPlateService.getAll(req.query);
  ApiResponse.success('CoatingPlates fetched successfully', result).send(res);
});

const getById = asyncHandler(async (req, res) => {
  const coatingPlate = await coatingPlateService.getById(req.params.id);
  ApiResponse.success('CoatingPlate fetched successfully', coatingPlate).send(res);
});

const update = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const coatingPlate = await coatingPlateService.update(req.params.id, req.body, userId);
  ApiResponse.success('CoatingPlate updated successfully', coatingPlate).send(res);
});

const deleteCoatingPlate = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const coatingPlate = await coatingPlateService.delete(req.params.id, userId, reason);
  ApiResponse.success('CoatingPlate deleted successfully', { _id: coatingPlate._id }).send(res);
});

const sendPlate = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const coatingPlate = await coatingPlateService.sendPlate(req.params.id, req.body, userId);
  ApiResponse.success("Plate sent to vendor successfully", coatingPlate).send(res);
});

const trackPlateView = asyncHandler(async (req, res) => {
  const { id, token } = req.params;
  let fileUrl = await coatingPlateService.trackPlateView(id, token);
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
  const reason = req.query.reason || req.body?.cancelReason || req.body?.reason || req.body?.editReasons || "No reason provided";
  const coatingPlate = await coatingPlateService.cancelPending(req.params.id, userId, reason);
  ApiResponse.success("Coating Plate pending task cancelled successfully", coatingPlate).send(res);
});

module.exports = {
  create,
  getAll,
  getById,
  update,
  delete: deleteCoatingPlate,
  sendPlate,
  trackPlateView,
  cancelPending,
};
