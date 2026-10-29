const inventorySettingsService = require('../services/inventorySettings.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Inventory Settings Controller
 * HTTP handlers for settings endpoints
 */

// Get all settings
exports.getAll = asyncHandler(async (req, res) => {
  const result = await inventorySettingsService.getAll(req.query);
  res.json(
    ApiResponse.success('Settings fetched successfully', result.data, result.pagination)
  );
});

// Get settings grouped by category
exports.getByCategory = asyncHandler(async (req, res) => {
  const settings = await inventorySettingsService.getSettingsByCategory();
  res.json(
    ApiResponse.success('Settings by category fetched', settings)
  );
});

// Get single setting by key
exports.getSetting = asyncHandler(async (req, res) => {
  const value = await inventorySettingsService.getSetting(req.params.key);
  res.json(
    ApiResponse.success('Setting fetched', { key: req.params.key, value })
  );
});

// Update single setting
exports.updateSetting = asyncHandler(async (req, res) => {
  const { value } = req.body;
  const setting = await inventorySettingsService.setSetting(
    req.params.key,
    value,
    req.user._id
  );
  res.json(
    ApiResponse.success('Setting updated successfully', setting)
  );
});

// Update multiple settings
exports.updateSettings = asyncHandler(async (req, res) => {
  // Accept settings directly in body: { key1: val1, key2: val2, ... }
  const results = await inventorySettingsService.updateSettings(
    req.body,
    req.user._id
  );
  res.json(
    ApiResponse.success('Settings updated', results)
  );
});

// Seed default settings
exports.seedDefaults = asyncHandler(async (req, res) => {
  const results = await inventorySettingsService.seedDefaultSettings(req.user._id);
  res.json(
    ApiResponse.success('Default settings seeded', results)
  );
});
