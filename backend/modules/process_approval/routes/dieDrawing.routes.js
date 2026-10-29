const express = require("express");
const router = express.Router();
const dieDrawingController = require("../controllers/dieDrawing.controller");
const { checkPermission } = require("../../../middlewares/permission.middleware");
const { validate, validateParams } = require("../../../core/middlewares/validate.middleware");
const {
  createDieDrawingSchema,
  updateDieDrawingSchema,
  sendPlateSchema,
  designerActionSchema,
} = require("../validators/dieDrawing.validator");
const { idParamSchema } = require("../../../validators");
const { upload } = require("../../../core/utils/fileUpload");

router.post("/", checkPermission("dieDrawing_create"), validate(createDieDrawingSchema), dieDrawingController.create);

router.get("/", checkPermission(["dieDrawing_read", "dieDrawingReport_read"]), dieDrawingController.getAll);

router.get("/:id", checkPermission("dieDrawing_read"), validateParams(idParamSchema), dieDrawingController.getById);

router.put(
  "/:id",
  checkPermission("dieDrawing_update"),
  validateParams(idParamSchema),
  validate(updateDieDrawingSchema),
  dieDrawingController.update
);

router.patch(
  "/:id",
  checkPermission("dieDrawing_update"),
  validateParams(idParamSchema),
  validate(updateDieDrawingSchema),
  dieDrawingController.update
);

router.delete("/:id", checkPermission("dieDrawing_delete"), validateParams(idParamSchema), dieDrawingController.delete);

router.put(
  "/cancel-pending/:id",
  checkPermission("dieDrawing_delete"),
  validateParams(idParamSchema),
  dieDrawingController.cancelPending
);

// ==========================================================
// Send Plate to Vendor Workflow
// ==========================================================

router.post(
  "/:id/send-plate",
  checkPermission("dieDrawing_update"),
  validateParams(idParamSchema),
  validate(sendPlateSchema),
  dieDrawingController.sendPlate
);

// ==========================================================
// NEW (Phase 2): Designer Review Actions
// ==========================================================

router.post(
  "/:id/designer-action",
  checkPermission("dieDrawing_update"),
  validateParams(idParamSchema),
  validate(designerActionSchema),
  dieDrawingController.designerAction
);

module.exports = router;

/**
 * IMPORTANT — Public tracking route (unchanged from Phase 1)
 * Register separately in app.js, BEFORE auth middleware:
 *
 *   app.get("/plate/download/:id/:token", dieDrawingController.trackPlateView);
 */