const BaseService = require('../../../core/services').BaseService;
const Category = require('../models').Category;
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');

/**
 * Category Service
 * Handles all category-related business logic
 */
class CategoryService extends BaseService {
  constructor() {
    super(Category, 'Category', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['name', 'code'],
      dropdownSelect: '_id name code allowedPaperTypes status',
      dropdownSort: { name: 1 },
      defaultPopulate: ['allowedPaperTypes', 'createdBy'],
      softDelete: true,
    });

    // Allowed categories for Order Received flow
    this.allowedCategories = ['Box', 'Label', 'Leaflet', 'Brochure', 'Catch Cover', 'Wall Calendar', 'Table Calendar', 'Visual - Ad'];
  }

  /**
   * Helper function to calculate Category Code abbreviation
   * e.g., Box -> PARC-BO, Brochure -> PARC-BR, Label -> PARC-LB, Catch Cover -> PARC-CC, Leaflet -> PARC-LF, etc.
   */
  generateCategoryCode(categoryName) {
    if (!categoryName) return '';
    let name = String(categoryName).trim();
    // Strip leading "PARC-" or "PARC " if present (case-insensitive)
    name = name.replace(/^PARC[\s-]+/i, '').trim();

    let code = '';
    const lower = name.toLowerCase();
    if (lower === 'box') code = 'BO';
    else if (lower === 'brochure') code = 'BR';
    else if (lower === 'label') code = 'LB';
    else if (lower === 'catch cover') code = 'CC';
    else if (lower === 'leaflet') code = 'LF';
    else if (lower === 'table calendar') code = 'TC';
    else if (lower === 'visual - ad' || lower === 'visual ad' || lower === 'visual-ad') code = 'VA';
    else if (lower === 'wall calendar') code = 'WC';
    else {
      // Dynamic fallback algorithm for any custom category name:
      const words = name.split(/[\s-]+/).filter(Boolean);
      if (words.length >= 2) {
        code = (words[0][0] + words[1][0]).toUpperCase();
      } else if (words.length === 1 && words[0].length >= 2) {
        code = words[0].substring(0, 2).toUpperCase();
      } else {
        code = name.substring(0, 2).toUpperCase();
      }
    }

    return code ? `PARC-${code}` : '';
  }

  /**
   * Check if category name or code already exists to prevent duplicate creation
   */
  async validateUniqueCategory(data, id = null) {
    if (data.name) {
      const trimmedName = String(data.name).trim();
      const rawName = trimmedName.replace(/^PARC[\s-]+/i, '').trim();
      const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const nameRegex = new RegExp(`^(PARC[\\s-]*)?${escapeRegex(rawName)}$`, 'i');

      const existingByName = await this.model.findOne({
        ...(id ? { _id: { $ne: new mongoose.Types.ObjectId(id) } } : {}),
        name: { $regex: nameRegex },
        status: { $ne: 2 },
      });

      if (existingByName) {
        const error = ApiError.badRequest('Category with this name already exists.');
        error.errorFields = [{ field: 'name', message: 'Category with this name already exists.' }];
        throw error;
      }
    }

    const code = data.code || (data.name ? this.generateCategoryCode(data.name) : null);
    if (code) {
      const escapedCode = code.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existingByCode = await this.model.findOne({
        ...(id ? { _id: { $ne: new mongoose.Types.ObjectId(id) } } : {}),
        code: { $regex: new RegExp(`^${escapedCode}$`, 'i') },
        status: { $ne: 2 },
      });

      if (existingByCode) {
        const error = ApiError.badRequest(`Category with code '${code}' already exists.`);
        error.errorFields = [{ field: 'name', message: `Category with code '${code}' already exists.` }];
        throw error;
      }
    }
  }

  /**
   * Calculate usedInOrders count for category IDs (only counting completed OrderReceived records)
   */
  async computeUsedInOrders(categories) {
    if (!categories || categories.length === 0) return categories;

    const OrderReceived = require('../../order/models').OrderReceived;

    const categoryIds = categories.map((cat) => cat._id);

    const orCounts = await OrderReceived.aggregate([
      {
        $match: {
          category: { $in: categoryIds },
          status: { $ne: 2 },
          orderReceivedStatus: { $in: ['complete', 'completed'] },
        },
      },
      { $group: { _id: '$category', count: { $sum: 1 } } },
    ]);

    const countMap = {};
    orCounts.forEach((item) => {
      const key = item._id.toString();
      countMap[key] = item.count;
    });

    return categories.map((cat) => {
      const doc = cat.toObject ? cat.toObject() : { ...cat };
      const key = doc._id.toString();
      doc.usedInOrders = countMap[key] || 0;
      doc.code = doc.code || this.generateCategoryCode(doc.name);
      return doc;
    });
  }

  /**
   * Override create to ensure code is generated and validated for uniqueness
   */
  async create(data, userId = null) {
    if (data.name) {
      data.code = this.generateCategoryCode(data.name);
    }
    await this.validateUniqueCategory(data);
    return super.create(data, userId);
  }

  /**
   * Override update to ensure code is generated if name changes and validated for uniqueness
   */
  async update(id, data, userId = null) {
    if (data.name) {
      data.code = this.generateCategoryCode(data.name);
    }
    await this.validateUniqueCategory(data, id);
    return super.update(id, data, userId);
  }

  /**
   * Get category by ID with populated paper types and usedInOrders
   */
  async getById(id, options = {}) {
    const category = await super.getById(id, options);
    if (!category) return category;
    const [enriched] = await this.computeUsedInOrders([category]);
    return enriched;
  }

  /**
   * Get all categories with optional restriction to allowed list and enriched usage counts
   */
  async getAll(query = {}, options = {}) {
    // Only the categories an order may use: a server-side pattern, passed as a trusted condition (a pattern sent
    // through query.filter is turned into plain text by the request sanitizer and would match nothing)
    if (options.restrictToAllowed) {
      const allowed = new RegExp(`^(${this.allowedCategories.join('|')})$`, 'i');
      options = { ...options, where: { ...(options.where || {}), name: allowed } };
    }

    const result = await super.getAll(query, options);

    if (result && Array.isArray(result.data)) {
      result.data = await this.computeUsedInOrders(result.data);
    }

    return result;
  }

  // GET /category/dropdown uses the base getDropdown: every active category, the same list as GET /category
  // and GET /category/allowed (no name restriction any more, so custom categories show in every form)

  /**
   * Get all active categories for dropdowns
   */
  async getAllowedCategories(query = {}) {
    return this.getAll(query);
  }
}

module.exports = new CategoryService();
