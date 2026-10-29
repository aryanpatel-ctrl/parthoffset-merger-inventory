const dieDrawingService = require("../services/dieDrawing.service");
const asyncHandler = require("../../../core/utils/asyncHandler");
const ApiResponse = require("../../../core/utils/ApiResponse");

const create = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const dieDrawing = await dieDrawingService.create(req.body, userId);
  ApiResponse.created("DieDrawing created successfully", dieDrawing).send(res);
});

const getAll = asyncHandler(async (req, res) => {
  const result = await dieDrawingService.getAll(req.query);
  ApiResponse.success("DieDrawings fetched successfully", result).send(res);
});

const getById = asyncHandler(async (req, res) => {
  const dieDrawing = await dieDrawingService.getById(req.params.id);
  ApiResponse.success("DieDrawing fetched successfully", dieDrawing).send(res);
});

const update = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const dieDrawing = await dieDrawingService.update(req.params.id, req.body, userId);
  ApiResponse.success("DieDrawing updated successfully", dieDrawing).send(res);
});

const deleteDieDrawing = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || "No reason provided";
  const dieDrawing = await dieDrawingService.delete(req.params.id, userId, reason);
  ApiResponse.success("DieDrawing deleted successfully", { _id: dieDrawing._id }).send(res);
});

// ==========================================================
// Send Plate to Vendor Workflow
// ==========================================================

const sendPlate = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const dieDrawing = await dieDrawingService.sendPlate(req.params.id, req.body, userId);
  ApiResponse.success("Plate sent to vendor successfully", dieDrawing).send(res);
});

const trackPlateView = asyncHandler(async (req, res) => {
  const { id, token } = req.params;
  let fileUrl = await dieDrawingService.trackPlateView(id, token);
  if (fileUrl) {
    if (!/^https?:\/\//i.test(fileUrl)) {
      fileUrl = `https://${fileUrl}`;
    }
    return res.redirect(fileUrl);
  }
  return res.status(404).json({ status: false, message: "File URL not found" });
});

// ==========================================================
// NEW (Phase 2): Designer Review Actions
// ==========================================================

/**
 * POST /die-drawing/:id/designer-action
 * body: { action: "Approved" | "Rejected" | "Need Corrections", comments }
 */
const designerAction = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const dieDrawing = await dieDrawingService.designerAction(req.params.id, req.body, userId);
  ApiResponse.success(`Die Drawing marked as ${req.body.action} successfully`, dieDrawing).send(res);
});

const cancelPending = asyncHandler(async (req, res) => {
  const userId = req.userDoc || req.user?._id || req.user;
  const reason = req.query.reason || req.body?.cancelReason || req.body?.reason || req.body?.editReasons || "No reason provided";
  const dieDrawing = await dieDrawingService.cancelPending(req.params.id, userId, reason);
  ApiResponse.success("Die Drawing pending task cancelled successfully", dieDrawing).send(res);
});

module.exports = {
  create,
  getAll,
  getById,
  update,
  delete: deleteDieDrawing,
  sendPlate,
  trackPlateView,
  designerAction,
  cancelPending,
};