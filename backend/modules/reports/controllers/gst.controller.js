const gstService = require('../services/gst.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.getCaptcha = asyncHandler(async (req, res) => {
  const result = await gstService.getCaptcha();
  ApiResponse.success('CAPTCHA fetched successfully', result).send(res);
});

exports.getGSTDetails = asyncHandler(async (req, res) => {
  const { sessionId, gstin, captcha } = req.body;
  const result = await gstService.getGSTDetails(sessionId, gstin, captcha);
  ApiResponse.success('GST details fetched successfully', result).send(res);
});
