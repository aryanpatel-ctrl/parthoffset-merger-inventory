const mongoose = require('mongoose');
const createNumbered = require('../../../core/utils/createNumbered');
const BaseService = require('../../../core/services').BaseService;
const MaterialIssue = require('../models').MaterialIssue;
const MaterialRequisition = require('../models').MaterialRequisition;
const InventoryStock = require('../models').InventoryStock;
const InventoryTransaction = require('../models').InventoryTransaction;
const { postStockMovement, reverseMovement, freeFrom, assertPostingOpen } = require('./stockLedger.service');
const { postingMomentOf, isBackdated, istDayOf, todayIst, startOfIstDay, endOfIstDay } = require('./stockDates');
const InventoryLocation = require('../models').InventoryLocation;
const ApiError = require('../../../core/utils/ApiError');
const stockReservation = require('./stockReservation.service');
const logger = require('../../../core/utils/logger');
const { STATUS, ISSUE_STATUS, MR_STATUS, TRANSACTION_TYPE } = require('../../../core/config/constants');
const { expectedVersionOf, assertVersion, versionFilter, bumpVersion } = require('../../../core/utils/docVersion');
const {
  DOCSTATUS, docstatusOf, assertEditable, assertTransition, docstatusFilter, assertAmendable, createAmendment,
} = require('../../../core/utils/docLifecycle');

/** Material can be issued only against an approved MR that is not finished, cancelled or rejected */
// A closed MR still gets what was already bought for it (only further buying stopped)
const MR_ISSUABLE = [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED, MR_STATUS.CLOSED];
/** Only material that left stock can come back */
const RETURNABLE = [ISSUE_STATUS.ISSUED, ISSUE_STATUS.PARTIALLY_RETURNED];
/** Issues whose material left stock: they count on the MR (issued quantity net of returns) */
const COUNTED = [ISSUE_STATUS.ISSUED, ISSUE_STATUS.PARTIALLY_RETURNED, ISSUE_STATUS.RETURNED];
/** Tolerance for decimal quantities (kg, litres) */
const { EPS, num, round, idOf, escapeRegex } = require('./shared');

const available = (stock) => round(num(stock.quantity) - num(stock.reservedQty));
const uom = require('./uom');

/**
 * Units (ERPNext model, B8): an issue line is entered in its own unit (the MR line's, e.g. Ream) with
 * conversionFactor to the item's stock unit (Sheets): stock quantity = line quantity × factor. Lines saved before
 * the factor existed are in the stock unit (factor 1). Returned / sent-to-job-work quantities are in the line unit;
 * stockAllocations (the lots it came from) are in the stock unit.
 */
const factorOf = (line) => (Number(line?.conversionFactor) > 0 ? Number(line.conversionFactor) : 1);
/** A line-unit quantity in the stock unit */
const stockQtyOf = (line, qty = line.issuedQty) => uom.toStockQty(qty, factorOf(line));
/** A line-unit quantity in the unit of the MR line it is issued against (the MR counts in its own unit) */
const mrQtyOf = (line, mrLine, qty = line.issuedQty) => (uom.sameUom(line.unit, mrLine.unit)
  ? round(num(qty))
  : round(stockQtyOf(line, qty) / (num(mrLine.conversionFactor) || 1)));
const MASTER_UOM_FIELDS = 'stockUom purchaseUoms unitSymbol gsm sizeLength sizeWidth unitPerPacking';
// Worked out by the server only: never taken from the request
const DERIVED_LINE_FIELDS = ['conversionFactor', 'stockUom', 'stockQty', 'stockAllocations'];
const withoutDerived = (line) => {
  const copy = { ...line };
  DERIVED_LINE_FIELDS.forEach((f) => delete copy[f]);
  return copy;
};
// A line as plain data, without its id and what confirming / returning wrote on it
const plainLine = (line) => {
  const { _id, stockAllocations, ...rest } = line.toObject ? line.toObject({ depopulate: true, virtuals: false }) : { ...line };
  return rest;
};

/**
 * Whether an issue line takes the goods its MR line reserves. The reservation check reads the MR line's item key, while
 * the stock is taken by the issue line's own lot / item: they must be the same goods, or one MR's line would eat
 * another MR's reservation. 'same': same key; 'other': another item (another master, another type, or another name
 * between lines without a master); 'alias': one has the master link and the other only type + name, the same goods
 * only when that master's stock rows carry the name (stockReservation.aliasesOf, checked in assertWithinMr)
 */
const goodsMatch = (line, mrLine) => {
  if (stockReservation.keyOf(line) === stockReservation.keyOf(mrLine)) return 'same';
  if (line.itemType !== mrLine.itemType) return 'other';
  return !!idOf(line.item) !== !!idOf(mrLine.item) ? 'alias' : 'other';
};

/** Run fn(session) in a MongoDB transaction (retried automatically on transient conflicts) */
const withTransaction = require('../../../core/utils/withTransaction');

/**
 * Material Issue Service
 * Handles issuing materials from inventory to production
 */
class MaterialIssueService extends BaseService {
  constructor() {
    super(MaterialIssue, 'MaterialIssue', {
      searchFields: ['issueNumber', 'remarks'],
      defaultPopulate: [
        { path: 'materialRequisition', select: 'requisitionNo requiredDate' },
        {
          path: 'jobCard',
          select: 'jobCardNo artWorkDetails',
          populate: { path: 'jobCardNo', select: 'jobCardNo' }
        },
        { path: 'issuedTo', select: 'name email username' },
        { path: 'operator', select: 'name email username' },
        { path: 'department', select: 'name' },
        { path: 'issuedBy', select: 'name email username' },
        { path: 'createdBy', select: 'name email username' },
        { path: 'returns.returnedBy', select: 'name username' },
      ],
    });
  }

  // ------------------------------------------------------------------ MR checks

  /** The linked MR must be approved and still open (not fulfilled, cancelled, rejected, draft or pending) */
  async loadIssuableMr(mrId, session = null) {
    const mr = await MaterialRequisition.findOne({ _id: mrId, status: { $ne: STATUS.DELETED } }).session(session);
    if (!mr) throw ApiError.badRequest('Material Requisition not found');
    if (mr.mrStatus === MR_STATUS.FULFILLED) {
      throw ApiError.badRequest(`${mr.requisitionNo} is already fully issued; nothing more can be issued against it.`);
    }
    if (!mr.approvedAt || !MR_ISSUABLE.includes(mr.mrStatus)) {
      throw ApiError.badRequest(
        `${mr.requisitionNo} is ${String(mr.mrStatus).replace(/_/g, ' ')}; material can only be issued against an approved MR.`
      );
    }
    // Material is issued to a job: an MR without a Job Card has none to issue to
    if (!mr.jobCard) {
      throw ApiError.badRequest(mr.origin === 'sales_order'
        ? `${mr.requisitionNo} is for SOB ${mr.sobNo} and has no Job Card yet. Issue once the Job Card is made (the MR is linked to it automatically).`
        : `${mr.requisitionNo} is an advance purchase: its goods go to free stock. Issue them against the MR of the Job Card that uses them.`);
    }
    return mr;
  }

  /**
   * The Job Card of an issue made against this MR: always the MR's (the material goes to the MR's job). Another Job
   * Card in the request is refused, so one job's MR material is never booked on another job.
   * @param {Object} mr - the issue's MR
   * @param {*} given - the Job Card in the request (empty: the MR's is taken)
   */
  jobCardOfMr(mr, given) {
    if (idOf(given) && idOf(given) !== idOf(mr.jobCard)) {
      throw ApiError.badRequest(`${mr.requisitionNo} is for another Job Card: material issued against it goes to that MR's own Job Card. Leave the Job Card as the MR's, or choose the MR of the other Job Card.`);
    }
    return mr.jobCard;
  }

  /**
   * Tie every issue line to its MR line (by mrItemId, else mrItemIndex, else the master item; never by name) and
   * check that, per MR line, the quantity on this issue fits what is still to be issued (quantity − already issued).
   * Lines are mutated: mrItemId, mrItemIndex and requestedQty are filled in from the MR.
   */
  async assertWithinMr(mr, items = []) {
    this.linkToMr(mr, items);
    await this.assertAliasGoods(mr, items);
    // Per MR line, in the MR line's own unit (B8: an issue line may be in another unit; mrQtyOf converts)
    const perLine = new Map();
    items.forEach((line) => {
      const idx = line.mrItemIndex;
      perLine.set(idx, round((perLine.get(idx) || 0) + mrQtyOf(line, mr.items[idx])));
    });

    const problems = [];
    // The part each line's debit-note re-order MRs cover (they issue it themselves)
    const covered = await require('./reorderCover').coverOfMr(mr);
    perLine.forEach((qty, idx) => {
      const mrLine = mr.items[idx];
      // Left to issue: the quantity less what its re-order MRs cover and what was issued
      // A line on hold is not issued until the approver decides it (SAP: an item not released is not issued)
      if (qty > 0 && require('./mrLineReview').isBlocked(mrLine)) {
        problems.push(`${mrLine.itemName}: ${require('./mrLineReview').isOnHold(mrLine) ? 'on hold by the approver' : 'waiting for the approver\'s review'}; it cannot be issued until it is decided`);
        return;
      }
      // (as the approver allowed it: a rejected line issues nothing, a line approved for less issues that)
      const remaining = round(Math.max(0, require('./mrLineReview').allowedQty(mrLine) - num(covered[idx]) - num(mrLine.issuedQty)));
      if (qty > remaining + EPS) {
        problems.push(remaining <= EPS
          ? `${mrLine.itemName}: already fully issued`
          : `${mrLine.itemName}: only ${remaining} ${mrLine.unit || ''} left to issue, ${qty} requested`.replace(/ {2}/g, ' '));
      }
    });
    if (problems.length) {
      throw ApiError.badRequest(`Issue quantity exceeds what is left on ${mr.requisitionNo}: ${problems.join('; ')}`);
    }
  }

  /** Tie every issue line to its MR line (see assertWithinMr); lines are mutated, nothing is checked against quantities */
  linkToMr(mr, items = []) {
    items.forEach((line) => {
      let idx = null;
      if (line.mrItemId) {
        idx = mr.items.findIndex((mi) => idOf(mi._id) === idOf(line.mrItemId));
        if (idx === -1) throw ApiError.badRequest(`"${line.itemName}" is not a line of ${mr.requisitionNo}. Load the items from the MR again.`);
      } else if (Number.isInteger(line.mrItemIndex)) {
        idx = line.mrItemIndex;
      }
      if (idx !== null && !mr.items[idx]) {
        throw ApiError.badRequest(`"${line.itemName}" points to line ${idx + 1} of ${mr.requisitionNo}, which does not exist.`);
      }
      const itemId = idOf(line.item);
      if (idx === null) {
        const matches = itemId
          ? mr.items.map((mi, i) => (idOf(mi.item) === itemId ? i : -1)).filter((i) => i >= 0)
          : [];
        if (matches.length !== 1) {
          throw ApiError.badRequest(
            matches.length > 1
              ? `"${line.itemName}" appears on more than one line of ${mr.requisitionNo}; pick the MR line to issue against.`
              : `"${line.itemName}" is not a line of ${mr.requisitionNo}. Load the items from the MR again.`
          );
        }
        idx = matches[0];
      }
      // The goods taken (the line's own lot / item) must be the goods the MR line reserves, also for lines without a
      // master (type + name): checked on the item key, never only when both lines have a master (goodsMatch)
      if (goodsMatch(line, mr.items[idx]) === 'other') {
        throw ApiError.badRequest(`"${line.itemName}" is not the item on line ${idx + 1} of ${mr.requisitionNo} ("${mr.items[idx].itemName}"). Issue that line's own item.`);
      }
      line.mrItemIndex = idx;
      line.mrItemId = mr.items[idx]._id;
      line.requestedQty = mr.items[idx].quantity;
    });
    return items;
  }

  /**
   * Lines linked by linkToMr where one side has the master link and the other only type + name: the same goods only
   * when the master's stock rows carry that name (the alias rule the reservations use, stockReservation.aliasesOf).
   * Else refused: the lot taken would be another item than the one whose reservation is checked.
   */
  async assertAliasGoods(mr, items = []) {
    const pairs = items.map((line) => ({ line, mrLine: mr.items[line.mrItemIndex] }))
      .filter(({ line, mrLine }) => mrLine && goodsMatch(line, mrLine) === 'alias');
    if (!pairs.length) return;
    // The master-linked side's key; its aliases are the type + name keys of its stock rows
    const refKey = ({ line, mrLine }) => stockReservation.keyOf(idOf(line.item) ? line : mrLine);
    const nameKey = ({ line, mrLine }) => stockReservation.keyOf(idOf(line.item) ? mrLine : line);
    const aliases = await stockReservation.aliasesOf([...new Set(pairs.map(refKey))]);
    const bad = pairs.find((p) => !(aliases.get(refKey(p)) || new Set()).has(nameKey(p)));
    if (bad) {
      throw ApiError.badRequest(`"${bad.line.itemName}" is not the item on line ${bad.line.mrItemIndex + 1} of ${mr.requisitionNo} ("${bad.mrLine.itemName}"). Issue that line's own item.`);
    }
  }

  /**
   * The unit maths of each line (B8, same factor rules as GRN / uom.js): the stock unit is the chosen lot's, else
   * the unit the item's stock rows are in, else the item master's, else the MR line's. Same unit → factor 1 (the
   * line is untouched); another unit → the master's factor (purchase units, paper maths), else the MR line's own
   * factor when the line is in the MR line's unit; no factor → refused. Sets conversionFactor, stockUom, stockQty.
   * lenient (draft save): a line without a conversion is kept as typed (factor 1, no stockUom) and refused at
   * confirm, as before (S4), so a draft is never lost over a unit.
   */
  async resolveIssueUnits(items = [], mr = null, session = null, { lenient = false } = {}) {
    for (const line of items) {
      const mrLine = mr && Number.isInteger(line.mrItemIndex) ? mr.items[line.mrItemIndex] : null;
      if (!line.unit) line.unit = (mrLine && mrLine.unit) || line.stockUom || '';
      const itemModel = line.itemModel ? String(line.itemModel) : null;
      const master = line.item && itemModel && mongoose.modelNames().includes(itemModel)
        // eslint-disable-next-line no-await-in-loop
        ? await mongoose.model(itemModel).findById(idOf(line.item)).select(MASTER_UOM_FIELDS).session(session).lean()
        : null;
      const masterUom = master ? uom.stockUomOf(master, itemModel) : '';
      let stockUom = line.stockUom;
      if (!stockUom) {
        // eslint-disable-next-line no-await-in-loop
        const rows = await this.stockCandidates(line, session);
        stockUom = (rows.find((r) => r.unit) || {}).unit;
      }
      stockUom = stockUom || masterUom || (mrLine && mrLine.stockUom) || line.unit;

      let factor = null;
      if (uom.sameUom(line.unit, stockUom)) factor = 1;
      else if (master && (!masterUom || uom.sameUom(masterUom, stockUom))) {
        factor = uom.factorFor(master, itemModel, line.unit, uom.normalizeUom(stockUom));
      }
      if (!(factor > 0) && mrLine && uom.sameUom(line.unit, mrLine.unit) && mrLine.stockUom
        && uom.sameUom(mrLine.stockUom, stockUom) && num(mrLine.conversionFactor) > 0) {
        factor = num(mrLine.conversionFactor);
      }
      if (!(factor > 0) && lenient) {
        line.conversionFactor = 1;
        line.stockUom = undefined;
        line.stockQty = round(num(line.issuedQty));
        continue; // eslint-disable-line no-continue
      }
      if (!(factor > 0)) {
        throw ApiError.badRequest(`"${line.itemName}" is stocked in ${stockUom}; this issue line is in ${line.unit} and there is no conversion from ${line.unit} to ${stockUom}. Issue it in ${stockUom}, or add ${line.unit} as a purchase unit on the item master.`);
      }
      line.stockUom = stockUom;
      line.conversionFactor = Math.round(factor * 1e9) / 1e9;
      line.stockQty = stockQtyOf(line);
    }
    return items;
  }

  /** Request lines → stored lines: stock details, MR links, unit maths, then the MR cap */
  async prepareLines(items, mr, session = null) {
    const lines = await this.enrichItemsWithStock(items.map(withoutDerived));
    if (mr) this.linkToMr(mr, lines);
    await this.resolveIssueUnits(lines, mr, session, { lenient: true });
    if (mr) await this.assertWithinMr(mr, lines);
    return lines;
  }

  /** Amount per line and in total */
  priceItems(items) {
    let totalAmount = 0;
    items.forEach((item) => {
      // The rate is per stock unit (the lot's rate): the amount is on the stock quantity
      item.amount = stockQtyOf(item) * num(item.rate);
      item.consumedQty = Math.max(0, num(item.issuedQty) - num(item.returnedQty));
      totalAmount += item.amount;
    });
    return totalAmount;
  }

  /**
   * Create a new material issue (draft)
   * @param {Object} data - Issue data
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Document>}
   */
  /** The issue this user already created with this form submission id (double click, retry), else null */
  async findByClientRequest(clientRequestId, userId) {
    if (!clientRequestId || !userId) return null;
    return MaterialIssue.findOne({ createdBy: userId, clientRequestId });
  }

  async create(data, userId) {
    const clientRequestId = String(data.clientRequestId || '').trim() || undefined;
    // Same form submission again: the issue it created, not a second one
    const again = await this.findByClientRequest(clientRequestId, userId);
    if (again) return again;
    const items = (data.items || []).filter((item) => num(item.issuedQty) > 0);
    if (items.length === 0) throw ApiError.badRequest('Enter an issue quantity for at least one item');

    let mr = null;
    if (data.materialRequisition) {
      mr = await this.loadIssuableMr(data.materialRequisition);
      // Issued against an MR: the job is the MR's Job Card, never another one from the request
      data.jobCard = this.jobCardOfMr(mr, data.jobCard);
    }

    // Stock details, MR line links, unit maths (B8) and the MR cap
    const enrichedItems = await this.prepareLines(items, mr);
    const totalAmount = this.priceItems(enrichedItems);

    // Number and save in one transaction: a failed save gives the number back (no gaps)
    let issue = await createNumbered(MaterialIssue, 'issueNumber', (s) => MaterialIssue.generateIssueNumber(s), {
      ...data,
      clientRequestId,
      items: enrichedItems,
      totalAmount,
      issueStatus: ISSUE_STATUS.DRAFT,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    }).catch(async (error) => {
      // Two copies of the same submission at the same instant: the unique index lets one in; the other gets it
      if (error && error.code === 11000 && clientRequestId && /clientRequestId/.test(String(error.message))) {
        const first = await this.findByClientRequest(clientRequestId, userId);
        if (first) return { duplicate: first };
      }
      throw error;
    });
    if (issue && issue.duplicate) return issue.duplicate;

    logger.info('Material Issue created', {
      id: issue._id,
      issueNumber: issue.issueNumber,
      userId,
    });

    return issue;
  }

  /**
   * Update a material issue (draft only)
   * @param {string} id - Issue ID
   * @param {Object} data - Update data
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Document>}
   */
  async update(id, data, userId) {
    const issue = await MaterialIssue.findOne({ _id: id, status: { $ne: STATUS.DELETED } });

    if (!issue) {
      throw ApiError.notFound('Material Issue not found');
    }

    if (issue.issueStatus !== ISSUE_STATUS.DRAFT) {
      throw ApiError.badRequest(
        `Cannot update issue in '${issue.issueStatus}' status. Only draft issues can be updated.`
      );
    }
    assertEditable(issue, { modelName: 'MaterialIssue' });

    const set = { ...data };
    ['issueStatus', 'status', 'docstatus', 'amendedFrom', 'issueNumber'].forEach((f) => delete set[f]);

    const mrId = data.materialRequisition !== undefined ? data.materialRequisition : issue.materialRequisition;
    const mrChanged = data.materialRequisition !== undefined && idOf(data.materialRequisition) !== idOf(issue.materialRequisition);

    let mr = null;
    if (data.items) {
      const items = data.items.filter((item) => num(item.issuedQty) > 0);
      if (items.length === 0) throw ApiError.badRequest('Enter an issue quantity for at least one item');
      mr = mrId ? await this.loadIssuableMr(mrId) : null;
      set.items = await this.prepareLines(items, mr);
      set.totalAmount = this.priceItems(set.items);
    } else if (mrChanged && mrId) {
      // Same lines against another MR: they must fit that MR
      mr = await this.loadIssuableMr(mrId);
      const items = issue.items.map((item) => ({ ...item.toObject(), mrItemIndex: null, mrItemId: null }));
      await this.assertWithinMr(mr, items);
      set.items = items;
    }
    // Against an MR the job stays the MR's Job Card: another one in the request is refused, another MR brings its own
    if (mrId && (data.jobCard !== undefined || mrChanged)) {
      const ofMr = mr || await MaterialRequisition.findOne({ _id: mrId, status: { $ne: STATUS.DELETED } }).select('requisitionNo jobCard').lean();
      if (ofMr) set.jobCard = this.jobCardOfMr(ofMr, data.jobCard);
    }
    set.updatedBy = userId;

    // Conditional write: an issue confirmed (or deleted) in the meantime is not changed afterwards
    assertVersion(issue, expectedVersionOf(data), issue.issueNumber); // someone else saved since this user opened it (#63)
    const saved = await MaterialIssue.findOneAndUpdate(
      { _id: id, issueStatus: ISSUE_STATUS.DRAFT, status: { $ne: STATUS.DELETED }, ...docstatusFilter(DOCSTATUS.DRAFT), ...versionFilter(issue) },
      bumpVersion({ $set: set }),
      { new: true, runValidators: true }
    );
    if (!saved) throw ApiError.conflict(`${issue.issueNumber} changed in the meantime. Reload and try again.`);

    logger.info('Material Issue updated', {
      id: saved._id,
      issueNumber: saved.issueNumber,
      userId,
    });

    return saved;
  }

  /**
   * Enrich items with stock and location information
   * @param {Array} items - Items to enrich
   * @returns {Array} - Enriched items
   */
  async enrichItemsWithStock(items) {
    const enrichedItems = [];

    for (const item of items) {
      let enrichedItem = { ...item };

      // If inventory stock is provided, get details
      if (item.inventoryStock) {
        const stock = await InventoryStock.findOne({ _id: item.inventoryStock, status: { $ne: STATUS.DELETED } });
        if (!stock) throw ApiError.badRequest(`The stock lot chosen for "${item.itemName}" was not found`);
        enrichedItem.itemType = stock.itemType;
        enrichedItem.item = stock.item;
        enrichedItem.itemModel = stock.itemModel;
        enrichedItem.itemCode = stock.itemCode;
        enrichedItem.itemName = stock.itemName || item.itemName;
        enrichedItem.specification = stock.specification;
        // The line keeps its own unit (e.g. the MR's Ream); the lot's unit is the stock unit (B8)
        enrichedItem.unit = !item.unit || uom.sameUom(item.unit, stock.unit) ? stock.unit : item.unit;
        enrichedItem.stockUom = stock.unit;
        enrichedItem.batchNumber = stock.batchNumber;
        enrichedItem.fromLocation = stock.location;
        enrichedItem.locationName = stock.locationName;
        enrichedItem.rate = stock.rate || 0;
      }

      // If location is provided but no name, get it
      if (item.fromLocation && !enrichedItem.locationName) {
        const location = await InventoryLocation.findById(item.fromLocation);
        if (location) {
          enrichedItem.locationName = location.fullName;
        }
      }

      enrichedItems.push(enrichedItem);
    }

    return enrichedItems;
  }

  // ------------------------------------------------------------------ confirm (stock out)

  /**
   * Confirm issue: takes the material out of stock. One transaction: the draft is claimed (a second click / a
   * parallel confirm finds it already issued), every line is taken from stock in full or nothing is (no partial
   * issue), a ledger row is written per stock lot, and the MR's issued quantities are raised.
   *
   * @param {string} id - Issue ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async confirmIssue(id, userId) {
    const issue = await withTransaction(async (session) => {
      const now = new Date();
      // Issued = submitted (docstatus 0 -> 1)
      const claimed = await MaterialIssue.findOneAndUpdate(
        { _id: id, issueStatus: ISSUE_STATUS.DRAFT, status: { $ne: STATUS.DELETED }, ...docstatusFilter(DOCSTATUS.DRAFT) },
        { $set: { issueStatus: ISSUE_STATUS.ISSUED, docstatus: DOCSTATUS.SUBMITTED, issuedAt: now, issuedBy: userId, updatedBy: userId } },
        { new: true, session }
      );
      if (!claimed) {
        const current = await MaterialIssue.findById(id).select('issueNumber issueStatus status').session(session).lean();
        if (!current || current.status === STATUS.DELETED) throw ApiError.notFound('Material Issue not found');
        throw ApiError.badRequest(
          `${current.issueNumber} is ${String(current.issueStatus).replace(/_/g, ' ')}; only a draft issue can be confirmed.`
        );
      }

      const lines = claimed.items.filter((item) => num(item.issuedQty) > 0);
      if (lines.length === 0) throw ApiError.badRequest('Cannot confirm issue without items');

      // Checked again here, inside the transaction: the MR may have been cancelled or issued by another issue
      let mr = null;
      if (claimed.materialRequisition) {
        mr = await this.loadIssuableMr(claimed.materialRequisition, session);
        this.linkToMr(mr, lines);
        // Issued to the MR's job (a draft saved before this rule may carry another Job Card)
        claimed.jobCard = mr.jobCard;
      }
      // Lines without their unit maths (drafts from before B8, or a unit without a conversion) get it now, strictly:
      // no conversion → refused, nothing issued. Saved lines keep their factor.
      await this.resolveIssueUnits(lines.filter((line) => !line.stockUom), mr, session);
      if (mr) await this.assertWithinMr(mr, lines);

      // Stock kept for other Job Card MRs cannot be issued here (only this MR's reservation + free stock)
      await this.assertNotReservedForOthers(mr, lines, session);

      // Booked on the issue's date (ERPNext posting date; user decision B, 2026-10-24), not the confirm day: an issue
      // dated today posts now, an earlier day at the end of that day, and so obeys the period lock like a GRN or a
      // transfer. issuedAt stays the moment it was confirmed. A cancel later posts its reversal today.
      const postingAt = postingMomentOf(claimed.issueDate, now);
      await assertPostingOpen(postingAt, { userId }, session);
      const transactionIds = [];
      for (const item of lines) {
        transactionIds.push(...(await this.takeFromStock(claimed, item, userId, session, postingAt)));
      }
      claimed.inventoryTransactions = transactionIds;
      claimed.totalAmount = this.priceItems(claimed.items);
      await claimed.save({ session });

      // The MR's issued quantities, re-summed from its issues (this one included)
      if (mr) await this.recomputeMrIssuedQty(mr._id, userId, session, { link: claimed._id });

      return claimed;
    });

    logger.info('Material Issue confirmed - stock DEDUCTED', {
      id: issue._id,
      issueNumber: issue.issueNumber,
      jobCard: issue.jobCard || null,
      itemCount: issue.items.length,
      userId,
    });
    return issue;
  }

  /**
   * Refuse to issue stock that is reserved for another open Job Card MR. A line may use its own MR line's
   * reservation first, then free stock (shared by the issue's lines of the same item).
   * @param {Object|null} mr - the issue's MR (lines already linked by assertWithinMr), or null for a direct issue
   */
  async assertNotReservedForOthers(mr, lines, session) {
    const keyLine = (line) => (mr && Number.isInteger(line.mrItemIndex) && mr.items[line.mrItemIndex] ? mr.items[line.mrItemIndex] : line);
    const keys = lines.map((line) => stockReservation.keyOf(keyLine(line)));
    // One outflow of an item at a time (per-item lock in this transaction): two issues taking DIFFERENT lots of
    // the same item would otherwise both pass on the same free stock and eat a third MR's reservation
    await stockReservation.lockItems(keys, session);
    const allocation = await stockReservation.allocate(keys, { session });
    const freeLeft = new Map();
    const ownLeft = new Map();
    lines.forEach((line) => {
      const source = keyLine(line);
      const key = stockReservation.keyOf(source);
      const stock = stockReservation.usableFor(allocation, mr ? mr._id : null, line.mrItemIndex, source);
      if (!freeLeft.has(key)) freeLeft.set(key, stock.free);
      const ownKey = mr ? stockReservation.lineKey(mr._id, line.mrItemIndex) : null;
      if (ownKey && !ownLeft.has(ownKey)) ownLeft.set(ownKey, stock.reserved);
      // In the unit usableFor answers in: the MR line's (linked) or the issue line's own (B8)
      const qty = mr && source !== line ? mrQtyOf(line, source) : round(num(line.issuedQty));
      const fromOwn = ownKey ? Math.min(qty, ownLeft.get(ownKey)) : 0;
      if (ownKey) ownLeft.set(ownKey, round(ownLeft.get(ownKey) - fromOwn));
      const fromFree = round(qty - fromOwn);
      if (fromFree > freeLeft.get(key) + EPS) {
        const usable = round(fromOwn + freeLeft.get(key));
        const others = stock.holders.filter((h) => !mr || String(h.mrId) !== String(mr._id));
        const keptFor = others.length
          ? ` ${round(others.reduce((t, h) => t + h.qty, 0))} ${line.stockUom || line.unit || ''} is reserved for ${others.map((h) => h.requisitionNo).join(', ')}.`.replace(/ \./, '.')
          : '';
        throw ApiError.badRequest(
          `Only ${usable} ${source.unit || line.unit || ''} of "${line.itemName}" can be issued${mr ? ` for ${mr.requisitionNo}` : ''}.${keptFor} Nothing was issued.`.replace(/ \./g, '.')
        );
      }
      freeLeft.set(key, round(freeLeft.get(key) - fromFree));
    });
  }

  /** Stock lots that hold this line's item, oldest first (a lot chosen on the line is the only candidate) */
  async stockCandidates(item, session) {
    const base = { status: { $ne: STATUS.DELETED } };
    const heldBins = await mongoose.model('InventoryLocation').find({ locationType: { $in: ['quarantine', 'scrap', 'at_vendor', 'in_transit'] } }).select('_id fullName locationType').session(session).lean();
    const quarantine = new Set(heldBins.map((l) => String(l._id)));
    // An expired lot is never issued (S10): it waits for a re-test (new expiry) or is scrapped
    const today = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
    const expired = (s) => s.expiryDate && new Date(s.expiryDate) < today;
    if (item.inventoryStock) {
      // A lot named on the line follows the same rules as a picked one: goods in a held bin (quarantine, held by an
      // open purchase return or not; scrap; at a job worker; in transit) and expired lots are never issued
      const named = await InventoryStock.find({ ...base, _id: item.inventoryStock }).session(session);
      const lot = named[0];
      if (lot) {
        const what = `The lot chosen for "${lot.itemName}"${lot.batchNumber ? ` (batch ${lot.batchNumber})` : ''}`;
        const bin = lot.location && heldBins.find((l) => String(l._id) === String(lot.location));
        if (bin) {
          throw ApiError.badRequest(`${what} is in the ${String(bin.locationType).replace(/_/g, ' ')} bin ${bin.fullName || lot.locationName || ''}: goods held there are never issued${bin.locationType === 'quarantine' ? ' (release them from quarantine first, once no purchase return holds them)' : ''}. Choose a usable lot. Nothing was issued.`.replace(/ {2}/g, ' ').replace(/ :/, ':'));
        }
        if (expired(lot)) {
          throw ApiError.badRequest(`${what} expired on ${new Date(lot.expiryDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })}: an expired lot is never issued (re-test it with a new expiry date, or scrap it). Choose another lot. Nothing was issued.`);
        }
      }
      return named;
    }
    // A bin / batch named on the line narrows the pick (#58, #30); quarantine never issues
    if (item.fromLocation) base.location = item.fromLocation;
    if (item.batchNumber) base.batchNumber = item.batchNumber;
    const rows = item.item
      ? await InventoryStock.find({ ...base, item: item.item }).session(session)
      // Films / packing / other have no master item: the stock row carries the same name and type
      : await InventoryStock.find({
        ...base,
        itemType: item.itemType,
        itemName: { $regex: new RegExp(`^${escapeRegex(String(item.itemName || '').trim())}$`, 'i') },
      }).session(session);
    // FEFO (#60): first the lots that expire / need re-test soonest, then the oldest receipt (FIFO)
    const dateOf = (s) => (s.expiryDate ? new Date(s.expiryDate).getTime() : s.retestDate ? new Date(s.retestDate).getTime() : Infinity);
    return rows
      .filter((s) => !s.location || !quarantine.has(String(s.location)))
      .filter((s) => !expired(s))
      .sort((a, b) => dateOf(a) - dateOf(b) || new Date(a.createdAt) - new Date(b.createdAt) || String(a._id).localeCompare(String(b._id)));
  }

  /**
   * Take one issue line's full quantity out of stock (oldest lot first, spread over lots when needed), or refuse.
   * Records the lots on the line (stockAllocations) and writes one ledger row per lot.
   * @returns {Promise<Array>} ledger row ids
   */
  async takeFromStock(issue, item, userId, session, postingAt = null) {
    // Stock moves in the stock unit: the line quantity × its factor (B8; factor 1 when the line is in the stock unit)
    const qty = stockQtyOf(item);
    const unit = item.stockUom || item.unit || '';
    // A back-dated issue takes from each lot only what it had on that date and kept ever since (the ledger refuses a
    // movement that would make a lot negative on any later date); dated today: its free stock now
    const backdated = postingAt && isBackdated(postingAt);
    const lots = await this.stockCandidates(item, session);
    const canGive = new Map();
    for (const s of lots) canGive.set(idOf(s._id), backdated ? await freeFrom(s, postingAt, session) : available(s)); // eslint-disable-line no-await-in-loop
    const availableOf = (s) => canGive.get(idOf(s._id)) || 0;
    const candidates = lots.filter((s) => availableOf(s) > EPS);
    // Every lot must be in the line's stock unit (S4): an issue converted to kg never takes sheets as kg
    const other = unit && candidates.find((s) => s.unit && !uom.sameUom(s.unit, unit));
    if (other) {
      throw ApiError.badRequest(`"${item.itemName}" is stocked in ${other.unit}; this issue line converts to ${unit}. Issue it in ${other.unit}. Nothing was issued.`);
    }
    const total = round(candidates.reduce((sum, s) => sum + availableOf(s), 0));
    if (total + EPS < qty) {
      const then = backdated ? ` on ${new Date(postingAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })} (the issue date; stock used since counts too)` : '';
      throw ApiError.badRequest(
        total <= EPS
          ? `No stock of "${item.itemName}" is available${then} (${qty} ${unit} to issue). Nothing was issued.`.replace(/ \)/, ')')
          : `Not enough stock of "${item.itemName}"${then}: ${total} ${unit} available, ${qty} ${unit} to issue. Nothing was issued.`
      );
    }

    const allocations = [];
    const transactionIds = [];
    const lineKey = item._id ? `line-${item._id}` : `line-${issue.items.indexOf(item)}`;
    let left = qty;
    let value = 0;
    for (const stock of candidates) {
      if (left <= EPS) break;
      const take = round(Math.min(left, availableOf(stock)));
      // One ledger movement per lot; it refuses when the lot no longer has `take` free (another issue was faster)
      const { stock: after, transaction: txn } = await postStockMovement(
        {
          stockId: stock._id,
          itemName: item.itemName,
          qty: -take,
          transactionType: TRANSACTION_TYPE.ISSUE,
          referenceType: 'MaterialIssue',
          referenceId: issue._id,
          referenceNumber: issue.issueNumber,
          idempotencyKey: `MaterialIssue:${issue._id}:issue:${lineKey}:lot-${stock._id}`,
          userId,
          ...(postingAt ? { postingDate: postingAt } : {}),
          remarks: `Issued for ${issue.issueNumber}`,
        },
        session
      );
      allocations.push({ inventoryStock: after._id, quantity: take, returnedQty: 0, transaction: txn._id });
      transactionIds.push(txn._id);
      // The value the ledger booked for this lot (its rate at the moment it left), not the draft's rate
      value += Math.abs(num(txn.quantity)) * num(txn.rate);
      left = round(left - take);

      logger.info(`[STOCK DEDUCT] Issued ${take} ${after.unit} of ${after.itemName}`, {
        issueNumber: issue.issueNumber,
        stockId: after._id,
        newQty: after.quantity,
      });
    }

    item.stockAllocations = allocations;
    if (allocations.length === 1) {
      const lot = candidates.find((s) => idOf(s._id) === idOf(allocations[0].inventoryStock));
      if (!item.fromLocation) item.fromLocation = lot.location;
      if (!item.locationName) item.locationName = lot.locationName;
      if (!item.batchNumber) item.batchNumber = lot.batchNumber;
    }
    // The line costs what the ledger took (one lot: its rate; several lots: their weighted rate). A lot chosen on
    // the draft carried the lot's rate THEN; a receipt since may have moved the moving average
    if (qty > 0) item.rate = round(value / qty);
    return transactionIds;
  }

  // ------------------------------------------------------------------ returns (stock back in)

  /**
   * The lots a line's material was taken from, with what each can still take back.
   * Issues confirmed before stockAllocations existed: read from this issue's ledger rows for the same item.
   */
  async allocationsOf(issue, item, session) {
    if (item.stockAllocations && item.stockAllocations.length) {
      return { legacy: false, lots: item.stockAllocations };
    }
    const rows = await InventoryTransaction.find({
      referenceType: 'MaterialIssue',
      referenceId: issue._id,
      transactionType: TRANSACTION_TYPE.ISSUE,
      ...(item.inventoryStock
        ? { inventoryStock: item.inventoryStock }
        : { itemName: { $regex: new RegExp(`^${escapeRegex(String(item.itemName || '').trim())}$`, 'i') } }),
    }).sort({ createdAt: 1 }).session(session).lean();
    const taken = round(Math.min(stockQtyOf(item), rows.reduce((sum, r) => sum + Math.abs(num(r.quantity)), 0)));
    if (!rows.length || taken <= EPS) return { legacy: true, lots: [] };
    // Everything already returned on this line came off the first lot
    return {
      legacy: true,
      lots: [{ inventoryStock: rows[0].inventoryStock, quantity: taken, returnedQty: Math.min(taken, stockQtyOf(item, item.returnedQty)) }],
    };
  }

  /**
   * The rate each lot's goods left with: the issue's ledger row of that lot (stockAllocations.transaction), else the
   * line's rate (issues from before the allocations), else null (unknown: the lot's current rate is used).
   * @returns {Promise<Function>} lot -> rate | null
   */
  async issuedRates(lots, item, session) {
    const ids = lots.map((lot) => lot.transaction).filter(Boolean);
    const rows = ids.length ? await InventoryTransaction.find({ _id: { $in: ids } }).select('rate').session(session).lean() : [];
    const byId = new Map(rows.map((r) => [idOf(r._id), num(r.rate)]));
    return (lot) => {
      if (lot.transaction && byId.has(idOf(lot.transaction))) return byId.get(idOf(lot.transaction));
      return num(item.rate) > 0 ? num(item.rate) : null;
    };
  }

  /**
   * Record return of materials: the returned quantity goes back into the stock lots it was taken from.
   * One transaction: stock, ledger rows and the issue change together, or nothing changes.
   *
   * Supports both single item mode and bulk mode
   * @param {string} id - Issue ID
   * @param {Object} returnData - Single: { itemIndex, returnedQty, reason } OR Bulk: { returnDate, returnReason, items: [...] }
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async recordReturn(id, returnData, userId) {
    // Rejected later at the machine (#45): the goods go to quarantine, not back to the usable lot
    const toQuarantine = returnData.returnTo === 'quarantine';
    if (toQuarantine && String(returnData.reason || returnData.returnReason || '').trim().length < 5) {
      throw ApiError.badRequest('Say why the goods go to quarantine (at least 5 characters).');
    }
    // Determine mode: bulk or single item
    const isBulkMode = Array.isArray(returnData.items);
    const returnItems = isBulkMode
      ? returnData.items.map((item) => ({
          itemIndex: item.itemIndex,
          returnedQty: num(item.returnedQty || item.returnQuantity),
          reason: item.reason || returnData.returnReason || returnData.reason,
        }))
      : [
          {
            itemIndex: returnData.itemIndex,
            returnedQty: num(returnData.returnedQty),
            reason: returnData.reason,
          },
        ];

    if (returnItems.some((r) => r.returnedQty < 0)) throw ApiError.badRequest('Return quantity cannot be negative');
    const validReturns = returnItems.filter((r) => r.returnedQty > 0);
    if (validReturns.length === 0) {
      throw ApiError.badRequest('No valid return quantities provided');
    }

    const issue = await withTransaction(async (session) => {
      const doc = await MaterialIssue.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (!doc) throw ApiError.notFound('Material Issue not found');
      if (!RETURNABLE.includes(doc.issueStatus)) {
        throw ApiError.badRequest(
          `${doc.issueNumber} is ${String(doc.issueStatus).replace(/_/g, ' ')}; only issued material can be returned.`
        );
      }

      // Booked on the return's date (ERPNext posting date, same rules as the issue: today = now, an earlier day = the
      // end of that day; the period lock applies). Never before the issue itself, never in the future (validator)
      const returnedOn = returnData.returnDate || null;
      if (returnedOn && istDayOf(returnedOn) < istDayOf(doc.issueDate || doc.issuedAt || new Date())) {
        throw ApiError.badRequest(`The return date cannot be before the issue date of ${doc.issueNumber} (${new Date(doc.issueDate || doc.issuedAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })}). Nothing was returned.`);
      }
      const postingAt = postingMomentOf(returnedOn, new Date());
      await assertPostingOpen(postingAt, { userId }, session);

      for (const { itemIndex, returnedQty, reason } of validReturns) {
        const item = doc.items[itemIndex];
        if (!item) throw ApiError.badRequest(`Invalid item index: ${itemIndex}`);

        const { legacy, lots } = await this.allocationsOf(doc, item, session);
        // Lots are in the stock unit; the line, its returns and job work sends in the line unit (B8)
        const takenStock = round(lots.reduce((sum, lot) => sum + num(lot.quantity), 0));
        const taken = uom.fromStockQty(takenStock, factorOf(item));
        const sentToJobWork = num(item.sentToJobWorkQty);
        const alreadyReturned = num(item.returnedQty);
        const maxReturnable = round(Math.max(0, taken - alreadyReturned - sentToJobWork));
        if (returnedQty > maxReturnable + EPS) {
          throw ApiError.badRequest(
            `Cannot return ${returnedQty} ${item.unit || ''} of ${item.itemName}: at most ${maxReturnable} can be returned ` +
            `(taken from stock ${taken}, already returned ${alreadyReturned}, sent to job work ${sentToJobWork}).`
          );
        }

        // Back into the lots it came from, newest allocation first (or, rejected at the machine, into quarantine),
        // in the stock unit; a conversion rounding hair over what the lots can take back is what they can take
        const roomStock = round(lots.reduce((sum, lot) => sum + Math.max(0, num(lot.quantity) - num(lot.returnedQty)), 0));
        const returnStock = stockQtyOf(item, returnedQty);
        let left = returnStock > roomStock && returnStock - roomStock < 1e-4 ? roomStock : returnStock;
        let firstTxn = null;
        // Goods come back at the rate they left with (the issue's own ledger row per lot), not at the lot's rate
        // now: a receipt in between moved the moving average, and the return must not revalue them (ERPNext
        // "return against" uses the outgoing rate). Issues from before stockAllocations: the line's rate.
        const issuedRate = await this.issuedRates(lots, item, session);
        if (toQuarantine) {
          const quarantine = await require('./inventoryLocation.service').ensureQuarantine(session);
          const newest = lots.length ? lots[lots.length - 1] : null;
          const firstLot = newest ? await InventoryStock.findById(newest.inventoryStock).session(session).lean() : null;
          const rateBack = newest ? issuedRate(newest) : null;
          const { transaction: txn } = await postStockMovement({
            item: item.item || undefined, itemType: item.itemType, itemModel: item.item ? item.itemModel : undefined, itemCode: item.itemCode, itemName: item.itemName,
            specification: item.specification, location: quarantine._id, locationName: quarantine.fullName, batchNumber: firstLot?.batchNumber || item.batchNumber || undefined,
            unit: firstLot?.unit || item.stockUom || item.unit, qty: left, rate: rateBack ?? (firstLot ? firstLot.rate : item.rate), revalue: true,
            transactionType: TRANSACTION_TYPE.RETURN, movementType: 'to_quarantine', referenceType: 'MaterialIssue', referenceId: doc._id, referenceNumber: doc.issueNumber,
            idempotencyKey: `MaterialIssue:${doc._id}:return-${doc.returns.length}:line-${itemIndex}:quarantine`, userId, postingDate: postingAt,
            remarks: `Rejected at the machine, from ${doc.issueNumber}: ${reason}`,
          }, session);
          firstTxn = txn._id;
          // The lots are still accounted as returned (nothing can be returned twice), without stock going back to them
          for (const lot of [...lots].reverse()) {
            if (left <= EPS) break;
            const room = round(num(lot.quantity) - num(lot.returnedQty));
            if (room <= EPS) continue;
            const put = round(Math.min(left, room));
            if (!legacy) lot.returnedQty = round(num(lot.returnedQty) + put);
            left = round(left - put);
          }
        }
        for (const lot of toQuarantine ? [] : [...lots].reverse()) {
          if (left <= EPS) break;
          const room = round(num(lot.quantity) - num(lot.returnedQty));
          if (room <= EPS) continue;
          const put = round(Math.min(left, room));
          const rateBack = issuedRate(lot);
          const { transaction: txn } = await postStockMovement(
            {
              stockId: lot.inventoryStock,
              itemName: item.itemName,
              qty: put,
              // back in at the rate it was issued at (moving average of the lot); unknown: at the lot's rate
              ...(rateBack !== null ? { rate: rateBack, revalue: true } : {}),
              transactionType: TRANSACTION_TYPE.RETURN,
              referenceType: 'MaterialIssue',
              referenceId: doc._id,
              referenceNumber: doc.issueNumber,
              idempotencyKey: `MaterialIssue:${doc._id}:return-${doc.returns.length}:line-${itemIndex}:lot-${idOf(lot.inventoryStock)}`,
              userId,
              postingDate: postingAt,
              remarks: `Returned from ${doc.issueNumber}`,
              missingMessage: `The stock lot "${item.itemName}" was taken from no longer exists, so the return cannot be booked. Nothing was returned.`,
            },
            session
          );
          if (!legacy) lot.returnedQty = round(num(lot.returnedQty) + put);
          firstTxn = firstTxn || txn._id;
          left = round(left - put);
        }
        if (left > EPS) {
          throw ApiError.badRequest(`Cannot return ${returnedQty} of ${item.itemName}: only ${uom.fromStockQty(round(returnStock - left), factorOf(item))} can go back to stock.`);
        }

        item.returnedQty = round(alreadyReturned + returnedQty);
        item.consumedQty = Math.max(0, round(num(item.issuedQty) - item.returnedQty));
        if (doc.jobCard && round(taken - item.returnedQty - sentToJobWork) <= EPS) item.reservationStatus = 'returned';

        doc.returns.push({
          returnDate: returnData.returnDate || new Date(),
          itemIndex,
          returnedQty,
          returnedBy: userId,
          returnTo: toQuarantine ? 'quarantine' : 'stock',
          reason,
          transactionId: firstTxn,
        });
      }

      // Update issue status based on all items
      if (doc.isFullyReturned) {
        doc.issueStatus = ISSUE_STATUS.RETURNED;
      } else if (doc.isPartiallyReturned) {
        doc.issueStatus = ISSUE_STATUS.PARTIALLY_RETURNED;
      }
      doc.updatedBy = userId;
      await doc.save({ session });
      // Returned material no longer counts as issued on the MR (re-summed: issued − returned)
      if (doc.materialRequisition) await this.recomputeMrIssuedQty(doc.materialRequisition, userId, session);
      return doc;
    });

    logger.info('Material return recorded - stock added back to inventory', {
      id: issue._id,
      issueNumber: issue.issueNumber,
      itemsReturned: validReturns.length,
      userId,
    });

    return issue;
  }

  // ------------------------------------------------------------------ cancel a return from the floor

  /** The ledger rows a return was booked with (one per lot, or the quarantine row): found by their idempotency keys */
  async returnRows(doc, returnIndex, session) {
    const prefix = `MaterialIssue:${idOf(doc._id)}:return-${returnIndex}:`;
    return InventoryTransaction.find({
      referenceType: 'MaterialIssue', referenceId: doc._id, reversalOf: null, idempotencyKey: { $regex: new RegExp(`^${escapeRegex(prefix)}`) },
    }).sort({ createdAt: 1, _id: 1 }).session(session).lean();
  }

  /**
   * Each return with its state, worked out from its ledger rows (ERPNext is_cancelled: a cancelled return's rows are
   * flagged and reversed, the return entry itself is never edited or removed): cancelled, cancelledAt, cancelReason.
   * For the screens (GET) and the cancel response.
   * @returns {Promise<Object>} a plain copy of the issue
   */
  async withReturnStatus(issue, session = null) {
    const plain = issue && typeof issue.toObject === 'function' ? issue.toObject({ virtuals: true }) : { ...issue };
    if (!(plain.returns || []).length) return plain;
    const rows = await InventoryTransaction.find({
      referenceType: 'MaterialIssue', referenceId: plain._id, reversalOf: null, idempotencyKey: { $regex: new RegExp(`^MaterialIssue:${escapeRegex(idOf(plain._id))}:return-`) },
    }).select('idempotencyKey isCancelled cancelledAt cancelReason').session(session).lean();
    const byReturn = new Map();
    rows.forEach((r) => {
      const n = Number((String(r.idempotencyKey).match(/:return-(\d+):/) || [])[1]);
      if (!byReturn.has(n)) byReturn.set(n, []);
      byReturn.get(n).push(r);
    });
    plain.returns = plain.returns.map((entry, n) => {
      const own = byReturn.get(n) || [];
      const cancelled = own.length > 0 && own.every((r) => r.isCancelled);
      return cancelled ? { ...entry, cancelled: true, cancelledAt: own[0].cancelledAt, cancelReason: own[0].cancelReason } : { ...entry, cancelled: false };
    });
    return plain;
  }

  /**
   * Cancel one return from the floor (the goods it booked back go out to the floor again), e.g. a return keyed
   * twice or against the wrong issue. One transaction:
   *  - the return's own ledger rows are reversed (new reversal rows; the originals are only flagged cancelled), so
   *    it is refused when its goods are no longer there (issued again, moved, scrapped): "already used"
   *  - a return to quarantine: refused for goods an open purchase return holds in that quarantine row
   *  - a return to usable stock: the goods may meanwhile be reserved for other Job Card MRs; only free stock + the
   *    issue's own MR line (which needs them again) can be taken (assertOutflowKeepsReserved)
   *  - the line's returned quantity, its lots' returnedQty, the issue status and the MR's issued quantities follow
   * Once every return is cancelled the issue itself can be cancelled again.
   * @param {number} returnIndex - position in issue.returns (0 = the first return)
   */
  async cancelReturn(id, returnIndex, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for cancelling the return (at least 5 characters)');
    const n = Number(returnIndex);
    const issue = await withTransaction(async (session) => {
      const doc = await MaterialIssue.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (!doc) throw ApiError.notFound('Material Issue not found');
      const label = `Return ${n + 1} of ${doc.issueNumber}`;
      if (!RETURNABLE.includes(doc.issueStatus) && doc.issueStatus !== ISSUE_STATUS.RETURNED) {
        throw ApiError.badRequest(`${doc.issueNumber} is ${String(doc.issueStatus).replace(/_/g, ' ')}; its returns cannot be cancelled.`);
      }
      const entry = Number.isInteger(n) ? doc.returns[n] : null;
      if (!entry) throw ApiError.badRequest(`${doc.issueNumber} has no return ${Number.isInteger(n) ? n + 1 : returnIndex}.`);
      const item = doc.items[entry.itemIndex];
      if (!item) throw ApiError.badRequest(`${label} points to a line that no longer exists.`);
      const rows = await this.returnRows(doc, n, session);
      if (!rows.length) {
        throw ApiError.badRequest(`${label} was booked before returns could be cancelled (its stock rows cannot be told apart). Correct it with a stock adjustment instead.`);
      }
      const live = rows.filter((r) => !r.isCancelled);
      if (!live.length) throw ApiError.badRequest(`${label} is already cancelled.`);

      // The rows the goods went into, as they are now
      const stockRows = await InventoryStock.find({ _id: { $in: live.map((r) => r.inventoryStock) } }).session(session).lean();
      const rowOf = new Map(stockRows.map((r) => [idOf(r._id), r]));
      // Quarantine: goods an open purchase return holds in the same row are the supplier's, not this return's
      const { returnsHolding } = require('./stockTransfer.service');
      for (const r of live.filter((x) => x.movementType === 'to_quarantine')) {
        const row = rowOf.get(idOf(r.inventoryStock));
        if (!row) continue;
        // eslint-disable-next-line no-await-in-loop
        const holds = await returnsHolding(row, session);
        const heldQty = round(holds.reduce((t, h) => t + h.qty, 0));
        const free = round(Math.max(0, num(row.quantity) - heldQty));
        if (num(r.quantity) > free + EPS) {
          throw ApiError.badRequest(`${label} cannot be cancelled: only ${free} ${row.unit || ''} of "${row.itemName}" in quarantine are not held by purchase returns (${holds.map((h) => h.returnNumber).join(', ')}); ${num(r.quantity)} would leave. Nothing was changed.`.replace(/ {2}/g, ' '));
        }
      }
      // Usable stock: never the goods kept for other Job Card MRs (this issue's MR line takes them back itself)
      const own = doc.materialRequisition && Number.isInteger(item.mrItemIndex) ? [{ mrId: doc.materialRequisition, lineIndex: item.mrItemIndex }] : [];
      await stockReservation.assertOutflowKeepsReserved(
        live.map((r) => ({ row: rowOf.get(idOf(r.inventoryStock)) || { ...r, unit: r.unit }, qty: num(r.quantity) })),
        { session, documentNo: label, verb: 'taken back to the floor', own }
      );

      // The return's rows reversed (refused when the goods were used since)
      for (const r of live) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await reverseMovement(r._id, { reason: `${label} cancelled: ${text}`, userId }, session);
        } catch (error) {
          if (error.statusCode === 400 && /Not enough stock/.test(error.message)) {
            throw ApiError.badRequest(`${label} cannot be cancelled: its goods were already used (${error.message}). Nothing was changed.`);
          }
          throw error;
        }
      }

      // The line and its lots: what came back is no longer returned (the lots can take it back again later)
      const lots = item.stockAllocations || [];
      const unbook = (lot, qty) => {
        const take = round(Math.min(qty, num(lot.returnedQty)));
        lot.returnedQty = round(num(lot.returnedQty) - take);
        return take;
      };
      live.forEach((r) => {
        let left = round(num(r.quantity));
        // A lot return names its lot; a quarantine return booked the lots newest first, undone the same way
        const order = r.movementType === 'to_quarantine' ? [...lots].reverse() : lots.filter((lot) => idOf(lot.inventoryStock) === idOf(r.inventoryStock));
        for (const lot of order) {
          if (left <= EPS) break;
          left = round(left - unbook(lot, left));
        }
      });
      const wasReturned = num(entry.returnedQty);
      item.returnedQty = round(Math.max(0, num(item.returnedQty) - wasReturned));
      item.consumedQty = Math.max(0, round(num(item.issuedQty) - item.returnedQty));
      if (item.reservationStatus === 'returned') item.reservationStatus = 'pending';
      if (doc.isFullyReturned) doc.issueStatus = ISSUE_STATUS.RETURNED;
      else if (doc.items.some((i) => num(i.returnedQty) > EPS)) doc.issueStatus = ISSUE_STATUS.PARTIALLY_RETURNED;
      else doc.issueStatus = ISSUE_STATUS.ISSUED;
      // History on the issue itself (the return entry stays as it was booked; its rows carry the cancel)
      const note = `Return ${n + 1} cancelled (${wasReturned} ${item.unit || ''} of ${item.itemName}): ${text}`.replace(/ {2}/g, ' ');
      doc.remarks = doc.remarks ? `${doc.remarks}\n${note}` : note;
      doc.updatedBy = userId;
      await doc.save({ session });
      // The material is out on the floor again: it counts as issued on the MR once more
      if (doc.materialRequisition) await this.recomputeMrIssuedQty(doc.materialRequisition, userId, session);
      return doc;
    });
    logger.info('Material return cancelled - goods back on the floor', { id, issueNumber: issue.issueNumber, returnIndex: n, userId });
    return this.withReturnStatus(await this.getById(id));
  }

  // ------------------------------------------------------------------ MR issued quantities

  /**
   * Re-sum an MR's issued quantity per line from its issues (status-updater style, never incremented): every issue
   * whose material left stock (issued / partially returned / returned, not cancelled or deleted) counts with
   * issued − returned. Lines are matched by mrItemId, else mrItemIndex, else the master item (same rule as POs).
   * Then the MR's status follows (refreshFulfillmentStatus). Running it again changes nothing.
   * @param {Object} options - link: an issue id to add to mr.materialIssues; unlink: one to remove
   */
  async recomputeMrIssuedQty(mrId, userId, session = null, options = {}) {
    const mr = await MaterialRequisition.findOne({ _id: mrId }).session(session);
    if (!mr) return null;
    const issues = await MaterialIssue.find({
      materialRequisition: mr._id,
      status: { $ne: STATUS.DELETED },
      issueStatus: { $in: COUNTED },
      docstatus: { $ne: DOCSTATUS.CANCELLED },
    }).select('_id items.mrItemId items.mrItemIndex items.item items.itemType items.itemName items.issuedQty items.returnedQty items.unit items.conversionFactor')
      .session(session).lean();

    const materialRequisitionService = require('./materialRequisition.service');
    const totals = mr.items.map(() => 0);
    issues.forEach((issue) => (issue.items || []).forEach((line) => {
      const index = materialRequisitionService.matchMrLine(mr, line);
      // Each issue line counts in the MR line's unit (B8): same unit as is, another unit through the stock unit
      if (index !== -1) totals[index] += mrQtyOf(line, mr.items[index], Math.max(0, num(line.issuedQty) - num(line.returnedQty)));
    }));
    mr.items.forEach((item, i) => { item.issuedQty = round(totals[i]); });

    if (options.link && !mr.materialIssues.some((x) => idOf(x) === idOf(options.link))) mr.materialIssues.push(options.link);
    if (options.unlink) mr.materialIssues = mr.materialIssues.filter((x) => idOf(x) !== idOf(options.unlink));
    mr.refreshFulfillmentStatus({ replacedByLine: await require('./reorderCover').coverOfMr(mr, session) });
    mr.updatedBy = userId;
    await mr.save({ session });
    return mr;
  }

  // ------------------------------------------------------------------ cancel / delete / amend

  /**
   * Cancel an issue (docstatus -> 2).
   *  - Draft: nothing left stock; it is just closed.
   *  - Issued: allowed only while nothing was returned (or every return was cancelled again, cancelReturn) and
   *    nothing was sent to job work. Its stock goes back to
   *    the same lots through the ledger (reversal rows; ledger rows are never edited), the MR's issued quantities
   *    are re-summed without it and the MR status follows. One transaction.
   * @param {string} id - Issue ID
   * @param {string} userId - User ID
   * @param {string} reason - Cancellation reason (required, 5+ characters, for an issued one)
   * @returns {Promise<Document>}
   */
  async cancel(id, userId, reason) {
    const issue = await MaterialIssue.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('issueNumber issueStatus docstatus remarks').lean();
    if (!issue) throw ApiError.notFound('Material Issue not found');
    if (issue.issueStatus !== ISSUE_STATUS.DRAFT) return this.cancelIssued(id, userId, reason);
    assertTransition(docstatusOf(issue, 'MaterialIssue'), DOCSTATUS.CANCELLED, issue.issueNumber);

    const cancelled = await MaterialIssue.findOneAndUpdate(
      { _id: id, issueStatus: ISSUE_STATUS.DRAFT, status: { $ne: STATUS.DELETED }, ...docstatusFilter(DOCSTATUS.DRAFT) },
      { $set: { issueStatus: ISSUE_STATUS.CANCELLED, docstatus: DOCSTATUS.CANCELLED, remarks: reason ? `Cancelled: ${reason}` : issue.remarks, updatedBy: userId } },
      { new: true }
    );
    if (!cancelled) throw ApiError.conflict(`${issue.issueNumber} changed in the meantime. Reload and try again.`);

    logger.info('Material Issue cancelled', { id, issueNumber: issue.issueNumber, cancelledBy: userId });
    return cancelled;
  }

  /** Cancel a confirmed issue: stock back to its lots, MR re-summed (see cancel) */
  async cancelIssued(id, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for cancelling (at least 5 characters)');

    const result = await withTransaction(async (session) => {
      const doc = await MaterialIssue.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (!doc) throw ApiError.notFound('Material Issue not found');
      const liveReturns = `${doc.issueNumber} cannot be cancelled: material was already returned against it. Cancel those returns first (each one while its goods are still in stock), then the issue.`;
      if (doc.issueStatus !== ISSUE_STATUS.ISSUED) {
        throw ApiError.badRequest(
          [ISSUE_STATUS.PARTIALLY_RETURNED, ISSUE_STATUS.RETURNED].includes(doc.issueStatus)
            ? liveReturns
            : `Cannot cancel issue in '${doc.issueStatus}' status.`
        );
      }
      assertTransition(docstatusOf(doc, 'MaterialIssue'), DOCSTATUS.CANCELLED, doc.issueNumber);
      // A return still standing (not cancelled) keeps the issue: its goods came back through it
      if (doc.items.some((i) => num(i.returnedQty) > EPS)) throw ApiError.badRequest(liveReturns);
      if ((doc.returns || []).length) {
        const standing = (await this.withReturnStatus(doc, session)).returns.filter((r) => !r.cancelled);
        if (standing.length) throw ApiError.badRequest(liveReturns);
      }
      const sent = doc.items.find((i) => num(i.sentToJobWorkQty) > EPS);
      if (sent) {
        throw ApiError.badRequest(`${doc.issueNumber} cannot be cancelled: ${sent.sentToJobWorkQty} ${sent.unit || ''} of ${sent.itemName} was sent to job work.`.replace(/ {2}/g, ' '));
      }

      // Claimed in the same state (a return / job work send at the same moment makes this fail)
      const claimed = await MaterialIssue.findOneAndUpdate(
        {
          _id: doc._id,
          issueStatus: ISSUE_STATUS.ISSUED,
          ...docstatusFilter(DOCSTATUS.SUBMITTED),
          // Same number of returns as checked (a return booked at the same moment makes this fail)
          returns: { $size: (doc.returns || []).length },
          'items.returnedQty': { $not: { $gt: 0 } },
          'items.sentToJobWorkQty': { $not: { $gt: 0 } },
        },
        { $set: { issueStatus: ISSUE_STATUS.CANCELLED, docstatus: DOCSTATUS.CANCELLED, remarks: doc.remarks ? `${doc.remarks}\nCancelled: ${text}` : `Cancelled: ${text}`, updatedBy: userId } },
        { new: true, session }
      );
      if (!claimed) throw ApiError.conflict(`${doc.issueNumber} changed in the meantime. Reload and try again.`);

      // Back into the lots it was taken from (reversal of each issue row)
      let reversed;
      try {
        reversed = await reverseMovement({ referenceType: 'MaterialIssue', referenceId: doc._id }, { reason: `${doc.issueNumber} cancelled: ${text}`, userId }, session);
      } catch (error) {
        if (error.statusCode === 400) throw ApiError.badRequest(`${doc.issueNumber} cannot be cancelled: ${error.message}`);
        throw error;
      }

      if (doc.materialRequisition) await this.recomputeMrIssuedQty(doc.materialRequisition, userId, session, { unlink: doc._id });
      return { issueNumber: doc.issueNumber, reversed: reversed.reversed };
    });

    logger.info('Issued Material Issue cancelled: stock back in its lots', { id, ...result, userId });
    const issue = (await this.getById(id)).toObject();
    issue.cancellation = result;
    return issue;
  }

  /** Only a draft issue can be deleted; once confirmed, its stock movements stay on record */
  async delete(id, userId, reason = 'No reason provided') {
    const issue = await MaterialIssue.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!issue) throw ApiError.notFound('Material Issue not found');
    if (issue.issueStatus !== ISSUE_STATUS.DRAFT) {
      throw ApiError.badRequest(
        `Only a draft Material Issue can be deleted. ${issue.issueNumber} is ${String(issue.issueStatus).replace(/_/g, ' ')}.`
      );
    }
    assertEditable(issue, { modelName: 'MaterialIssue' });
    const deleted = await MaterialIssue.findOneAndUpdate(
      { _id: id, issueStatus: ISSUE_STATUS.DRAFT, status: { $ne: STATUS.DELETED }, ...docstatusFilter(DOCSTATUS.DRAFT) },
      { status: STATUS.DELETED, updatedBy: userId },
      { new: true, context: { reason, userId } }
    );
    if (!deleted) throw ApiError.conflict(`${issue.issueNumber} changed in the meantime. Reload and try again.`);
    logger.info('Material Issue deleted', { id, issueNumber: issue.issueNumber, userId });
    return deleted;
  }

  /**
   * Amend a cancelled issue: a draft copy <number>-1 (amendedFrom) with the same MR / job card and lines (same
   * stock lot when one was chosen), nothing issued yet. It is checked against the MR and stock when confirmed.
   */
  async amend(id, userId) {
    const original = await MaterialIssue.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!original) throw ApiError.notFound('Material Issue not found');
    await assertAmendable(MaterialIssue, original);
    if (original.materialRequisition) {
      const mr = await this.loadIssuableMr(original.materialRequisition);
      await this.assertWithinMr(mr, original.items.map((line) => plainLine(line)));
    }
    const amended = await withTransaction((session) => createAmendment(MaterialIssue, original, {
      issueStatus: ISSUE_STATUS.DRAFT,
      issueDate: new Date(),
      issuedAt: undefined,
      issuedBy: undefined,
      returns: [],
      inventoryTransactions: [],
      items: original.items.map((line) => ({
        ...plainLine(line),
        returnedQty: 0,
        consumedQty: 0,
        sentToJobWorkQty: 0,
        reservationStatus: 'pending',
        stockAllocations: [],
      })),
      remarks: String(original.remarks || '').split('\n').filter((l) => !/^Cancelled: /.test(l)).join('\n') || undefined,
      // The amendment is a new submission of its own (the original's form id would collide with it)
      clientRequestId: undefined,
      createdBy: userId,
      updatedBy: userId,
    }, session));
    logger.info('Material Issue amended', { id: amended._id, issueNumber: amended.issueNumber, amendedFrom: id, userId });
    return this.getById(amended._id);
  }

  /**
   * Get issues by Job Card
   * @param {string} jobCardId - Job Card ID
   * @returns {Promise<Array>}
   */
  async getByJobCard(jobCardId) {
    return MaterialIssue.find({
      jobCard: jobCardId,
      status: { $ne: STATUS.DELETED },
    })
      .populate(this.options.defaultPopulate)
      .sort({ createdAt: -1 });
  }

  /**
   * Get issues by Material Requisition
   * @param {string} mrId - MR ID
   * @returns {Promise<Array>}
   */
  async getByMaterialRequisition(mrId) {
    return MaterialIssue.find({
      materialRequisition: mrId,
      status: { $ne: STATUS.DELETED },
    })
      .populate(this.options.defaultPopulate)
      .sort({ createdAt: -1 });
  }

  /**
   * Get pending issues (draft)
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getPendingIssues(query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({ issueStatus: ISSUE_STATUS.DRAFT }),
    });
  }

  /**
   * Get issues with pending returns
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getIssuesWithPendingReturns(query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({
        issueStatus: { $in: [ISSUE_STATUS.ISSUED, ISSUE_STATUS.PARTIALLY_RETURNED] },
      }),
    });
  }

  /**
   * Get statistics for KPI cards
   * @returns {Promise<Object>} Statistics object
   */
  async getStats() {
    // Today in India (the server runs in UTC on Render: its own midnight is 05:30 here)
    const today = startOfIstDay(todayIst());
    const tomorrow = new Date(endOfIstDay(todayIst()).getTime() + 1);

    const [total, draft, issued, partialReturn, returned, todayCount] = await Promise.all([
      MaterialIssue.countDocuments({ status: STATUS.ACTIVE }),
      MaterialIssue.countDocuments({ status: STATUS.ACTIVE, issueStatus: ISSUE_STATUS.DRAFT }),
      MaterialIssue.countDocuments({ status: STATUS.ACTIVE, issueStatus: ISSUE_STATUS.ISSUED }),
      MaterialIssue.countDocuments({ status: STATUS.ACTIVE, issueStatus: ISSUE_STATUS.PARTIALLY_RETURNED }),
      MaterialIssue.countDocuments({ status: STATUS.ACTIVE, issueStatus: ISSUE_STATUS.RETURNED }),
      MaterialIssue.countDocuments({ status: STATUS.ACTIVE, createdAt: { $gte: today, $lt: tomorrow } }),
    ]);

    return {
      total,
      draft,
      issued,
      partialReturn,
      returned,
      todayCount,
      pendingReturn: issued + partialReturn,
    };
  }

  // =====================================================================
  // JOB WORK AVAILABILITY METHODS (Phase 3)
  // These methods help Job Work Outward get available items from Material Issue
  // =====================================================================

  /**
   * Get items available for job work from a specific material issue
   * Returns items that have been issued but not yet fully sent to job work or returned
   *
   * @param {string} materialIssueId - Material Issue ID
   * @returns {Array} Items with available quantities
   */
  async getItemsAvailableForJobWork(materialIssueId) {
    const issue = await MaterialIssue.findById(materialIssueId);

    if (!issue) {
      return [];
    }

    // Only issued or partially returned issues can have items for job work
    if (!['issued', 'partially_returned'].includes(issue.issueStatus)) {
      return [];
    }

    return issue.items.map((item, index) => {
      const issuedQty = item.issuedQty || 0;
      const returnedQty = item.returnedQty || 0;
      const sentToJobWorkQty = item.sentToJobWorkQty || 0;

      // Available = Issued - Returned - Already Sent to Job Work
      const availableQty = Math.max(0, issuedQty - returnedQty - sentToJobWorkQty);

      return {
        itemIndex: index,
        itemType: item.itemType,
        item: item.item,
        itemModel: item.itemModel,
        itemCode: item.itemCode,
        itemName: item.itemName,
        specification: item.specification,
        unit: item.unit,
        batchNumber: item.batchNumber,
        fromLocation: item.fromLocation,
        locationName: item.locationName,
        rate: item.rate,
        issuedQty,
        returnedQty,
        sentToJobWorkQty,
        availableQty,
        inventoryStock: item.inventoryStock,
        reservationStatus: item.reservationStatus || 'pending',
      };
    }).filter(item => item.availableQty > 0);
  }

  /**
   * Get all material issues for a job card with available quantities
   * Used by Job Work Outward to show what materials can be sent
   *
   * @param {string} jobCardId - Job Card ID
   * @returns {Array} Material issues with available items
   */
  async getByJobCardWithAvailability(jobCardId) {
    const issues = await MaterialIssue.find({
      jobCard: jobCardId,
      issueStatus: { $in: ['issued', 'partially_returned'] },
      status: { $ne: 2 },
    }).sort({ issueDate: 1 });

    const result = [];

    for (const issue of issues) {
      const availableItems = await this.getItemsAvailableForJobWork(issue._id);

      if (availableItems.length > 0) {
        result.push({
          materialIssueId: issue._id,
          issueNumber: issue.issueNumber,
          issueDate: issue.issueDate,
          issueStatus: issue.issueStatus,
          items: availableItems,
          totalAvailableQty: availableItems.reduce((sum, item) => sum + item.availableQty, 0),
        });
      }
    }

    return result;
  }

  /**
   * Update sent to job work quantity for an item
   * Called when Job Work Outward sends material to vendor
   *
   * @param {string} materialIssueId - Material Issue ID
   * @param {number} itemIndex - Index of the item in items array
   * @param {number} sentQty - Quantity being sent to job work
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async updateSentToJobWorkQty(materialIssueId, itemIndex, sentQty, userId) {
    const issue = await MaterialIssue.findById(materialIssueId);

    if (!issue) {
      throw ApiError.notFound('Material Issue not found');
    }

    if (!issue.items[itemIndex]) {
      throw ApiError.badRequest(`Invalid item index: ${itemIndex}`);
    }

    const item = issue.items[itemIndex];
    const currentSent = item.sentToJobWorkQty || 0;
    const issuedQty = item.issuedQty || 0;
    const returnedQty = item.returnedQty || 0;

    // Validate: cannot send more than available
    const availableQty = issuedQty - returnedQty - currentSent;
    if (sentQty > availableQty) {
      throw ApiError.badRequest(
        `Cannot send ${sentQty}. Available: ${availableQty} (Issued: ${issuedQty}, Returned: ${returnedQty}, Already Sent: ${currentSent})`
      );
    }

    // Update sent qty
    issue.items[itemIndex].sentToJobWorkQty = currentSent + sentQty;

    // Update reservation status
    const newTotalSent = currentSent + sentQty;
    if (newTotalSent >= issuedQty - returnedQty) {
      issue.items[itemIndex].reservationStatus = 'fully_sent';
    } else if (newTotalSent > 0) {
      issue.items[itemIndex].reservationStatus = 'partially_sent';
    }

    issue.updatedBy = userId;
    await issue.save();

    logger.info('Material Issue sentToJobWorkQty updated', {
      id: issue._id,
      issueNumber: issue.issueNumber,
      itemIndex,
      sentQty,
      newTotalSent: issue.items[itemIndex].sentToJobWorkQty,
      userId,
    });

    return issue;
  }

  /** Material issue list status buttons: documents per issueStatus (one $group; soft-deleted ones never) */
  async counts() {
    return require('./listCounts').statusCounts(MaterialIssue, 'issueStatus');
  }
}

module.exports = new MaterialIssueService();
