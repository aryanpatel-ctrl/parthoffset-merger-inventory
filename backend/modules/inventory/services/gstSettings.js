const mongoose = require('mongoose');

/**
 * GST settings read by the money calculations (cached for 30 s, like the auth cache).
 * round_off_gst_values (default off): each GST total rounded to whole rupees (CGST Act s.170), the same as
 * ERPNext / India Compliance "Round Off GST Values".
 */
const TTL_MS = 30 * 1000;
let cache = null;

const isOn = (value) => value === true || value === 'true' || value === 1 || value === '1';

const roundOffGst = async () => {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const row = await mongoose.model('InventorySettings')
    .findOne({ settingKey: 'round_off_gst_values', status: { $ne: 2 } })
    .select('settingValue').lean();
  cache = { value: !!row && isOn(row.settingValue), at: Date.now() };
  return cache.value;
};

// GST % allowed on purchase documents (setting gst_rates): the old slabs and the 2025 ones by default
const DEFAULT_GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];
let ratesCache = null;

/** The allowed GST rates, ascending (setting gst_rates: an array, or "0, 5, 18" text) */
const gstRateList = async () => {
  if (ratesCache && Date.now() - ratesCache.at < TTL_MS) return ratesCache.value;
  const row = await mongoose.model('InventorySettings').findOne({ settingKey: 'gst_rates', status: { $ne: 2 } }).select('settingValue').lean();
  const raw = row ? row.settingValue : null;
  const list = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,\s]+/) : [])
    .map(Number).filter((n) => Number.isFinite(n) && n >= 0 && n <= 100);
  const value = [...new Set(list.length ? list : DEFAULT_GST_RATES)].sort((a, b) => a - b);
  ratesCache = { value, at: Date.now() };
  return value;
};

/**
 * Refuse a GST % that is not an allowed rate (typed on a PO, a quotation or a contract).
 * @param {Array} lines - each with gstPercent (or taxPercent); lines without one are not checked
 * @param {string} what - e.g. "PO line" for the message
 */
const assertGstRates = async (lines = [], what = 'Line') => {
  const allowed = await gstRateList();
  (lines || []).forEach((line, i) => {
    const raw = line?.gstPercent ?? line?.taxPercent;
    if (raw === undefined || raw === null || raw === '') return;
    const n = Number(raw);
    if (!allowed.some((r) => Math.abs(r - n) < 1e-9)) {
      const ApiError = require('../../../core/utils/ApiError');
      throw ApiError.badRequest(`${what} ${i + 1}${line?.itemName ? ` (${line.itemName})` : ''}: GST ${n}% is not an allowed rate. Allowed: ${allowed.join(', ')}%.`);
    }
  });
};

/** Forget the cached values (after a setting is changed) */
const clearGstSettingsCache = () => { cache = null; ratesCache = null; };

module.exports = { roundOffGst, clearGstSettingsCache, gstRateList, assertGstRates, DEFAULT_GST_RATES };
