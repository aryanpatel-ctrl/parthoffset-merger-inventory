const InventoryAudit = require('../models').InventoryAudit;
const createNumbered = require('../../../core/utils/createNumbered');
const InventoryStock = require('../models').InventoryStock;
const StockAdjustment = require('../models').StockAdjustment;
const BaseService = require('../../../core/services').BaseService;
const ApiError = require('../../../core/utils/ApiError');
const { buildSearchQuery, buildSortQuery, paginate } = require('../../../core/utils/queryBuilder');
const { AUDIT_STATUS, ADJUSTMENT_STATUS, ADJUSTMENT_REASON, HTTP_STATUS } = require('../../../core/config/constants');
const withTransaction = require('../../../core/utils/withTransaction');
const { escapeRegex } = require('./shared');
const { dayStart, dayEnd } = require('./stockDates');
// Note: createDeleteLog removed - audit logging now handled automatically by auditPlugin

const isSet = (v) => v !== null && v !== undefined;
const round6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
/** The quantity a line counts as (the recount when there is one) */
const finalQtyOf = (item) => (isSet(item.recountQty) ? Number(item.recountQty) : Number(item.physicalQty));
/**
 * Count basis (2026-10-24, SAP freeze book / Odoo): the book quantity of the row when the count that is used was
 * entered (recount: when the recount was entered). null for counts entered before the snapshot existed.
 */
const bookAtCountOf = (item) => {
  if (isSet(item.recountQty) && isSet(item.systemQtyAtRecount)) return Number(item.systemQtyAtRecount);
  return isSet(item.systemQtyAtCount) ? Number(item.systemQtyAtCount) : null;
};
/** Current quantity per stock row (rows that no longer exist: 0) */
const currentQtyOf = async (stockIds, session = null) => {
  const q = InventoryStock.find({ _id: { $in: stockIds.filter(Boolean) }, status: { $ne: 2 } }).select('quantity').lean();
  if (session) q.session(session);
  const rows = await q;
  const map = new Map(rows.map((r) => [String(r._id), Number(r.quantity) || 0]));
  return (id) => (map.has(String(id)) ? map.get(String(id)) : 0);
};

/** Audits still counting (their counts are not final yet): a second count of the same stock row waits for them */
const OPEN_AUDIT = [AUDIT_STATUS.DRAFT, AUDIT_STATUS.IN_PROGRESS, AUDIT_STATUS.PENDING_REVIEW];
/** The moment the count a line is adjusted by was entered (the recount when there is one) */
const countedAtOf = (item) => (isSet(item.recountQty) && item.recountedAt ? item.recountedAt : item.countedAt || null);

/**
 * Refuse a second open count of the same stock rows (5.10): two teams counting one bin at the same time would both
 * correct it (each "counted 7 against 10 in the books" → −3 twice). The rows of this audit may not be in another
 * audit that is still open (draft with its lines, in progress, pending review).
 */
const assertNoOverlappingAudit = async (auditId, stockIds, session = null) => {
  const ids = stockIds.filter(Boolean);
  if (!ids.length) return;
  const q = InventoryAudit.find({
    _id: { $ne: auditId }, status: { $ne: 2 }, auditStatus: { $in: OPEN_AUDIT }, 'items.inventoryStock': { $in: ids },
  }).select('auditNumber auditTitle auditStatus items.inventoryStock items.itemName items.locationName').lean();
  if (session) q.session(session);
  const others = await q;
  if (!others.length) return;
  const wanted = new Set(ids.map(String));
  const what = others.map((a) => {
    const shared = (a.items || []).filter((i) => wanted.has(String(i.inventoryStock)));
    const sample = shared.slice(0, 3).map((i) => `${i.itemName}${i.locationName ? ` in ${i.locationName}` : ''}`).join(', ');
    return `${a.auditNumber} (${String(a.auditStatus).replace(/_/g, ' ')}; ${shared.length} row${shared.length === 1 ? '' : 's'}: ${sample}${shared.length > 3 ? ', …' : ''})`;
  }).join('; ');
  throw new ApiError(
    `The same stock is already being counted in ${what}. Two open counts of one bin would both correct it: finish (complete) or cancel that audit first, or narrow this audit's bins / item types.`,
    HTTP_STATUS.BAD_REQUEST
  );
};

/**
 * Corrections other audits made (or will make) to the rows of these lines (no double correction, 5.10).
 * For each line: the other audits' adjustments (not cancelled / rejected) on its row that were posted AFTER this
 * line was counted (that count already corrected the shelf this one saw), and those not posted yet.
 * @param {Object} audit - this audit (its _id)
 * @param {Array} lines - audit lines (inventoryStock, countedAt / recountedAt)
 * @param {Object} options - { session, excludeAdjustmentId }
 * @returns {Promise<Array<{ line, postedAfter: Array, waiting: Array }>>} only the lines with a conflict
 */
const otherAuditCorrections = async (audit, lines, { session = null, excludeAdjustmentId = null } = {}) => {
  const rows = lines.map((l) => l.inventoryStock).filter(Boolean);
  if (!rows.length) return [];
  const q = StockAdjustment.find({
    status: { $ne: 2 },
    inventoryAudit: { $nin: [null, audit._id] },
    ...(excludeAdjustmentId ? { _id: { $ne: excludeAdjustmentId } } : {}),
    adjustmentStatus: { $nin: [ADJUSTMENT_STATUS.CANCELLED, ADJUSTMENT_STATUS.REJECTED] },
    'items.inventoryStock': { $in: rows },
  }).select('adjustmentNumber adjustmentStatus postedAt inventoryAudit items.inventoryStock items.adjustmentQty').populate('inventoryAudit', 'auditNumber').lean();
  if (session) q.session(session);
  const adjustments = await q;
  if (!adjustments.length) return [];
  const out = [];
  lines.forEach((line) => {
    const row = String(line.inventoryStock);
    const countedAt = countedAtOf(line);
    const touching = adjustments.filter((a) => (a.items || []).some((i) => String(i.inventoryStock) === row && Math.abs(Number(i.adjustmentQty) || 0) > 1e-9));
    const label = (a) => `${a.adjustmentNumber}${a.inventoryAudit?.auditNumber ? ` of ${a.inventoryAudit.auditNumber}` : ''}`;
    const postedAfter = touching.filter((a) => a.adjustmentStatus === ADJUSTMENT_STATUS.POSTED && a.postedAt && (!countedAt || new Date(a.postedAt) > new Date(countedAt))).map(label);
    const waiting = touching.filter((a) => a.adjustmentStatus !== ADJUSTMENT_STATUS.POSTED).map(label);
    if (postedAfter.length || waiting.length) out.push({ line, postedAfter, waiting });
  });
  return out;
};

/**
 * Inventory Audit Service
 * Handles business logic for physical inventory audits
 */
class InventoryAuditService extends BaseService {
  constructor() {
    super(InventoryAudit, 'InventoryAudit', {
      searchFields: ['auditNumber', 'auditTitle', 'remarks'],
      defaultPopulate: [
        { path: 'createdBy', select: 'name userName email' },
        { path: 'conductedBy', select: 'name userName email' },
        { path: 'locations', select: 'name locationType' },
      ],
    });
  }

  /**
   * Create a new inventory audit
   */
  async create(data, userId) {
    const audit = await createNumbered(InventoryAudit, 'auditNumber', (s) => InventoryAudit.generateAuditNumber(s), {
      ...data,
      auditStatus: AUDIT_STATUS.DRAFT,
      createdBy: userId,
    });

    return this.getById(audit._id);
  }

  /**
   * Initialize audit with stock items
   * Populates items array with current stock data
   */
  async initializeAudit(id, userId) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.DRAFT) {
      throw new ApiError(
        'Only draft audits can be initialized',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Build stock query based on audit scope
    const stockQuery = { status: { $ne: 2 } };

    // Filter by locations if specified
    if (audit.locations && audit.locations.length > 0) {
      stockQuery.location = { $in: audit.locations };
    }

    // Filter by item types if specified
    if (audit.itemTypes && audit.itemTypes.length > 0) {
      stockQuery.itemType = { $in: audit.itemTypes };
    }

    // Fetch stock items
    const stockItems = await InventoryStock.find(stockQuery)
      .populate('location', 'fullName locationCode')
      .lean();

    if (stockItems.length === 0) {
      throw new ApiError(
        'No stock items found for the specified audit scope',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // One open count per stock row at a time (5.10)
    await assertNoOverlappingAudit(audit._id, stockItems.map((st) => st._id));

    // Create audit items from stock
    audit.items = stockItems.map((stock) => ({
      inventoryStock: stock._id,
      itemType: stock.itemType,
      itemName: stock.itemName,
      itemCode: stock.itemCode,
      specification: stock.specification,
      location: stock.location?._id,
      locationName: stock.location?.fullName || stock.locationName,
      batchNumber: stock.batchNumber,
      unit: stock.unit,
      systemQty: stock.quantity,
      physicalQty: null,
      variance: 0,
      rate: stock.rate || 0,
      systemValue: (stock.quantity || 0) * (stock.rate || 0),
      countStatus: 'pending',
    }));

    audit.startDate = new Date();
    audit.updatedBy = userId;
    await audit.save();

    return this.getById(id);
  }

  /**
   * Get all audits with filtering and pagination
   */
  async getAll(query) {
    const {
      page,
      limit,
      search,
      sort,
      auditStatus,
      auditType,
      fromDate,
      toDate,
      ...filters
    } = query;

    // Build base filter
    const filter = { status: { $ne: 2 } };

    // Add audit status filter
    if (auditStatus) {
      filter.auditStatus = auditStatus;
    }

    // Add audit type filter
    if (auditType) {
      filter.auditType = auditType;
    }

    // Add date range filter
    if (fromDate || toDate) {
      filter.auditDate = {};
      if (fromDate) filter.auditDate.$gte = dayStart(fromDate);
      if (toDate) filter.auditDate.$lte = dayEnd(toDate); // the whole last day in India
    }

    // Add search
    if (search) {
      filter.$or = [
        { auditNumber: { $regex: escapeRegex(String(search)), $options: 'i' } },
        { auditTitle: { $regex: escapeRegex(String(search)), $options: 'i' } },
      ];
    }

    // Build sort
    const sortQuery = buildSortQuery(sort) || { createdAt: -1 };

    // Paginate
    const { skip, limit: limitNum } = paginate(page, limit);

    const [audits, total] = await Promise.all([
      InventoryAudit.find(filter)
        .select('-items') // Exclude items for list view
        .populate('createdBy', 'name email')
        .populate('conductedBy', 'name email')
        .populate('supervisedBy', 'name email')
        .populate('locations', 'fullName')
        .sort(sortQuery)
        .skip(skip)
        .limit(limitNum)
        .lean(),
      InventoryAudit.countDocuments(filter),
    ]);

    return {
      data: audits,
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Get audit by ID
   */
  async getById(id) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } })
      .populate('createdBy', 'name email')
      .populate('conductedBy', 'name email')
      .populate('supervisedBy', 'name email')
      .populate('reviewedBy', 'name email')
      .populate('locations', 'fullName locationCode')
      .populate('items.location', 'fullName locationCode')
      .populate('items.countedBy', 'name')
      .populate('items.recountedBy', 'name')
      .populate('adjustmentIds', 'adjustmentNumber adjustmentStatus')
      .lean();

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    // Each counted line with the stock its row holds NOW and whether it moved since the count (Odoo is_outdated):
    // the adjustment still posts counted − book at the count, the flag tells the reviewer the shelf changed since
    const counted = (audit.items || []).filter((i) => isSet(i.physicalQty));
    if (counted.length) {
      const now = await currentQtyOf(counted.map((i) => i.inventoryStock?._id || i.inventoryStock));
      counted.forEach((item) => {
        const atCount = bookAtCountOf(item);
        item.bookQtyAtCount = atCount;
        item.currentQty = now(item.inventoryStock?._id || item.inventoryStock);
        item.movedSinceCount = atCount === null ? null : round6(item.currentQty - atCount);
        item.outdated = atCount !== null && Math.abs(item.movedSinceCount) > 1e-9;
      });
    }

    return audit;
  }

  /**
   * Update audit (draft only)
   */
  async update(id, data, userId) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.DRAFT) {
      throw new ApiError(
        'Only draft audits can be updated',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Don't allow updating items directly - use specific methods
    delete data.items;
    delete data.summary;

    const { __v, ...changes } = data; // the client's version is a check (#63), never a field to write
    Object.assign(audit, changes, { updatedBy: userId });
    await audit.save();

    return this.getById(id);
  }

  /**
   * Delete audit (soft delete - draft only)
   */
  async delete(id, userId, reason = 'No reason provided') {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.DRAFT) {
      throw new ApiError('Only draft audits can be deleted', HTTP_STATUS.BAD_REQUEST);
    }

    audit.status = 2;
    audit.updatedBy = userId;
    await audit.save();

    // Note: Audit logging handled automatically by auditPlugin

    return audit;
  }

  /**
   * Start audit - change status to in_progress
   */
  async startAudit(id, userId) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.DRAFT) {
      throw new ApiError(
        'Only draft audits can be started',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    if (!audit.items || audit.items.length === 0) {
      throw new ApiError(
        'Audit must be initialized with items before starting',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Checked again at the start: another audit may have been initialized on the same rows in the meantime
    await assertNoOverlappingAudit(audit._id, audit.items.map((i) => i.inventoryStock));

    audit.auditStatus = AUDIT_STATUS.IN_PROGRESS;
    audit.startDate = audit.startDate || new Date();
    audit.updatedBy = userId;
    await audit.save();

    return this.getById(id);
  }

  /**
   * Record physical count for an item
   */
  async recordCount(id, itemIndex, countData, userId) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.IN_PROGRESS) {
      throw new ApiError(
        'Counts can only be recorded for in-progress audits',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    if (itemIndex < 0 || itemIndex >= audit.items.length) {
      throw new ApiError('Invalid item index', HTTP_STATUS.BAD_REQUEST);
    }

    const item = audit.items[itemIndex];

    // Update count data, with the book quantity at this moment (the basis of the adjustment)
    await withTransaction(async (session) => {
      const fresh = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 }, auditStatus: AUDIT_STATUS.IN_PROGRESS }).session(session);
      if (!fresh) throw new ApiError('Counts can only be recorded for in-progress audits', HTTP_STATUS.BAD_REQUEST);
      const line = fresh.items[itemIndex];
      const now = await currentQtyOf([line.inventoryStock], session);
      line.physicalQty = countData.physicalQty;
      line.systemQtyAtCount = now(line.inventoryStock);
      line.countedBy = userId;
      line.countedAt = new Date();
      line.countStatus = 'counted';
      // A new count replaces an earlier recount: the adjustment takes the recount first (finalQtyOf), so a recount
      // left in place would silently win over the count shown on the line
      line.recountQty = undefined;
      line.systemQtyAtRecount = undefined;
      line.recountedBy = undefined;
      line.recountedAt = undefined;
      line.remarks = countData.remarks || item.remarks;
      fresh.updatedBy = userId;
      await fresh.save({ session });
    });

    return this.getById(id);
  }

  /**
   * Record recount for an item
   */
  async recordRecount(id, itemIndex, recountData, userId) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.IN_PROGRESS) {
      throw new ApiError(
        'Recounts can only be recorded for in-progress audits',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    if (itemIndex < 0 || itemIndex >= audit.items.length) {
      throw new ApiError('Invalid item index', HTTP_STATUS.BAD_REQUEST);
    }

    const item = audit.items[itemIndex];

    if (item.countStatus !== 'counted') {
      throw new ApiError(
        'Item must be counted before recounting',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Update recount data, with the book quantity at the recount (the recount is what is adjusted)
    await withTransaction(async (session) => {
      const fresh = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 }, auditStatus: AUDIT_STATUS.IN_PROGRESS }).session(session);
      if (!fresh) throw new ApiError('Recounts can only be recorded for in-progress audits', HTTP_STATUS.BAD_REQUEST);
      const line = fresh.items[itemIndex];
      const now = await currentQtyOf([line.inventoryStock], session);
      line.recountQty = recountData.recountQty;
      line.systemQtyAtRecount = now(line.inventoryStock);
      line.recountedBy = userId;
      line.recountedAt = new Date();
      line.countStatus = 'recounted';
      line.remarks = recountData.remarks || item.remarks;
      fresh.updatedBy = userId;
      await fresh.save({ session });
    });

    return this.getById(id);
  }

  /**
   * Bulk record counts
   */
  async bulkRecordCounts(id, counts, userId) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.IN_PROGRESS) {
      throw new ApiError(
        'Counts can only be recorded for in-progress audits',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Every count must name a line of this audit: a line that does not exist is refused, never skipped
    const unknown = (counts || []).filter((c) => !Number.isInteger(Number(c.itemIndex)) || Number(c.itemIndex) < 0 || Number(c.itemIndex) >= audit.items.length);
    if (unknown.length) {
      throw new ApiError(
        `${audit.auditNumber} has ${audit.items.length} line${audit.items.length === 1 ? '' : 's'} (0 to ${Math.max(0, audit.items.length - 1)}); no line ${unknown.map((c) => c.itemIndex).join(', ')}. Nothing was counted.`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    await withTransaction(async (session) => {
      const fresh = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 }, auditStatus: AUDIT_STATUS.IN_PROGRESS }).session(session);
      if (!fresh) throw new ApiError('Counts can only be recorded for in-progress audits', HTTP_STATUS.BAD_REQUEST);
      // Book quantities of all the counted rows at this moment (one query)
      const now = await currentQtyOf((counts || []).map((c) => fresh.items[c.itemIndex]?.inventoryStock), session);
      const at = new Date();
      for (const count of counts) {
        const { itemIndex, physicalQty, remarks } = count;

        if (itemIndex >= 0 && itemIndex < fresh.items.length) {
          const item = fresh.items[itemIndex];
          item.physicalQty = physicalQty;
          item.systemQtyAtCount = now(item.inventoryStock);
          item.countedBy = userId;
          item.countedAt = at;
          item.countStatus = 'counted';
          if (remarks) item.remarks = remarks;
        }
      }
      fresh.updatedBy = userId;
      await fresh.save({ session });
    });

    return this.getById(id);
  }

  /**
   * Submit audit for review
   */
  async submitForReview(id, userId) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.IN_PROGRESS) {
      throw new ApiError(
        'Only in-progress audits can be submitted for review',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Check if all items are counted
    const uncountedItems = audit.items.filter(
      (item) => item.physicalQty === null || item.physicalQty === undefined
    );

    if (uncountedItems.length > 0) {
      throw new ApiError(
        `${uncountedItems.length} items are not yet counted`,
        HTTP_STATUS.BAD_REQUEST
      );
    }

    audit.auditStatus = AUDIT_STATUS.PENDING_REVIEW;
    audit.endDate = new Date();
    audit.updatedBy = userId;
    await audit.save();

    return this.getById(id);
  }

  /**
   * Complete audit review
   */
  async completeReview(id, reviewData, userId) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    if (audit.auditStatus !== AUDIT_STATUS.PENDING_REVIEW) {
      throw new ApiError(
        'Only pending review audits can be completed',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    audit.auditStatus = AUDIT_STATUS.COMPLETED;
    audit.reviewedBy = userId;
    audit.reviewedAt = new Date();
    audit.reviewRemarks = reviewData.remarks;
    audit.updatedBy = userId;
    await audit.save();

    return this.getById(id);
  }

  /**
   * Generate stock adjustments from audit variances
   */
  async generateAdjustments(id, userId) {
    // Numbered once the checks pass, and only once (a retried transaction does not use up numbers)
    let adjustmentNumber = null;
    let outdated = [];
    let correctedElsewhere = [];
    // One retried transaction: two requests at the same moment conflict on the audit, the retry of the second one
    // then sees adjustmentsGenerated and is refused (400) instead of failing with a raw write conflict (500)
    const adjustment = await withTransaction(async (session) => {
      const audit = await InventoryAudit.findOne({
        _id: id,
        status: { $ne: 2 },
      }).session(session);

      if (!audit) {
        throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
      }

      if (audit.auditStatus !== AUDIT_STATUS.COMPLETED) {
        throw new ApiError(
          'Adjustments can only be generated for completed audits',
          HTTP_STATUS.BAD_REQUEST
        );
      }

      if (audit.adjustmentsGenerated) {
        throw new ApiError(
          'Adjustments have already been generated for this audit',
          HTTP_STATUS.BAD_REQUEST
        );
      }

      // Count basis = the stock AT COUNT TIME (2026-10-24, SAP freeze book / Odoo): each line posts counted − the
      // book quantity its row had when the count (recount) was entered. A receipt or issue between the count and
      // this step is a real movement and stays: system 90, counted 100, then 5 issued → +10, the shelf ends at 95.
      // Lines counted before the snapshot existed (no book quantity at the count) keep the old absolute rule:
      // counted − what the row holds now. Lines whose row moved since the count are flagged (outdatedLines).
      const counted = audit.items.filter(
        (item) => item.physicalQty !== null && item.physicalQty !== undefined && item.inventoryStock
      );
      const now = await currentQtyOf(counted.map((i) => i.inventoryStock), session);

      // No double correction (5.10): a row another audit's adjustment corrected AFTER this line was counted is not
      // corrected again (that count already brought the shelf to what this one saw); a row with another audit's
      // adjustment still waiting to post holds this one back until that one is posted or cancelled
      const conflicts = await otherAuditCorrections(audit, counted, { session });
      const waiting = conflicts.filter((c) => c.waiting.length);
      if (waiting.length) {
        throw new ApiError(
          `Another audit's adjustment of the same stock is not posted yet: ${waiting.map((c) => `${c.line.itemName}${c.line.locationName ? ` in ${c.line.locationName}` : ''} (${c.waiting.join(', ')})`).join('; ')}. Post or cancel it first, so the stock is not corrected twice. Nothing was generated.`,
          HTTP_STATUS.BAD_REQUEST
        );
      }
      const alreadyCorrected = new Map(conflicts.filter((c) => c.postedAfter.length).map((c) => [String(c.line.inventoryStock), c.postedAfter]));
      correctedElsewhere = conflicts.filter((c) => c.postedAfter.length).map((c) => ({ itemName: c.line.itemName, batchNumber: c.line.batchNumber, locationName: c.line.locationName, correctedBy: c.postedAfter }));

      const itemsWithVariance = [];
      const adjustmentItems = [];
      const outdatedLines = [];
      counted.forEach((item) => {
        const finalQty = finalQtyOf(item);
        const current = now(item.inventoryStock);
        const atCount = bookAtCountOf(item);
        const basis = atCount === null ? current : atCount;
        const adjustmentQty = round6(finalQty - basis);
        if (atCount !== null && Math.abs(current - atCount) > 1e-9) {
          outdatedLines.push({ itemName: item.itemName, batchNumber: item.batchNumber, locationName: item.locationName, unit: item.unit, countedQty: finalQty, bookQtyAtCount: atCount, currentQty: current, movedSinceCount: round6(current - atCount), adjustmentQty });
        }
        if (Math.abs(adjustmentQty) < 1e-9) return;
        if (alreadyCorrected.has(String(item.inventoryStock))) return;
        itemsWithVariance.push(item);
        const moved = atCount !== null && Math.abs(current - atCount) > 1e-9 ? `; ${round6(current - atCount)} moved since the count, ${current} now` : '';
        adjustmentItems.push({
          itemType: item.itemType,
          itemName: item.itemName,
          itemCode: item.itemCode,
          specification: item.specification,
          inventoryStock: item.inventoryStock,
          location: item.location,
          locationName: item.locationName,
          batchNumber: item.batchNumber,
          systemQty: current,
          adjustmentQty,
          newQty: round6(current + adjustmentQty),
          unit: item.unit,
          rate: item.rate,
          value: Math.abs(adjustmentQty) * (Number(item.rate) || 0),
          remarks: (atCount === null
            ? `From audit ${audit.auditNumber}: counted ${finalQty} ${item.unit || ''} (counted before count-time snapshots: against ${current} now)`
            : `From audit ${audit.auditNumber}: counted ${finalQty} ${item.unit || ''} against ${atCount} in the books at the count${moved}`).replace(/ {2}/g, ' '),
        });
      });
      outdated = outdatedLines;

      if (adjustmentItems.length === 0) {
        throw new ApiError(
          correctedElsewhere.length
            ? `No adjustment needed: ${correctedElsewhere.map((c) => `${c.itemName}${c.locationName ? ` in ${c.locationName}` : ''} was already corrected after this count by ${c.correctedBy.join(', ')}`).join('; ')}; the other lines have no variance.`
            : 'No variances found - no adjustments needed',
          HTTP_STATUS.BAD_REQUEST
        );
      }

      // Create adjustment
      // Drawn inside the transaction: a retried / failed attempt gives it back (no gaps)
      adjustmentNumber = await StockAdjustment.generateAdjustmentNumber(session);
      // Priced like a manual adjustment: rates from the stock rows, and approval needed above the value
      // threshold (an audit's corrections are not exempt)
      const priced = await require('./stockAdjustment.service').priceItems(adjustmentItems, session);

      const adjustment = new StockAdjustment({
        adjustmentNumber,
        adjustmentDate: new Date(),
        reasonCode: ADJUSTMENT_REASON.AUDIT,
        reasonDescription: `Generated from Inventory Audit: ${audit.auditNumber}`,
        inventoryAudit: audit._id,
        items: priced.items,
        totalValue: priced.totalValue,
        requiresApproval: priced.requiresApproval,
        approvalThreshold: priced.approvalThreshold,
        adjustmentStatus: ADJUSTMENT_STATUS.DRAFT,
        docstatus: 0,
        createdBy: userId,
      });

      await adjustment.save({ session });

      // Update audit items with adjustment reference
      for (const item of itemsWithVariance) {
        const auditItem = audit.items.find(
          (ai) => ai.inventoryStock.toString() === item.inventoryStock.toString()
        );
        if (auditItem) {
          auditItem.adjustmentId = adjustment._id;
        }
      }

      // Mark audit as adjustments generated
      audit.adjustmentsGenerated = true;
      audit.adjustmentIds.push(adjustment._id);
      audit.updatedBy = userId;
      await audit.save({ session });
      return adjustment;
    });

    return {
      audit: await this.getById(id),
      adjustment: await StockAdjustment.findById(adjustment._id).populate('createdBy', 'name email'),
      // Lines whose stock moved between the count and now (they still post counted − book at the count)
      outdatedLines: outdated,
      // Lines left out: another audit's adjustment corrected their row after this count (no double correction)
      correctedElsewhere,
    };
  }

  /**
   * Cancel audit
   */
  async cancel(id, userId, reason) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } });

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    const allowedStatuses = [AUDIT_STATUS.DRAFT, AUDIT_STATUS.IN_PROGRESS];
    if (!allowedStatuses.includes(audit.auditStatus)) {
      throw new ApiError(
        'Only draft or in-progress audits can be cancelled',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    audit.auditStatus = AUDIT_STATUS.CANCELLED;
    audit.remarks = reason ? `Cancelled: ${reason}` : audit.remarks;
    audit.updatedBy = userId;
    await audit.save();

    return this.getById(id);
  }

  /**
   * Get audits pending review
   */
  async getPendingReview(query) {
    const { page, limit } = query;
    const filter = {
      status: { $ne: 2 },
      auditStatus: AUDIT_STATUS.PENDING_REVIEW,
    };

    const { skip, limit: limitNum } = paginate(page, limit);

    const [audits, total] = await Promise.all([
      InventoryAudit.find(filter)
        .select('-items')
        .populate('createdBy', 'name email')
        .populate('supervisedBy', 'name email')
        .sort({ endDate: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      InventoryAudit.countDocuments(filter),
    ]);

    return {
      data: audits,
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Get in-progress audits
   */
  async getInProgress(query) {
    const { page, limit } = query;
    const filter = {
      status: { $ne: 2 },
      auditStatus: AUDIT_STATUS.IN_PROGRESS,
    };

    const { skip, limit: limitNum } = paginate(page, limit);

    const [audits, total] = await Promise.all([
      InventoryAudit.find(filter)
        .select('-items')
        .populate('createdBy', 'name email')
        .populate('conductedBy', 'name email')
        .sort({ startDate: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      InventoryAudit.countDocuments(filter),
    ]);

    return {
      data: audits,
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Get audit variance summary
   */
  async getVarianceSummary(id) {
    const audit = await InventoryAudit.findOne({ _id: id, status: { $ne: 2 } })
      .select('auditNumber summary items')
      .lean();

    if (!audit) {
      throw new ApiError('Inventory audit not found', HTTP_STATUS.NOT_FOUND);
    }

    // Get items with significant variance (> 5%)
    const significantVariances = audit.items
      .filter((item) => Math.abs(item.variancePercent) > 5)
      .sort((a, b) => Math.abs(b.varianceValue) - Math.abs(a.varianceValue))
      .slice(0, 20); // Top 20

    return {
      auditNumber: audit.auditNumber,
      summary: audit.summary,
      significantVariances,
    };
  }
}

module.exports = new InventoryAuditService();
module.exports.otherAuditCorrections = otherAuditCorrections;
module.exports.countedAtOf = countedAtOf;
