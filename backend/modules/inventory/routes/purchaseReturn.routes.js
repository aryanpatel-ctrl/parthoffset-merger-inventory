const express = require('express');
const router = express.Router();

// Controller
const purchaseReturnController = require('../controllers/purchaseReturn.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const purchaseReturnValidator = require('../validators/purchaseReturn.validator');

// ============================================
// PURCHASE RETURN ROUTES
// Base path: /admin/inventory/purchase-return
// ============================================

// Get pending returns
router.get(
  '/pending',
  checkPermission('purchaseReturn_read'),
  purchaseReturnController.getPending
);

// Get statistics
router.get(
  '/stats',
  checkPermission('purchaseReturn_read'),
  purchaseReturnController.getStats
);

// Counts per status for the list's status buttons
router.get(
  '/counts',
  checkPermission('purchaseReturn_read'),
  purchaseReturnController.getCounts
);

// Get returns by GRN
router.get(
  '/by-grn/:grnId',
  checkPermission('purchaseReturn_read'),
  validateParams(purchaseReturnValidator.grnIdParamSchema),
  purchaseReturnController.getByGRN
);

// Get returns by supplier
router.get(
  '/by-supplier/:supplierId',
  checkPermission('purchaseReturn_read'),
  validateParams(purchaseReturnValidator.supplierIdParamSchema),
  purchaseReturnController.getBySupplier
);

// Check if can create from GRN
router.get(
  '/can-create/:grnId',
  checkPermission('purchaseReturn_read'),
  validateParams(purchaseReturnValidator.grnIdParamSchema),
  purchaseReturnController.canCreateFromGRN
);

// Standard CRUD
router.get(
  '/',
  checkPermission('purchaseReturn_read'),
  purchaseReturnController.getAll
);

router.get(
  '/:id',
  checkPermission('purchaseReturn_read'),
  validateParams(purchaseReturnValidator.idParamSchema),
  purchaseReturnController.getById
);

router.put(
  '/:id',
  checkPermission('purchaseReturn_update'),
  validateParams(purchaseReturnValidator.idParamSchema),
  validate(purchaseReturnValidator.updateSchema),
  purchaseReturnController.update
);

router.delete(
  '/:id',
  checkPermission('purchaseReturn_update'),
  validateParams(purchaseReturnValidator.idParamSchema),
  purchaseReturnController.remove
);

// Return flow: send, supplier decision, replacement, debit note
const pr = (path, perm, handler, schema) => router[path.method](
  path.url,
  checkPermission(perm),
  validateParams(purchaseReturnValidator.idParamSchema),
  ...(schema ? [validate(schema)] : []),
  handler
);
pr({ method: 'get', url: '/:id/full' }, 'purchaseReturn_read', purchaseReturnController.getFull);
pr({ method: 'get', url: '/:id/supplier-link' }, 'purchaseReturn_update', purchaseReturnController.getSupplierLink);
pr({ method: 'post', url: '/:id/resend-email' }, 'purchaseReturn_update', purchaseReturnController.resendEmail);
// Deciding replacement / debit note commits money and raises an urgent MR: the resolve permission
pr({ method: 'post', url: '/:id/decision' }, 'purchaseReturn_resolve', purchaseReturnController.recordDecision, purchaseReturnValidator.decisionSchema);
pr({ method: 'post', url: '/:id/switch-to-debit-note' }, 'purchaseReturn_resolve', purchaseReturnController.switchToDebitNote, purchaseReturnValidator.reasonSchema);
pr({ method: 'post', url: '/:id/remind' }, 'purchaseReturn_update', purchaseReturnController.remindReplacement);
// Material review of the rejected goods: keep (use as is) / retest / scrap per line, by the manager (resolve right);
// the retest result by Quality Check (the QC right grn_qc; grn_update still accepted until roles have grn_qc)
pr({ method: 'post', url: '/:id/review' }, 'purchaseReturn_resolve', purchaseReturnController.review, purchaseReturnValidator.reviewSchema);
router.post('/:id/retest-result',
  checkPermission(['grn_qc', 'grn_update', 'purchaseReturn_resolve']),
  validateParams(purchaseReturnValidator.idParamSchema),
  validate(purchaseReturnValidator.retestResultSchema),
  purchaseReturnController.retestResult
);
pr({ method: 'post', url: '/:id/goods-returned' }, 'purchaseReturn_update', purchaseReturnController.recordGoodsReturned, purchaseReturnValidator.goodsReturnedSchema);
// #47: the buyer upholds the rejection or accepts the supplier's dispute (goods kept)
pr({ method: 'post', url: '/:id/resolve-supplier-dispute' }, 'purchaseReturn_resolve', require('../../../core/utils/asyncHandler')(async (req, res) => {
  const result = await require('../services/purchaseReturnFlow.service').resolveSupplierDispute(req.params.id, { accept: req.body?.accept === true, reason: req.body?.reason }, req.user._id);
  res.json(require('../../../core/utils/ApiResponse').success(req.body?.accept === true ? 'Dispute accepted: the goods are kept' : 'Rejection upheld: the supplier is asked again', result));
}));

// Workflow actions. Returns are created by the GRN's QC, decided through /decision and close by themselves
// (replacement received, or debit note settled and goods dispatched): no create / submit / acknowledge /
// resolve / generate-debit-note / close routes.
router.post(
  '/:id/send-to-vendor',
  checkPermission('purchaseReturn_update'),
  validateParams(purchaseReturnValidator.idParamSchema),
  validate(purchaseReturnValidator.sendToVendorSchema),
  purchaseReturnController.sendToVendor
);

// Cancelling as "kept" overrides the QC rejection (the goods enter usable stock and count as received), so it
// needs the resolve right; "scrapped" is the storekeeper's call
const cancelPermission = (req, res, next) => {
  const needed = req.body && req.body.disposition === 'kept' ? 'purchaseReturn_resolve' : 'purchaseReturn_update';
  return checkPermission(needed)(req, res, next);
};
router.post(
  '/:id/cancel',
  cancelPermission,
  validateParams(purchaseReturnValidator.idParamSchema),
  validate(purchaseReturnValidator.cancelSchema),
  purchaseReturnController.cancel
);

module.exports = router;
