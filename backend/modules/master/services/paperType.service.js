const BaseService = require('../../../core/services').BaseService;
const PaperType = require('../models').PaperType;

/**
 * PaperType Service
 * Handles all paper type-related business logic
 */
class PaperTypeService extends BaseService {
  constructor() {
    super(PaperType, 'PaperType', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['name', 'code'],
      dropdownSelect: '_id name code status',
      dropdownSort: { name: 1 },
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }

  /**
   * Helper function to calculate Paper Type Code abbreviation
   * e.g., Art Paper -> PARPT-AP, Maplitho -> PARPT-MA, FBB -> PARPT-FB
   */
  generatePaperTypeCode(name) {
    if (!name) return '';
    let cleanName = String(name).trim();
    cleanName = cleanName.replace(/^PARPT[\s-]+/i, '').trim();

    let code = '';
    const words = cleanName.split(/[\s-]+/).filter(Boolean);
    if (words.length >= 2) {
      code = (words[0][0] + words[1][0]).toUpperCase();
    } else if (words.length === 1 && words[0].length >= 2) {
      code = words[0].substring(0, 2).toUpperCase();
    } else {
      code = cleanName.substring(0, 2).toUpperCase();
    }
    return code ? `PARPT-${code}` : '';
  }

  async create(data, user = null) {
    if (!data.code && data.name) {
      data.code = this.generatePaperTypeCode(data.name);
    }
    return super.create(data, user);
  }

  async update(id, data, user = null) {
    if (data.name && !data.code) {
      data.code = this.generatePaperTypeCode(data.name);
    }
    return super.update(id, data, user);
  }

  async getAll(query = {}, options = {}) {
    const result = await super.getAll(query, options);
    if (result && Array.isArray(result.data)) {
      result.data.forEach((doc) => {
        if (!doc.code && doc.name) {
          doc.code = this.generatePaperTypeCode(doc.name);
        }
      });
    } else if (Array.isArray(result)) {
      result.forEach((doc) => {
        if (!doc.code && doc.name) {
          doc.code = this.generatePaperTypeCode(doc.name);
        }
      });
    }
    return result;
  }

  /** Dropdown rows carry the code too (worked out from the name when an older row has none, as getAll does) */
  async getDropdown(query = {}, extraFilter = {}) {
    const rows = await super.getDropdown(query, extraFilter);
    (rows || []).forEach((doc) => {
      if (!doc.code && doc.name) doc.code = this.generatePaperTypeCode(doc.name);
    });
    return rows;
  }

  async getById(id, options = {}) {
    const doc = await super.getById(id, options);
    if (doc && !doc.code && doc.name) {
      if (typeof doc.toObject === 'function') {
        const obj = doc.toObject();
        obj.code = this.generatePaperTypeCode(obj.name);
        return obj;
      }
      doc.code = this.generatePaperTypeCode(doc.name);
    }
    return doc;
  }
}

module.exports = new PaperTypeService();
