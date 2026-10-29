const machineService = require('../services/machine.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create machine
 * POST /admin/machine
 */
exports.create = asyncHandler(async (req, res) => {
  const machine = await machineService.create(req.body, req.user);
  ApiResponse.created('Machine created successfully', machine).send(res);
});

/**
 * Get all machines
 * GET /admin/machine
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await machineService.getAll(req.query);
  ApiResponse.success('Machines fetched successfully', result).send(res);
});

/**
 * Get machine by ID
 * GET /admin/machine/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const machine = await machineService.getById(req.params.id);
  ApiResponse.success('Machine fetched successfully', machine).send(res);
});

/**
 * Update machine
 * PUT /admin/machine/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const machine = await machineService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Machine updated successfully', machine).send(res);
});

/**
 * Delete machine (soft delete)
 * DELETE /admin/machine/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await machineService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Machine deleted successfully').send(res);
});

/**
 * Get machines for dropdown (active machines only)
 * GET /admin/machine/dropdown
 */
exports.getDropdown = asyncHandler(async (req, res) => {
  const machines = await machineService.getDropdown(req.query);
  ApiResponse.success('Machines fetched for dropdown', machines).send(res);
});
