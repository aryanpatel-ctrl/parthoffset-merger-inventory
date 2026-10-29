const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const InventoryStock = require('../models').InventoryStock;
const InventoryTransaction = require('../models').InventoryTransaction;
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const withTransaction = require('../../../core/utils/withTransaction');
const stockLedger = require('./stockLedger.service');
const { STATUS } = require('../../../core/config/constants');

const { num, round, EPS } = require('./shared');
/** availableQty follows quantity / reservedQty (the save hook does not run on updates) */
const AVAILABLE_STAGE = {
  $set: { availableQty: { $max: [0, { $subtract: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$reservedQty', 0] }] }] } },
};

/**
 * Inventory Stock Service
 * Stock rows and reservations. Quantities only change through the stock ledger
 * (stockLedger.service postStockMovement / reverseMovement); this service never sets them directly.
 */
class InventoryStockService extends BaseService {
  constructor() {
    super(InventoryStock, 'InventoryStock', {
      searchFields: ['itemName', 'itemCode', 'specification', 'batchNumber'],
      defaultPopulate: [
        { path: 'location', select: 'locationCode fullName warehouse' },
      ],
    });
  }

  /**
   * Stock rows (one per item + bin + batch). ?itemType= narrows to one type ('ink' covers ink and chemical, they
   * share the InkAndChemical master); ?zero=hide leaves out the rows that hold nothing.
   * Each row also carries itemTotal: what the item holds in all bins and batches together.
   */
  async getAll(query = {}, options = {}) {
    const clauses = [];
    if (query.itemType && query.itemType !== 'all') clauses.push({ itemType: query.itemType });
    if (query.zero === 'hide') clauses.push({ quantity: { $ne: 0 } });
    if (clauses.length) {
      let existingFilter = {};
      if (query.filter) {
        try {
          existingFilter = typeof query.filter === 'string' ? JSON.parse(query.filter) : query.filter;
        } catch (e) {
          // Invalid JSON, ignore
        }
      }
      if (existingFilter && Object.keys(existingFilter).length) clauses.unshift(existingFilter);
      query.filter = JSON.stringify(clauses.length === 1 ? clauses[0] : { $and: clauses });
    }

    // Reserved / available on each row are DERIVED from the open Job Card MRs (S3), never the stored counter
    const result = await super.getAll(query, options);
    if (Array.isArray(result?.data)) {
      result.data = await require('./stockReservation.service').decorateRows(result.data);
      result.data = await this.withItemTotals(result.data);
    }
    return result;
  }

  /** One key per item: its master id, or type + name for a row saved without one */
  itemKeyOf(row) {
    const id = row.item?._id || row.item;
    return id ? `id:${id}` : `name:${row.itemType}|${String(row.itemName || '').trim().toLowerCase()}`;
  }

  /** rows + itemTotal (the item's quantity in every bin and batch, live rows only) */
  async withItemTotals(rows) {
    if (!rows.length) return rows;
    const ids = [...new Set(rows.map((r) => r.item?._id || r.item).filter(Boolean).map(String))];
    const named = rows.filter((r) => !(r.item?._id || r.item)).map((r) => ({ itemType: r.itemType, itemName: r.itemName }));
    const or = [];
    if (ids.length) or.push({ item: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) } });
    named.forEach((n) => or.push({ item: null, itemType: n.itemType, itemName: n.itemName }));
    const all = await this.model.find({ status: 1, $or: or }).select('item itemType itemName quantity').lean();
    const totals = new Map();
    all.forEach((r) => totals.set(this.itemKeyOf(r), round((totals.get(this.itemKeyOf(r)) || 0) + num(r.quantity))));
    return rows.map((r) => ({ ...r, itemTotal: totals.get(this.itemKeyOf(r)) ?? num(r.quantity) }));
  }

  /**
   * Stock in (e.g. from GRN) through the stock ledger. Creates the stock row when there is none.
   * @returns {Promise<Object>} the stock row after the movement
   */
  async addStock(data, userId, session = null) {
    const { stock } = await stockLedger.postStockMovement(
      {
        ...data,
        qty: num(data.quantity),
        transactionType: data.transactionType || 'grn',
        userId,
      },
      session
    );
    return stock;
  }

  /**
   * Stock out (e.g. for material issue) through the stock ledger; only free (not reserved) stock can go
   * @returns {Promise<Object>} the stock row after the movement
   */
  async deductStock(data, userId, session = null) {
    const { stock } = await stockLedger.postStockMovement(
      {
        ...data,
        qty: -num(data.quantity),
        transactionType: data.transactionType || 'issue',
        userId,
      },
      session
    );
    return stock;
  }

  /**
   * Setting a quantity directly is not allowed (STK-03): it had no document behind it. A change of quantity
   * is a Stock Adjustment (approved, then posted through the ledger).
   */
  async adjustStock() {
    throw ApiError.badRequest(
      'Stock quantity cannot be set directly. Create a Stock Adjustment (Inventory → Stock Adjustment); once approved and posted it changes the stock and is recorded in the stock ledger.'
    );
  }

  /**
   * Reserve stock (for approved MRs): one conditional write, only while enough is free
   */
  async reserveStock(stockId, quantity, userId) {
    const qty = round(num(quantity));
    if (qty <= 0) throw ApiError.badRequest('Quantity to reserve must be more than zero');
    const stockEntry = await this.model.findOneAndUpdate(
      {
        _id: stockId,
        status: { $ne: STATUS.DELETED },
        $expr: { $gte: [{ $subtract: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$reservedQty', 0] }] }, qty - EPS] },
      },
      [{ $set: { reservedQty: { $round: [{ $add: [{ $ifNull: ['$reservedQty', 0] }, qty] }, 6] }, updatedBy: userId } }, AVAILABLE_STAGE],
      { new: true }
    );
    if (!stockEntry) {
      const current = await this.model.findOne({ _id: stockId, status: { $ne: STATUS.DELETED } }).lean();
      if (!current) throw ApiError.notFound('Stock entry not found');
      throw ApiError.badRequest(
        `Insufficient available stock. Available: ${round(Math.max(0, num(current.quantity) - num(current.reservedQty)))}, Requested: ${qty}`
      );
    }

    logger.info('Stock reserved', { stockId: stockEntry._id, quantity: qty, userId });
    return stockEntry;
  }

  /**
   * Release reserved stock (one atomic write; never below zero)
   */
  async releaseReservedStock(stockId, quantity, userId) {
    const qty = round(num(quantity));
    const stockEntry = await this.model.findOneAndUpdate(
      { _id: stockId, status: { $ne: STATUS.DELETED } },
      [{ $set: { reservedQty: { $max: [0, { $round: [{ $subtract: [{ $ifNull: ['$reservedQty', 0] }, qty] }, 6] }] }, updatedBy: userId } }, AVAILABLE_STAGE],
      { new: true }
    );
    if (!stockEntry) throw ApiError.notFound('Stock entry not found');

    logger.info('Reserved stock released', { stockId: stockEntry._id, quantity: qty, userId });
    return stockEntry;
  }

  // ------------------------------------------------------------------ ledger checks

  /** Every stock row against its ledger; a report only (nothing is changed) */
  async reconcile() {
    return stockLedger.reconcile();
  }

  /**
   * Goods held in quarantine (#48): every row in a quarantine bin with stock, with how long it has been there (since
   * its last inflow) and what put it there (the ledger reference). A receipt's rejected goods sit under "QC-<GRN no>"
   * (since 2026-10-29); supplierLot is the supplier's lot of those goods, from the GRN line (null for other rows).
   */
  async getQuarantine() {
    const bins = await mongoose.model('InventoryLocation').find({ locationType: 'quarantine', status: { $ne: 2 } }).select('_id fullName').lean();
    if (!bins.length) return { rows: [], totalQty: 0, totalValue: 0 };
    const rows = await this.model.find({ location: { $in: bins.map((b) => b._id) }, quantity: { $gt: 0 }, status: { $ne: 2 } }).sort({ updatedAt: 1 }).lean();
    const InventoryTransaction = mongoose.model('InventoryTransaction');
    // Batched: the last inflow of every row (one aggregate) and the returns holding them (two queries), not per row
    const lastIns = await InventoryTransaction.aggregate([
      { $match: { inventoryStock: { $in: rows.map((r) => r._id) }, quantity: { $gt: 0 }, isCancelled: { $ne: true } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: '$inventoryStock', referenceType: { $first: '$referenceType' }, referenceNumber: { $first: '$referenceNumber' }, referenceId: { $first: '$referenceId' }, transactionDate: { $first: '$transactionDate' }, movementType: { $first: '$movementType' }, remarks: { $first: '$remarks' } } },
    ]);
    const lastOf = new Map(lastIns.map((t) => [String(t._id), t]));
    const holds = await require('./stockTransfer.service').returnsHoldingMany(rows);
    // The supplier lot of the "QC-<GRN no>" rows: one query for the page (the GRN number is in the batch)
    const qcGrnNo = (row) => /^QC-(.+)$/.exec(String(row.batchNumber || ''))?.[1] || null;
    const numbers = [...new Set(rows.map(qcGrnNo).filter(Boolean))];
    const grns = numbers.length
      ? new Map((await mongoose.model('GRN').find({ grnNumber: { $in: numbers } }).select('grnNumber items.item items.itemName items.batchNumber items.quarantineBatch').lean()).map((g) => [g.grnNumber, g]))
      : new Map();
    const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    const lotOf = (row) => {
      const grn = grns.get(qcGrnNo(row));
      const lots = (grn?.items || [])
        .filter((l) => l.quarantineBatch === row.batchNumber && (row.item ? String(l.item || '') === String(row.item) : sameName(l.itemName, row.itemName)))
        .map((l) => l.batchNumber).filter(Boolean);
      return lots.length ? [...new Set(lots)].join(', ') : null;
    };
    const out = [];
    rows.forEach((row, index) => {
      const last = lastOf.get(String(row._id));
      const since = last?.transactionDate || row.lastInDate || row.updatedAt;
      // Goods an open purchase return holds (to return / in retest): reviewed on the return, not released here
      const heldBy = holds[index] || [];
      const held = heldBy.reduce((t, r) => t + r.qty, 0);
      out.push({
        stockId: row._id, itemType: row.itemType, item: row.item, itemName: row.itemName, batchNumber: row.batchNumber || null, supplierLot: lotOf(row), unit: row.unit,
        quantity: row.quantity, rate: row.rate, value: Math.round((row.quantity * (row.rate || 0)) * 100) / 100,
        // A "now" page: the bin's name now (the bin master), the name stored on the stock row only when the bin is gone
        location: row.location, locationName: bins.find((b) => String(b._id) === String(row.location))?.fullName || row.locationName,
        since, ageDays: since ? Math.floor((Date.now() - new Date(since).getTime()) / 864e5) : null,
        source: last ? { type: last.referenceType, number: last.referenceNumber, id: last.referenceId, movementType: last.movementType, remarks: last.remarks } : null,
        heldBy,
        releasable: Math.max(0, Math.round((row.quantity - held) * 1e6) / 1e6),
      });
    });
    return { rows: out, totalQty: out.reduce((t, r) => t + r.quantity, 0), totalValue: Math.round(out.reduce((t, r) => t + r.value, 0) * 100) / 100 };
  }

  /** Daily check that every stock row equals its ledger total (#67); the last result is kept for the dashboard */
  async runIntegrityCheck() {
    const result = await stockLedger.reconcile();
    const mismatches = Array.isArray(result?.mismatches) ? result.mismatches : Array.isArray(result) ? result : (result?.rows || []);
    this.lastIntegrity = { at: new Date(), mismatchCount: mismatches.length, mismatches: mismatches.slice(0, 50) };
    if (mismatches.length) logger.warn('Stock integrity: rows differ from the ledger', { count: mismatches.length });
    return this.lastIntegrity;
  }

  getIntegrity() {
    return this.lastIntegrity || { at: null, mismatchCount: null, mismatches: [] };
  }

  startIntegrityScheduler() {
    if (this.integrityTimer || process.env.STOCK_INTEGRITY_CHECK === 'false') return;
    const run = () => this.runIntegrityCheck().catch((error) => logger.error('Stock integrity check failed', { error: error.message }));
    this.integrityTimer = setInterval(run, 24 * 60 * 60 * 1000);
    this.integrityTimer.unref();
    setTimeout(run, 2 * 60 * 1000).unref();
  }

  /** Explicit repair of one row: its quantity is set to what its ledger says */
  async rebuildBalance(stockId, userId) {
    return stockLedger.rebuildBalance(stockId, { userId });
  }

  /**
   * Get low stock items (with pagination support)
   */
  async getLowStockItems(query = {}) {
    const { parsePagination, buildPaginationResponse } = require('../../../core/utils/pagination');
    const { page, limit, skip } = parsePagination(query);

    const lowStockQuery = {
      status: 1,
      $expr: {
        $and: [
          { $ne: ['$minLevel', null] },
          { $gt: ['$minLevel', 0] },
          { $lte: ['$quantity', '$minLevel'] },
        ],
      },
    };

    const [data, total] = await Promise.all([
      this.model.find(lowStockQuery)
        .populate('location', 'locationCode fullName')
        .sort({ quantity: 1 }) // Show lowest stock first
        .skip(skip)
        .limit(limit)
        .lean(),
      this.model.countDocuments(lowStockQuery),
    ]);

    return {
      data,
      pagination: buildPaginationResponse(total, page, limit),
    };
  }

  /**
   * Get stock by item (all locations/batches)
   * Tries multiple matching strategies:
   * 1. By item ObjectId (exact match)
   * 2. By itemName containing GSM value (for paper)
   * 3. By itemName (case-insensitive partial match)
   */
  async getStockByItem(itemId, itemType) {
    // First try by ObjectId
    let results = await this.model.find({
      item: itemId,
      itemType,
      status: { $ne: 2 },
    }).populate('location', 'locationCode fullName warehouse');

    // If no results found by ObjectId, try to match by itemName
    // This handles cases where stock was created without item ObjectId reference
    if (!results || results.length === 0) {
      try {
        if (itemType === 'paper') {
          const Paper = require('../../master/models').Paper;
          const paper = await Paper.findById(itemId);
          if (paper) {
            // Try to match by GSM (most reliable identifier)
            if (paper.gsm) {
              // Whole number only: 70 GSM must not also match "170 GSM" (or "70.5 GSM")
              const gsmPattern = `(^|[^0-9.])${String(paper.gsm).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*GSM\\b`;
              results = await this.model.find({
                itemName: { $regex: new RegExp(gsmPattern, 'i') },
                itemType: 'paper',
                status: { $ne: 2 },
              }).populate('location', 'locationCode fullName warehouse');

              // Further filter by size if we have multiple matches
              if (results.length > 1 && paper.sizeLength && paper.sizeWidth) {
                const sizeFiltered = results.filter(r =>
                  r.itemName && (
                    r.itemName.includes(paper.sizeLength) ||
                    r.itemName.includes(paper.sizeWidth)
                  )
                );
                if (sizeFiltered.length > 0) {
                  results = sizeFiltered;
                }
              }
            }
          }
        } else if (itemType === 'ink') {
          const InkAndChemical = require('../../master/models').InkAndChemical;
          const ink = await InkAndChemical.findById(itemId);
          if (ink) {
            const itemName = ink.materialName || ink.PANTONENAME || ink.name;
            if (itemName) {
              // Try exact match first
              results = await this.model.find({
                itemName: { $regex: new RegExp(`^${itemName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
                itemType: 'ink',
                status: { $ne: 2 },
              }).populate('location', 'locationCode fullName warehouse');

              // Fall back to partial match
              if (!results || results.length === 0) {
                results = await this.model.find({
                  itemName: { $regex: new RegExp(itemName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') },
                  itemType: 'ink',
                  status: { $ne: 2 },
                }).populate('location', 'locationCode fullName warehouse');
              }
            }
          }
        }
      } catch (error) {
        console.error('Error in fallback itemName lookup:', error);
      }
    }

    // Reserved / available per lot derived from the open Job Card MRs (S3)
    return require('./stockReservation.service').decorateRows(results || []);
  }

  /**
   * Get stock summary KPI stats for dashboard cards
   */
  async getStockSummary(itemType = null) {
    const match = { status: 1 };
    if (itemType) {
      match.itemType = itemType;
    }

    // Live rows, counted per item (an item in two bins or batches is one item)
    const stocks = await this.model.find(match).select('item itemType itemName location expiryDate quantity value rate minLevel reorderLevel').lean();
    // On hand = usable stock, the rule of the item list (stockItems summarise): a row in a held bin (quarantine,
    // scrap, at a vendor, in transit) or an expired lot is not counted, so an item with nothing usable is out of stock
    // (and one with little usable stock is low) whatever sits in quarantine
    const reservation = require('./stockReservation.service');
    const held = new Set((await reservation.heldLocationIds()).map(String));
    const items = new Map();
    stocks.forEach((s) => {
      const key = this.itemKeyOf(s);
      const it = items.get(key) || { qty: 0, min: 0 };
      const usable = !(s.location && held.has(String(s.location))) && !reservation.isExpired(s);
      if (usable) it.qty = round(it.qty + num(s.quantity));
      it.min = Math.max(it.min, num(s.minLevel || s.reorderLevel));
      items.set(key, it);
    });
    const list = [...items.values()];
    const totalItems = list.filter((it) => it.qty > EPS).length;
    // Value: every live row, as before (the item list's value counts them too)
    const totalValue = round(stocks.reduce((sum, s) => sum + num(s.value ?? num(s.quantity) * num(s.rate)), 0));
    // An item that has stock rows but nothing usable in any of them
    const outOfStockCount = list.filter((it) => it.qty <= EPS).length;
    const lowStockCount = list.filter((it) => it.qty > EPS && it.min > 0 && it.qty <= it.min).length;

    return {
      totalItems,
      totalValue,
      lowStockCount,
      outOfStockCount,
    };
  }

  /**
   * Get stock grouped by item (for detailed reports)
   */
  async getStockGroupedByItem(itemType = null) {
    const match = { status: { $ne: 2 } };
    if (itemType) {
      match.itemType = itemType;
    }

    const groups = await this.model.aggregate([
      { $match: match },
      {
        $group: {
          _id: {
            itemType: '$itemType',
            item: '$item',
            itemName: '$itemName',
          },
          totalQuantity: { $sum: '$quantity' },
          totalValue: { $sum: '$value' },
          locations: { $addToSet: '$locationName' },
        },
      },
      { $sort: { '_id.itemName': 1 } },
    ]);
    // Reserved / available per item derived from the open Job Card MRs (S3), not from stored counters
    const reservation = require('./stockReservation.service');
    const { items } = await reservation.allocate(groups.map((g) => reservation.keyOf(g._id)));
    return groups.map((g) => {
      const item = items.get(reservation.keyOf(g._id)) || { reserved: 0, free: 0, holders: [] };
      return { ...g, totalReserved: item.reserved, totalAvailable: item.free, reservedFor: item.holders };
    });
  }

  /**
   * Get transactions for a stock entry
   */
  async getTransactions(stockId, limit = 50) {
    return InventoryTransaction.find({
      inventoryStock: stockId,
    })
      .sort({ transactionDate: -1 })
      .limit(limit)
      .populate('transactionBy', 'userName name');
  }

  // =====================================================================
  // JOB WORK RESERVATION SYSTEM (Phase 2)
  // These methods implement proper stock reservation for job work flow
  // =====================================================================

  /**
   * Reserve stock for a job card (called from Material Issue confirm)
   * Does NOT deduct quantity - only marks as reserved for the job card
   *
   * @param {Object} data - { stockId, jobCardId, materialIssueId, quantity }
   * @param {String} userId - User performing the action
   * @returns {Object} Updated stock entry
   */
  async reserveForJobCard(data, userId) {
    const {
      stockId,
      jobCardId,
      materialIssueId,
      quantity,
    } = data;
    const qty = round(num(quantity));
    if (qty <= 0) throw ApiError.badRequest('Quantity to reserve must be more than zero');

    const stock = await withTransaction(async (session) => {
      // Total reserved goes up only while enough is free (one conditional write)
      const reserved = await this.model.findOneAndUpdate(
        {
          _id: stockId,
          status: { $ne: STATUS.DELETED },
          $expr: { $gte: [{ $subtract: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$reservedQty', 0] }] }, qty - EPS] },
        },
        [{ $set: { reservedQty: { $round: [{ $add: [{ $ifNull: ['$reservedQty', 0] }, qty] }, 6] }, updatedBy: userId } }, AVAILABLE_STAGE],
        { new: true, session }
      );
      if (!reserved) {
        const current = await this.model.findOne({ _id: stockId, status: { $ne: STATUS.DELETED } }).session(session).lean();
        if (!current) throw ApiError.notFound('Stock entry not found');
        throw ApiError.badRequest(
          `Insufficient stock for reservation. Available: ${round(Math.max(0, num(current.quantity) - num(current.reservedQty)))}, Requested: ${qty}`
        );
      }

      // Per job card: add to its reservation, or start one
      const added = await this.model.updateOne(
        { _id: stockId, 'jobCardReservations.jobCard': jobCardId },
        {
          $inc: { 'jobCardReservations.$.reservedQty': qty },
          ...(materialIssueId ? { $set: { 'jobCardReservations.$.materialIssue': materialIssueId } } : {}),
        },
        { session }
      );
      if (!added.matchedCount) {
        await this.model.updateOne(
          { _id: stockId },
          { $push: { jobCardReservations: { jobCard: jobCardId, materialIssue: materialIssueId, reservedQty: qty, sentQty: 0, reservedAt: new Date() } } },
          { session }
        );
      }
      return this.model.findById(stockId).session(session);
    });

    logger.info('Stock reserved for job card', {
      stockId: stock._id,
      itemName: stock.itemName,
      jobCardId,
      materialIssueId,
      quantity: qty,
      newReservedQty: stock.reservedQty,
      userId,
    });

    return stock;
  }

  /**
   * Release reservation and deduct stock (called from Job Work Outward Send)
   * This is the ONLY place stock is deducted for job work flow
   *
   * @param {Object} data - { stockId, jobCardId, challanId, quantity, vendorId, vendorName }
   * @param {String} userId - User performing the action
   * @returns {Object} Updated stock entry
   */
  async releaseAndDeductForJobWork(data, userId, session = null) {
    if (!session) return withTransaction((s) => this.releaseAndDeductForJobWork(data, userId, s));
    const {
      stockId,
      jobCardId,
      challanId,
      challanNumber,
      lineKey,
      quantity,
      vendorId,
      vendorName,
    } = data;
    const qty = round(num(quantity));

    const stock = await this.model.findOne({ _id: stockId, status: { $ne: STATUS.DELETED } }).session(session).lean();
    if (!stock) {
      throw ApiError.notFound('Stock entry not found');
    }

    // Find reservation for this job card
    const reservation = (stock.jobCardReservations || []).find(
      r => r.jobCard && r.jobCard.toString() === jobCardId.toString()
    );
    if (!reservation) {
      throw ApiError.badRequest('No reservation found for this job card');
    }

    const availableFromReservation = round(num(reservation.reservedQty) - num(reservation.sentQty));
    if (availableFromReservation + EPS < qty) {
      throw ApiError.badRequest(
        `Cannot send more than reserved. Available: ${availableFromReservation}, Requested: ${qty}`
      );
    }

    // Reservation bookkeeping: the job card's sent qty goes up (only while it still has room) and the
    // quantity is shown "at vendor". Same transaction as the ledger movement below.
    const marked = await this.model.updateOne(
      { _id: stock._id },
      {
        $inc: { 'jobCardReservations.$[r].sentQty': qty },
        $push: {
          locationBreakdown: {
            locationType: 'at_vendor',
            vendorId,
            vendorName: vendorName || 'Unknown Vendor',
            quantity: qty,
            challanRef: challanId,
          },
        },
        $set: { updatedBy: userId },
      },
      { arrayFilters: [{ 'r._id': reservation._id, 'r.sentQty': reservation.sentQty === undefined ? null : reservation.sentQty }], session }
    );
    if (!marked.modifiedCount) {
      throw ApiError.conflict(`The reservation of ${stock.itemName} changed in the meantime. Try again.`);
    }

    // Quantity and reservedQty both go down by what is sent (reserved stock is consumed)
    const { stock: after } = await stockLedger.postStockMovement(
      {
        stockId: stock._id,
        itemName: stock.itemName,
        qty: -qty,
        consumeReserved: qty,
        transactionType: 'job_work_out',
        referenceType: 'JobWorkChallan',
        referenceId: challanId,
        referenceNumber: challanNumber,
        idempotencyKey: `JobWorkChallan:${challanId}:out:${lineKey || `stock-${stock._id}`}`,
        userId,
        remarks: `Sent to vendor: ${vendorName || 'Unknown'} for job work`,
      },
      session
    );

    logger.info('Stock released and deducted for job work', {
      stockId: stock._id,
      itemName: stock.itemName,
      jobCardId,
      challanId,
      quantity: qty,
      vendorName,
      balanceBefore: round(after.quantity + qty),
      balanceAfter: after.quantity,
      userId,
    });

    return after;
  }

  /**
   * Add stock back from job work inward (only good qty)
   * Called when materials are received back from vendor
   *
   * @param {Object} data - { stockId, challanId, challanNumber, lineKey, goodQty, rejectedQty, shortageQty, vendorId }
   * @param {String} userId - User performing the action
   * @param {ClientSession} [session] - Optional transaction (the caller's), so everything commits or aborts together
   * @returns {Object} Updated stock entry
   */
  async addFromJobWorkInward(data, userId, session = null) {
    if (!session) return withTransaction((s) => this.addFromJobWorkInward(data, userId, s));
    const {
      stockId,
      challanId,
      challanNumber,
      lineKey,
      goodQty,
      rejectedQty = 0,
      shortageQty = 0,
      vendorId,
    } = data;

    // Good qty back into the same row, at its current rate
    const { stock } = await stockLedger.postStockMovement(
      {
        stockId,
        qty: goodQty,
        transactionType: 'job_work_in',
        referenceType: 'JobWorkChallan',
        referenceId: challanId,
        referenceNumber: challanNumber,
        idempotencyKey: `JobWorkChallan:${challanId}:in:${lineKey || `stock-${stockId}`}`,
        userId,
        remarks: `Received from job work. Good: ${goodQty}, Rejected: ${rejectedQty}, Shortage: ${shortageQty}`,
      },
      session
    );

    // No longer "at vendor" for this challan
    if (vendorId && challanId) {
      const row = await this.model.findById(stock._id).select('locationBreakdown').session(session).lean();
      const entry = (row.locationBreakdown || []).find(
        (l) => l.vendorId?.toString() === vendorId?.toString() && l.challanRef?.toString() === challanId?.toString()
      );
      if (entry) {
        await this.model.updateOne({ _id: stock._id }, { $pull: { locationBreakdown: { _id: entry._id } } }, { session });
      }
    }

    logger.info('Stock added from job work inward', {
      stockId: stock._id,
      itemName: stock.itemName,
      challanId,
      goodQty,
      rejectedQty,
      shortageQty,
      balanceBefore: round(stock.quantity - num(goodQty)),
      balanceAfter: stock.quantity,
      userId,
    });

    return stock;
  }

  /**
   * Get available qty for job work for a specific job card
   * Returns all stock items that have reservations for the given job card
   *
   * @param {String} jobCardId - Job card ObjectId
   * @returns {Array} Stock items with available quantities
   */
  async getAvailableForJobWork(jobCardId) {
    const stocks = await this.model.find({
      'jobCardReservations.jobCard': jobCardId,
      status: { $ne: 2 },
    });

    return stocks.map(stock => {
      const reservation = stock.jobCardReservations.find(
        r => r.jobCard && r.jobCard.toString() === jobCardId.toString()
      );
      const reservedQty = reservation?.reservedQty || 0;
      const sentQty = reservation?.sentQty || 0;
      const availableQty = Math.max(0, reservedQty - sentQty);

      return {
        stockId: stock._id,
        itemType: stock.itemType,
        item: stock.item,
        itemCode: stock.itemCode,
        itemName: stock.itemName,
        specification: stock.specification,
        unit: stock.unit,
        location: stock.location,
        locationName: stock.locationName,
        batchNumber: stock.batchNumber,
        rate: stock.rate,
        reservedQty,
        sentQty,
        availableQty,
        materialIssueId: reservation?.materialIssue,
      };
    }).filter(item => item.availableQty > 0);
  }

  /**
   * Release reservation without deducting (called when material is returned)
   * This restores stock availability without changing actual quantity
   *
   * @param {Object} data - { stockId, jobCardId, quantity }
   * @param {String} userId - User performing the action
   * @returns {Object} Updated stock entry
   */
  async releaseJobCardReservation(data, userId) {
    const {
      stockId,
      jobCardId,
      quantity,
    } = data;

    const outcome = await withTransaction(async (session) => {
      const stock = await this.model.findOne({ _id: stockId, status: { $ne: STATUS.DELETED } }).session(session).lean();
      if (!stock) {
        throw ApiError.notFound('Stock entry not found');
      }

      const reservation = (stock.jobCardReservations || []).find(
        r => r.jobCard && r.jobCard.toString() === jobCardId.toString()
      );
      if (!reservation) {
        throw ApiError.badRequest('No reservation found for this job card');
      }

      const releaseQty = round(Math.min(num(quantity), num(reservation.reservedQty) - num(reservation.sentQty)));
      if (releaseQty <= 0) {
        return { stock, releaseQty: 0 };
      }

      // The job card's reservation and the row's total go down together; a reservation at zero is removed
      const reservedLeft = round(num(reservation.reservedQty) - releaseQty);
      const reservationUpdate = reservedLeft <= EPS
        ? { $pull: { jobCardReservations: { _id: reservation._id } } }
        : { $set: { 'jobCardReservations.$[r].reservedQty': reservedLeft } };
      const changed = await this.model.updateOne(
        { _id: stock._id, jobCardReservations: { $elemMatch: { _id: reservation._id, reservedQty: reservation.reservedQty } } },
        reservationUpdate,
        { ...(reservedLeft <= EPS ? {} : { arrayFilters: [{ 'r._id': reservation._id }] }), session }
      );
      if (!changed.modifiedCount) {
        throw ApiError.conflict(`The reservation of ${stock.itemName} changed in the meantime. Try again.`);
      }
      const updated = await this.model.findOneAndUpdate(
        { _id: stock._id },
        [{ $set: { reservedQty: { $max: [0, { $round: [{ $subtract: [{ $ifNull: ['$reservedQty', 0] }, releaseQty] }, 6] }] }, updatedBy: userId } }, AVAILABLE_STAGE],
        { new: true, session }
      );
      return { stock: updated, releaseQty };
    });

    if (outcome.releaseQty <= 0) {
      logger.info('No reservation to release', { stockId, jobCardId });
      return outcome.stock;
    }

    logger.info('Job card reservation released', {
      stockId: outcome.stock._id,
      itemName: outcome.stock.itemName,
      jobCardId,
      releaseQty: outcome.releaseQty,
      newReservedQty: outcome.stock.reservedQty,
      userId,
    });

    return outcome.stock;
  }
}

module.exports = new InventoryStockService();
