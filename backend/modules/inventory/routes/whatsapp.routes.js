const express = require('express');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const setup = require('../services/whatsappSetup.service');

/**
 * WhatsApp set-up tools for admins: /admin/inventory/whatsapp/...
 * Admin-level permissions (inventory settings), not the buyer's RFQ permission: a test message costs money and
 * templates are submitted to Meta for the whole company.
 */
const router = express.Router();

// Is WhatsApp on? For every signed-in user: the screens grey out each WhatsApp button when it is off
router.get('/enabled', checkPermission('authenticated'), (req, res) => {
  const { isWhatsAppEnabled } = require('../../../core/utils/whatsapp');
  res.json(ApiResponse.success('WhatsApp switch', { enabled: isWhatsAppEnabled() }));
});

router.get('/status', checkPermission('inventorySettings_read'), asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('WhatsApp status', await setup.overview()));
}));

router.post('/test', checkPermission('inventorySettings_update'), asyncHandler(async (req, res) => {
  const to = String(req.body?.to || '').trim();
  if (!to) throw ApiError.badRequest('Enter the WhatsApp number to send the test to');
  const result = await setup.sendTest(to);
  if (!result.success) throw ApiError.badRequest(`Test message not sent: ${result.error}`);
  res.json(ApiResponse.success(`Test message sent to +${result.to}`, result));
}));

router.post('/templates', checkPermission('inventorySettings_update'), asyncHandler(async (req, res) => {
  const result = await setup.submitTemplates();
  if (!result.success) throw ApiError.badRequest(result.error);
  res.json(ApiResponse.success('Templates checked', result));
}));

module.exports = router;
