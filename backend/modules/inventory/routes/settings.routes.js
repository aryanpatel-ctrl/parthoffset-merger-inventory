const express = require('express');
const router = express.Router();

const ApiResponse = require('../../../core/utils/ApiResponse');

// Controller
const inventorySettingsController = require('../controllers/inventorySettings.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const settingsValidator = require('../validators/inventorySettings.validator');

// ============================================
// SETTINGS ROUTES
// Base path: /admin/inventory/settings
// ============================================

// Get settings by category
router.get('/by-category',
  checkPermission('inventorySettings_read'),
  inventorySettingsController.getByCategory
);

// Seed default settings
router.post('/seed-defaults',
  checkPermission('inventorySettings_update'),
  inventorySettingsController.seedDefaults
);

// Get all settings
router.get('/',
  checkPermission('inventorySettings_read'),
  inventorySettingsController.getAll
);

// GST options the money screens need (PO form preview = what the server saves); any signed-in user
router.get('/gst',
  checkPermission('authenticated'),
  async (req, res, next) => {
    try {
      const { roundOffGst } = require('../services/gstSettings');
      const { overReceiptTolerance } = require('../services/inventorySettings.service');
      // Options the money / receipt screens need so their previews and caps match the server
      res.json(ApiResponse.success('GST settings', { roundOff: await roundOffGst(), overReceiptTolerance: await overReceiptTolerance() }));
    } catch (error) {
      next(error);
    }
  }
);

// What the signed-in user may do on their own documents, by role (user decision 2026-10-25): ownRights { mr,
// quotationReview, qc, adjustment } = whether the user holds "Approve own MR", "Review own quotation", "QC own
// receipt", "Approve own adjustment" (Super Admin holds all); the PO rule (po_allow_self_approval) and the Quotation
// Review switch (quotation_review_required). Pages read it so they offer the action only when the server will accept
// it. Any signed-in user; the server still checks on every action.
router.get('/approval-rules',
  checkPermission('authenticated'),
  require('../../../core/utils/asyncHandler')(async (req, res) => {
    const InventorySettings = require('mongoose').model('InventorySettings');
    const { ownRightsOf, OWN_RIGHTS } = require('../../../core/utils/hasPermission');
    const po = await InventorySettings.findOne({ settingKey: 'po_allow_self_approval', status: { $ne: 2 } }).select('settingValue').lean();
    // Quotation Review (CS): read the way the server applies it (a missing row has its default)
    const qr = require('../services/quotationReview.service');
    res.json(ApiResponse.success('Approval rules', {
      ownRights: await ownRightsOf(req.user?._id || req.user),
      ownRightLabels: Object.fromEntries(Object.entries(OWN_RIGHTS).map(([kind, r]) => [kind, r.label])),
      selfApproval: { po: !!po && (po.settingValue === true || po.settingValue === 'true') },
      quotationReviewRequired: await qr.reviewRequired(),
    }));
  })
);

// Option lists and status vocabularies with labels (one source: the server); any signed-in user
router.get('/enums',
  checkPermission('authenticated'),
  require('../../../core/utils/asyncHandler')(async (req, res) => {
    res.set('Cache-Control', 'private, max-age=300');
    // GST rates come from Inventory settings (gst_rates), so they can change without a release
    const gstRates = (await require('../services/gstSettings').gstRateList()).map((value) => ({ value, label: `${value}%` }));
    res.json(ApiResponse.success('Inventory enums', { ...require('../services/enums').catalogue(), gstRates }));
  })
);

// Get single setting by key
router.get('/:key',
  checkPermission('inventorySettings_read'),
  validateParams(settingsValidator.keyParamSchema),
  inventorySettingsController.getSetting
);

// Update single setting
router.put('/:key',
  checkPermission('inventorySettings_update'),
  validateParams(settingsValidator.keyParamSchema),
  validate(settingsValidator.updateSettingSchema),
  inventorySettingsController.updateSetting
);

// Update multiple settings
router.put('/',
  checkPermission('inventorySettings_update'),
  validate(settingsValidator.updateBulkSettingsSchema),
  inventorySettingsController.updateSettings
);

module.exports = router;
