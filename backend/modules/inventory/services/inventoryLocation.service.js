const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const InventoryLocation = require('../models').InventoryLocation;
const Counter = require('../../../core/models').Counter;
const ApiError = require('../../../core/utils/ApiError');

/**
 * Inventory Location Service
 * Handles CRUD operations for warehouse/shelf locations
 */
class InventoryLocationService extends BaseService {
  constructor() {
    super(InventoryLocation, 'InventoryLocation', {
      searchFields: ['locationCode', 'warehouse', 'fullName', 'zone', 'rack'],
      defaultPopulate: [],
    });
  }

  /**
   * Generate location code (LOC-001, LOC-002, etc.)
   */
  /**
   * The quarantine bin (#48, 2b): the one named in default_quarantine_location, else a location coded QUAR created
   * on first use. Goods there are in stock but never available.
   */
  async ensureQuarantine(session = null) {
    const InventoryLocation = mongoose.model('InventoryLocation');
    const Settings = mongoose.model('InventorySettings');
    const setting = await Settings.findOne({ settingKey: 'default_quarantine_location', status: { $ne: 2 } }).select('settingValue').session(session).lean();
    const id = setting && typeof setting.settingValue === 'string' && /^[0-9a-fA-F]{24}$/.test(setting.settingValue) ? setting.settingValue : null;
    let loc = id ? await InventoryLocation.findOne({ _id: id, status: { $ne: 2 } }).session(session) : null;
    if (!loc) loc = await InventoryLocation.findOne({ locationType: 'quarantine', status: { $ne: 2 } }).sort({ createdAt: 1 }).session(session);
    if (!loc) {
      // Created by an upsert on the unique location code: two requests needing it at the same moment get the SAME
      // bin (the second one conflicts and is retried / matches the first one's row) instead of two quarantine bins
      loc = await InventoryLocation.findOneAndUpdate(
        { locationCode: 'QUAR' },
        { $setOnInsert: { locationCode: 'QUAR', warehouse: 'Quarantine', fullName: 'Quarantine', locationType: 'quarantine', isActive: true, status: 1 } },
        { upsert: true, new: true, session, setDefaultsOnInsert: true }
      );
      if (loc.status === 2 || loc.locationType !== 'quarantine') {
        throw ApiError.badRequest(`No quarantine bin is set up and the location code QUAR is used by "${loc.fullName}" (${loc.status === 2 ? 'deleted' : loc.locationType}). Create a quarantine bin, or name one in the setting default_quarantine_location.`);
      }
    }
    return loc;
  }

  /** Quantity on hand in a bin (rows of every item), and how many rows hold it */
  async stockIn(id, session = null) {
    const q = mongoose.model('InventoryStock').find({ location: id, status: { $ne: 2 }, quantity: { $gt: 1e-9 } }).select('itemName quantity unit').lean();
    if (session) q.session(session);
    return q;
  }

  /** Refused while the bin holds stock: what is in it decides what it can be (held / usable) and it must stay findable */
  async assertEmpty(id, what) {
    const rows = await this.stockIn(id);
    if (!rows.length) return;
    const loc = await this.model.findById(id).select('fullName').lean();
    const sample = rows.slice(0, 3).map((r) => `${r.itemName} ${Math.round(r.quantity * 1e6) / 1e6} ${r.unit || ''}`.trim()).join(', ');
    throw ApiError.badRequest(`${loc?.fullName || 'This bin'} holds stock (${rows.length} row${rows.length > 1 ? 's' : ''}: ${sample}${rows.length > 3 ? ', …' : ''}); it cannot be ${what} while it does. Move the stock out first (stock transfer).`);
  }

  /** Soft delete, only of an empty bin (stock in a deleted bin could no longer be moved, issued or counted) */
  async delete(id, userId = null, reason = 'No reason provided') {
    await this.assertEmpty(id, 'deleted');
    return super.delete(id, userId, reason);
  }

  async generateLocationCode() {
    const counter = await Counter.findOneAndUpdate(
      { name: 'inventory_location' },
      { $inc: { seq: 1 } },
      { new: true, upsert: true }
    );

    const paddedSeq = String(counter.seq).padStart(3, '0');
    return `LOC-${paddedSeq}`;
  }

  /**
   * Create a new location
   */
  async create(data, userId = null) {
    // Generate location code if not provided
    if (!data.locationCode) {
      data.locationCode = await this.generateLocationCode();
    }

    // Generate fullName
    const parts = [data.warehouse];
    if (data.zone) parts.push(data.zone);
    if (data.rack) parts.push(data.rack);
    if (data.shelf) parts.push(data.shelf);
    if (data.bin) parts.push(data.bin);
    data.fullName = parts.join(' - ');

    // Check for duplicate location code
    const existing = await this.model.findOne({
      locationCode: data.locationCode,
      status: { $ne: 2 },
    });

    if (existing) {
      throw ApiError.conflict(`Location with code ${data.locationCode} already exists`);
    }

    return super.create(data, userId);
  }

  /**
   * Update a location
   */
  async update(id, data, userId = null) {
    // What a bin is for (usable / quarantine / scrap / at a vendor / in transit) decides whether its goods are
    // available: changing it under stock would release held goods or hide usable ones. A "delete" through the
    // status field follows the delete rule.
    if (data.locationType !== undefined || Number(data.status) === 2) {
      const current = await this.getById(id);
      if (data.locationType !== undefined && data.locationType !== current.locationType) {
        await this.assertEmpty(id, `changed from ${current.locationType || 'warehouse'} to ${data.locationType}`);
      }
      if (Number(data.status) === 2 && current.status !== 2) await this.assertEmpty(id, 'deleted');
    }
    // Regenerate fullName if hierarchy changed
    if (data.warehouse || data.zone || data.rack || data.shelf || data.bin) {
      const existing = await this.getById(id);
      const parts = [data.warehouse || existing.warehouse];
      if (data.zone !== undefined ? data.zone : existing.zone) parts.push(data.zone || existing.zone);
      if (data.rack !== undefined ? data.rack : existing.rack) parts.push(data.rack || existing.rack);
      if (data.shelf !== undefined ? data.shelf : existing.shelf) parts.push(data.shelf || existing.shelf);
      if (data.bin !== undefined ? data.bin : existing.bin) parts.push(data.bin || existing.bin);
      data.fullName = parts.join(' - ');
    }

    return super.update(id, data, userId);
  }

  /**
   * Get all locations grouped by warehouse
   */
  async getGroupedByWarehouse() {
    const locations = await this.model.aggregate([
      { $match: { status: { $ne: 2 } } },
      {
        $group: {
          _id: '$warehouse',
          locations: {
            $push: {
              _id: '$_id',
              locationCode: '$locationCode',
              fullName: '$fullName',
              zone: '$zone',
              rack: '$rack',
              shelf: '$shelf',
              bin: '$bin',
              isActive: '$isActive',
            },
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    return locations.map((group) => ({
      warehouse: group._id,
      locations: group.locations,
      count: group.count,
    }));
  }

  /**
   * Get locations by warehouse name
   */
  async getByWarehouse(warehouse) {
    return this.model.find({
      warehouse,
      status: { $ne: 2 },
    }).sort({ fullName: 1 });
  }

  /**
   * Get active locations for dropdown
   */
  async getActiveLocations() {
    return this.model.find({
      status: 1,
      isActive: true,
    }).select('_id locationCode fullName warehouse').sort({ fullName: 1 });
  }

  /**
   * Toggle location active status
   */
  async toggleActive(id, userId = null) {
    const location = await this.getById(id);
    return this.update(id, { isActive: !location.isActive }, userId);
  }
}

module.exports = new InventoryLocationService();
