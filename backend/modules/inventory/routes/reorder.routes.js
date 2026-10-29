const express = require('express');
const router = express.Router();
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validateParams } = require('../../../core/middlewares/validate.middleware');
const { idParamSchema } = require('../../../validators');
const reorder = require('../services/reorder.service');

// ============================================
// REORDER LEVELS AND LOW STOCK (user decision 2026-10-26)
// Base path: /admin/inventory/reorder
// Reading needs the stock right; changing a level the stock update right; the MR is made with the MR create right
// ============================================

// Every reorder level with its projected stock (Low stock › All reorder levels)
router.get('/rules',
  checkPermission('inventoryStock_read'),
  asyncHandler(async (req, res) => {
    res.json(ApiResponse.success('Reorder levels', await reorder.listRules({ search: req.query.search })));
  })
);

router.post('/rules',
  checkPermission('inventoryStock_update'),
  asyncHandler(async (req, res) => {
    const rule = await reorder.createRule(req.body || {}, req.user._id);
    res.status(201).json(ApiResponse.created(`Reorder level set for ${rule.itemName}`, rule));
  })
);

router.put('/rules/:id',
  checkPermission('inventoryStock_update'),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => {
    const rule = await reorder.updateRule(req.params.id, req.body || {}, req.user._id);
    res.json(ApiResponse.success(`Reorder level of ${rule.itemName} saved`, rule));
  })
);

router.delete('/rules/:id',
  checkPermission('inventoryStock_update'),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => {
    const rule = await reorder.deleteRule(req.params.id, req.user._id);
    res.json(ApiResponse.success(`Reorder level of ${rule.itemName} removed`, rule));
  })
);

// Items at or below their reorder level, with the suggested quantity (Low stock › Below level)
router.get('/low',
  checkPermission('inventoryStock_read'),
  asyncHandler(async (req, res) => {
    res.json(ApiResponse.success('Items below their reorder level', await reorder.low({ search: req.query.search })));
  })
);

// How many items are low (sidebar badge, Inventory dashboard)
router.get('/count',
  checkPermission('inventoryStock_read'),
  asyncHandler(async (req, res) => {
    res.json(ApiResponse.success('Low stock count', await reorder.count()));
  })
);

// One item's projected stock: the MR form's hint under a quantity (requesters too) and the item stock page
router.get('/projected',
  checkPermission(['inventoryStock_read', 'materialRequisition_read', 'materialRequisition_create', 'materialRequisition_approve']),
  asyncHandler(async (req, res) => {
    const { itemType, item, itemName, unit, excludeMrId } = req.query;
    const text = (v) => (typeof v === 'string' ? v : undefined);
    res.json(ApiResponse.success('Projected stock', await reorder.projectedForItem({
      itemType: text(itemType), item: text(item), itemName: text(itemName), unit: text(unit), excludeMrId: text(excludeMrId),
    })));
  })
);

// One draft advance-purchase MR for the ticked items (the buyer checks and submits it; the approval stays)
router.post('/create-mr',
  checkPermission('materialRequisition_create'),
  asyncHandler(async (req, res) => {
    const mr = await reorder.createMr(req.body || {}, req.user._id);
    res.status(201).json(ApiResponse.created(`${mr.requisitionNo} made as a draft`, mr));
  })
);

module.exports = router;
