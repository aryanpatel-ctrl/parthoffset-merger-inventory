const inventoryLocationService = require('../services/inventoryLocation.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Inventory Location Controller
 * HTTP handlers for location endpoints
 */

// Create location
exports.create = asyncHandler(async (req, res) => {
  const location = await inventoryLocationService.create(req.body, req.user._id);
  res.status(201).json(
    ApiResponse.created('Location created successfully', location)
  );
});

// Get all locations
exports.getAll = asyncHandler(async (req, res) => {
  const result = await inventoryLocationService.getAll(req.query);
  res.json(
    ApiResponse.success('Locations fetched successfully', result.data, result.pagination)
  );
});

// Get location by ID
exports.getById = asyncHandler(async (req, res) => {
  const location = await inventoryLocationService.getById(req.params.id);
  res.json(
    ApiResponse.success('Location fetched successfully', location)
  );
});

// Update location
exports.update = asyncHandler(async (req, res) => {
  const location = await inventoryLocationService.update(
    req.params.id,
    req.body,
    req.user._id
  );
  res.json(
    ApiResponse.success('Location updated successfully', location)
  );
});

// Delete location (soft delete)
exports.delete = asyncHandler(async (req, res) => {
  await inventoryLocationService.delete(req.params.id, req.user._id);
  res.json(
    ApiResponse.success('Location deleted successfully')
  );
});

// Get locations grouped by warehouse
exports.getGroupedByWarehouse = asyncHandler(async (req, res) => {
  const result = await inventoryLocationService.getGroupedByWarehouse();
  res.json(
    ApiResponse.success('Locations grouped by warehouse', result)
  );
});

// Get active locations for dropdown
exports.getActiveLocations = asyncHandler(async (req, res) => {
  const locations = await inventoryLocationService.getActiveLocations();
  res.json(
    ApiResponse.success('Active locations fetched', locations)
  );
});

// Toggle location active status
exports.toggleActive = asyncHandler(async (req, res) => {
  const location = await inventoryLocationService.toggleActive(
    req.params.id,
    req.user._id
  );
  res.json(
    ApiResponse.success(
      `Location ${location.isActive ? 'activated' : 'deactivated'} successfully`,
      location
    )
  );
});
