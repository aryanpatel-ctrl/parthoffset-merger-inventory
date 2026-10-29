const mongoose = require('mongoose');
const InventoryStock = require('../models/inventoryStock.model');
const InventoryTransaction = require('../models/inventoryTransaction.model');
const InventoryLocation = require('../models/inventoryLocation.model');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const withTransaction = require('../../../core/utils/withTransaction');
const { STATUS } = require('../../../core/config/constants');

/**
 * Stock ledger: the ONLY way stock quantities change.
 *
 * Every movement writes one InventoryTransaction row and changes the InventoryStock row with one atomic
 * update. The stock row's quantity is a cache of its ledger rows: reconcile() compares the two and
 * rebuildBalance() recomputes one row from its ledger.
 *
 * Rules
 * - Out: only from FREE stock (quantity − reservedQty), else 400 "Not enough stock of …". Never clamped.
 *   reservedQty is only the Job Work reservation counter (inventoryStock reserveForJobCard), 0 everywhere else: it
 *   is NOT what open Job Card MRs reserve. Those reservations are derived (stockReservation.allocate) and every
 *   outflow document checks them itself, in its transaction, before posting (assertOutflowKeepsReserved).
 *   This guard only keeps a row from going below zero (or below a Job Work reservation).
 * - In: creates the stock row when there is none (same item / location / batch matching as GRN posting).
 * - Rate: moving average on inflows that carry a rate; outflows keep the rate.
 * - Idempotency: a movement with an idempotencyKey that is already in the ledger is not posted again;
 *   the existing row is returned.
 * - Ledger rows are never edited or deleted. A reversal marks the original isCancelled and adds a row with
 *   the negated quantity at the original rate (also isCancelled, reversalOf = original). The one exception is the
 *   running balance of a back-dated posting's LATER rows (below).
 * - Posting date (ERPNext posting date + time, user decision 2026-10-24): a movement is booked on its document's
 *   date (stockDates.postingMomentOf: dated today = now, an earlier day = the end of that day). The ledger order is
 *   transactionDate, then createdAt, then _id. A back-dated movement (rows of the same lot were posted at a later
 *   moment) is checked against the lot's stock AT its date and at EVERY later row: refused when any point would go
 *   negative (ERPNext's negative-stock check). After it is written, the later rows' running balances
 *   (balanceBefore / balanceAfter) are recomputed in the same transaction.
 *   Valuation of the later rows is NOT recomputed (SAP moving-average style): an outflow posted after the back-dated
 *   date keeps the rate and value it was posted at, so the issue costs already charged to Job Cards stay frozen.
 *   A back-dated inflow with a rate is averaged into the lot's CURRENT rate (what the next outflow will take).
 *   ERPNext would repost the later rows' valuation; we deliberately do not.
 * - Balance = the stock row's opening row (if any) + every later row. Cancelled rows still count: an
 *   original and its reversal add up to zero, and a reversal of a row from before the opening is a real
 *   change since the opening.
 */

const { EPS, num, round, isSet, idOf } = require('./shared');
const { postingMomentOf } = require('./stockDates');

const { normalizeUom, sameUom } = require('./uom');
const MOVEMENT_OF = { grn: 'receipt', issue: 'issue', return: 'issue_return', adjustment: 'adjustment', job_work_out: 'job_work_out', job_work_in: 'job_work_in', transfer: 'transfer', opening: 'opening' };

/**
 * One balance row per item + location (bin) + batch: by the master item when known (the live rows carry a partial
 * unique index on exactly that), else by type + name.
 */
const identityQuery = (identity) => {
  const query = {
    location: identity.location || null,
    batchNumber: identity.batchNumber || null,
    status: { $ne: STATUS.DELETED },
  };
  if (identity.item) {
    query.item = identity.item?._id || identity.item;
  } else {
    query.item = null;
    query.itemName = identity.itemName;
    query.itemType = identity.itemType || 'other';
  }
  return query;
};

/** Stock postings dated before this are refused (#39), unless the user may back-date stock */
let lockCache = { at: 0, value: null };
const lockedBefore = async (session) => {
  if (Date.now() - lockCache.at < 30 * 1000) return lockCache.value;
  const row = await mongoose.model('InventorySettings').findOne({ settingKey: 'stock_posting_locked_before', status: { $ne: STATUS.DELETED } }).select('settingValue').session(session).lean();
  const text = row && typeof row.settingValue === 'string' ? row.settingValue.trim() : '';
  const date = text && /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00.000+05:30`) : null;
  lockCache = { at: Date.now(), value: date && !Number.isNaN(date.getTime()) ? date : null };
  return lockCache.value;
};
const clearLockCache = () => { lockCache = { at: 0, value: null }; };
const mayBackdate = async (userId) => {
  try {
    const { getAuthUser } = require('../../../core/utils/authCache');
    const { userHasPermission } = require('../../../middlewares/permission.middleware');
    return userHasPermission(await getAuthUser(userId), 'stock_backdate');
  } catch { return false; }
};

/**
 * Period lock (#39): a stock posting dated before the lock is refused unless the user may back-date stock. Documents
 * that pick their stock by date (a back-dated issue) call it first, so the lock is the reason given, not the stock.
 */
const assertPostingOpen = async (postingDate, { userId, allowBackdate } = {}, session = null) => {
  const lock = await lockedBefore(session);
  if (lock && new Date(postingDate) < lock && !allowBackdate && !(await mayBackdate(userId))) {
    throw ApiError.badRequest(`Stock postings dated before ${lock.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} are locked. Post it with today's date, or ask a user who may back-date stock.`);
  }
};

const keyOf = (input) => {
  if (isSet(input.idempotencyKey)) return String(input.idempotencyKey);
  if (isSet(input.lineKey) && input.referenceType && input.referenceId) {
    return `${input.referenceType}:${idOf(input.referenceId)}:${input.lineKey}`;
  }
  return undefined;
};

/** The stock row a movement applies to; an inflow creates it when missing */
const resolveStockRow = async (input, inflow, session) => {
  if (input.stockId) {
    const row = await InventoryStock.findOne({ _id: input.stockId, status: { $ne: STATUS.DELETED } }).session(session).lean();
    if (!row) {
      throw ApiError.badRequest(input.missingMessage || `The stock row of "${input.itemName || 'this item'}" no longer exists.`);
    }
    return row;
  }

  if (!input.itemName && !input.item) throw ApiError.badRequest('Stock movement needs a stock row or an item');
  // Stock is always kept somewhere: a movement without a bin would make a row nobody can find, move or count
  if (!input.location) throw ApiError.badRequest(`Choose the bin (location) for "${input.itemName || 'this item'}": stock is always kept in a place.`);
  const row = await InventoryStock.findOne(identityQuery(input)).session(session).lean();
  if (row || !inflow) return row;

  let { locationName } = input;
  if (input.location && !locationName) {
    const location = await InventoryLocation.findById(input.location).select('fullName').session(session).lean();
    locationName = location ? location.fullName : undefined;
  }
  const [created] = await InventoryStock.create(
    [
      {
        itemType: input.itemType || 'other',
        item: input.item || undefined,
        itemModel: input.itemModel || undefined,
        itemCode: input.itemCode,
        itemName: input.itemName,
        specification: input.specification,
        location: input.location || undefined,
        locationName,
        batchNumber: input.batchNumber || undefined,
        expiryDate: input.expiryDate || undefined,
        retestDate: input.retestDate || undefined,
        quantity: 0,
        reservedQty: 0,
        availableQty: 0,
        // Stock is kept in the item's stock unit; a receipt in another unit is converted on the way in (#36)
        unit: normalizeUom(input.stockUom || input.unit) || input.unit,
        stockUom: normalizeUom(input.stockUom || input.unit) || input.unit,
        rate: 0,
        value: 0,
        status: STATUS.ACTIVE,
        createdBy: input.userId,
        updatedBy: input.userId,
      },
    ],
    { session }
  );
  return created.toObject();
};

/** Pipeline stage: availableQty and value follow quantity / reservedQty / rate (the save hook does not run on updates) */
const DERIVED_STAGE = {
  $set: {
    availableQty: { $max: [0, { $subtract: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$reservedQty', 0] }] }] },
    value: { $multiply: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$rate', 0] }] },
  },
};

/**
 * Moving-average rate after adding `qty` at `rate` (qty may be negative: a reversed inflow takes its value
 * back out). Keeps the current rate when nothing would be left or the result would be negative.
 */
const movingRateExpr = (qty, rate) => ({
  $let: {
    vars: {
      oldQty: { $max: [0, { $ifNull: ['$quantity', 0] }] },
      oldRate: { $ifNull: ['$rate', 0] },
    },
    in: {
      $let: {
        vars: {
          newQty: { $add: ['$$oldQty', qty] },
          newValue: { $add: [{ $multiply: ['$$oldQty', '$$oldRate'] }, qty * rate] },
        },
        in: {
          $cond: [
            { $and: [{ $gt: ['$$newQty', EPS] }, { $gte: ['$$newValue', 0] }] },
            { $round: [{ $divide: ['$$newValue', '$$newQty'] }, 6] },
            '$$oldRate',
          ],
        },
      },
    },
  },
});

/**
 * The lot's age (Stock Aging) counts from its FIRST receipt: firstInDate is written once, when the row first
 * receives stock, and a return from production, a top-up GRN into the same lot / bin or a reversal never moves it.
 * - A row from before this field (stock on hand, no firstInDate) keeps its best known date: lastInDate, else createdAt.
 * - A fresh receipt (GRN / opening / job work in, not a reversal) into a row that is EMPTY starts a new lot age:
 *   the old stock is gone, so the new stock's age is its own. Returns, transfers and adjustments never restart it
 *   (what comes back is the same old material).
 * - input.receivedOn (optional): the date the goods were first received elsewhere (a transfer carries the source
 *   lot's age). The goods are old material, not a new lot: a row that is EMPTY takes that date (whatever date it
 *   kept from goods long gone), a row that has stock keeps the older of its own and the incoming one. Without it a
 *   transfer into an empty row restarted the age at the transfer date (or kept the stale date of the row).
 */
const FRESH_RECEIPT = new Set(['grn', 'opening', 'job_work_in']);
const firstInDateExpr = (input, transactionType, movedAt) => {
  const carried = input.receivedOn ? new Date(input.receivedOn) : null;
  const startsOn = carried && !Number.isNaN(carried.getTime()) ? carried : movedAt;
  const hadStock = { $gt: [{ $ifNull: ['$quantity', 0] }, EPS] };
  const legacy = { $ifNull: ['$lastInDate', { $ifNull: ['$createdAt', startsOn] }] };
  const keep = { $ifNull: ['$firstInDate', { $cond: [hadStock, legacy, startsOn] }] };
  if (carried && !Number.isNaN(carried.getTime()) && !input.reversalOf && !input.isCancelled) {
    return { $cond: [hadStock, { $min: [keep, carried] }, carried] };
  }
  const restart = FRESH_RECEIPT.has(transactionType) && !input.reversalOf && !input.isCancelled;
  return restart ? { $cond: [hadStock, keep, startsOn] } : keep;
};
/**
 * A back-dated receipt: the goods have been in the lot since its date (it adds to every later point, so the lot
 * never emptied after it). The lot keeps the earlier of its own first receipt and the receipt's (or carried) date.
 * Stock Aging "as on a date" rebuilds the age from the ledger itself (inventoryReport.lotsAsOf).
 */
const backdatedFirstInExpr = (input, movedAt) => {
  const carried = input.receivedOn ? new Date(input.receivedOn) : null;
  const startsOn = carried && !Number.isNaN(carried.getTime()) && carried < movedAt ? carried : movedAt;
  return { $min: [{ $ifNull: ['$firstInDate', { $ifNull: ['$lastInDate', { $ifNull: ['$createdAt', startsOn] }] }] }, startsOn] };
};

/** Ledger order: posting moment, then entry time, then id (the order the running balance follows) */
const LEDGER_ORDER = { transactionDate: 1, createdAt: 1, _id: 1 };

/** The lot's ledger rows posted at a later moment than `at`, in ledger order */
const laterRowsOf = (stockId, at, session = null) => InventoryTransaction.find({ inventoryStock: stockId, transactionDate: { $gt: at } })
  .sort(LEDGER_ORDER).select('quantity balanceBefore balanceAfter transactionDate').session(session).lean();

/**
 * A lot's stock at a moment, from its quantity now less the rows posted after it (robust for rows from before the
 * ledger), and the lowest point from then on (that moment and after each later row).
 * @returns {Promise<{balanceAt, lowest, later}>}
 */
const balanceFrom = async (row, at, session = null) => {
  const later = await laterRowsOf(row._id, at, session);
  const balanceAt = round(num(row.quantity) - later.reduce((t, r) => t + num(r.quantity), 0));
  let running = balanceAt;
  let lowest = balanceAt;
  later.forEach((r) => { running = round(running + num(r.quantity)); lowest = Math.min(lowest, running); });
  return { balanceAt, lowest: round(lowest), later };
};

/**
 * What a lot can give at a moment and still never go negative afterwards (a back-dated outflow): the lowest point
 * from that moment on, never more than its free stock now. For "now" it is the free stock.
 */
const freeFrom = async (row, at, session = null) => {
  const free = round(Math.max(0, num(row.quantity) - num(row.reservedQty)));
  if (!at) return free;
  const { lowest } = await balanceFrom(row, at, session);
  return round(Math.max(0, Math.min(free, lowest)));
};

/** Rewrite the running balances of the rows after a back-dated posting (quantities only: rates / values stay) */
const rerunBalances = async (later, startAt, session) => {
  let running = round(startAt);
  const ops = [];
  later.forEach((r) => {
    const before = running;
    const after = round(before + num(r.quantity));
    if (Math.abs(num(r.balanceBefore) - before) > EPS || Math.abs(num(r.balanceAfter) - after) > EPS) {
      ops.push({ updateOne: { filter: { _id: r._id }, update: { $set: { balanceBefore: before, balanceAfter: after } } } });
    }
    running = after;
  });
  if (ops.length) await InventoryTransaction.bulkWrite(ops, { session, ordered: true });
  return ops.length;
};

const dayLabel = (d) => new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });

/**
 * Post one stock movement.
 *
 * @param {Object} input
 *   stockId                      the stock row, or the identity to find / create it:
 *   item, itemType, itemModel, itemCode, itemName, specification, location, locationName, batchNumber, expiryDate, unit
 *   qty                          + in / − out (not zero)
 *   rate                         inflow: rate of the incoming goods (moving average); outflow: ignored (stock rate)
 *   transactionType (or reason)  ledger type: grn, issue, return, adjustment, job_work_out, job_work_in, …
 *   referenceType, referenceId, referenceNumber, lineKey, idempotencyKey, userId, remarks
 *   postingDate (or date)        the document's date: a calendar day (today = now, earlier = end of that day) or an
 *                                exact instant; none = now. Back-dated: checked and re-run as in the header
 *   receivedOn                   optional: first-receipt date the row inherits when it starts its age (see firstInDateExpr)
 *   consumeReserved              qty of this outflow that was reserved (reservedQty goes down by it too)
 *   revalue                      false: record the rate but do not average it in (default: inflows with a rate)
 *   missingMessage               error text when stockId points to a row that is gone
 * @param {ClientSession} [session] the caller's transaction; without one, the movement runs in its own
 * @returns {Promise<{stock, transaction, duplicate}>}
 */
const postStockMovement = async (input, session = null) => {
  if (!session) return withTransaction((s) => postStockMovement(input, s));

  // The document's quantity and unit; converted to the stock unit below once the row (and its unit) is known
  const docQty = round(num(input.qty));
  if (Math.abs(docQty) <= EPS) throw ApiError.badRequest('Stock movement quantity must not be zero');
  const transactionType = input.transactionType || input.reason;
  if (!transactionType) throw ApiError.badRequest('Stock movement needs a transaction type');
  if (!input.userId) throw ApiError.badRequest('Stock movement needs the user who makes it');

  const idempotencyKey = keyOf(input);
  if (idempotencyKey) {
    const existing = await InventoryTransaction.findOne({ idempotencyKey }).session(session).lean();
    if (existing) {
      const stock = await InventoryStock.findById(existing.inventoryStock).session(session).lean();
      logger.info('Stock movement already posted', { idempotencyKey, transactionId: existing.transactionId });
      return { stock, transaction: existing, duplicate: true };
    }
  }

  const inflow = docQty > 0;
  // The moment it is booked at (see the header): a document dated today posts now, an earlier day at its end
  const postingDate = postingMomentOf(input.postingDate || input.date);
  // Period lock (#39): the document date may not fall before the lock unless the user may back-date stock
  await assertPostingOpen(postingDate, { userId: input.userId, allowBackdate: input.allowBackdate }, session);
  const row = await resolveStockRow(input, inflow, session);
  const itemLabel = (row && row.itemName) || input.itemName || 'this item';
  const unit = (row && row.unit) || input.unit || '';
  if (!row) throw ApiError.badRequest(`Not enough stock of ${itemLabel}: 0 ${unit} available`.replace(/ {2}/g, ' '));
  // Unit of the movement vs unit of the stock (R7, #36): same unit → factor 1; another unit needs its factor
  const docUom = normalizeUom(input.uom || row.unit);
  let factor = 1;
  if (input.uom && !sameUom(docUom, row.unit)) {
    factor = num(input.conversionFactor);
    if (!(factor > 0)) {
      throw ApiError.badRequest(`${itemLabel} is stocked in ${row.unit}; this movement is in ${docUom} and has no conversion to ${row.unit}. Use ${row.unit}, or add ${docUom} as a purchase unit on the item master.`);
    }
  }
  const qty = round(docQty * factor);
  if (Math.abs(qty) <= EPS) throw ApiError.badRequest('Stock movement quantity must not be zero');

  // Back-dated (rows of this lot were posted at a later moment): the stock on that date and at every later row may
  // not go negative (ERPNext's negative-stock check). The free-stock check of today is the atomic update below.
  const { balanceAt, lowest, later } = await balanceFrom(row, postingDate, session);
  if (later.length && qty < 0 && lowest + qty < -EPS) {
    const short = balanceAt + qty < -EPS;
    const where = row.locationName ? ` in ${row.locationName}` : '';
    throw ApiError.badRequest(
      (short
        ? `Not enough stock of ${itemLabel} on ${dayLabel(postingDate)}: ${round(Math.max(0, balanceAt))} ${unit} were${where} on that date, ${round(-qty)} to take out.`
        : `Not enough stock of ${itemLabel} on ${dayLabel(postingDate)}: taking out ${round(-qty)} ${unit} then would leave the stock${where} below zero later (lowest ${round(Math.max(0, lowest))} ${unit} after that date, the stock used since).`)
      .replace(/ {2}/g, ' ') + ' A back-dated movement may not make the stock negative on any date. Post it with a later date.'
    );
  }

  const consume = round(Math.max(0, num(input.consumeReserved)));
  const filter = { _id: row._id, status: { $ne: STATUS.DELETED } };
  if (!inflow || consume > 0) {
    // Free stock after the movement must not go below zero: (q + qty) − (r − consume) ≥ 0
    const conditions = [
      {
        $gte: [
          { $subtract: [{ $ifNull: ['$quantity', 0] }, { $ifNull: ['$reservedQty', 0] }] },
          -qty - consume - EPS,
        ],
      },
    ];
    if (consume > 0) conditions.push({ $gte: [{ $ifNull: ['$reservedQty', 0] }, consume - EPS] });
    filter.$expr = conditions.length > 1 ? { $and: conditions } : conditions[0];
  }

  const hasRate = isSet(input.rate) && Number.isFinite(Number(input.rate));
  const revalue = hasRate && (input.revalue !== undefined ? !!input.revalue : inflow);
  // Movement dates come from the document (posting date), never from "now": a back-dated GRN dates its lot
  const movedOn = new Date(postingDate);
  const movedAt = Number.isNaN(movedOn.getTime()) ? new Date() : movedOn;
  const set = {
    quantity: { $round: [{ $add: [{ $ifNull: ['$quantity', 0] }, qty] }, 6] },
    updatedBy: input.userId,
    ...(inflow
      ? { lastInDate: { $max: ['$lastInDate', movedAt] }, firstInDate: later.length && !input.reversalOf && !input.isCancelled ? backdatedFirstInExpr(input, movedAt) : firstInDateExpr(input, transactionType, movedAt) }
      : { lastOutDate: { $max: ['$lastOutDate', movedAt] } }),
  };
  if (consume > 0) set.reservedQty = { $max: [0, { $round: [{ $subtract: [{ $ifNull: ['$reservedQty', 0] }, consume] }, 6] }] };
  if (revalue) set.rate = movingRateExpr(qty, num(input.rate) / factor);

  const after = await InventoryStock.findOneAndUpdate(filter, [{ $set: set }, DERIVED_STAGE], { new: true, session }).lean();
  const laterSum = round(num(row.quantity) - balanceAt);
  if (!after) {
    const current = await InventoryStock.findById(row._id).session(session).lean();
    if (!current || current.status === STATUS.DELETED) {
      throw ApiError.badRequest(input.missingMessage || `The stock row of "${itemLabel}" no longer exists.`);
    }
    const free = round(Math.max(0, num(current.quantity) - num(current.reservedQty) + Math.min(consume, num(current.reservedQty))));
    throw ApiError.badRequest(`Not enough stock of ${current.itemName}: ${free} ${current.unit || ''} available`.trim());
  }

  // The rate given is per document unit; the stock row and ledger keep it per stock unit
  const rowRate = revalue ? num(input.rate) / factor : num(after.rate);
  const location = inflow
    ? { toLocation: after.location, toLocationName: after.locationName }
    : { fromLocation: after.location, fromLocationName: after.locationName };
  const [transaction] = await InventoryTransaction.create(
    [
      {
        transactionId: await InventoryTransaction.generateTransactionId(session),
        transactionType,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        referenceNumber: input.referenceNumber,
        inventoryStock: after._id,
        itemType: after.itemType,
        itemName: after.itemName,
        batchNumber: after.batchNumber,
        ...location,
        quantity: qty,
        unit: after.unit,
        movementType: input.movementType || MOVEMENT_OF[transactionType] || undefined,
        location: after.location || undefined,
        docQty,
        docUom,
        conversionFactor: factor,
        stockUom: after.unit,
        postingDate,
        valuationRate: rowRate,
        // The running balance at its own place in the ledger (a back-dated row: before the later rows)
        balanceBefore: round(num(after.quantity) - qty - laterSum),
        balanceAfter: round(num(after.quantity) - laterSum),
        rate: rowRate,
        value: Math.abs(qty) * rowRate,
        // The row is dated like the document (GRN receipt date, transfer / issue / adjustment date): the period lock,
        // the reports and the running balance order (transactionDate, then createdAt) agree (S9)
        transactionDate: postingDate,
        transactionBy: input.userId,
        remarks: input.remarks,
        idempotencyKey,
        isCancelled: !!input.isCancelled,
        reversalOf: input.reversalOf || undefined,
      },
    ],
    { session }
  ).catch((error) => {
    if (error && error.code === 11000 && /idempotencyKey/.test(error.message)) {
      throw ApiError.conflict(`${idempotencyKey} was posted by another request at the same time. Reload and check.`);
    }
    throw error;
  });

  // The later rows of the lot now count this movement in their running balance
  if (later.length) await rerunBalances(later, round(num(after.quantity) - laterSum), session);

  return { stock: after, transaction: transaction.toObject(), duplicate: false };
};

/**
 * Reverse posted movements: the originals are marked isCancelled and a row with the negated quantity at the
 * original rate is added for each (ERPNext pattern). Ledger rows are never edited otherwise or deleted.
 *
 * @param {string|ObjectId|Object} target - a ledger row (_id or TXN-… id) or { referenceType, referenceId[, transactionType] }
 * @param {string|Object} options - the reason, or { reason, userId, date }
 * @param {ClientSession} [session]
 * @returns {Promise<{reversed: number, transactions: Array}>}
 */
const reverseMovement = async (target, options = {}, session = null) => {
  if (!session) return withTransaction((s) => reverseMovement(target, options, s));
  const { reason, userId, date } = typeof options === 'string' ? { reason: options } : options || {};

  const filter = { isCancelled: { $ne: true }, reversalOf: null, isOpening: { $ne: true } };
  if (target && typeof target === 'object' && !(target instanceof mongoose.Types.ObjectId) && target.referenceId) {
    filter.referenceId = target.referenceId;
    if (target.referenceType) filter.referenceType = target.referenceType;
    if (target.transactionType) filter.transactionType = target.transactionType;
  } else if (/^TXN-/.test(String(target))) {
    filter.transactionId = String(target);
  } else if (mongoose.isValidObjectId(target)) {
    filter._id = target;
  } else {
    throw ApiError.badRequest('Say which stock movement to reverse');
  }

  // Stock comes back in before anything goes out again
  const rows = await InventoryTransaction.find(filter).sort({ quantity: 1, createdAt: 1 }).session(session).lean();
  const now = new Date();
  const transactions = [];
  for (const row of rows) {
    const claimed = await InventoryTransaction.updateOne(
      { _id: row._id, isCancelled: { $ne: true } },
      { $set: { isCancelled: true, cancelledAt: now, cancelReason: reason } },
      { session }
    );
    if (!claimed.modifiedCount) continue;
    const { transaction } = await postStockMovement(
      {
        stockId: row.inventoryStock,
        itemName: row.itemName,
        qty: -num(row.quantity),
        rate: num(row.rate),
        revalue: true,
        transactionType: row.transactionType,
        referenceType: row.referenceType,
        referenceId: row.referenceId,
        referenceNumber: row.referenceNumber,
        idempotencyKey: `REVERSAL:${row._id}`,
        userId: userId || row.transactionBy,
        date: date || now,
        remarks: `Reversal of ${row.transactionId}${reason ? `: ${reason}` : ''}`,
        isCancelled: true,
        reversalOf: row._id,
      },
      session
    );
    transactions.push(transaction);
  }

  logger.info('Stock movements reversed', { target: idOf(target) || target, reversed: transactions.length, reason });
  return { reversed: transactions.length, transactions };
};

/**
 * Ledger quantity per stock row: its latest opening row + every row after it (all rows when it has none).
 * @param {Array} [stockIds] - limit to these rows
 * @returns {Promise<Map<string, {qty, rows, hasOpening}>>}
 */
const ledgerTotals = async (stockIds = null, session = null) => {
  const match = stockIds
    ? { inventoryStock: { $in: stockIds.map((id) => new mongoose.Types.ObjectId(String(id))) } }
    : { inventoryStock: { $ne: null } };
  const rows = await InventoryTransaction.aggregate([
    { $match: match },
    {
      $setWindowFields: {
        partitionBy: '$inventoryStock',
        output: { openAt: { $max: { $cond: [{ $eq: ['$isOpening', true] }, '$createdAt', null] } } },
      },
    },
    { $match: { $expr: { $or: [{ $eq: [{ $ifNull: ['$openAt', null] }, null] }, { $gte: ['$createdAt', '$openAt'] }] } } },
    {
      $group: {
        _id: '$inventoryStock',
        qty: { $sum: '$quantity' },
        rows: { $sum: 1 },
        hasOpening: { $max: { $cond: [{ $eq: ['$isOpening', true] }, true, false] } },
      },
    },
  ]).allowDiskUse(true).session(session);
  return new Map(rows.map((r) => [String(r._id), { qty: round(r.qty), rows: r.rows, hasOpening: r.hasOpening }]));
};

/**
 * Compare every stock row with its ledger. Reports only: nothing is changed.
 * @returns {Promise<{checkedAt, stockRows, matched, mismatches: Array}>}
 */
const reconcile = async () => {
  const [stocks, totals] = await Promise.all([
    InventoryStock.find({ status: { $ne: STATUS.DELETED } })
      .select('itemType itemName itemCode batchNumber location locationName unit quantity')
      .lean(),
    ledgerTotals(),
  ]);
  const mismatches = [];
  stocks.forEach((s) => {
    const ledger = totals.get(String(s._id)) || { qty: 0, rows: 0, hasOpening: false };
    const difference = round(num(s.quantity) - ledger.qty);
    if (Math.abs(difference) > 1e-6) {
      mismatches.push({
        stockId: s._id,
        itemType: s.itemType,
        itemName: s.itemName,
        itemCode: s.itemCode,
        batchNumber: s.batchNumber,
        locationName: s.locationName,
        unit: s.unit,
        storedQty: num(s.quantity),
        ledgerQty: ledger.qty,
        difference,
        ledgerRows: ledger.rows,
        hasOpening: ledger.hasOpening,
      });
    }
  });
  // A check of now: the bins under their names now (the stock row keeps the name the bin had when it was made)
  if (mismatches.length) {
    const binOf = new Map(stocks.map((s) => [String(s._id), String(s.location || '')]));
    const ids = [...new Set(mismatches.map((m) => binOf.get(String(m.stockId))).filter(Boolean))];
    const names = new Map((await InventoryLocation.find({ _id: { $in: ids } }).select('fullName').lean()).map((l) => [String(l._id), l.fullName]));
    mismatches.forEach((m) => { m.locationName = names.get(binOf.get(String(m.stockId))) || m.locationName; });
  }
  return { checkedAt: new Date(), stockRows: stocks.length, matched: stocks.length - mismatches.length, mismatches };
};

/**
 * Set one stock row's quantity to what its ledger says (explicit repair; no ledger row is written,
 * the ledger is the record). availableQty and value follow. A change leaves an audit log entry (who, when, the
 * figures before and after) in the same transaction.
 */
const rebuildBalance = async (stockId, { userId } = {}) => {
  if (!mongoose.isValidObjectId(stockId)) throw ApiError.badRequest('Invalid stock id');
  const result = await withTransaction(async (session) => {
    const stock = await InventoryStock.findOne({ _id: stockId, status: { $ne: STATUS.DELETED } }).session(session).lean();
    if (!stock) throw ApiError.notFound('Stock entry not found');
    const ledger = (await ledgerTotals([stock._id], session)).get(String(stock._id)) || { qty: 0, rows: 0, hasOpening: false };
    const before = num(stock.quantity);
    if (Math.abs(before - ledger.qty) > 1e-6 && !ledger.hasOpening) {
      // A row that existed before the stock ledger (a legacy balance) has history the ledger does not know.
      // Without its opening row the ledger sum is not its balance, and "rebuilding" would wipe the balance.
      // A row the ledger itself created is born together with its first ledger row.
      const first = await InventoryTransaction.findOne({ inventoryStock: stock._id }).sort({ createdAt: 1 }).select('createdAt').session(session).lean();
      const bornByLedger = !!first && !!stock.createdAt && new Date(first.createdAt) - new Date(stock.createdAt) < 60 * 1000;
      if (!bornByLedger) {
        throw ApiError.badRequest(`${stock.itemName} has a balance from before the stock ledger and no opening row, so its ledger total (${ledger.qty} ${stock.unit || ''}) is not its balance. Run scripts/ledger-opening-balance.js first.`.replace(/ {2}/g, ' '));
      }
    }
    if (Math.abs(before - ledger.qty) > 1e-6) {
      const updated = await InventoryStock.findOneAndUpdate(
        { _id: stock._id, quantity: stock.quantity },
        [{ $set: { quantity: ledger.qty, ...(userId ? { updatedBy: userId } : {}) } }, DERIVED_STAGE],
        { new: true, session }
      );
      if (!updated) throw ApiError.conflict(`Stock of ${stock.itemName} changed in the meantime. Try again.`);
      // The repair writes no ledger row (the ledger is the record it restores), so it leaves its own trail: who, when,
      // the stored figures before and after (audit log, same transaction: no repair without its record)
      const userName = userId ? (await mongoose.model('User').findById(userId).select('name').session(session).lean().catch(() => null))?.name : undefined;
      await require('../../../core/models/auditLog.model').create([{
        action: 'UPDATE',
        moduleName: 'InventoryStock',
        documentId: stock._id,
        previousData: { quantity: before, availableQty: num(stock.availableQty), value: num(stock.value), rate: num(stock.rate) },
        newData: { quantity: num(updated.quantity), availableQty: num(updated.availableQty), value: num(updated.value), rate: num(updated.rate) },
        changedFields: ['quantity', 'availableQty', 'value'],
        userId: userId || undefined,
        userName,
        reason: `Stock repair: ${stock.itemName}${stock.batchNumber ? ` (batch ${stock.batchNumber})` : ''}${stock.locationName ? ` in ${stock.locationName}` : ''} rebuilt from its stock ledger (${ledger.rows} rows): ${before} → ${ledger.qty} ${stock.unit || ''}`.trim(),
      }], { session });
    }
    return {
      stockId: stock._id,
      itemName: stock.itemName,
      unit: stock.unit,
      before,
      after: ledger.qty,
      difference: round(ledger.qty - before),
      ledgerRows: ledger.rows,
      changed: Math.abs(before - ledger.qty) > 1e-6,
    };
  });
  if (result.changed) logger.warn('Stock row rebuilt from the ledger', { ...result, userId });
  return result;
};

module.exports = {
  MOVEMENT_OF,
  lockedBefore,
  clearLockCache,
  assertPostingOpen,
  postStockMovement,
  reverseMovement,
  rebuildBalance,
  reconcile,
  ledgerTotals,
  LEDGER_ORDER,
  balanceFrom,
  freeFrom,
  findStockRow: (identity, session = null) => InventoryStock.findOne(identityQuery(identity)).session(session),
  identityQuery,
};
