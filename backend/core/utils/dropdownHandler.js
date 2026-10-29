const asyncHandler = require('./asyncHandler');
const ApiResponse = require('./ApiResponse');

/**
 * GET /<master>/dropdown handler: the service's light dropdown list (BaseService.getDropdown)
 * Query: status = 1 (default, active only) | all (active + inactive); limit (optional, max 5000)
 * @param {BaseService} service
 * @param {string} label - e.g. 'Suppliers'
 */
const dropdownHandler = (service, label) => asyncHandler(async (req, res) => {
  const rows = await service.getDropdown(req.query);
  ApiResponse.success(`${label} fetched for dropdown`, rows).send(res);
});

module.exports = dropdownHandler;
