const printingPlateService = require('../services/printingPlate.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

const create = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const printingPlate = await printingPlateService.create(req.body, userId);
  ApiResponse.created('PrintingPlate created successfully', printingPlate).send(res);
});

const getAll = asyncHandler(async (req, res) => {
  const result = await printingPlateService.getAll(req.query);
  ApiResponse.success('PrintingPlates fetched successfully', result).send(res);
});

const getById = asyncHandler(async (req, res) => {
  const printingPlate = await printingPlateService.getById(req.params.id);
  ApiResponse.success('PrintingPlate fetched successfully', printingPlate).send(res);
});

const update = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const printingPlate = await printingPlateService.update(req.params.id, req.body, userId);
  ApiResponse.success('PrintingPlate updated successfully', printingPlate).send(res);
});

const deletePrintingPlate = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const printingPlate = await printingPlateService.delete(req.params.id, userId, reason);
  ApiResponse.success('PrintingPlate deleted successfully', { _id: printingPlate._id }).send(res);
});

const sendPlate = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const printingPlate = await printingPlateService.sendPlate(req.params.id, req.body, userId);
  ApiResponse.success("Plate sent to vendor successfully", printingPlate).send(res);
});

const trackPlateView = asyncHandler(async (req, res) => {
  const { id, token } = req.params;
  let fileUrl = await printingPlateService.trackPlateView(id, token);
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
  const printingPlate = await printingPlateService.cancelPending(req.params.id, userId, reason);
  ApiResponse.success("Printing Plate pending task cancelled successfully", printingPlate).send(res);
});

module.exports = {
  create,
  getAll,
  getById,
  update,
  delete: deletePrintingPlate,
  sendPlate,
  trackPlateView,
  cancelPending,
};
