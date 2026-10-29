const express = require('express');
const router = express.Router();

const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validateParams } = require('../../../core/middlewares/validate.middleware');
const { Joi } = require('../../../validators');
const activityService = require('../services/activity.service');

// ============================================
// ACTIVITY TIMELINE ROUTES
// Base path: /admin/inventory/activity
// ============================================

// Who may read the activity of each document type (same people who can open the document)
const READ_PERMISSIONS = {
  mr: ['materialRequisition_read', 'materialRequisition_approve', 'vendorRFQ_read'],
  rfq: ['vendorRFQ_read'],
  po: ['purchaseOrder_read'],
  pr: ['purchaseReturn_read'],
  purchaseReturn: ['purchaseReturn_read'],
  grn: ['grn_read'],
  gateEntry: ['grn_read'],
  issue: ['materialIssue_read'],
  adjustment: ['stockAdjustment_read'],
  debitNote: ['debitNote_read'],
  quotationReview: ['quotationReview_read', 'quotationReview_approve'],
};

const paramsSchema = Joi.object({
  docType: Joi.string().valid(...Object.keys(READ_PERMISSIONS)).required(),
  id: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({
    'string.pattern.base': 'Invalid document id',
  }),
});

router.get('/:docType/:id',
  validateParams(paramsSchema),
  (req, res, next) => {
    const permissions = READ_PERMISSIONS[req.params.docType];
    if (!permissions) return next(ApiError.notFound('Unknown document type'));
    return checkPermission(permissions)(req, res, next);
  },
  asyncHandler(async (req, res) => {
    const activity = await activityService.getActivity(req.params.docType, req.params.id);
    res.json(ApiResponse.success('Activity retrieved successfully', activity));
  })
);

module.exports = router;
