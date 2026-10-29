const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const { GRN, PurchaseOrder, PurchaseReturn } = require('../models');
const { postStockMovement, reverseMovement } = require('./stockLedger.service');
const purchaseOrderService = require('./purchaseOrder.service');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const withTransaction = require('../../../core/utils/withTransaction');
const { fillHsn } = require('./lineCopy');
const { hasPermission, missingOwnRight } = require('../../../core/utils/hasPermission');
const InventorySettings = () => mongoose.model('InventorySettings');

/** Only a user with grn_skip_qc may mark a GRN as not needing a quality check (R6) */
const assertMaySkipQc = async (data, userId) => {
  if (!data || data.qualityCheckRequired !== false) return;
  const { getAuthUser } = require('../../../core/utils/authCache');
  const { userHasPermission } = require('../../../middlewares/permission.middleware');
  if (!userHasPermission(await getAuthUser(userId), 'grn_skip_qc')) {
    throw ApiError.forbidden('Only a user with the "skip quality check" permission can receive goods without QC.');
  }
};
const { expectedVersionOf, assertVersion, versionFilter, bumpVersion } = require('../../../core/utils/docVersion');
const uom = require('./uom');

/** The signed-in user's rights (Super Admin holds every right) */
const userCan = (userId, permission) => hasPermission(userId, permission);

/**
 * Receiver ≠ inspector, by role (user decisions 2026-10-24 / 2026-10-25): the person who created / received a GRN
 * passes its quality check only with the own right grn_qcOwn ("QC own receipt"), besides the QC right of the route.
 * Super Admin holds every right. Refused with 403 before anything changes.
 */
const assertNotReceiver = async (grn, userId) => {
  const people = [grn.createdBy, grn.receivedBy].map((p) => (p ? idOf(p) : null)).filter(Boolean);
  const missing = await missingOwnRight(userId, 'qc', people.includes(idOf(userId)));
  if (!missing) return;
  throw ApiError.forbidden(`You received ${grn.grnNumber}: only a role with '${missing.label}' may record its quality check (the receiver is not the inspector). Ask a QC inspector, or log in as one.`);
};

/**
 * Units (#36): a PO line in another unit than the item's stock unit must carry its conversion factor, or the receipt
 * would put "100 Kg" into stock as 100 Sheets. Lines saved without a stock unit (POs made before the factors) are
 * worked out from the item master: the same unit is fine; another one is refused until the PO line gets its factor
 * (revise the PO, its lines are converted on save).
 */
const assertReceiptUnits = async (po, poItem) => {
  const label = `"${poItem.itemName}" on ${po.poNumber || 'the PO'}`;
  if (poItem.stockUom) {
    if (!uom.sameUom(poItem.unit, poItem.stockUom) && !(Number(poItem.conversionFactor) > 0)) {
      throw ApiError.badRequest(`${label} is ordered in ${poItem.unit} but stocked in ${poItem.stockUom}, and the PO line has no conversion factor. Revise the PO so the line gets its factor, then receive it.`);
    }
    return;
  }
  const copy = [{ item: poItem.item, itemModel: poItem.itemModel, itemName: poItem.itemName, unit: poItem.unit }];
  try {
    await uom.resolveLineFactors(copy);
  } catch (error) {
    throw ApiError.badRequest(`${label}: ${error.message} Revise the PO line, then receive it.`);
  }
  if (!uom.sameUom(copy[0].unit, copy[0].stockUom)) {
    throw ApiError.badRequest(`${label} is ordered in ${poItem.unit} but the item is stocked in ${copy[0].stockUom}, and the PO line has no conversion factor (it was made before units were converted). Revise the PO (its lines get their factor when saved), then receive it.`);
  }
};

// Bins that hold goods apart from usable stock (#58 / 2b): accepted goods never go there (rejected goods go to
// quarantine on their own when the GRN is posted)
const HELD_BINS = ['quarantine', 'scrap', 'at_vendor', 'in_transit'];
/**
 * The bins of a GRN's lines (the quantity field says which lines: received before QC, accepted at posting) and its
 * receiving warehouse must be usable store bins
 */
const assertUsableBins = async (grn, qtyField, stage, session = null) => {
  const lines = (grn.items || []).filter((item) => (Number(item[qtyField]) || 0) > 0 && item.storageLocation);
  const warehouse = grn.receivingWarehouse?._id || grn.receivingWarehouse;
  const ids = [...new Set([...lines.map((l) => idOf(l.storageLocation)), ...(warehouse ? [idOf(warehouse)] : [])])].filter((id) => mongoose.isValidObjectId(id));
  if (!ids.length) return;
  const bins = await mongoose.model('InventoryLocation').find({ _id: { $in: ids } }).select('fullName locationCode locationType').session(session).lean();
  const held = new Map(bins.filter((b) => HELD_BINS.includes(b.locationType)).map((b) => [idOf(b._id), b]));
  if (!held.size) return;
  const line = lines.find((l) => held.has(idOf(l.storageLocation)));
  const bin = held.get(idOf(line ? line.storageLocation : warehouse));
  const what = line ? `"${line.itemName}"` : 'The receiving warehouse';
  throw ApiError.badRequest(`${what}: ${bin.fullName || bin.locationCode} is a ${bin.locationType.replace(/_/g, ' ')} bin, not a store bin. Choose a store bin ${stage} (rejected goods go to quarantine on their own when the GRN is posted).`);
};

const { STATUS, GRN_STATUS, TRANSACTION_TYPE, PURCHASE_RETURN_STATUS: PR } = require('../../../core/config/constants');
const {
  DOCSTATUS, docstatusOf, assertEditable, assertTransition, docstatusFilter, assertAmendable, createAmendment,
} = require('../../../core/utils/docLifecycle');
const returnFlow = require('./purchaseReturnFlow.service');
const { priceLine } = require('./returnCalc');
const { supplierSnapshot } = require('./partySnapshot');
const { poVersionAt, revisionInForce, VERSION_FIELDS } = require('./landedCost');
const { istDayOf, todayIst, calendarDayOf, startOfIstDay } = require('./stockDates');

/** "YYYY-MM-DD" (India) a date-only value or an instant falls on */
const dayOf = (value) => calendarDayOf(value) || istDayOf(value);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
const DAY_LABEL = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const dayText = (day) => DAY_LABEL.format(new Date(`${day}T12:00:00+05:30`));
// A delivery taken on a phone order may be keyed in before its PO is typed: a receipt may be dated up to this many days
// before the PO was raised, never earlier (W8, 2026-10-26); and never more than about a year back
const RECEIPT_BEFORE_PO_DAYS = 7;
const MAX_RECEIPT_AGE_DAYS = 366;
/**
 * The receipt date (the future is refused by the validator): not before the PO was raised (beyond the few days above)
 * and not more than a year back; same rule on create, draft edit and amend
 */
const assertReceiptDate = (receiptDate, po) => {
  if (!receiptDate) return;
  const day = dayOf(receiptDate);
  const today = todayIst();
  if (day > today) throw ApiError.badRequest('Receipt date cannot be in the future');
  if (daysBetween(day, today) > MAX_RECEIPT_AGE_DAYS) {
    throw ApiError.badRequest(`Receipt date ${dayText(day)} is more than a year back. Check the date on the challan.`);
  }
  const poDay = po?.createdAt ? istDayOf(po.createdAt) : null;
  if (poDay && daysBetween(day, poDay) > RECEIPT_BEFORE_PO_DAYS) {
    throw ApiError.badRequest(`Receipt date ${dayText(day)} is before ${po.poNumber || 'the PO'} was raised (${dayText(poDay)}). Goods are received against an order: check the date on the challan.`);
  }
};

/** The supplier as it is now, copied onto a GRN made at this moment (the GRN / QC header shows the copy) */
const supplierCopy = async (supplierId, session = null) => supplierSnapshot(await mongoose.model('Supplier').findById(idOf(supplierId)).lean().session(session));

/**
 * Each line's bin name as it is now, kept on the line (locationName): the GRN shows where the goods were put, even
 * after the bin is renamed or re-used. Filled when the receipt is recorded / changed and again at posting (the
 * moment the goods go into the bin).
 */
const nameBins = async (items, session = null) => {
  const ids = [...new Set((items || []).map((l) => (l.storageLocation ? idOf(l.storageLocation) : null)).filter((id) => id && mongoose.isValidObjectId(id)))];
  if (!ids.length) return;
  const bins = new Map((await mongoose.model('InventoryLocation').find({ _id: { $in: ids } }).select('fullName locationCode').session(session).lean()).map((b) => [idOf(b._id), b]));
  (items || []).forEach((l) => {
    const bin = l.storageLocation ? bins.get(idOf(l.storageLocation)) : null;
    if (bin) l.locationName = bin.fullName || bin.locationCode;
  });
};

// GRNs whose quantities are not in stock yet but already claim the PO line
/**
 * Received goods need a bin: a line without one takes the GRN's receiving warehouse (when given); still none is
 * refused while the GRN can be edited (going to QC / skipping QC), so it never reaches posting without a place.
 */
const fillAndAssertBins = (grn, stage) => {
  const fallback = grn.receivingWarehouse?._id || grn.receivingWarehouse;
  (grn.items || []).forEach((item) => { if (!item.storageLocation && fallback) item.storageLocation = fallback; });
  const missing = (grn.items || []).find((item) => (Number(item.receivedQty) || 0) > 0 && !item.storageLocation);
  if (missing) throw ApiError.badRequest(`Choose the bin (Location) for "${missing.itemName}" ${stage}: received goods need a place in stock.`);
};

// Mass assignment: the inspector, QC date and notes are recorded by Complete QC under the inspector's own login, never
// sent with an edit of the receipt (security finding 2026-10-26)
const QC_RECORD_FIELDS = ['qualityCheckedBy', 'qualityCheckDate', 'qualityCheckNotes', 'qualityCheckDone'];
const OPEN_GRN_STATUSES = [GRN_STATUS.DRAFT, GRN_STATUS.PENDING_QC, GRN_STATUS.QC_PASSED, GRN_STATUS.QC_FAILED];
const REASON_CODES = ['gsm_not_matching', 'size_incorrect', 'physical_damage', 'wrong_shade', 'moisture_high', 'poor_surface', 'wrong_brand', 'expired', 'quantity_mismatch', 'other'];
// A purchase return still only a draft (not sent, no decision): cancelling its GRN cancels it too
const DRAFT_RETURN = [PR.DRAFT, PR.SUBMITTED];
const near = (a, b) => Math.abs(a - b) < 1e-6;
const { idOf, paise } = require('./shared');
const plain = (doc) => (doc && doc.toObject ? doc.toObject({ depopulate: true, virtuals: false }) : doc);
// Money to paise (10.11 × 120 is 1213.1999… in floating point)
const cancelText = (reason) => {
  const text = String(reason || '').trim();
  if (text.length < 5) throw ApiError.badRequest('Give the reason for cancelling (at least 5 characters)');
  return text;
};

/**
 * Received quantities of the other open GRNs of a PO, per PO line (index), matched by poItemId (else poItemIndex)
 * @param {Document|Object} po - the PO (its lines)
 */
const openReceipts = async (po, excludeGrnId = null, session = null) => {
  const query = { purchaseOrder: po._id, status: { $ne: STATUS.DELETED }, grnStatus: { $in: OPEN_GRN_STATUSES } };
  if (excludeGrnId) query._id = { $ne: excludeGrnId };
  const grns = await GRN.find(query).select('grnNumber items.poItemId items.poItemIndex items.receivedQty').session(session).lean();
  const byLine = new Map();
  grns.forEach((g) => (g.items || []).forEach((i) => {
    const index = purchaseOrderService.matchPoLine(po, i);
    if (index !== -1) byLine.set(index, (byLine.get(index) || 0) + (i.receivedQty || 0));
  }));
  return { byLine, numbers: grns.map((g) => g.grnNumber) };
};

/** The PO line a requested GRN line is for: poItemId (line id) first, else poItemIndex */
const resolvePoIndex = (po, line) => {
  if (line.poItemId) {
    const index = po.items.findIndex((i) => idOf(i._id) === idOf(line.poItemId));
    if (index === -1) throw ApiError.badRequest('A GRN line does not match a line of the purchase order. Reload and try again.');
    return index;
  }
  if (Number.isInteger(line.poItemIndex) && po.items[line.poItemIndex]) return line.poItemIndex;
  throw ApiError.badRequest(`Invalid PO item index: ${line.poItemIndex}`);
};

/**
 * Lock the PO for GRN checks inside a transaction: GRNs for one PO are checked and saved one at a time (a
 * second request waits for the first to commit, then sees its quantities). Native write: no audit entry.
 * @returns {Promise<Document>} the PO, read in the transaction
 */
const lockPo = async (poId, session) => {
  if (!poId || !mongoose.isValidObjectId(idOf(poId))) throw ApiError.badRequest('Purchase Order is required');
  await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(idOf(poId)) }, { $inc: { grnLock: 1 } }, { session });
  const po = await PurchaseOrder.findOne({ _id: poId, status: { $ne: STATUS.DELETED } }).session(session);
  if (!po) throw ApiError.notFound('Purchase Order not found');
  return po;
};

/**
 * GRN Service
 * Handles goods receipt and inventory posting
 */
class GRNService extends BaseService {
  constructor() {
    super(GRN, 'GRN', {
      searchFields: ['grnNumber', 'challanNumber', 'remarks'],
      // List rows: no ledger links / attachments; only the populated numbers and names the list reads
      listSelect: '-inventoryTransactions -attachments -qualityCheckNotes',
      listPopulate: [
        { path: 'purchaseOrder', select: 'poNumber' },
        { path: 'supplier', select: 'supplierName supplierCode' },
        { path: 'purchaseReturn', select: 'returnNumber returnStatus' },
        { path: 'createdBy', select: 'name' },
      ],
      defaultPopulate: [
        {
          path: 'purchaseOrder',
          select: 'poNumber supplier expectedDeliveryDate',
          populate: { path: 'supplier', select: 'supplierName supplierCode' }
        },
        { path: 'supplier', select: 'supplierName supplierCode email phoneNo gstNo officeAddress factoryAddress' },
        { path: 'createdBy', select: 'name email' },
        { path: 'qcSubmittedBy', select: 'name email' },
        { path: 'qualityCheckedBy', select: 'name email' },
        { path: 'postedBy', select: 'name email' },
        { path: 'receivedBy', select: 'name email' },
        { path: 'receivingWarehouse', select: 'fullName locationCode' },
        { path: 'gateEntry', select: 'gateEntryNumber entryDate vehicleNumber' },
        { path: 'items.storageLocation', select: 'fullName locationCode' },
        { path: 'purchaseReturn', select: 'returnNumber returnStatus totalAmount decision' },
      ],
    });
  }

  /**
   * Create a new GRN from Purchase Order (draft, docstatus 0).
   * One transaction that first locks the PO (grnLock): two GRNs created at the same moment for the same PO line
   * are checked one after the other, so the second sees the first and cannot over-receive.
   * @param {Object} data - GRN data (lines point to the PO by poItemId, or poItemIndex)
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Document>}
   */
  /**
   * The stock value of a posted GRN's accepted goods, from its stock ledger rows (landed cost: the PO rate plus
   * the line's share of the PO's freight / packing / other charges). Per line: { itemName, unit, quantity, rate,
   * value }; null when nothing is posted (or the GRN was cancelled).
   */
  async stockValueOf(grn) {
    if (!grn || grn.grnStatus !== 'posted') return null;
    const rows = await mongoose.model('InventoryTransaction').find({
      // GRNs posted before QC lost its "sample destroyed" quantity also wrote the sample in and out: net it out
      referenceType: 'GRN', referenceId: grn._id, movementType: { $in: ['receipt', 'qc_sample_destroyed'] }, isCancelled: { $ne: true },
    }).select('itemName unit quantity rate value movementType').lean();
    if (!rows.length) return null;
    const byItem = new Map();
    rows.forEach((r) => {
      const key = `${r.itemName}|${r.unit}`;
      const cur = byItem.get(key) || { itemName: r.itemName, unit: r.unit, quantity: 0, value: 0 };
      const sign = r.movementType === 'qc_sample_destroyed' ? -1 : 1;
      cur.quantity += sign * Math.abs(Number(r.quantity) || 0);
      cur.value += sign * Math.abs(Number(r.value) || 0);
      byItem.set(key, cur);
    });
    const lines = [...byItem.values()].map((l) => ({ ...l, value: Math.round(l.value * 100) / 100, rate: l.quantity ? Math.round((l.value / l.quantity) * 10000) / 10000 : 0 }));
    return { lines, total: Math.round(lines.reduce((t, l) => t + l.value, 0) * 100) / 100 };
  }

  async create(data, userId) {
    await assertMaySkipQc(data, userId);
    const grn = await withTransaction(async (session) => {
      const po = await lockPo(data.purchaseOrder, session);
      // One rule with gate entry and posting: the supplier has the order (also while its revision is prepared)
      if (!purchaseOrderService.isOpenForReceipt(po)) {
        throw ApiError.badRequest(purchaseOrderService.receiptRefusal(po));
      }
      assertReceiptDate(data.receiptDate, po);

      // Made from a gate entry (#29): its header details and challan quantities come over; or it is required
      const gateSetting = await InventorySettings().findOne({ settingKey: 'gate_entry_required', status: { $ne: STATUS.DELETED } }).select('settingValue').session(session).lean();
      if (!data.gateEntry && gateSetting && (gateSetting.settingValue === true || gateSetting.settingValue === 'true')) {
        throw ApiError.badRequest('Record the delivery at the gate first: a GRN is made from a gate entry (setting gate_entry_required).');
      }
      const grnId = new mongoose.Types.ObjectId();
      if (data.gateEntry) {
        const { header, challanByLine } = await require('./gateEntry.service').claimForGrn(data.gateEntry, po._id, grnId, session);
        Object.entries(header).forEach(([k, v]) => { if (data[k] === undefined || data[k] === null || data[k] === '') data[k] = v; });
        (data.items || []).forEach((l) => {
          const key = l.poItemId ? String(l.poItemId) : po.items[l.poItemIndex] ? String(po.items[l.poItemIndex]._id) : null;
          if (key && challanByLine.has(key) && (l.challanQty === undefined || l.challanQty === null)) l.challanQty = challanByLine.get(key);
        });
      }

      // Validate and enrich items with PO data (other GRNs not posted yet already claim part of the PO)
      const open = await openReceipts(po, null, session);
      const enrichedItems = await this.enrichItemsFromPO(data.items, po, open);
      await assertUsableBins({ items: enrichedItems, receivingWarehouse: data.receivingWarehouse }, 'receivedQty', 'for the receipt', session);
      await nameBins(enrichedItems, session);

      let subtotal = 0;
      enrichedItems.forEach((item) => {
        item.amount = paise(item.acceptedQty * item.rate);
        subtotal += item.amount;
      });

      // The number is drawn now, after every check, inside the transaction: a refused GRN uses none
      const grnNumber = await GRN.generateGRNNumber(session);
      const grnData = {
        ...data,
        _id: grnId,
        grnNumber,
        // The version the supplier has now: this receipt is priced at it (a revision being prepared is not agreed)
        poRevision: revisionInForce(po),
        supplier: po.supplier,
        supplierSnapshot: await supplierCopy(po.supplier, session),
        items: enrichedItems,
        subtotal: paise(subtotal),
        totalAmount: paise(subtotal), // GST would be added based on PO
        grnStatus: GRN_STATUS.DRAFT,
        docstatus: DOCSTATUS.DRAFT,
        status: STATUS.ACTIVE,
        createdBy: userId,
        updatedBy: userId,
      };
      delete grnData.amendedFrom;
      QC_RECORD_FIELDS.forEach((f) => delete grnData[f]);
      const [created] = await GRN.create([grnData], { session });
      return { created, poNumber: po.poNumber };
    });

    logger.info('GRN created', {
      id: grn.created._id,
      grnNumber: grn.created.grnNumber,
      poNumber: grn.poNumber,
      userId,
    });

    return grn.created;
  }

  /**
   * Enrich GRN items with PO item data
   * @param {Array} grnItems - Items from GRN request (poItemId or poItemIndex)
   * @param {Document} po - Purchase Order document
   * @param {{ revision?: number }} options - the PO version the receipt is priced at (default: the one in force)
   * @returns {Array} - Enriched items
   */
  async enrichItemsFromPO(grnItems, po, open = { byLine: new Map(), numbers: [] }, { revision = null } = {}) {
    const seen = new Set();
    // Prices of the version the supplier has (never a revision's unsent rate); quantities from the PO as it is now
    const priced = poVersionAt(po, revision);
    // Over-receipt tolerance (setting): a line may take up to ordered × (1 + %) in all
    const { overReceiptTolerance, maxReceivableOf } = require('./inventorySettings.service');
    const tolerance = await overReceiptTolerance();
    // Batch numbers mandatory when the setting says so (#30)
    const batchSetting = await InventorySettings().findOne({ settingKey: 'require_batch_number', status: { $ne: STATUS.DELETED } }).select('settingValue').lean();
    const batchRequired = !!batchSetting && (batchSetting.settingValue === true || batchSetting.settingValue === 'true');
    // Each PO line received must say how its unit converts to the stock unit (never a silent factor 1)
    for (const grnItem of grnItems) {
      // eslint-disable-next-line no-await-in-loop
      await assertReceiptUnits(po, po.items[resolvePoIndex(po, grnItem)]);
    }
    return grnItems.map((grnItem) => {
      const poItemIndex = resolvePoIndex(po, grnItem);
      if (batchRequired && !String(grnItem.batchNumber || '').trim()) {
        throw ApiError.badRequest(`"${po.items[poItemIndex]?.itemName || 'Line'}": a batch / lot number is required on every receipt (setting require_batch_number).`);
      }
      if (grnItem.challanQty !== undefined && grnItem.challanQty !== null && Math.abs(Number(grnItem.challanQty) - Number(grnItem.receivedQty || 0)) > 1e-9 && !grnItem.varianceReason?.code) {
        throw ApiError.badRequest(`"${po.items[poItemIndex]?.itemName || 'Line'}": the challan says ${grnItem.challanQty}, ${grnItem.receivedQty} were counted. Give the reason (transit shortage, damage, excess, counting error).`);
      }
      const poItem = po.items[poItemIndex];
      if (seen.has(poItemIndex)) throw ApiError.badRequest(`"${poItem.itemName}" appears twice in this GRN`);
      seen.add(poItemIndex);

      // Still to come = ordered - accepted so far - closed short (debit note) - other open GRNs
      const previousReceivedQty = poItem.receivedQty || 0;
      const orderedQty = poItem.quantity || 0;
      const inOpenGrns = open.byLine.get(poItemIndex) || 0;
      const maxReceivable = Math.max(0, maxReceivableOf(orderedQty, tolerance, poItem.shortClosedQty) - previousReceivedQty - inOpenGrns);

      if (!(Number(grnItem.receivedQty) > 0)) {
        throw ApiError.badRequest(`Received quantity for "${poItem.itemName}" must be more than 0`);
      }
      if (grnItem.receivedQty > maxReceivable + 1e-9) {
        const parts = [`ordered ${orderedQty}${tolerance ? ` (+${tolerance}% allowed)` : ''}`, `accepted so far ${previousReceivedQty}`];
        if (poItem.shortClosedQty) parts.push(`closed short ${poItem.shortClosedQty}`);
        if (inOpenGrns) parts.push(`in other open GRNs ${inOpenGrns} (${open.numbers.join(', ')})`);
        throw ApiError.badRequest(`"${poItem.itemName}": only ${Math.round(maxReceivable * 1e6) / 1e6} ${poItem.unit} can still be received (${parts.join(', ')}).`);
      }

      return {
        poItemIndex,
        poItemId: poItem._id,
        itemType: poItem.itemType,
        item: poItem.item,
        itemModel: poItem.itemModel,
        itemCode: poItem.itemCode,
        itemName: poItem.itemName,
        specification: poItem.specification,
        hsnCode: poItem.hsnCode || grnItem.hsnCode || '',
        conversionFactor: poItem.conversionFactor || 1,
        stockUom: poItem.stockUom || poItem.unit,
        retestDate: grnItem.retestDate || undefined,
        // Challan vs counted (#35): a difference needs a reason
        challanQty: grnItem.challanQty ?? undefined,
        varianceReason: grnItem.varianceReason || undefined,
        orderedQty: poItem.quantity,
        previousReceivedQty,
        receivedQty: grnItem.receivedQty,
        // QC decides accepted / rejected later; until then everything received counts as accepted
        acceptedQty: grnItem.receivedQty,
        rejectedQty: 0,
        // Pending qty is calculated in pre-save hook
        weight: grnItem.weight || 0,
        weightUnit: grnItem.weightUnit || 'kg',
        rejectionReason: grnItem.rejectionReason,
        rejectionReasonCode: grnItem.rejectionReasonCode,
        batchNumber: grnItem.batchNumber,
        expiryDate: grnItem.expiryDate,
        manufacturingDate: grnItem.manufacturingDate,
        storageLocation: grnItem.storageLocation,
        locationName: grnItem.locationName,
        unit: poItem.unit,
        // What one unit really cost: the PO line's taxable value per unit (after line / PO discounts), the
        // same rate returns and debit notes use, so stock in and goods sent back are valued alike
        rate: priceLine(1, priced?.items?.[poItemIndex] || poItem, poItem.rate).rate,
        qcStatus: 'pending',
        qcRemarks: grnItem.qcRemarks,
      };
    });
  }

  /**
   * Update GRN - handles partial item updates properly.
   * Draft: everything (received quantities re-checked against the PO under the PO lock, like create), by someone
   * who records receipts (grn_create as well as grn_update: an inspector does not change what was received).
   * Pending QC: only the attachments (inspection photos / reports); the QC result itself is recorded with Complete
   * QC, under the inspector's own name. Anything later (QC done, posted, cancelled) is not edited here.
   * @param {string} id - GRN ID
   * @param {Object} data - Update data
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async update(id, data, userId) {
    await assertMaySkipQc(data, userId);
    const current = await GRN.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('grnNumber grnStatus docstatus purchaseOrder __v').lean();
    if (!current) throw ApiError.notFound('GRN not found');
    assertEditable(current, { modelName: 'GRN' });
    await this.assertMayEdit(current, data, userId);

    const updated = await withTransaction(async (session) => {
      const po = await lockPo(current.purchaseOrder, session);
      const grn = await GRN.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (grn) assertVersion(grn, expectedVersionOf(data), grn.grnNumber); // someone else saved since this user opened it (#63)
      if (!grn) throw ApiError.notFound('GRN not found');
      assertEditable(grn, { modelName: 'GRN' });
      // Checked above for the status it had then: sent to QC (or back) in the meantime, the edit is not applied
      if (grn.grnStatus !== current.grnStatus) throw ApiError.conflict(`${grn.grnNumber} changed in the meantime (now ${String(grn.grnStatus).replace(/_/g, ' ')}). Reload and try again.`);

      // Define allowed statuses for updates
      const editableStatuses = [GRN_STATUS.DRAFT, GRN_STATUS.PENDING_QC];
      if (!editableStatuses.includes(grn.grnStatus)) {
        throw ApiError.badRequest(`Cannot update GRN in '${grn.grnStatus}' status.`);
      }

      // The PO and the status never change through an edit (the lines belong to the PO; status has its own actions)
      if (data.purchaseOrder && String(data.purchaseOrder) !== idOf(grn.purchaseOrder)) {
        throw ApiError.badRequest('The purchase order of a GRN cannot be changed. Cancel this GRN and create a new one for the other PO.');
      }
      const changes = { ...data };
      ['purchaseOrder', 'grnStatus', 'postedToInventory', 'supplier', 'docstatus', 'amendedFrom', 'grnNumber', 'poRevision', ...QC_RECORD_FIELDS].forEach((f) => delete changes[f]);

      // If in pending_qc status, only allow QC-related field updates
      const isQCMode = grn.grnStatus === GRN_STATUS.PENDING_QC;
      const open = isQCMode ? null : await openReceipts(po, grn._id, session);
      if (!isQCMode && changes.receiptDate) assertReceiptDate(changes.receiptDate, po);

      // If items are being updated, merge with existing item data
      if (changes.items && Array.isArray(changes.items)) {
        // A GRN holds only the PO lines that arrived, so match lines by PO line (id, else number), not by position
        const seen = new Set();
        const pairs = changes.items.map((newItem, index) => {
          let existingItem;
          if (newItem.poItemId) existingItem = grn.items.find((i) => idOf(i.poItemId) === idOf(newItem.poItemId));
          else if (newItem.poItemIndex != null) existingItem = grn.items.find((i) => i.poItemIndex === newItem.poItemIndex);
          else existingItem = grn.items[index];
          if (!existingItem) throw ApiError.badRequest('A GRN line does not match the PO. Reload the GRN and try again.');
          if (seen.has(idOf(existingItem._id))) throw ApiError.badRequest(`"${existingItem.itemName}" appears twice in this GRN`);
          seen.add(idOf(existingItem._id));
          return { newItem, existingItem, poIndex: purchaseOrderService.matchPoLine(po, existingItem) };
        });

        if (!isQCMode) {
          // Draft: the corrected receipt goes through exactly what a new receipt goes through (enrichItemsFromPO):
          // quantity limits (PO now, tolerance, other open GRNs), batch required by setting, challan variance reason,
          // units and their conversion factor (a Ream line keeps "1 Ream = 500 Sheets"), HSN. A field the edit does
          // not send keeps its value on the line; one sent as null / '' is cleared (and checked as cleared)
          const RECEIPT_FIELDS = ['receivedQty', 'batchNumber', 'expiryDate', 'manufacturingDate', 'retestDate', 'storageLocation', 'locationName',
            'challanQty', 'varianceReason', 'hsnCode', 'weight', 'weightUnit', 'qcRemarks'];
          const inputs = pairs.map(({ newItem, existingItem, poIndex }) => {
            if (poIndex === -1) throw ApiError.badRequest(`"${existingItem.itemName}" is no longer on the purchase order. Cancel this GRN and receive against the PO as it is now.`);
            const old = plain(existingItem);
            const line = { poItemId: po.items[poIndex]._id, poItemIndex: poIndex };
            RECEIPT_FIELDS.forEach((f) => { line[f] = newItem[f] !== undefined ? newItem[f] : old[f]; });
            return line;
          });
          const enriched = await this.enrichItemsFromPO(inputs, po, open);
          changes.items = enriched.map((line, k) => {
            const { existingItem } = pairs[k];
            // The receipt keeps the rate it was recorded at (the PO version the supplier had then)
            const rate = existingItem.rate != null ? existingItem.rate : line.rate;
            return { ...line, _id: existingItem._id, poItemIndex: existingItem.poItemIndex ?? line.poItemIndex, rate, amount: paise(line.acceptedQty * rate) };
          });
        }
        // During QC the received lines are fixed (assertMayEdit refused any change of them; only attachments are saved)
      }

      // Received goods go into usable store bins (never quarantine / scrap / at a vendor / in transit)
      if (!isQCMode) {
        await assertUsableBins({ items: changes.items || grn.items, receivingWarehouse: changes.receivingWarehouse !== undefined ? changes.receivingWarehouse : grn.receivingWarehouse }, 'receivedQty', 'for the receipt', session);
        if (changes.items) await nameBins(changes.items, session);
      }
      // Build update data - in QC mode only the attachments (assertMayEdit refused everything else)
      const updateData = isQCMode
        ? { attachments: changes.attachments, updatedBy: userId }
        : { ...changes, updatedBy: userId };
      Object.keys(updateData).forEach((k) => updateData[k] === undefined && delete updateData[k]);

      // Conditional write: a GRN that moved on (QC done, cancelled) in the meantime is not changed
      const saved = await GRN.findOneAndUpdate(
        { _id: grn._id, grnStatus: grn.grnStatus, ...docstatusFilter(DOCSTATUS.DRAFT), ...versionFilter(grn) },
        bumpVersion(updateData),
        { new: true, runValidators: true, session }
      );
      if (!saved) throw ApiError.conflict(`${grn.grnNumber} changed in the meantime. Reload and try again.`);
      return { saved, isQCMode };
    });

    logger.info('GRN updated', {
      id: updated.saved._id,
      grnNumber: updated.saved.grnNumber,
      status: updated.saved.grnStatus,
      isQCMode: updated.isQCMode,
      userId,
    });

    return this.getById(id);
  }

  /**
   * Who may change what on a GRN (before the transaction; the status is checked again inside it):
   *  - draft: the receipt is corrected by someone who records receipts (grn_create, besides grn_update on the route)
   *  - pending QC: only attachments (photos / reports of the inspection); the received figures are fixed and the QC
   *    result goes through Complete QC (grn_qc, receiver ≠ inspector)
   */
  async assertMayEdit(current, data, userId) {
    if (current.grnStatus === GRN_STATUS.DRAFT) {
      if (!(await userCan(userId, 'grn_create'))) {
        throw ApiError.forbidden(`Only someone who records goods receipts (the "create GRN" right) can change what was received on ${current.grnNumber}. The inspector records the result with Complete QC.`);
      }
      return;
    }
    if (current.grnStatus === GRN_STATUS.PENDING_QC) {
      const other = Object.keys(data || {}).filter((k) => !['attachments', '__v'].includes(k) && data[k] !== undefined);
      if (other.length) {
        throw ApiError.badRequest(`${current.grnNumber} is in quality check: the receipt (quantities, bins, batches, challan and header) can no longer be changed, and the QC result is recorded with Complete QC. To correct the receipt, cancel the GRN and amend it.`);
      }
    }
  }

  /**
   * Submit GRN for Quality Check
   * @param {string} id - GRN ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async submitForQC(id, userId) {
    const grn = await this.getById(id);

    if (grn.grnStatus !== GRN_STATUS.DRAFT) {
      throw ApiError.badRequest(
        `Cannot submit GRN in '${grn.grnStatus}' status for QC.`
      );
    }

    if (!grn.items || grn.items.length === 0) {
      throw ApiError.badRequest('Cannot submit GRN without items');
    }
    fillAndAssertBins(grn, 'before sending it to QC');
    await assertUsableBins(grn, 'receivedQty', 'before sending it to QC');

    // One conditional write, only while it is still a draft (W3): a cancel (or a second click) at the same moment
    // either happens first, and this one is refused, or after it; a cancelled GRN never comes back as pending QC.
    // Who handed it to QC and when (the GRN page's "Sent to QC" step); a reset of QC keeps them
    const now = new Date();
    const bins = {};
    grn.items.forEach((item, i) => { if (item.storageLocation) bins[`items.${i}.storageLocation`] = item.storageLocation._id || item.storageLocation; });
    const sent = await GRN.findOneAndUpdate(
      { _id: grn._id, status: { $ne: STATUS.DELETED }, grnStatus: GRN_STATUS.DRAFT, ...docstatusFilter(DOCSTATUS.DRAFT), ...versionFilter(grn) },
      bumpVersion({ $set: { ...bins, grnStatus: GRN_STATUS.PENDING_QC, qcSubmittedAt: now, qcSubmittedBy: userId, updatedBy: userId } }),
      { new: true }
    );
    if (!sent) {
      const latest = await GRN.findById(grn._id).select('grnStatus').lean();
      throw ApiError.conflict(`${grn.grnNumber} changed in the meantime${latest?.grnStatus ? ` (now ${String(latest.grnStatus).replace(/_/g, ' ')})` : ''}. Reload and try again.`);
    }

    logger.info('GRN submitted for QC', {
      id: grn._id,
      grnNumber: grn.grnNumber,
      userId,
    });

    return this.getById(id);
  }

  /**
   * Complete Quality Check
   * @param {string} id - GRN ID
   * @param {Object} qcData - { items: [{ itemIndex, qcStatus, qcRemarks, acceptedQty, rejectedQty, rejectionReason }], qualityCheckNotes }
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async completeQualityCheck(id, qcData, userId) {
    const grn = await this.getById(id);

    if (grn.grnStatus !== GRN_STATUS.PENDING_QC) throw ApiError.badRequest(this.qcRefusal(grn));
    // The inspector is not the receiver, and is the person recording the result (never a name picked on the form)
    await assertNotReceiver(grn, userId);
    if (qcData.qualityCheckedBy && idOf(qcData.qualityCheckedBy) !== idOf(userId)) {
      throw ApiError.badRequest(`The quality check of ${grn.grnNumber} is recorded under the person who does it. Leave the inspector empty (it is you), or let the inspector record it with their own login.`);
    }

    // The inspection is on or after the day the goods came (the future is refused by the validator)
    if (qcData.qualityCheckDate && grn.receiptDate && dayOf(qcData.qualityCheckDate) < dayOf(grn.receiptDate)) {
      throw ApiError.badRequest(`The quality check of ${grn.grnNumber} cannot be dated ${dayText(dayOf(qcData.qualityCheckDate))}: the goods were received on ${dayText(dayOf(grn.receiptDate))}.`);
    }

    // Every line must be checked once, and accepted + rejected must be exactly what was received
    const byIndex = new Map();
    (qcData.items || []).forEach((qcItem) => {
      if (!grn.items[qcItem.itemIndex]) throw ApiError.badRequest(`Unknown GRN line ${qcItem.itemIndex}. Reload the GRN and try again.`);
      if (byIndex.has(qcItem.itemIndex)) throw ApiError.badRequest('A line appears twice in the quality check');
      byIndex.set(qcItem.itemIndex, qcItem);
    });
    grn.items.forEach((item, index) => {
      const qcItem = byIndex.get(index);
      if (!qcItem) throw ApiError.badRequest(`"${item.itemName}" has not been checked yet`);
      const received = Number(item.receivedQty) || 0;
      // Quantities decide (the standard quality-inspection rule: accepted + rejected = received); the line status is
      // only worked out from them below, so a status can never override quantities that were entered. Only a line
      // sent with a status and no quantities (older API clients) is read from it: failed = reject the rest, passed =
      // accept the rest. (QC has no "sample destroyed" quantity: a sample used up by the test is written off with a
      // stock adjustment.)
      const given = (v) => v !== undefined && v !== null && v !== '';
      let rejected;
      let accepted;
      if (given(qcItem.rejectedQty)) {
        rejected = Number(qcItem.rejectedQty);
        accepted = given(qcItem.acceptedQty) ? Number(qcItem.acceptedQty) : received - rejected;
      } else if (given(qcItem.acceptedQty)) {
        accepted = Number(qcItem.acceptedQty);
        rejected = received - accepted;
      } else {
        rejected = qcItem.qcStatus === 'failed' ? received : 0;
        accepted = received - rejected;
      }
      if (rejected < 0 || accepted < 0) throw ApiError.badRequest(`"${item.itemName}": quantities cannot be negative`);
      if (!near(accepted + rejected, received)) {
        throw ApiError.badRequest(`"${item.itemName}": accepted (${accepted}) + rejected (${rejected}) must equal received (${received})`);
      }
      item.sampleDestroyedQty = 0;
      if (rejected > 0) {
        if (!REASON_CODES.includes(qcItem.rejectionReasonCode)) throw ApiError.badRequest(`"${item.itemName}": choose the rejection reason`);
        if (qcItem.rejectionReasonCode === 'other' && !String(qcItem.rejectionReason || '').trim()) {
          throw ApiError.badRequest(`"${item.itemName}": describe the rejection reason`);
        }
      }
      item.acceptedQty = accepted;
      item.rejectedQty = rejected;
      item.qcStatus = rejected === 0 ? 'passed' : accepted === 0 ? 'failed' : 'partial';
      item.qcRemarks = qcItem.qcRemarks;
      item.rejectionReasonCode = rejected > 0 ? qcItem.rejectionReasonCode : undefined;
      item.rejectionReason = rejected > 0 ? (qcItem.rejectionReason || undefined) : undefined;
      if (qcItem.weight !== undefined) item.weight = qcItem.weight;
      if (qcItem.weightUnit) item.weightUnit = qcItem.weightUnit;
    });

    // Nothing accepted at all = QC failed (the GRN is still completed, and everything goes back)
    const hasAcceptedItems = grn.items.some((item) => item.acceptedQty > 0);
    grn.grnStatus = hasAcceptedItems ? GRN_STATUS.QC_PASSED : GRN_STATUS.QC_FAILED;

    // Inspector: the user completing QC; date from the form when given (GRN-10), else now
    const inspector = userId;
    grn.qualityCheckDone = true;
    // The day the inspector gives: today is the moment of this QC, an earlier day the end of that day (stockDates)
    grn.qualityCheckDate = require('./stockDates').postingMomentOf(qcData.qualityCheckDate);
    grn.qualityCheckNotes = qcData.qualityCheckNotes;
    grn.qualityCheckedBy = inspector;
    grn.updatedBy = userId;

    // Recalculate totals based on accepted quantities
    let subtotal = 0;
    grn.items.forEach((item) => {
      item.amount = paise(item.acceptedQty * item.rate);
      subtotal += item.amount;
    });
    grn.subtotal = paise(subtotal);
    grn.totalAmount = paise(subtotal + (grn.totalGstAmount || 0));

    // Saved only while still waiting for QC (two people finishing QC at once cannot both win)
    const saved = await GRN.updateOne(
      { _id: grn._id, grnStatus: GRN_STATUS.PENDING_QC },
      { $set: {
        items: grn.items.map((i) => (i.toObject ? i.toObject() : i)),
        grnStatus: grn.grnStatus,
        qualityCheckDone: true,
        qualityCheckDate: grn.qualityCheckDate,
        qualityCheckNotes: grn.qualityCheckNotes,
        qualityCheckedBy: inspector,
        // Inspection photos / reports sent with the result (no attachments sent: the GRN keeps its own)
        ...(Array.isArray(qcData.attachments) ? { attachments: qcData.attachments } : {}),
        subtotal: grn.subtotal,
        totalAmount: grn.totalAmount,
        updatedBy: userId,
      } }
    );
    if (!saved.modifiedCount) throw ApiError.conflict(this.qcRefusal(await this.getById(id)));

    logger.info('GRN QC completed', {
      id: grn._id,
      grnNumber: grn.grnNumber,
      grnStatus: grn.grnStatus,
      userId,
    });

    return grn;
  }

  /** Why Complete QC is refused for a GRN not waiting for QC, in words (who already checked it, or what to do) */
  qcRefusal(grn) {
    const label = String(grn.grnStatus || '').replace(/_/g, ' ');
    if (grn.grnStatus === GRN_STATUS.DRAFT) return `Cannot complete QC of ${grn.grnNumber}: it is still a draft. Send it to QC first.`;
    if (grn.grnStatus === GRN_STATUS.CANCELLED) return `Cannot complete QC of ${grn.grnNumber}: it was cancelled. Reload the page.`;
    const by = grn.qualityCheckedBy?.name;
    const on = grn.qualityCheckDate ? ` on ${dayText(dayOf(grn.qualityCheckDate))}` : '';
    if ([GRN_STATUS.QC_PASSED, GRN_STATUS.QC_FAILED, GRN_STATUS.POSTED].includes(grn.grnStatus) || grn.qualityCheckDone) {
      return `Cannot complete QC of ${grn.grnNumber}: it was already checked${by ? ` by ${by}` : ''}${on} (now ${label}). Reload to see the result.`;
    }
    return `Cannot complete QC of ${grn.grnNumber}: it is ${label}. Reload the page.`;
  }

  /**
   * Skip QC and mark as passed - only for a GRN that does not need a quality check (qualityCheckRequired false,
   * set when the GRN is created or edited as a draft). A GRN that needs QC goes through Complete QC.
   * @param {string} id - GRN ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async skipQC(id, userId) {
    const grn = await this.getById(id);

    if (grn.grnStatus !== GRN_STATUS.DRAFT && grn.grnStatus !== GRN_STATUS.PENDING_QC) {
      throw ApiError.badRequest(
        `Cannot skip QC for GRN in '${grn.grnStatus}' status.`
      );
    }
    if (grn.qualityCheckRequired !== false) {
      throw ApiError.badRequest(`${grn.grnNumber} needs a quality check; it cannot be skipped. Complete the quality check instead.`);
    }
    fillAndAssertBins(grn, 'before completing it');
    await assertUsableBins(grn, 'receivedQty', 'before completing it');

    // Everything received is accepted
    grn.items.forEach((item) => {
      item.qcStatus = 'passed';
      item.acceptedQty = item.receivedQty;
      item.rejectedQty = 0;
      item.amount = paise((item.receivedQty || 0) * (item.rate || 0));
    });
    const saved = await GRN.updateOne(
      { _id: grn._id, grnStatus: { $in: [GRN_STATUS.DRAFT, GRN_STATUS.PENDING_QC] }, qualityCheckRequired: false },
      { $set: {
        items: grn.items.map((i) => (i.toObject ? i.toObject() : i)),
        grnStatus: GRN_STATUS.QC_PASSED,
        qualityCheckDone: true,
        qualityCheckDate: new Date(),
        qualityCheckNotes: 'QC skipped - not required',
        qualityCheckedBy: userId,
        subtotal: grn.items.reduce((s, i) => s + (i.amount || 0), 0),
        totalAmount: paise(grn.items.reduce((s, i) => s + (i.amount || 0), 0)),
        updatedBy: userId,
      } }
    );
    if (!saved.modifiedCount) throw ApiError.conflict(`${grn.grnNumber} changed in the meantime. Reload and try again.`);
    grn.grnStatus = GRN_STATUS.QC_PASSED;

    logger.info('GRN QC skipped', {
      id: grn._id,
      grnNumber: grn.grnNumber,
      userId,
    });

    return grn;
  }

  /**
   * Post GRN to Inventory - CRITICAL OPERATION
   * This updates InventoryStock and creates InventoryTransactions
   * @param {string} id - GRN ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  /**
   * After QC (completed or skipped) the GRN goes to stock at once, in the same action, when the user may post
   * (grn_post): accepted goods into stock, rejected goods to quarantine and a purchase return (ERPNext: a
   * Purchase Receipt with its Quality Inspection posts on submit). A user without that right leaves it "Not
   * posted" for someone who has it. A posting that fails (e.g. the period is locked) keeps the QC result and says
   * why, so it can be posted once that is fixed.
   * @returns {Promise<{ posted: boolean, grn?: Object, purchaseReturn?: Object, replaced?: string[], postError?: string }>}
   */
  async postAfterQc(id, userId) {
    const { getAuthUser } = require('../../../core/utils/authCache');
    const { userHasPermission } = require('../../../middlewares/permission.middleware');
    if (!userHasPermission(await getAuthUser(userId), 'grn_post')) {
      return { posted: false, postError: 'QC is saved; someone with the "post to stock" right posts it to stock.' };
    }
    try {
      return { posted: true, ...(await this.postToInventory(id, userId)) };
    } catch (error) {
      logger.warn('GRN not posted after QC', { id, userId, reason: error.message });
      return { posted: false, postError: error.message };
    }
  }

  async postToInventory(id, userId) {
    const session = await mongoose.startSession();
    let outcome = {};
    try {
     await session.withTransaction(async () => {
      outcome = {};
      const grn = await GRN.findById(id).session(session);

      if (!grn || grn.status === STATUS.DELETED) {
        throw ApiError.notFound('GRN not found');
      }

      if (grn.postedToInventory) {
        throw ApiError.badRequest(`${grn.grnNumber} is already completed and its goods are in stock`);
      }

      // QC failed (nothing accepted) is completed too: nothing goes to stock, everything goes back
      if (![GRN_STATUS.QC_PASSED, GRN_STATUS.QC_FAILED].includes(grn.grnStatus)) {
        throw ApiError.badRequest(`Finish the quality check of ${grn.grnNumber} first.`);
      }

      const transactionIds = [];

      // Rejected goods go into the quarantine bin (ERPNext "rejected warehouse"): in stock, never available, until
      // they are returned to the supplier, kept or scrapped (2b)
      const needsQuarantine = grn.items.some((item) => item.rejectedQty > 0);
      const quarantine = needsQuarantine ? await require('./inventoryLocation.service').ensureQuarantine(session) : null;

      // Stock value at landed cost (#57): the PO rate + the line's share of the PO's freight / packing / other
      // charges (+ GST that cannot be claimed back), per the settings; the GRN line itself keeps the PO rate
      const valuationOf = await (async () => {
        const settingOn = async (key) => {
          const row = await InventorySettings().findOne({ settingKey: key, status: { $ne: STATUS.DELETED } }).select('settingValue').session(session).lean();
          return !(row && (row.settingValue === false || row.settingValue === 'false'));
        };
        const [includeCharges, gstCreditableSetting] = [await settingOn('include_po_charges_in_valuation'), await settingOn('gst_input_credit_available')];
        const current = await PurchaseOrder.findById(grn.purchaseOrder?._id || grn.purchaseOrder).select(`items._id items.quantity items.rate items.taxableAmount items.cgstAmount items.sgstAmount items.igstAmount chargesAmount freightCharges packingCharges otherCharges itcEligible ${VERSION_FIELDS}`).session(session).lean();
        if (!current) return (item) => item.rate;
        // The PO version the supplier had when the goods came (W2): a revision being prepared (or sent after the
        // receipt) never re-prices goods already received
        const po = poVersionAt(current, grn.poRevision);
        const landed = require('./landedCost').poLandedRates(po, { includeCharges, gstCreditableSetting });
        return (item) => {
          const index = purchaseOrderService.matchPoLine(po, item);
          return index !== -1 && landed[index] && landed[index].unitCost > 0 ? landed[index].unitCost : item.rate;
        };
      })();

      // Accepted goods go into a bin: refuse before anything is posted (an older GRN without one takes its
      // receiving warehouse)
      const warehouse = grn.receivingWarehouse?._id || grn.receivingWarehouse;
      if (warehouse) grn.items.forEach((item) => { if (!item.storageLocation) item.storageLocation = warehouse; });
      const noBin = grn.items.find((item) => (Number(item.acceptedQty) || 0) > 0 && !item.storageLocation);
      if (noBin) {
        throw ApiError.badRequest(`Choose the bin (Location) for "${noBin.itemName}" on ${grn.grnNumber} before posting: accepted goods need a place in stock.`);
      }
      // ...a usable store bin (older GRNs could name a quarantine / scrap bin for accepted goods)
      await assertUsableBins({ items: grn.items }, 'acceptedQty', `on ${grn.grnNumber} before posting`, session);
      // The bin names as the goods go in: kept on the GRN lines and on their ledger rows
      await nameBins(grn.items, session);

      // Each line goes through the stock ledger (one key per movement: posting twice is impossible)
      for (let index = 0; index < grn.items.length; index++) {
        const item = grn.items[index];
        const identity = {
          item: item.item,
          itemType: item.itemType,
          itemModel: item.itemModel,
          itemCode: item.itemCode,
          itemName: item.itemName,
          specification: item.specification,
          batchNumber: item.batchNumber,
          expiryDate: item.expiryDate,
          retestDate: item.retestDate,
          unit: item.unit,
          uom: item.unit,
          conversionFactor: item.conversionFactor || 1,
          stockUom: item.stockUom || item.unit,
          postingDate: grn.receiptDate,
          referenceType: 'GRN',
          referenceId: grn._id,
          referenceNumber: grn.grnNumber,
          userId,
        };
        if (item.rejectedQty > 0) {
          // Each receipt's rejected goods in a row of their own, always "QC-<GRN no>" (agreed 2026-10-26): two receipts
          // of the same supplier batch never share a quarantine row, so kept goods leave quarantine at the rate they
          // came in at, never at an average with another receipt's. The supplier batch stays on the GRN line (kept
          // goods go to stock under it); older GRNs keep the quarantine batch they stored
          item.quarantineBatch = `QC-${grn.grnNumber}`;
          const { transaction: q } = await postStockMovement({
            ...identity,
            batchNumber: item.quarantineBatch,
            location: quarantine._id,
            locationName: quarantine.fullName,
            qty: item.rejectedQty,
            rate: valuationOf(item),
            movementType: 'to_quarantine',
            transactionType: TRANSACTION_TYPE.GRN,
            idempotencyKey: `GRN:${grn._id}:line-${index}:quarantine`,
            remarks: `GRN ${grn.grnNumber} - rejected at QC, held in quarantine`,
          }, session);
          transactionIds.push(q._id);
        }
        if (!(item.acceptedQty > 0)) continue;

        const { transaction } = await postStockMovement(
          {
            item: item.item,
            itemType: item.itemType,
            itemModel: item.itemModel,
            itemCode: item.itemCode,
            itemName: item.itemName,
            specification: item.specification,
            location: item.storageLocation,
            locationName: item.locationName,
            batchNumber: item.batchNumber,
            expiryDate: item.expiryDate,
            retestDate: item.retestDate,
            // The receipt is in the PO's unit; stock is kept in the item's stock unit (#36)
            unit: item.unit,
            uom: item.unit,
            conversionFactor: item.conversionFactor || 1,
            stockUom: item.stockUom || item.unit,
            qty: item.acceptedQty,
            rate: valuationOf(item),
            postingDate: grn.receiptDate,
            movementType: 'receipt',
            transactionType: TRANSACTION_TYPE.GRN,
            referenceType: 'GRN',
            referenceId: grn._id,
            referenceNumber: grn.grnNumber,
            idempotencyKey: `GRN:${grn._id}:line-${index}`,
            userId,
            remarks: `GRN ${grn.grnNumber} - Received from vendor`,
          },
          session
        );
        transactionIds.push(transaction._id);
      }

      // Update GRN as posted (submitted: docstatus 1)
      assertTransition(docstatusOf(grn, 'GRN'), DOCSTATUS.SUBMITTED, grn.grnNumber);
      grn.docstatus = DOCSTATUS.SUBMITTED;
      grn.grnStatus = GRN_STATUS.POSTED;
      grn.postedToInventory = true;
      grn.postedAt = new Date();
      grn.postedBy = userId;
      grn.inventoryTransactions = transactionIds;
      grn.updatedBy = userId;
      await grn.save({ session });

      // PO received quantities, re-summed from its posted GRNs (this one included).
      // Same transaction: a cancelled PO or an over-receipt rolls the whole posting back
      const po = await purchaseOrderService.updateReceivedQty(grn.purchaseOrder, null, grn._id, userId, session);
      // Its MRs recounted too: an advance purchase is complete once everything it buys is received
      await purchaseOrderService.recomputeMrsOf(po, session);

      // What was rejected goes back to the supplier...

      const pr = await returnFlow.createFromGrn(grn, po, userId, session);
      // ...then the PO's open returns (this one included) are recounted: goods beyond the PO's normal
      // balance count as their replacement
      const replaced = await returnFlow.applyReplacementReceipts(grn, userId, session);

      outcome = { grn, replaced, purchaseReturn: pr ? { _id: pr._id, returnNumber: pr.returnNumber, totalAmount: pr.totalAmount } : null, transactions: transactionIds.length };
     });
    } catch (error) {
      logger.error('Failed to post GRN to inventory', { id, error: error.message });
      throw error;
    } finally {
      await session.endSession();
    }

    logger.info('GRN posted to inventory', { id: outcome.grn._id, grnNumber: outcome.grn.grnNumber, transactionsCreated: outcome.transactions, purchaseReturn: outcome.purchaseReturn?.returnNumber, userId });
    return outcome;
  }

  /** Only a draft GRN can be deleted; anything after that is cancelled (or, once posted, kept for the record) */
  async delete(id, userId, reason = 'No reason provided') {
    const grn = await GRN.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!grn) throw ApiError.notFound('GRN not found');
    if (grn.grnStatus !== GRN_STATUS.DRAFT) {
      throw ApiError.badRequest(`Only a draft GRN can be deleted. ${grn.grnNumber} is ${grn.grnStatus.replace(/_/g, ' ')}${grn.postedToInventory ? ' and its goods are in stock' : '; cancel it instead'}.`);
    }
    assertEditable(grn, { modelName: 'GRN' });
    const r = await GRN.findOneAndUpdate({ _id: id, grnStatus: GRN_STATUS.DRAFT, ...docstatusFilter(DOCSTATUS.DRAFT) }, { status: STATUS.DELETED, updatedBy: userId }, { new: true, context: { reason, userId } });
    if (!r) throw ApiError.conflict(`${grn.grnNumber} changed in the meantime.`);
    await require('./gateEntry.service').releaseFromGrn(id); // its gate entry is open again (#29)
    logger.info('GRN deleted', { id, grnNumber: grn.grnNumber, userId });
    return r;
  }

  /**
   * Cancel GRN (docstatus -> 2).
   *  - Not posted yet (draft / pending QC / QC done): nothing is in stock; it just stops claiming the PO quantity.
   *  - Posted: its stock is taken back out through the ledger (reversal rows; the ledger rows themselves are never
   *    edited), the PO's received quantities are re-summed from the GRNs still posted (the PO goes back to
   *    partially received / sent) and its purchase return, if still a draft, is cancelled with it. Refused when
   *    that return was already sent to the supplier or decided, when the GRN counted as replacement goods for
   *    another return, or when part of the goods is no longer in free stock (issued, used, reserved).
   *    All in one transaction.
   * @param {string} id - GRN ID
   * @param {string} userId - User ID
   * @param {string} reason - Cancellation reason (at least 5 characters)
   * @param {{ mayPost?: boolean }} options - mayPost false: the user lacks grn_post (the route notes it), so a posted
   *   GRN is not cancelled; checked on the status read in the transaction. Not given: the caller checked the right.
   * @returns {Promise<Document>}
   */
  async cancel(id, userId, reason, { mayPost } = {}) {
    const text = cancelText(reason);
    const current = await GRN.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('grnNumber grnStatus docstatus postedToInventory').lean();
    if (!current) throw ApiError.notFound('GRN not found');
    if (current.grnStatus === GRN_STATUS.POSTED || current.postedToInventory) return this.cancelPosted(id, userId, text, { mayPost });

    const cancellableStatuses = [
      GRN_STATUS.DRAFT,
      GRN_STATUS.PENDING_QC,
      GRN_STATUS.QC_PASSED,
      GRN_STATUS.QC_FAILED,
    ];
    if (!cancellableStatuses.includes(current.grnStatus)) {
      throw ApiError.badRequest(`Cannot cancel GRN in '${current.grnStatus}' status.`);
    }
    assertTransition(docstatusOf(current, 'GRN'), DOCSTATUS.CANCELLED, current.grnNumber);

    // One transaction: the conditional cancel (only while not posted; a GRN sent to QC at the same moment is
    // cancelled as pending QC, never brought back) and its gate entry opening again (#29)
    await withTransaction(async (session) => {
      const r = await GRN.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED }, grnStatus: { $in: cancellableStatuses }, postedToInventory: { $ne: true }, ...docstatusFilter(DOCSTATUS.DRAFT) },
        { $set: { grnStatus: GRN_STATUS.CANCELLED, docstatus: DOCSTATUS.CANCELLED, remarks: `Cancelled: ${text}`, updatedBy: userId }, $inc: { __v: 1 } },
        { new: true, session }
      );
      if (!r) throw ApiError.conflict(`${current.grnNumber} changed in the meantime.`);
      await require('./gateEntry.service').releaseFromGrn(id, session);
    });
    logger.info('GRN cancelled', { id, grnNumber: current.grnNumber, cancelledBy: userId });
    return this.getById(id);
  }

  /** Cancel a posted GRN: reverse its stock, re-sum the PO, cancel its draft return (see cancel) */
  /**
   * After a posted GRN's cancel gave back what its scrapped return had closed short: every MR line its PO buys for
   * must still be ordered no more than the approver allowed (poQty, just recounted in this transaction). When the
   * closed part was already bought again on another PO, the cancel is refused, naming those POs, so it is never
   * ordered twice; nothing is changed (the transaction rolls back).
   */
  async assertNotOrderedTwice(po, grn, session) {
    const { allowedQty } = require('./mrLineReview');
    const mrIds = require('./mrLinks').mrIdsOf(po);
    if (!mrIds.length) return;
    const mrs = await mongoose.model('MaterialRequisition').find({ _id: { $in: mrIds } }).select('requisitionNo items').session(session).lean();
    for (const mr of mrs) {
      for (const [i, line] of (mr.items || []).entries()) {
        const over = Math.round(((Number(line.poQty) || 0) - allowedQty(line)) * 1e6) / 1e6;
        if (!(over > 1e-6)) continue;
        // eslint-disable-next-line no-await-in-loop
        const others = await PurchaseOrder.find({
          _id: { $ne: po._id }, status: { $ne: STATUS.DELETED }, poStatus: { $ne: 'cancelled' },
          $or: [{ materialRequisition: mr._id, $or: [{ 'items.mrItemId': line._id }, { 'items.mrItemIndex': i }] }, { 'items.sources.mrItemId': line._id }],
        }).select('poNumber').session(session).lean();
        const names = others.map((p) => p.poNumber || 'a draft PO').join(', ');
        throw ApiError.badRequest(`${grn.grnNumber} cannot be cancelled: the ${line.itemName} its rejected goods had closed short on ${po.poNumber} was already ordered again${names ? ` (${names})` : ''} for ${mr.requisitionNo}. Opening it again would order ${over} ${line.unit || ''} twice. Reduce or cancel ${names || 'that order'} first, then cancel this receipt.`.replace(/ {2}/g, ' '));
      }
    }
  }

  async cancelPosted(id, userId, text, { mayPost } = {}) {
    const result = await withTransaction(async (session) => {
      const grn = await GRN.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (!grn) throw ApiError.notFound('GRN not found');
      if (grn.grnStatus !== GRN_STATUS.POSTED) throw ApiError.badRequest(`Cannot cancel GRN in '${grn.grnStatus}' status.`);
      // Taking posted goods back out of stock needs the post right, decided on the status read here (never on one
      // read before: the GRN may have been posted by someone else in between)
      if (mayPost === false) throw ApiError.forbidden(`${grn.grnNumber} is posted: cancelling it takes its goods back out of stock, which needs the "post to stock" right.`);
      assertTransition(docstatusOf(grn, 'GRN'), DOCSTATUS.CANCELLED, grn.grnNumber);

      // Its own purchase return: only a draft can go with it
      let draftReturn = null;
      if (grn.purchaseReturn) {
        const pr = await PurchaseReturn.findOne({ _id: grn.purchaseReturn, status: { $ne: STATUS.DELETED } }).session(session);
        // Rejected goods already reviewed (kept / scrapped / in retest) cannot be undone with the receipt. Also when the
        // return was cancelled afterwards: its review already moved the goods and closed the PO line short
        const reviewed = (pr?.items || []).some((l) => (l.keptQty || 0) > 0 || (l.scrappedQty || 0) > 0 || (l.retestQty || 0) > 0);
        if (reviewed) {
          throw ApiError.badRequest(`${grn.grnNumber} cannot be cancelled: its rejected goods were already reviewed on ${pr.returnNumber} (kept, scrapped or sent to retest).`);
        }
        if (pr && pr.returnStatus !== PR.CANCELLED) {
          const isDraft = DRAFT_RETURN.includes(pr.returnStatus) && docstatusOf(pr, 'PurchaseReturn') === DOCSTATUS.DRAFT && !pr.decision?.type;
          if (!isDraft) {
            // Say what is really in the way: a return still open is settled first; a settled one cannot be undone
            const settled = ['replacement_received', 'closed'].includes(pr.returnStatus);
            throw ApiError.badRequest(settled
              ? `${grn.grnNumber} cannot be cancelled: its purchase return ${pr.returnNumber} is already settled (${String(pr.returnStatus).replace(/_/g, ' ')}), so this receipt is final. Correct stock with a stock adjustment if needed.`
              : `${grn.grnNumber} cannot be cancelled: its purchase return ${pr.returnNumber} was already ${pr.decision?.type ? 'decided by the supplier' : 'sent to the supplier'}. Settle the return first.`);
          }
          draftReturn = pr;
        }
      }
      // Goods of this GRN counted as the replacement of an earlier return
      const replacing = await PurchaseReturn.findOne({
        'replacement.grns': grn._id,
        returnStatus: { $ne: PR.CANCELLED },
        status: { $ne: STATUS.DELETED },
        ...(draftReturn ? { _id: { $ne: draftReturn._id } } : {}),
      }).select('returnNumber').session(session).lean();
      if (replacing) {
        throw ApiError.badRequest(`${grn.grnNumber} cannot be cancelled: its goods were counted as the replacement for purchase return ${replacing.returnNumber}.`);
      }

      const claimed = await GRN.findOneAndUpdate(
        { _id: grn._id, grnStatus: GRN_STATUS.POSTED, ...docstatusFilter(DOCSTATUS.SUBMITTED) },
        { $set: { grnStatus: GRN_STATUS.CANCELLED, docstatus: DOCSTATUS.CANCELLED, postedToInventory: false, remarks: grn.remarks ? `${grn.remarks}\nCancelled: ${text}` : `Cancelled: ${text}`, updatedBy: userId } },
        { new: true, session }
      );
      if (!claimed) throw ApiError.conflict(`${grn.grnNumber} changed in the meantime. Reload and try again.`);

      // Taking the goods back out may not eat stock reserved for other open Job Card MRs (checked under the item
      // locks, before the ledger moves). The reservation of the MR(s) this PO buys for is its own: the receipt is
      // undone, so that quantity is on order for them again
      const poLinks = await PurchaseOrder.findById(grn.purchaseOrder?._id || grn.purchaseOrder).select('materialRequisition materialRequisitions items.sources').session(session).lean();
      const ownMrIds = poLinks ? require('./mrLinks').mrIdsOf(poLinks) : [];
      const ownMrs = ownMrIds.length ? await mongoose.model('MaterialRequisition').find({ _id: { $in: ownMrIds } }).select('items._id').session(session).lean() : [];
      await require('./stockReservation.service').assertReversalKeepsReserved(
        { referenceType: 'GRN', referenceId: grn._id },
        { session, documentNo: grn.grnNumber, verb: 'taken back out of stock', own: ownMrs.flatMap((m) => (m.items || []).map((_, i) => ({ mrId: m._id, lineIndex: i }))) }
      );
      // Stock out again through the ledger: refused when the goods are no longer in free stock
      let reversed;
      try {
        reversed = await reverseMovement({ referenceType: 'GRN', referenceId: grn._id }, { reason: `${grn.grnNumber} cancelled: ${text}`, userId }, session);
      } catch (error) {
        if (error.statusCode === 400 && /Not enough stock/.test(error.message)) {
          throw ApiError.badRequest(`${grn.grnNumber} cannot be cancelled: ${error.message}. Part of its goods was already issued, used or reserved; bring it back to stock first.`);
        }
        throw error;
      }

      // A scrapped return of this GRN had closed the PO short: that quantity is open again (the receipt never happened)
      const restored = await returnFlow.reverseScrapShortClose(grn._id, userId, session);
      // PO received quantities re-summed without this GRN (status back to partially received / sent)
      const po = await purchaseOrderService.updateReceivedQty(grn.purchaseOrder, null, grn._id, userId, session, { cancelling: true });
      // ...and its MRs (an advance purchase that was complete opens again)
      await purchaseOrderService.recomputeMrsOf(po, session);
      // The part that was closed short may already be bought again on another PO (the MR asked for it once more):
      // opening it again here would order it twice. Refused, naming those POs (chaos seed 302, 2026-10-25)
      if (restored.length) await this.assertNotOrderedTwice(po, grn, session);
      // Its gate entry is open again (#29, S15): the delivery is still at the gate, not received
      await require('./gateEntry.service').releaseFromGrn(grn._id, session);

      if (draftReturn) {
        const r = await PurchaseReturn.updateOne(
          { _id: draftReturn._id, returnStatus: { $in: DRAFT_RETURN }, ...docstatusFilter(DOCSTATUS.DRAFT) },
          { $set: { returnStatus: PR.CANCELLED, docstatus: DOCSTATUS.CANCELLED, cancelledAt: new Date(), cancelledBy: userId, cancellationReason: `${grn.grnNumber} cancelled: ${text}`, updatedBy: userId } },
          { session }
        );
        if (!r.modifiedCount) throw ApiError.conflict(`Purchase return ${draftReturn.returnNumber} changed in the meantime. Reload and try again.`);
        await returnFlow.log(draftReturn._id, [{ type: 'cancelled', by: userId, detail: `Cancelled with ${grn.grnNumber}: ${text}` }], session);
      }
      return { grnNumber: grn.grnNumber, reversed: reversed.reversed, poStatus: po.poStatus, purchaseReturn: draftReturn?.returnNumber || null };
    });

    logger.info('Posted GRN cancelled: stock reversed', { id, ...result, userId });
    const grn = (await this.getById(id)).toObject();
    grn.cancellation = result;
    return grn;
  }

  /**
   * Amend a cancelled GRN: a draft copy numbered <number>-1 (amendedFrom) against the same PO, for the quantities
   * the cancelled GRN had received (same batches / locations), to correct and post again. Checked like a new GRN
   * (PO lock, PO still open for receipt, quantities still open on the PO lines). QC starts again.
   */
  async amend(id, userId) {
    const original = await GRN.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!original) throw ApiError.notFound('GRN not found');
    await assertAmendable(GRN, original);
    // Receiving without QC is a right of its own (grn_skip_qc): the amendment skips QC again only when the user
    // amending holds it; otherwise it needs a quality check like any new receipt (never copied from the original)
    const keepsNoQc = original.qualityCheckRequired === false && (await userCan(userId, 'grn_skip_qc'));

    const amended = await withTransaction(async (session) => {
      const po = await lockPo(original.purchaseOrder, session);
      if (!purchaseOrderService.isOpenForReceipt(po)) throw ApiError.badRequest(purchaseOrderService.receiptRefusal(po));
      // The same delivery: priced at the version the supplier had when it came (the original's), else the one in force
      const poRevision = original.poRevision != null ? original.poRevision : revisionInForce(po);
      const open = await openReceipts(po, null, session);
      const items = await this.enrichItemsFromPO(original.items.map((line) => {
        const index = purchaseOrderService.matchPoLine(po, line);
        return {
          poItemId: index !== -1 ? po.items[index]._id : undefined,
          poItemIndex: line.poItemIndex,
          receivedQty: line.receivedQty,
          weight: line.weight,
          weightUnit: line.weightUnit,
          batchNumber: line.batchNumber,
          expiryDate: line.expiryDate,
          manufacturingDate: line.manufacturingDate,
          retestDate: line.retestDate,
          challanQty: line.challanQty,
          varianceReason: line.varianceReason,
          hsnCode: line.hsnCode,
          storageLocation: line.storageLocation,
          locationName: line.locationName,
        };
      }), po, open, { revision: poRevision });
      await assertUsableBins({ items, receivingWarehouse: original.receivingWarehouse }, 'receivedQty', 'on the amendment', session);
      await nameBins(items, session);
      let subtotal = 0;
      items.forEach((item) => {
        item.amount = paise(item.acceptedQty * item.rate);
        subtotal += item.amount;
      });
      const remarks = String(original.remarks || '').split('\n').filter((l) => !/^Cancelled: /.test(l)).join('\n') || undefined;
      // The amendment receives the same delivery: it takes the gate entry again (one GRN per gate entry, #29), or is
      // refused when that entry was meanwhile used by another GRN, sent back or cancelled
      const amendId = new mongoose.Types.ObjectId();
      if (original.gateEntry) await require('./gateEntry.service').claimForGrn(original.gateEntry, po._id, amendId, session);
      return createAmendment(GRN, original, {
        _id: amendId,
        poRevision,
        items,
        subtotal: paise(subtotal),
        totalAmount: paise(subtotal),
        supplier: po.supplier,
        supplierSnapshot: await supplierCopy(po.supplier, session),
        grnStatus: GRN_STATUS.DRAFT,
        postedToInventory: false,
        postedAt: undefined,
        postedBy: undefined,
        inventoryTransactions: [],
        purchaseReturn: undefined,
        qualityCheckRequired: !keepsNoQc,
        qualityCheckDone: false,
        qualityCheckDate: undefined,
        qualityCheckNotes: undefined,
        qualityCheckedBy: undefined,
        remarks,
        createdBy: userId,
        updatedBy: userId,
      }, session);
    });

    logger.info('GRN amended', { id: amended._id, grnNumber: amended.grnNumber, amendedFrom: id, userId });
    return this.getById(amended._id);
  }

  /**
   * Reset QC - Revert GRN from qc_passed/qc_failed back to pending_qc
   * @param {string} id - GRN ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async resetQC(id, userId) {
    const grn = await this.getById(id);

    if (grn.postedToInventory) {
      throw ApiError.badRequest('Cannot reset QC for GRN that is already posted to inventory');
    }

    const resettableStatuses = [GRN_STATUS.QC_PASSED, GRN_STATUS.QC_FAILED];

    if (!resettableStatuses.includes(grn.grnStatus)) {
      throw ApiError.badRequest(
        `Cannot reset QC for GRN in '${grn.grnStatus}' status. Only QC passed/failed GRNs can be reset.`
      );
    }

    // Resetting the inspection clears its results (the standard rule): every line goes back to "everything
    // received, nothing inspected" - accepted = received, nothing rejected or destroyed as a sample, no reason -
    // so the next inspection starts clean instead of showing the old figures.
    const current = await GRN.findById(grn._id).select('items.receivedQty __v').lean();
    const cleared = {};
    (current?.items || []).forEach((line, i) => {
      Object.assign(cleared, {
        [`items.${i}.acceptedQty`]: Number(line.receivedQty) || 0,
        [`items.${i}.rejectedQty`]: 0,
        [`items.${i}.sampleDestroyedQty`]: 0,
        [`items.${i}.rejectionReason`]: null,
        [`items.${i}.rejectionReasonCode`]: null,
        [`items.${i}.qcStatus`]: 'pending',
        [`items.${i}.qcRemarks`]: null,
      });
    });
    // One conditional write (#63): a GRN posted, re-inspected or edited at the same moment is left alone
    const reset = await GRN.findOneAndUpdate(
      { _id: grn._id, grnStatus: { $in: resettableStatuses }, postedToInventory: { $ne: true }, ...docstatusFilter(DOCSTATUS.DRAFT), ...versionFilter(current) },
      bumpVersion({
        $set: {
          grnStatus: GRN_STATUS.PENDING_QC,
          qualityCheckDone: false,
          qualityCheckDate: null,
          qualityCheckNotes: null,
          qualityCheckedBy: null,
          ...cleared,
          updatedBy: userId,
        },
      }),
      { new: true }
    );
    if (!reset) throw ApiError.conflict(`${grn.grnNumber} changed in the meantime (posted or re-inspected). Reload and try again.`);
    Object.assign(grn, reset.toObject());

    logger.info('GRN QC reset', {
      id: grn._id,
      grnNumber: grn.grnNumber,
      resetBy: userId,
    });

    return grn;
  }

  /**
   * Get GRNs by Purchase Order
   * @param {string} poId - PO ID
   * @returns {Promise<Array>}
   */
  async getByPurchaseOrder(poId) {
    return GRN.find({
      purchaseOrder: poId,
      status: { $ne: STATUS.DELETED },
    })
      .populate(this.options.defaultPopulate)
      .sort({ createdAt: -1 });
  }

  /**
   * Get GRNs by supplier
   * @param {string} supplierId - Supplier ID
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getBySupplier(supplierId, query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({ supplier: supplierId }),
    });
  }

  /**
   * Get GRNs pending QC
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getPendingQC(query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({ grnStatus: GRN_STATUS.PENDING_QC }),
    });
  }

  /**
   * Get GRNs ready to post
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getReadyToPost(query = {}) {
    return this.getAll({
      ...query,
      // QC done either way: accepted goods go to stock, rejected goods open the return (R8)
      filter: JSON.stringify({ grnStatus: { $in: [GRN_STATUS.QC_PASSED, GRN_STATUS.QC_FAILED] }, postedToInventory: false }),
    });
  }

  /**
   * Get statistics for KPI cards
   * @returns {Promise<Object>} Statistics object
   */
  async getStats() {
    // Today in India (the servers run on UTC: server-local midnight would count from 05:30 IST)
    const today = startOfIstDay(todayIst());
    const tomorrow = new Date(today.getTime() + 864e5);

    const [total, draft, pendingQC, qcPassed, qcFailed, posted, todayCount, retestPending] = await Promise.all([
      GRN.countDocuments({ status: STATUS.ACTIVE }),
      GRN.countDocuments({ status: STATUS.ACTIVE, grnStatus: GRN_STATUS.DRAFT }),
      GRN.countDocuments({ status: STATUS.ACTIVE, grnStatus: GRN_STATUS.PENDING_QC }),
      GRN.countDocuments({ status: STATUS.ACTIVE, grnStatus: GRN_STATUS.QC_PASSED }),
      GRN.countDocuments({ status: STATUS.ACTIVE, grnStatus: GRN_STATUS.QC_FAILED }),
      GRN.countDocuments({ status: STATUS.ACTIVE, postedToInventory: true }),
      GRN.countDocuments({ status: STATUS.ACTIVE, createdAt: { $gte: today, $lt: tomorrow } }),
      // Rejected goods the manager sent back to Quality Check for a retest
      GRN.countDocuments({ status: STATUS.ACTIVE, retestPending: true }),
    ]);

    return {
      total,
      draft,
      pendingQC,
      qcPassed,
      qcFailed,
      posted,
      todayCount,
      retestPending,
    };
  }

  /**
   * Status buttons of the GRN and Quality Check lists: GRNs per grnStatus, plus per status the ones waiting for a
   * retest and the ones that were sent to QC (a GRN cancelled after it reached QC is under QC's Cancelled)
   */
  async counts() {
    return require('./listCounts').statusCounts(GRN, 'grnStatus', {
      retestPending: { $eq: ['$retestPending', true] },
      sentToQc: { $ne: [{ $ifNull: ['$qcSubmittedAt', null] }, null] },
    });
  }
}

module.exports = new GRNService();
