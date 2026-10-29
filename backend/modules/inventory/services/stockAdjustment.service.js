const mongoose = require('mongoose');
const createNumbered = require('../../../core/utils/createNumbered');
const StockAdjustment = require('../models').StockAdjustment;
const InventoryStock = require('../models').InventoryStock;
const { postStockMovement, reverseMovement, findStockRow } = require('./stockLedger.service');
const { postingMomentOf, dayStart, dayEnd } = require('./stockDates');
const { expectedVersionOf, assertVersion, versionFilter, bumpVersion } = require('../../../core/utils/docVersion');

const InventorySettings = require('../models').InventorySettings;
const BaseService = require('../../../core/services').BaseService;
const ApiError = require('../../../core/utils/ApiError');
const { missingOwnRight } = require('../../../core/utils/hasPermission');
const { numberSetting } = require('./inventorySettings.service');
const { buildSearchQuery, buildSortQuery, paginate } = require('../../../core/utils/queryBuilder');
const { ADJUSTMENT_STATUS, TRANSACTION_TYPE, HTTP_STATUS, ERROR_CODES } = require('../../../core/config/constants');
const withTransaction = require('../../../core/utils/withTransaction');
const {
  DOCSTATUS, docstatusOf, assertEditable, assertTransition, docstatusFilter, assertAmendable, createAmendment,
} = require('../../../core/utils/docLifecycle');

// Fields a normal edit (PUT) may change. Status, approval and posting fields only change through
// submit / approve / reject / post / cancel.
const EDITABLE_FIELDS = ['adjustmentType', 'adjustmentDate', 'reasonCode', 'reasonDescription', 'inventoryAudit', 'items', 'remarks'];
const STATUS_LABELS = {
  draft: 'Draft',
  pending_approval: 'Pending Approval',
  approved: 'Approved',
  rejected: 'Rejected',
  posted: 'Posted',
  cancelled: 'Cancelled',
};
// Not posted yet (docstatus 0): can still be cancelled without touching stock
const CANCELLABLE_UNPOSTED = [ADJUSTMENT_STATUS.DRAFT, ADJUSTMENT_STATUS.PENDING_APPROVAL, ADJUSTMENT_STATUS.APPROVED, ADJUSTMENT_STATUS.REJECTED];
const { round, escapeRegex } = require('./shared');
const { sameUom } = require('./uom');

/**
 * The sign a line may have (B5): increase / opening only add, decrease / write off only remove; a correction
 * (and an audit's adjustment) carries each line's own sign. Lines are posted with exactly the sign they have.
 */
const SIGN_OF_TYPE = { increase: 1, opening: 1, decrease: -1, write_off: -1 };
const assertSigns = (type, items = []) => {
  const want = SIGN_OF_TYPE[type];
  if (!want) return;
  const wrong = (items || []).filter((item) => {
    const qty = Number(item && item.adjustmentQty) || 0;
    return want > 0 ? qty < 0 : qty > 0;
  });
  if (wrong.length) {
    const label = String(type).replace(/_/g, ' ');
    throw new ApiError(
      `A ${label} adjustment can only ${want > 0 ? 'add' : 'remove'} stock: ${wrong.map((i) => `${i.itemName} (${i.adjustmentQty})`).join(', ')}. Use a correction to add on some lines and remove on others.`,
      HTTP_STATUS.BAD_REQUEST
    );
  }
};
// Note: createDeleteLog removed - audit logging now handled automatically by auditPlugin

/** What a line shows of the stock row it names (identity of the goods, their bin and batch) */
const identityOfRow = (row) => ({
  itemType: row.itemType || 'other',
  item: row.item || undefined,
  itemModel: row.item ? row.itemModel : undefined,
  itemCode: row.itemCode || undefined,
  itemName: row.itemName,
  specification: row.specification || undefined,
  location: row.location || undefined,
  locationName: row.locationName || undefined,
  batchNumber: row.batchNumber || undefined,
});
/**
 * Stock Adjustment Service
 * Handles business logic for manual inventory adjustments
 */
class StockAdjustmentService extends BaseService {
  constructor() {
    super(StockAdjustment, 'StockAdjustment', {
      searchFields: ['adjustmentNumber', 'reasonCode', 'remarks'],
      defaultPopulate: [
        { path: 'createdBy', select: 'name userName email' },
        { path: 'approvedBy', select: 'name userName email' },
        { path: 'inventoryAudit', select: 'auditNumber auditTitle' },
      ],
    });
  }

  /**
   * Create a new stock adjustment
   */
  async create(data, userId) {
    assertSigns(data.adjustmentType || 'correction', data.items);
    // Lines priced from their stock rows; approval needed above the value threshold
    const priced = await this.priceItems(data.items);

    // Number drawn after the checks, with the save in one transaction (no gaps)
    const adjustment = await createNumbered(StockAdjustment, 'adjustmentNumber', (s) => StockAdjustment.generateAdjustmentNumber(s), {
      ...data,
      ...priced,
      adjustmentStatus: ADJUSTMENT_STATUS.DRAFT,
      docstatus: DOCSTATUS.DRAFT,
      amendedFrom: undefined,
      createdBy: userId,
    });

    return this.getById(adjustment._id);
  }

  /**
   * Lines with the current system quantity and the rate of their stock row (ADJ-04: the rate, and so the value
   * that decides approval, comes from the stock row, never from the request). A line for an item that has no
   * stock row yet (an increase creating one) keeps the rate given for the incoming goods.
   * The stock row is the one chosen (inventoryStock), else the one posting would use (item / name + type,
   * location, batch).
   */
  async _processItems(items, session = null) {
    const processedItems = [];

    for (const raw of items) {
      const item = raw && raw.toObject ? raw.toObject({ depopulate: true, virtuals: false }) : { ...raw };
      let stock = null;
      if (item.inventoryStock) {
        stock = await InventoryStock.findOne({ _id: item.inventoryStock, status: { $ne: 2 } }).session(session).lean();
        if (!stock) throw new ApiError(`The stock row chosen for "${item.itemName}" no longer exists. Choose the stock again.`, HTTP_STATUS.BAD_REQUEST);
        // The row decides what the line is (5.7): item, bin and batch come from the stock row the posting changes;
        // other values sent with the line are ignored, so the document always shows the goods that changed
        Object.assign(item, identityOfRow(stock));
      } else if (item.itemName || item.item) {
        stock = await findStockRow({ ...item, itemType: item.itemType || 'other' }, session).lean();
      }

      const systemQty = stock ? Number(stock.quantity) || 0 : 0;
      const rate = stock ? Number(stock.rate) || 0 : Number(item.rate) || 0;
      // Goods on GRNs not posted yet will land on this row (#62): the counter sees them, the adjustment stays a delta
      const pendingReceiptQty = stock ? await this.pendingReceiptFor(stock, session) : 0;
      processedItems.push({
        ...item,
        systemQty,
        pendingReceiptQty,
        rate,
        newQty: systemQty + (Number(item.adjustmentQty) || 0),
        value: Math.abs(Number(item.adjustmentQty) || 0) * rate,
      });
    }

    return processedItems;
  }

  /** Accepted (or received, before QC) quantity on open GRNs that will post into this stock row */
  async pendingReceiptFor(stock, session = null) {
    const GRN = mongoose.model('GRN');
    const q = GRN.find({ status: { $ne: 2 }, grnStatus: { $in: ['draft', 'pending_qc', 'qc_passed', 'qc_failed'] }, postedToInventory: { $ne: true } })
      .select('items.item items.itemType items.itemName items.storageLocation items.batchNumber items.receivedQty items.acceptedQty items.conversionFactor');
    if (session) q.session(session);
    const grns = await q.lean();
    let total = 0;
    grns.forEach((g) => (g.items || []).forEach((line) => {
      const sameItem = stock.item ? String(line.item) === String(stock.item) : (line.itemType === stock.itemType && String(line.itemName || '').trim().toLowerCase() === String(stock.itemName || '').trim().toLowerCase());
      const sameBin = String(line.storageLocation || '') === String(stock.location || '') && String(line.batchNumber || '') === String(stock.batchNumber || '');
      if (!sameItem || !sameBin) return;
      const qty = line.acceptedQty > 0 ? line.acceptedQty : line.receivedQty || 0;
      total += qty * (Number(line.conversionFactor) || 1);
    }));
    return Math.round(total * 1e6) / 1e6;
  }

  /**
   * Price adjustment lines (see _processItems) and decide whether approval is needed: total value above the
   * adjustment_approval_threshold setting (default 10,000). Used by manual adjustments and the ones an
   * inventory audit generates.
   * @returns {Promise<{items, totalValue, requiresApproval, approvalThreshold}>}
   */
  async priceItems(items, session = null) {
    const processed = await this._processItems(items || [], session);
    const totalValue = round(processed.reduce((sum, item) => sum + (item.value || 0), 0));
    const thresholdQuery = InventorySettings.findOne({ settingKey: 'adjustment_approval_threshold', status: 1 });
    if (session) thresholdQuery.session(session);
    const approvalThreshold = numberSetting(await thresholdQuery, 10000);
    return { items: processed, totalValue, requiresApproval: totalValue > approvalThreshold, approvalThreshold };
  }

  /**
   * Get all adjustments with filtering and pagination
   */
  async getAll(query) {
    const {
      page,
      limit,
      search,
      sort,
      adjustmentStatus,
      reasonCode,
      fromDate,
      toDate,
      ...filters
    } = query;

    // Build base filter
    const filter = { status: { $ne: 2 } };

    // Add adjustment status filter
    // One status or a list (draft,pending_approval) from the list's status buttons
    const wantedStatus = require('./listCounts').statusParam(adjustmentStatus);
    if (wantedStatus) {
      filter.adjustmentStatus = wantedStatus;
    }

    // Add reason code filter
    if (reasonCode) {
      filter.reasonCode = reasonCode;
    }

    // Add date range filter
    if (fromDate || toDate) {
      filter.adjustmentDate = {};
      if (fromDate) filter.adjustmentDate.$gte = dayStart(fromDate);
      if (toDate) filter.adjustmentDate.$lte = dayEnd(toDate); // the whole last day in India
    }

    // Add search
    if (search) {
      filter.$or = [
        { adjustmentNumber: { $regex: escapeRegex(String(search)), $options: 'i' } },
        { reasonDescription: { $regex: escapeRegex(String(search)), $options: 'i' } },
        { 'items.itemName': { $regex: escapeRegex(String(search)), $options: 'i' } },
      ];
    }

    // Build sort
    const sortQuery = buildSortQuery(sort) || { createdAt: -1 };

    // Paginate
    const { skip, limit: limitNum } = paginate(page, limit);

    const [adjustments, total] = await Promise.all([
      StockAdjustment.find(filter)
        .populate('createdBy', 'name email')
        .populate('approvedBy', 'name email')
        .populate('inventoryAudit', 'auditNumber')
        .populate('items.location', 'fullName')
        .sort(sortQuery)
        .skip(skip)
        .limit(limitNum)
        .lean(),
      StockAdjustment.countDocuments(filter),
    ]);

    return {
      data: adjustments,
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Get adjustment by ID
   */
  async getById(id) {
    const adjustment = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } })
      .populate('createdBy', 'name email')
      .populate('approvedBy', 'name email')
      .populate('rejectedBy', 'name email')
      .populate('postedBy', 'name email')
      .populate('inventoryAudit', 'auditNumber auditDate')
      .populate('items.location', 'fullName locationCode')
      .populate('items.inventoryStock', 'itemName quantity unit')
      .lean();

    if (!adjustment) {
      throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
    }

    return adjustment;
  }

  /**
   * Update adjustment (draft only). Only the content can change here: status, approval and posting
   * fields are set by submit / approve / reject / post / cancel and are ignored when sent.
   */
  async update(id, data, userId) {
    const adjustment = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } });

    if (!adjustment) {
      throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
    }

    if (adjustment.adjustmentStatus !== ADJUSTMENT_STATUS.DRAFT) {
      throw new ApiError(
        `Only draft adjustments can be updated. ${adjustment.adjustmentNumber} is ${STATUS_LABELS[adjustment.adjustmentStatus] || adjustment.adjustmentStatus}.`,
        HTTP_STATUS.BAD_REQUEST
      );
    }
    assertEditable(adjustment, { modelName: 'StockAdjustment' });
    assertVersion(adjustment, expectedVersionOf(data), adjustment.adjustmentNumber);
    adjustment.increment(); // refused when someone else saved in the meantime (#63)

    const changes = {};
    EDITABLE_FIELDS.forEach((field) => {
      if (data[field] !== undefined) changes[field] = data[field];
    });

    assertSigns(changes.adjustmentType || adjustment.adjustmentType, changes.items || adjustment.items);
    // If items are being updated, reprocess them (rates from the stock rows) and re-check the approval need
    if (changes.items) {
      const priced = await this.priceItems(changes.items);
      Object.assign(changes, priced);
    }

    Object.assign(adjustment, changes, { updatedBy: userId });
    await adjustment.save();

    return this.getById(id);
  }

  /**
   * Status change as one conditional update (only from the expected statuses), so a double click or
   * two users apply it once. Explains the current status when it no longer applies.
   */
  async _transition(id, fromStatuses, set, action, extraFilter = {}, session = null) {
    const updated = await StockAdjustment.findOneAndUpdate(
      { _id: id, status: { $ne: 2 }, adjustmentStatus: { $in: fromStatuses }, ...extraFilter },
      { $set: set },
      { new: true, session }
    );
    if (updated) return updated;
    const current = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } })
      .select('adjustmentNumber adjustmentStatus')
      .session(session)
      .lean();
    if (!current) throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
    throw new ApiError(
      `Cannot ${action} ${current.adjustmentNumber}: it is ${STATUS_LABELS[current.adjustmentStatus] || current.adjustmentStatus}.`,
      HTTP_STATUS.BAD_REQUEST
    );
  }

  /**
   * Delete adjustment (soft delete - draft only)
   */
  async delete(id, userId, reason = 'No reason provided') {
    const adjustment = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } });

    if (!adjustment) {
      throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
    }

    if (adjustment.adjustmentStatus !== ADJUSTMENT_STATUS.DRAFT) {
      throw new ApiError('Only draft adjustments can be deleted', HTTP_STATUS.BAD_REQUEST);
    }
    assertEditable(adjustment, { modelName: 'StockAdjustment' });

    adjustment.status = 2;
    adjustment.updatedBy = userId;
    await adjustment.save();

    // Note: Audit logging handled automatically by auditPlugin

    return adjustment;
  }

  /**
   * Submit adjustment for approval (auto-approved when its value is within the approval threshold)
   */
  async submitForApproval(id, userId) {
    const adjustment = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } }).lean();

    if (!adjustment) {
      throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
    }

    if (!adjustment.items || adjustment.items.length === 0) {
      throw new ApiError('Adjustment must have at least one item', HTTP_STATUS.BAD_REQUEST);
    }

    const now = new Date();
    // Priced again now: the value decides the approval, and the stock's rate may have changed since the draft (a line
    // with no stock row then took the rate typed in, e.g. 0, and would pass as a ₹0 adjustment)
    const priced = await this.priceItems(adjustment.items);
    const pricing = { totalValue: priced.totalValue, requiresApproval: priced.requiresApproval, approvalThreshold: priced.approvalThreshold };
    const set = priced.requiresApproval
      ? { ...pricing, adjustmentStatus: ADJUSTMENT_STATUS.PENDING_APPROVAL, updatedBy: userId }
      : { ...pricing, adjustmentStatus: ADJUSTMENT_STATUS.APPROVED, approvedBy: userId, approvedAt: now, updatedBy: userId };

    await this._transition(id, [ADJUSTMENT_STATUS.DRAFT], set, 'submit');

    return this.getById(id);
  }

  /**
   * Approve adjustment (the person who created it only with the own right "Approve own adjustment", by role)
   */
  async approve(id, userId) {
    const adjustment = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } }).select('createdBy adjustmentNumber').lean();

    if (!adjustment) {
      throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
    }

    const missing = await missingOwnRight(userId, 'adjustment', !!adjustment.createdBy && String(adjustment.createdBy) === String(userId));
    if (missing) {
      throw new ApiError(
        `You created ${adjustment.adjustmentNumber || 'this adjustment'}: only a role with '${missing.label}' may approve it. Ask another approver, or log in as one.`,
        HTTP_STATUS.FORBIDDEN,
        ERROR_CODES.FORBIDDEN
      );
    }

    await this._transition(
      id,
      [ADJUSTMENT_STATUS.PENDING_APPROVAL],
      { adjustmentStatus: ADJUSTMENT_STATUS.APPROVED, approvedBy: userId, approvedAt: new Date(), updatedBy: userId },
      'approve'
    );

    return this.getById(id);
  }

  /**
   * Reject adjustment
   */
  async reject(id, userId, reason) {
    await this._transition(
      id,
      [ADJUSTMENT_STATUS.PENDING_APPROVAL],
      {
        adjustmentStatus: ADJUSTMENT_STATUS.REJECTED,
        rejectedBy: userId,
        rejectedAt: new Date(),
        rejectionReason: reason,
        updatedBy: userId,
      },
      'reject'
    );

    return this.getById(id);
  }

  /**
   * Refuse to post an audit's adjustment on a row that another audit's adjustment corrected after this audit counted
   * it. Taken under a lock per row (two audits' adjustments posted at the same moment: the second waits and sees
   * the first). Lines are matched to their audit line by stock row.
   */
  async assertNotCorrectedByOtherAudit(adjustment, session) {
    const InventoryAudit = mongoose.model('InventoryAudit');
    const audit = await InventoryAudit.findById(adjustment.inventoryAudit).select('auditNumber items.inventoryStock items.itemName items.locationName items.countedAt items.recountedAt items.recountQty').session(session).lean();
    if (!audit) return;
    const rows = [...new Set(adjustment.items.filter((i) => i.inventoryStock && Math.abs(Number(i.adjustmentQty) || 0) > 1e-9).map((i) => String(i.inventoryStock)))].sort();
    const InventoryLock = mongoose.model('InventoryLock');
    for (const row of rows) {
      try {
        await InventoryLock.take(`audit-row:${row}`, session); // eslint-disable-line no-await-in-loop
      } catch (error) {
        if (error && error.code === 11000 && typeof error.addErrorLabel === 'function') error.addErrorLabel('TransientTransactionError');
        throw error;
      }
    }
    const lines = (audit.items || []).filter((i) => rows.includes(String(i.inventoryStock)));
    const { otherAuditCorrections } = require('./inventoryAudit.service');
    const conflicts = (await otherAuditCorrections(audit, lines, { session, excludeAdjustmentId: adjustment._id })).filter((c) => c.postedAfter.length);
    if (conflicts.length) {
      throw new ApiError(
        `${adjustment.adjustmentNumber} (from ${audit.auditNumber}) would correct stock a second time: ${conflicts.map((c) => `${c.line.itemName}${c.line.locationName ? ` in ${c.line.locationName}` : ''} was corrected after this count by ${c.postedAfter.join(', ')}`).join('; ')}. Cancel this adjustment (count again if the shelf is still off). Nothing was posted.`,
        HTTP_STATUS.BAD_REQUEST
      );
    }
  }

  /**
   * Post adjustment to inventory - updates stock and creates transactions
   * Uses MongoDB transaction for data consistency. The adjustment is claimed first
   * (approved -> posted, conditional), so it can only be posted once.
   */
  async postToInventory(id, userId) {
    await this.assertStillWithinAutoApproval(id, userId);
    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        const now = new Date();
        // Posted = submitted (docstatus 0 -> 1)
        const adjustment = await this._transition(
          id,
          [ADJUSTMENT_STATUS.APPROVED],
          {
            adjustmentStatus: ADJUSTMENT_STATUS.POSTED,
            docstatus: DOCSTATUS.SUBMITTED,
            postedToInventory: true,
            postedAt: now,
            postedBy: userId,
            updatedBy: userId,
          },
          'post',
          { postedToInventory: { $ne: true }, ...docstatusFilter(DOCSTATUS.DRAFT) },
          session
        );

        // An adjustment from a physical count corrects the shelf as it was at the count: when another audit's
        // adjustment corrected the same row after this count, posting this one would correct it twice (5.10)
        if (adjustment.inventoryAudit) await this.assertNotCorrectedByOtherAudit(adjustment, session);

        // Stock kept for open Job Card MRs is never adjusted away (manual or from a physical count): the decreases,
        // net of increases on the same item, may take only free stock. Checked in this transaction, under the
        // item's lock, before anything is posted (the rule Material Issue follows; 2026-10-24)
        const moves = [];
        for (const item of adjustment.items) {
          const qty = Number(item.adjustmentQty) || 0;
          if (!qty) continue;
          const row = item.inventoryStock
            ? await InventoryStock.findOne({ _id: item.inventoryStock, status: { $ne: 2 } }).session(session).lean()
            : await findStockRow({ ...item.toObject(), itemType: item.itemType || 'other' }, session).lean();
          // In the row's unit (a line in another unit carries its factor; the ledger checks it again)
          const factor = row && item.unit && row.unit && !sameUom(item.unit, row.unit) ? Number(item.conversionFactor) || 1 : 1;
          moves.push({ row: row || { itemType: item.itemType || 'other', item: item.item, itemName: item.itemName, location: item.location, unit: item.unit }, qty: -qty * factor });
        }
        await require('./stockReservation.service').assertOutflowKeepsReserved(moves, { session, documentNo: adjustment.adjustmentNumber, verb: 'adjusted away' });

        // Booked on the adjustment's date (user decision A, 2026-10-24, the ERPNext way): dated today = now, an earlier
        // day = the end of that day, checked by the ledger against the stock on that date and every later date, and
        // obeying the period lock like a GRN or a transfer
        const postingAt = postingMomentOf(adjustment.adjustmentDate, now);
        // Quarantine bins, loaded once: a decrease there is checked against the returns holding the goods
        const quarantineBins = new Set((await mongoose.model('InventoryLocation').find({ locationType: 'quarantine' }).distinct('_id').session(session)).map(String));
        // Each line is one stock ledger movement (one key per line: an adjustment cannot post twice)
        for (let i = 0; i < adjustment.items.length; i++) {
          const item = adjustment.items[i];
          const qty = Number(item.adjustmentQty) || 0;
          if (!qty) continue;

          let stockId = null;
          let stockLocation = null;
          if (item.inventoryStock) {
            const chosen = await InventoryStock.findOne({ _id: item.inventoryStock, status: { $ne: 2 } }).select('_id location').session(session).lean();
            stockId = chosen ? chosen._id : null;
            stockLocation = chosen ? chosen.location : null;
          }
          if (!stockId) {
            // The row posting would use (same matching as GRN posting)
            const existing = await findStockRow({ ...item.toObject(), itemType: item.itemType || 'other' }, session).select('_id').lean();
            stockId = existing ? existing._id : null;
          }
          if (!stockId && qty < 0) {
            throw new ApiError(
              `Cannot decrease stock for item "${item.itemName}" - no stock record found`,
              HTTP_STATUS.BAD_REQUEST
            );
          }

          // Goods in quarantine that a purchase return still holds (to return / in retest) are not adjusted away: they are
          // kept, re-tested, scrapped or returned on the return (the same rule as a release or scrap transfer)
          if (stockId && qty < 0 && quarantineBins.size) {
            if (stockLocation === null) stockLocation = (await InventoryStock.findById(stockId).select('location').session(session).lean())?.location;
            if (stockLocation && quarantineBins.has(String(stockLocation))) {
              const row = await InventoryStock.findById(stockId).session(session).lean();
              await require('./stockTransfer.service').assertReleasable(row, -qty, session, 'scrap');
            }
          }

          // A row that does not exist yet is created by an increase (same matching as GRN posting)
          const { stock, transaction } = await postStockMovement(
            {
              stockId,
              item: item.item,
              itemType: item.itemType || 'other',
              itemModel: item.itemModel,
              itemCode: item.itemCode,
              itemName: item.itemName,
              specification: item.specification,
              location: item.location,
              locationName: item.locationName,
              batchNumber: item.batchNumber,
              unit: item.unit,
              // The line's unit against the row's unit (S4): a different unit needs its factor, else it is refused
              // ("+2 Ream" never lands as 2 sheets)
              uom: item.unit,
              conversionFactor: item.conversionFactor,
              qty,
              // An increase on an existing stock row comes in at that row's current rate (ADJ-04: not a rate typed
              // in); only an item with no stock row yet brings its own rate. A decrease leaves the rate.
              rate: qty > 0 && !stockId ? item.rate : undefined,
              transactionType: TRANSACTION_TYPE.ADJUSTMENT,
              referenceType: 'StockAdjustment',
              referenceId: adjustment._id,
              referenceNumber: adjustment.adjustmentNumber,
              idempotencyKey: `StockAdjustment:${adjustment._id}:line-${i}`,
              userId,
              postingDate: postingAt,
              remarks: `${adjustment.reasonCode}: ${item.remarks || adjustment.reasonDescription || ''}`,
            },
            session
          );

          adjustment.items[i].inventoryStock = stock._id;
          adjustment.items[i].transactionId = transaction._id;
          // The posted line shows the goods that really changed (a draft from before the row check may say otherwise)
          adjustment.items[i].set(identityOfRow(stock));
          // The posted line shows what was posted (ERPNext Stock Reconciliation sets current qty / rate on submit):
          // the lot's stock before and after this row in the ledger, the rate and value the ledger booked. The draft
          // carried estimates from the moment it was made (a receipt since moves both)
          adjustment.items[i].systemQty = round(Number(transaction.balanceBefore) || 0);
          adjustment.items[i].newQty = round(Number(transaction.balanceAfter) || 0);
          adjustment.items[i].rate = Number(transaction.rate) || 0;
          adjustment.items[i].value = round(Number(transaction.value) || 0);
        }
        adjustment.totalValue = round(adjustment.items.reduce((sum, item) => sum + (Number(item.value) || 0), 0));
        // Last guard (the rate moved between the check above and this posting): an adjustment nobody approved never
        // posts above the approval limit; the whole posting rolls back
        if (!adjustment.requiresApproval && adjustment.totalValue > (Number(adjustment.approvalThreshold) || 0) && Number(adjustment.approvalThreshold) > 0) {
          throw ApiError.badRequest(`${adjustment.adjustmentNumber} would post ₹${adjustment.totalValue.toLocaleString('en-IN')}, above the ₹${Number(adjustment.approvalThreshold).toLocaleString('en-IN')} approval limit. Post it again: it then goes for approval.`);
        }

        await adjustment.save({ session });
      });

      return this.getById(id);
    } finally {
      await session.endSession();
    }
  }

  /**
   * An adjustment approved on its own at submit (value within the limit) is priced again before it posts: when the
   * stock's rate has since taken it above the approval limit, it goes for approval instead of posting (the person
   * who submitted it never posts more than the limit without an approver). One an approver approved posts as approved.
   */
  async assertStillWithinAutoApproval(id, userId) {
    const adjustment = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } }).lean();
    if (!adjustment || adjustment.adjustmentStatus !== ADJUSTMENT_STATUS.APPROVED || adjustment.requiresApproval) return;
    const priced = await this.priceItems(adjustment.items);
    if (!priced.requiresApproval) return;
    await this._transition(id, [ADJUSTMENT_STATUS.APPROVED], {
      adjustmentStatus: ADJUSTMENT_STATUS.PENDING_APPROVAL,
      totalValue: priced.totalValue,
      requiresApproval: true,
      approvalThreshold: priced.approvalThreshold,
      approvedBy: null,
      approvedAt: null,
      updatedBy: userId,
    }, 'post', { requiresApproval: { $ne: true } });
    throw ApiError.badRequest(`${adjustment.adjustmentNumber} is now worth ₹${priced.totalValue.toLocaleString('en-IN')} at today's stock rate, above the ₹${priced.approvalThreshold.toLocaleString('en-IN')} approval limit: it was not posted and is sent for approval.`);
  }

  /**
   * Cancel adjustment (docstatus -> 2).
   *  - Not posted yet (draft, pending approval, approved, rejected): nothing changed in stock; it is just closed.
   *  - Posted: its ledger rows are reversed (reversal rows at the original rate; ledger rows are never edited),
   *    in one transaction. Refused when an increase it made is no longer in free stock (issued / used since).
   * @param {{ mayPost?: boolean }} options - mayPost false: the user lacks stockAdjustment_post (the route notes it),
   *   so a posted adjustment is not cancelled; checked on the status read in the transaction. Not given: the caller
   *   checked the right itself.
   */
  async cancel(id, userId, reason, { mayPost } = {}) {
    const adjustment = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } }).select('adjustmentNumber adjustmentStatus docstatus remarks').lean();

    if (!adjustment) {
      throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
    }
    if (adjustment.adjustmentStatus === ADJUSTMENT_STATUS.POSTED) return this.cancelPosted(id, userId, reason, { mayPost });
    if (CANCELLABLE_UNPOSTED.includes(adjustment.adjustmentStatus)) {
      assertTransition(docstatusOf(adjustment, 'StockAdjustment'), DOCSTATUS.CANCELLED, adjustment.adjustmentNumber);
    }

    await this._transition(
      id,
      CANCELLABLE_UNPOSTED,
      {
        adjustmentStatus: ADJUSTMENT_STATUS.CANCELLED,
        docstatus: DOCSTATUS.CANCELLED,
        remarks: reason ? `Cancelled: ${reason}` : adjustment.remarks,
        updatedBy: userId,
      },
      'cancel',
      docstatusFilter(DOCSTATUS.DRAFT)
    );

    return this.getById(id);
  }

  /** Cancel a posted adjustment: reverse its ledger rows (see cancel) */
  async cancelPosted(id, userId, reason, { mayPost } = {}) {
    const text = String(reason || '').trim();
    if (text.length < 5) {
      throw new ApiError('Give the reason for cancelling (at least 5 characters)', HTTP_STATUS.BAD_REQUEST);
    }
    const result = await withTransaction(async (session) => {
      const current = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } }).select('adjustmentNumber remarks docstatus adjustmentStatus').session(session).lean();
      if (!current) throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
      // Reversing posted stock needs the post right, decided on the status read here (never on one read before)
      if (mayPost === false && current.adjustmentStatus === ADJUSTMENT_STATUS.POSTED) {
        throw ApiError.forbidden(`${current.adjustmentNumber} is posted: cancelling it reverses its stock movements, which needs the "post adjustment" right.`);
      }
      assertTransition(docstatusOf(current, 'StockAdjustment'), DOCSTATUS.CANCELLED, current.adjustmentNumber);
      const adjustment = await this._transition(
        id,
        [ADJUSTMENT_STATUS.POSTED],
        {
          adjustmentStatus: ADJUSTMENT_STATUS.CANCELLED,
          docstatus: DOCSTATUS.CANCELLED,
          remarks: current.remarks ? `${current.remarks}\nCancelled: ${text}` : `Cancelled: ${text}`,
          updatedBy: userId,
        },
        'cancel',
        docstatusFilter(DOCSTATUS.SUBMITTED),
        session
      );
      // Cancelling an increase takes its goods out again: never the stock now kept for open Job Card MRs
      await require('./stockReservation.service').assertReversalKeepsReserved(
        { referenceType: 'StockAdjustment', referenceId: adjustment._id },
        { session, documentNo: adjustment.adjustmentNumber, verb: 'taken out by the cancel' }
      );
      try {
        const { reversed } = await reverseMovement(
          { referenceType: 'StockAdjustment', referenceId: adjustment._id },
          { reason: `${adjustment.adjustmentNumber} cancelled: ${text}`, userId },
          session
        );
        return { adjustmentNumber: adjustment.adjustmentNumber, reversed };
      } catch (error) {
        if (error.statusCode === 400 && /Not enough stock/.test(error.message)) {
          throw new ApiError(`${adjustment.adjustmentNumber} cannot be cancelled: ${error.message}. The stock it added was already issued or used.`, HTTP_STATUS.BAD_REQUEST);
        }
        throw error;
      }
    });
    const adjustment = await this.getById(id);
    return { ...adjustment, cancellation: result };
  }

  /**
   * Amend a cancelled adjustment: a draft copy <number>-1 (amendedFrom) with the same lines, re-priced from the
   * stock rows now (system quantity, rate, approval need), to correct and post again.
   */
  async amend(id, userId) {
    const original = await StockAdjustment.findOne({ _id: id, status: { $ne: 2 } });
    if (!original) throw new ApiError('Stock adjustment not found', HTTP_STATUS.NOT_FOUND);
    await assertAmendable(StockAdjustment, original);
    const lines = original.items.map((line) => {
      const { _id, transactionId, systemQty, newQty, value, ...rest } = line.toObject({ depopulate: true, virtuals: false });
      return rest;
    });
    const priced = await this.priceItems(lines);
    const amended = await withTransaction((session) => createAmendment(StockAdjustment, original, {
      ...priced,
      adjustmentStatus: ADJUSTMENT_STATUS.DRAFT,
      approvedBy: undefined,
      approvedAt: undefined,
      rejectedBy: undefined,
      rejectedAt: undefined,
      rejectionReason: undefined,
      postedToInventory: false,
      postedAt: undefined,
      postedBy: undefined,
      remarks: String(original.remarks || '').split('\n').filter((l) => !/^Cancelled: /.test(l)).join('\n') || undefined,
      createdBy: userId,
      updatedBy: userId,
    }, session));
    return this.getById(amended._id);
  }

  /**
   * Get pending approvals
   */
  async getPendingApprovals(query) {
    const { page, limit } = query;
    const filter = {
      status: { $ne: 2 },
      adjustmentStatus: ADJUSTMENT_STATUS.PENDING_APPROVAL,
    };

    const { skip, limit: limitNum } = paginate(page, limit);

    const [adjustments, total] = await Promise.all([
      StockAdjustment.find(filter)
        .populate('createdBy', 'name email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      StockAdjustment.countDocuments(filter),
    ]);

    return {
      data: adjustments,
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Get adjustments by audit
   */
  async getByAudit(auditId) {
    const adjustments = await StockAdjustment.find({
      inventoryAudit: auditId,
      status: { $ne: 2 },
    })
      .populate('createdBy', 'name email')
      .sort({ createdAt: -1 })
      .lean();

    return adjustments;
  }

  /**
   * Get adjustment summary by reason code
   */
  async getSummaryByReason(fromDate, toDate) {
    const matchStage = {
      status: { $ne: 2 },
      adjustmentStatus: ADJUSTMENT_STATUS.POSTED,
    };

    if (fromDate || toDate) {
      matchStage.adjustmentDate = {};
      if (fromDate) matchStage.adjustmentDate.$gte = dayStart(fromDate);
      if (toDate) matchStage.adjustmentDate.$lte = dayEnd(toDate); // the whole last day in India
    }

    const summary = await StockAdjustment.aggregate([
      { $match: matchStage },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$reasonCode',
          count: { $sum: 1 },
          totalIncreaseQty: {
            $sum: {
              $cond: [{ $gt: ['$items.adjustmentQty', 0] }, '$items.adjustmentQty', 0],
            },
          },
          totalDecreaseQty: {
            $sum: {
              $cond: [{ $lt: ['$items.adjustmentQty', 0] }, '$items.adjustmentQty', 0],
            },
          },
          totalValue: { $sum: '$items.value' },
        },
      },
      { $sort: { count: -1 } },
    ]);

    return summary;
  }

  /** Stock adjustment list status buttons: documents per adjustmentStatus (one $group; soft-deleted ones never) */
  async counts() {
    return require('./listCounts').statusCounts(StockAdjustment, 'adjustmentStatus');
  }
}

module.exports = new StockAdjustmentService();
