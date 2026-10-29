const BaseService = require('../../../core/services').BaseService;
const InventorySettings = require('../models').InventorySettings;
const ApiError = require('../../../core/utils/ApiError');

/**
 * Inventory Settings Service
 * Manages inventory module configuration
 */
/**
 * A setting keeps its type: a number stays a number (≥ 0; "5000" is accepted as 5000), a yes/no stays a
 * boolean. The type is the current value's when it is a number / boolean (older settings have no valueType),
 * otherwise the setting's valueType. A wrong value is refused instead of being stored (e.g. a threshold of
 * "abc" made every adjustment auto-approved).
 */
const coerceSettingValue = (setting, value) => {
  const current = setting.settingValue;
  const type = typeof current === 'number' ? 'number' : typeof current === 'boolean' ? 'boolean' : setting.valueType || 'string';
  const key = setting.settingKey;
  if (type === 'number') {
    const n = typeof value === 'string' ? (value.trim() === '' ? NaN : Number(value)) : value;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw ApiError.badRequest(`${key} must be a number (0 or more)`);
    return n;
  }
  if (type === 'boolean') {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw ApiError.badRequest(`${key} must be true or false`);
  }
  if (type === 'array') {
    if (!Array.isArray(value)) throw ApiError.badRequest(`${key} must be a list`);
    return value;
  }
  if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw ApiError.badRequest(`${key} must be an object`);
    return value;
  }
  if (typeof value === 'object' && value !== null) throw ApiError.badRequest(`${key} must be text`);
  // The period lock is read only as YYYY-MM-DD (stockLedger lockedBefore): any other text would silently mean "no
  // lock", so it is refused (empty clears the lock)
  if (key === 'stock_posting_locked_before') {
    const text = String(value ?? '').trim();
    const day = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00.000Z`) : null;
    if (text && !(day && !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text)) {
      throw ApiError.badRequest(`${key} must be a date written YYYY-MM-DD (e.g. 2026-04-01), or empty for no lock`);
    }
    return text;
  }
  return String(value ?? '');
};

/** Numeric setting with a default only when it is missing or not a number (0 is a valid value) */
const numberSetting = (setting, fallback) => {
  const raw = setting?.settingValue;
  const n = raw === '' || raw === null || raw === undefined || typeof raw === 'boolean' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

class InventorySettingsService extends BaseService {
  constructor() {
    super(InventorySettings, 'InventorySettings', {
      searchFields: ['settingKey', 'description'],
      defaultPopulate: [],
    });
  }

  /**
   * Get setting by key
   */
  async getSetting(key, defaultValue = null) {
    const setting = await this.model.findOne({
      settingKey: key,
      status: 1,
    });
    return setting ? setting.settingValue : defaultValue;
  }

  /**
   * Set a setting value
   */
  async setSetting(key, value, userId = null) {
    const current = await this.model.findOne({ settingKey: key, status: { $ne: 2 } }).lean();
    if (!current) {
      throw ApiError.notFound(`Setting ${key} not found`);
    }
    if (current.isEditable === false) {
      throw ApiError.badRequest(`Setting ${key} cannot be changed`);
    }

    const setting = await this.model.findOneAndUpdate(
      { settingKey: key },
      {
        settingValue: coerceSettingValue(current, value),
        ...(userId && { updatedBy: userId }),
      },
      { new: true }
    );
    // GST money calculations cache this one (gstSettings.js): use the new value at once
    if (['round_off_gst_values', 'gst_rates'].includes(key)) require('./gstSettings').clearGstSettingsCache();
    if (key === 'stock_posting_locked_before') require('./stockLedger.service').clearLockCache();

    return setting;
  }

  /**
   * Get all settings grouped by category
   */
  async getSettingsByCategory() {
    const settings = await this.model.find({ status: 1 }).sort({ category: 1, settingKey: 1 });

    const grouped = {};
    settings.forEach((setting) => {
      if (!grouped[setting.category]) {
        grouped[setting.category] = [];
      }
      grouped[setting.category].push(setting);
    });

    return grouped;
  }

  /**
   * Seed default settings
   */
  async seedDefaultSettings(userId = null) {
    const defaults = InventorySettings.defaultSettings;
    const results = [];

    for (const setting of defaults) {
      const existing = await this.model.findOne({ settingKey: setting.settingKey });
      if (!existing) {
        const created = await this.model.create({
          ...setting,
          status: 1,
          ...(userId && { createdBy: userId, updatedBy: userId }),
        });
        results.push({ key: setting.settingKey, action: 'created' });
      } else {
        results.push({ key: setting.settingKey, action: 'skipped (exists)' });
      }
    }

    return results;
  }

  /**
   * Update multiple settings at once
   */
  async updateSettings(settings, userId = null) {
    const results = [];

    for (const [key, value] of Object.entries(settings)) {
      try {
        const updated = await this.setSetting(key, value, userId);
        results.push({ key, success: true, value: updated.settingValue });
      } catch (error) {
        results.push({ key, success: false, error: error.message });
      }
    }

    return results;
  }
}

module.exports = new InventorySettingsService();
module.exports.numberSetting = numberSetting;

/**
 * Over-receipt tolerance (%): a GRN may receive up to quantity × (1 + tolerance/100) on a PO line
 * (setting over_receipt_tolerance_percent, default 0). Read fresh each time it is needed (a few calls per GRN).
 */
module.exports.overReceiptTolerance = async (session = null) => {
  const query = InventorySettings.findOne({ settingKey: 'over_receipt_tolerance_percent', status: { $ne: 2 } }).select('settingValue');
  if (session) query.session(session);
  return Math.min(100, Math.max(0, numberSetting(await query.lean(), 0)));
};
/**
 * The most a PO line may receive in all: what is still expected on it (ordered − closed short) × (1 + tolerance/100),
 * rounded to 6 places. A quantity the buyer closed short is not expected any more, so it opens no room for more.
 */
module.exports.maxReceivableOf = (orderedQty, tolerance, shortClosedQty = 0) =>
  Math.round(Math.max(0, (Number(orderedQty) || 0) - (Number(shortClosedQty) || 0)) * (1 + (Number(tolerance) || 0) / 100) * 1e6) / 1e6;
