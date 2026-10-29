const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const PurchaseOrder = require('../models').PurchaseOrder;
const MaterialRequisition = require('../models').MaterialRequisition;
const InventorySettings = require('../models').InventorySettings;
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { STATUS, PO_STATUS, MR_STATUS } = require('../../../core/config/constants');
const { calculatePo, isInterStateSupplier, round2 } = require('./poCalc');
const { roundOffGst } = require('./gstSettings');
const mrLinks = require('./mrLinks');
const uom = require('./uom');
const { expectedVersionOf, assertVersion, versionFilter, bumpVersion } = require('../../../core/utils/docVersion');

const { numberSetting } = require('./inventorySettings.service');
const withTransaction = require('../../../core/utils/withTransaction');
const outbox = require('../../../core/utils/outbox');
const { DOCSTATUS, docstatusOf, assertEditable, assertTransition, assertAmendable, createAmendment } = require('../../../core/utils/docLifecycle');
const { poLabel } = require('./poLabel');
const { supplierSnapshot, companySnapshot, supplierOf } = require('./partySnapshot');
const { stateOfGstin, isValidGstin } = require('./supplierTax');

// Registered by other modules; looked up when used so load order does not matter
const Supplier = () => mongoose.model('Supplier');
const GRN = () => mongoose.model('GRN');
const VendorRFQ = () => mongoose.model('VendorRFQ');
const PurchaseReturn = () => mongoose.model('PurchaseReturn');

// GRNs whose quantities are not posted yet but already claim the PO line
const OPEN_GRN_STATUSES = ['draft', 'pending_qc', 'qc_passed', 'qc_failed'];
// Returns whose rejected quantity is still owed on the PO line (no decision yet, or replacement awaited)
const RETURNS_OWED = ['draft', 'submitted', 'sent_to_vendor', 'acknowledged', 'replacement_pending'];
// Older returns stored the PO line in grnItemIndex
const returnLineIndex = (item) => (Number.isInteger(item.poItemIndex) ? item.poItemIndex : item.grnItemIndex);
/** A return line's PO line: by poItemId first (R9), else its index */
const returnLineOf = (po, item) => {
  if (item.poItemId) {
    const byId = (po.items || []).findIndex((l) => String(l._id) === String(item.poItemId));
    if (byId !== -1) return byId;
  }
  return returnLineIndex(item);
};

// Goods can be received only while the PO is with the supplier
const OPEN_FOR_RECEIPT = [PO_STATUS.SENT_TO_VENDOR, PO_STATUS.ACKNOWLEDGED, PO_STATUS.PARTIALLY_RECEIVED];
const CANCELLABLE = [PO_STATUS.DRAFT, PO_STATUS.PENDING_APPROVAL, PO_STATUS.APPROVED, PO_STATUS.SENT_TO_VENDOR, PO_STATUS.ACKNOWLEDGED, PO_STATUS.SUPPLIER_REJECTED];
// A sent PO can be revised (change order) until goods arrive
// A PO the supplier has, including one partly received (ERPNext "Update Items"): rate, date and the open
// quantity can change; a line never goes below what was received or closed short (carryLines / the quote branch)
const REVISABLE = [PO_STATUS.SENT_TO_VENDOR, PO_STATUS.ACKNOWLEDGED, PO_STATUS.SUPPLIER_REJECTED, PO_STATUS.PARTIALLY_RECEIVED];
// A revision not sent yet can be discarded (the PO goes back to the version the supplier has)
const REVISION_OPEN = [PO_STATUS.DRAFT, PO_STATUS.PENDING_APPROVAL, PO_STATUS.APPROVED];
/** A revision of an order the supplier already has is being drafted / approved (not sent yet) */
const isRevisionOpen = (po) => !!po && (po.revision || 0) > 0 && REVISION_OPEN.includes(po.poStatus);
/** Status of the version the supplier has while a revision is open (the last snapshot), else null */
const statusInForce = (po) => {
  if (!isRevisionOpen(po)) return null;
  const list = po.revisions || [];
  return list.length ? list[list.length - 1]?.snapshot?.poStatus || null : null;
};
/**
 * THE rule for "goods can be received against this PO now" (GRN create / amend / post, gate entry, the GRN pickers,
 * the PO page): while the supplier has it (sent, confirmed, partly received), and also while a revision of such an
 * order is drafted or approved (ERPNext "Update Items" never stops receiving): the truck at the gate brings goods
 * of the order the supplier has. The quantities checked are the PO's current lines (never below what was received,
 * closed short or is in an open GRN, see carryLines). A lean PO needs `poStatus revision revisions.snapshot.poStatus`
 * (RECEIPT_FIELDS).
 */
// Hold: any step until the order is done; while held these actions are refused
const HOLDABLE = ['draft', 'pending_approval', 'approved', 'sent_to_vendor', 'acknowledged', 'supplier_rejected', 'partially_received'];
const HOLD_BLOCKS = ['submit', 'approve'];
const assertNotOnHold = (po, action) => {
  if (po?.hold?.active) throw ApiError.badRequest(`${poLabel(po)} is on hold${po.hold.reason ? ` (${po.hold.reason})` : ''}. Resume it before you ${action} it.`);
};
// A PO on hold receives nothing until it is resumed
const isOpenForReceipt = (po) => !!po && !po.hold?.active && (OPEN_FOR_RECEIPT.includes(po.poStatus) || OPEN_FOR_RECEIPT.includes(statusInForce(po)));
const RECEIPT_FIELDS = 'poNumber poStatus revision revisions.snapshot.poStatus hold.active hold.reason';
/** The same rule as a query (lists of POs that can receive goods) */
const OPEN_FOR_RECEIPT_QUERY = {
  'hold.active': { $ne: true },
  $or: [
    { poStatus: { $in: OPEN_FOR_RECEIPT } },
    { poStatus: { $in: REVISION_OPEN }, revision: { $gt: 0 }, $expr: { $in: [{ $arrayElemAt: ['$revisions.snapshot.poStatus', -1] }, OPEN_FOR_RECEIPT] } },
  ],
};
/** Why goods cannot be received against a PO (null when they can) */
const receiptRefusal = (po) => {
  if (!po) return 'Purchase Order not found';
  if (po.hold?.active) return `${poLabel(po)} is on hold${po.hold.reason ? ` (${po.hold.reason})` : ''}; goods cannot be received against it until it is resumed.`;
  if (isOpenForReceipt(po)) return null;
  const label = STATUS_LABELS[po.poStatus] || String(po.poStatus || '').replace(/_/g, ' ');
  if (isRevisionOpen(po)) return `${poLabel(po)} is being revised (revision ${po.revision}, ${label}) and the supplier did not have an open order before it; goods can be received once the revision is sent.`;
  // Say what is really in the way
  if (['draft', 'pending_approval', 'approved'].includes(po.poStatus)) return `${poLabel(po)} is ${label} and not sent to the supplier yet; send it to the supplier first.`;
  if (po.poStatus === 'received') return `${poLabel(po)} is fully received; nothing is left to receive against it.`;
  return `${poLabel(po)} is ${label}; goods cannot be received against it.`;
};
// The party header of a version (added 2026-10-24; revisions kept before that have none of these, and discarding
// such a revision leaves the current header as it is instead of emptying it)
const HEADER_SNAPSHOT_FIELDS = [
  'supplierGstNo', 'supplierAddress', 'contactPerson', 'contactPhone', 'placeOfSupply', 'gstRegistrationType', 'itcEligible',
  'roundOff', 'supplierSnapshot', 'companySnapshot', 'sentByName',
];
// What a version of the order consists of (kept for every revision, restored by "Discard revision")
const SNAPSHOT_FIELDS = [
  'items', 'subtotal', 'discountPercent', 'discountAmount', 'taxableAmount', 'cgstAmount', 'sgstAmount', 'igstAmount',
  'totalGstAmount', 'isInterState', 'freightCharges', 'packingCharges', 'otherCharges', 'chargesAmount', 'totalAmount',
  'expectedDeliveryDate', 'deliveryAddress', 'modeOfTransport', 'paymentTerms', 'termsAndConditions', 'specialInstructions',
  'poValidity', 'remarks', 'poStatus', 'requiresApproval', 'approvalThreshold', 'submittedAt', 'approvedBy', 'approvedAt',
  'sentToVendorAt', 'sentVia', 'supplierResponse', 'confirmedDeliveryDate', 'vendorAcknowledgedAt', 'vendorReferenceNo',
  'revisionReason', 'revisedAt', 'revisedBy',
  // The party details the version was sent with (point-in-time rule 2026-10-24): a version is kept whole, so the
  // supplier's page of the version it has and "Discard revision" show / restore these too
  ...HEADER_SNAPSHOT_FIELDS,
];
const STATUS_LABELS = {
  draft: 'Draft',
  pending_approval: 'Pending Approval',
  approved: 'Approved',
  sent_to_vendor: 'Sent to Supplier',
  acknowledged: 'Acknowledged',
  supplier_rejected: 'Rejected by Supplier',
  partially_received: 'Partially Received',
  received: 'Received',
  closed: 'Closed',
  cancelled: 'Cancelled',
};
/** A PO with nothing open: Received when everything came, Closed when part of it was closed short (P-05) */
const settledStatus = (po) => ((po.items || []).some((l) => (Number(l.shortClosedQty) || 0) > 0) ? PO_STATUS.CLOSED : PO_STATUS.RECEIVED);
const SUPPLIER_FIELDS = 'supplierName state city pincode email concernPersonEmail gstNo gstRegistrationType officeAddress address factoryAddress concernPersonName concernPersonPhoneNo paymentTerms status';
// Fields a user may set on create / update (everything else is computed or workflow-owned)
const EDITABLE_FIELDS = [
  'supplier', 'materialRequisition', 'supplierGstNo', 'supplierAddress', 'contactPerson', 'contactPhone',
  'expectedDeliveryDate', 'deliveryAddress', 'modeOfTransport', 'paymentTerms', 'termsAndConditions',
  'specialInstructions', 'authorizedSignatory', 'poValidity', 'remarks',
];
const MONEY_INPUTS = ['discountPercent', 'freightCharges', 'packingCharges', 'otherCharges'];

const pick = (obj, keys) => keys.reduce((out, k) => (obj[k] !== undefined ? { ...out, [k]: obj[k] } : out), {});
const { idOf } = require('./shared');
const sameText = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * Line ids sent by the client (R9): never the same id twice (one line would then carry two lines' receipts), and
 * on an edit only ids of THIS PO (another PO's line id would point its GRNs / returns at the wrong order)
 * @param {Array} items - the lines as sent
 * @param {Object} [po] - the PO being edited (none: a new PO, whose ids the server gives)
 */
const assertLineIds = (items, po = null) => {
  const own = po ? new Set((po.items || []).map((l) => idOf(l._id))) : null;
  const seen = new Set();
  (items || []).forEach((line, i) => {
    if (!line || !line._id) return;
    const key = idOf(line._id);
    const name = line.itemName ? ` ("${line.itemName}")` : '';
    if (seen.has(key)) throw ApiError.badRequest(`Line ${i + 1}${name} appears twice: the same PO line was sent twice. Reload and try again.`);
    seen.add(key);
    if (own && !own.has(key)) throw ApiError.badRequest(`Line ${i + 1}${name} is not a line of this PO. Reload and try again.`);
  });
};

// Upper bounds of a line (as the validator): a quantity or rate above them is a typing mistake, and the figures
// would lose paise
const MAX_LINE_QTY = 1e7;
const MAX_LINE_RATE = 1e8;
const assertLineBounds = (items) => (items || []).forEach((line, i) => {
  const name = line.itemName ? `"${line.itemName}"` : `Line ${i + 1}`;
  if (Number(line.quantity) > MAX_LINE_QTY) throw ApiError.badRequest(`${name}: quantity ${line.quantity} is more than ${MAX_LINE_QTY.toLocaleString('en-IN')}; check the quantity`);
  if (Number(line.rate) > MAX_LINE_RATE) throw ApiError.badRequest(`${name}: rate ₹${line.rate} is more than ₹${MAX_LINE_RATE.toLocaleString('en-IN')}; check the rate`);
});

/**
 * A supplier GSTIN typed on the PO (#9): it is printed on the order and decides CGST + SGST vs IGST, so it must be
 * well formed and be the supplier's own: the master's GSTIN, or the one the PO already holds (a draft keeps its
 * point-in-time copy after the master changed). Only a supplier with no GSTIN on the master may get one typed here.
 * @param {string} typed - the GSTIN sent (empty: nothing typed)
 * @param {Object} supplier - the supplier master (lean)
 * @param {string} [current] - the GSTIN the PO holds now (an edit)
 */
const assertTypedGstin = (typed, supplier, current = null) => {
  const g = String(typed || '').trim().toUpperCase();
  if (!g) return;
  if (!isValidGstin(g)) throw ApiError.badRequest(`Supplier GSTIN "${typed}" is not valid: it must be 15 characters like 24ABCDE1234F1Z5`);
  const master = String(supplier?.gstNo || '').trim().toUpperCase();
  if (!master || g === master || (current && g === String(current).trim().toUpperCase())) return;
  throw ApiError.badRequest(`GSTIN ${g} is not the GSTIN of ${supplier?.supplierName || 'this supplier'} (${master} on the supplier master). Correct it on the supplier master instead of on the PO.`);
};
// What a Create PO draft holds (supplier, what it is taxed on, payment terms, and per line the MR line, item,
// quantity, unit, rate, GST, contract): the preview's copy is sent back on Confirm, so a draft that would now be
// different is refused instead of saved. The tax basis (GSTIN, state, registration type: CGST + SGST vs IGST, or no
// GST) and the terms come from the supplier master, which can change between the preview and Confirm too
const draftFingerprint = (data, basis = {}) => require('crypto').createHash('sha1').update(JSON.stringify([
  String(data.supplier || ''),
  [String(basis.gstNo || ''), String(basis.state || ''), String(basis.gstRegistrationType || ''), String(data.paymentTerms || '')],
  (data.items || []).map((l) => [String(l.mrItemId || l.mrItemIndex || ''), String(l.itemName || ''), Number(l.quantity) || 0, l.unit || '',
    Number(l.rate) || 0, Number(l.gstPercent) || 0, String(l.rateContractLineId || '')]),
])).digest('hex').slice(0, 16);
const masterState = (supplier) => (typeof supplier?.state === 'string' ? supplier.state : supplier?.state?.name) || '';

/**
 * What a PO is taxed on (#9, point-in-time rule 2026-10-24): its OWN GSTIN, place of supply and registration type,
 * the ones it prints, so a draft priced again after the supplier master changed keeps one consistent basis (ERPNext
 * prices from the document's supplier_gstin / place_of_supply too). The master fills only what the PO does not hold
 * (a new PO, or another supplier chosen on the draft). A different GSTIN typed on the draft decides the state again.
 * @param {{ supplierGstNo?, placeOfSupply?, gstRegistrationType? }} header - the PO's own values after the change
 */
const taxBasisOf = (header = {}, supplier = {}) => {
  const gstNo = header.supplierGstNo !== undefined && header.supplierGstNo !== null ? header.supplierGstNo : supplier?.gstNo;
  const ownPlace = ['Import', 'SEZ'].includes(header.placeOfSupply) ? null : header.placeOfSupply;
  return {
    supplierName: supplier?.supplierName,
    gstNo,
    state: stateOfGstin(gstNo) || ownPlace || masterState(supplier) || undefined,
    gstRegistrationType: header.gstRegistrationType || supplier?.gstRegistrationType,
  };
};

/**
 * A PO list row with the supplier as the PO has it (point-in-time rule 2026-10-24): supplierName from its own copy,
 * the GSTIN it holds (only a PO made before the copies existed falls back to the master's). The master's GSTIN is
 * taken off the populated supplier, so no screen reads it live.
 */
const rowParty = (row) => {
  const party = supplierOf(row);
  const master = row.supplier && typeof row.supplier === 'object' ? row.supplier : null;
  const { gstNo: ignored, ...supplier } = master || {};
  return {
    ...row,
    supplierName: party.name || '',
    supplierGstNo: row.supplierGstNo || (party.fromMaster ? party.gstNo : '') || '',
    ...(master ? { supplier } : {}),
  };
};

/**
 * Point-in-time copies of the supplier and our company for a PO (services/partySnapshot.js): taken while it is a
 * draft and once more when it is submitted, never after. The PO's own GSTIN / address / registration type are copied
 * as they are on the PO (an empty GSTIN stays empty: never filled from the master later); the rest is the master now.
 */
const partyCopiesOf = (header, supplier, at = new Date()) => {
  const copy = supplierSnapshot(supplier, {
    state: stateOfGstin(header.supplierGstNo) || (['Import', 'SEZ'].includes(header.placeOfSupply) ? '' : header.placeOfSupply) || masterState(supplier),
    email: supplier?.email || supplier?.concernPersonEmail || '',
  }, at);
  return {
    supplierSnapshot: {
      ...copy,
      gstNo: String(header.supplierGstNo || '').trim(),
      address: String(header.supplierAddress || '').trim(),
      gstRegistrationType: header.gstRegistrationType || copy.gstRegistrationType,
    },
    companySnapshot: companySnapshot(at),
  };
};

/**
 * Purchase Order Service
 * Workflow: Draft → (Pending Approval when above the threshold) → Approved → Sent to Supplier
 *           → Acknowledged → Partially Received → Received; Cancelled from any step before receipt.
 *
 * Rules kept here (never trusted from the screen):
 *  - all amounts come from poCalc (line-wise GST and discount, charges, IGST for other-state suppliers)
 *  - the MR's ordered quantity (poQty) is recalculated from its active POs after every change
 *  - every status change is a single conditional update, so two clicks can never apply it twice
 *
 * Document lifecycle (docstatus, core/utils/docLifecycle.js):
 *  - 0 Draft: draft / pending approval (never approved). Editable, deletable.
 *  - 1 Submitted: from the first approval on (approved, sent, acknowledged, rejected by the supplier, receiving).
 *    A revision (change order) does NOT go back to 0: while the next version is drafted / approved, the version
 *    the supplier has is still the order in force (it keeps counting on the MR and can still be cancelled), so the
 *    PO stays 1 and the revision draft is edited under the revision rules (update() below), not as a free draft.
 *    Exception: an approved PO not sent yet (nothing received) can still be edited; saving it moves it back to
 *    draft and clears the approval, and the first version goes back to docstatus 0 (the supplier never had it).
 *  - 2 Cancelled: final. "Amend" makes a draft copy <number>-1 (amendedFrom) to order again.
 */
/**
 * PO delivery date: today (India) + the longest quoted lead time; 0 days = ready stock = today.
 * 7 days only when no line has a lead time. Returned as a calendar date (UTC midnight), like the PO form saves.
 */
const deliveryDateFromLeadTimes = (leadTimes = [], now = new Date()) => {
  const leads = leadTimes
    .filter((d) => d !== null && d !== undefined && d !== '' && Number.isFinite(Number(d)))
    .map(Number);
  const leadDays = leads.length ? Math.max(...leads) : 7;
  const date = new Date(`${now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + leadDays);
  return date;
};

class PurchaseOrderService extends BaseService {
  constructor() {
    super(PurchaseOrder, 'PurchaseOrder', {
      searchFields: ['poNumber', 'remarks'],
      // List rows (PO list, GRN "pending receipt" picker): no revision snapshots / message history / GRN links,
      // and only the populated names the list and the Send dialog read; getById keeps the full document
      listSelect: '-revisions -communicationLog -grns -termsAndConditions -specialInstructions',
      listPopulate: [
        { path: 'supplier', select: 'supplierName supplierCode gstNo email concernPersonEmail whatsappNumber whatsappConsent' },
        { path: 'materialRequisition', select: 'requisitionNo' },
        { path: 'materialRequisitions', select: 'requisitionNo' },
        { path: 'linkedRfq', select: 'rfqNumber' },
        // A PO bought on an earlier RFQ's quote: that RFQ's number for the list (source.rfq; older POs through the quote)
        { path: 'source.rfq', select: 'rfqNumber' },
        { path: 'sourceQuote', select: 'quoteNumber vendorRFQ', populate: { path: 'vendorRFQ', select: 'rfqNumber' } },
        { path: 'createdBy', select: 'name' },
      ],
      defaultPopulate: [
        { path: 'supplier', select: 'supplierName supplierCode email concernPersonEmail phoneNo gstNo officeAddress factoryAddress concernPersonName concernPersonPhoneNo state whatsappNumber whatsappConsent' },
        // Every MR a PO from a combined RFQ serves (#9); their dates for the late-delivery note
        { path: 'materialRequisitions', select: 'requisitionNo requiredDate' },
        {
          path: 'materialRequisition',
          select: 'requisitionNo requiredDate jobCard',
          populate: {
            path: 'jobCard',
            select: 'jobCardNo',
            populate: {
              path: 'jobCardNo',
              select: 'jobCardNo'
            }
          }
        },
        { path: 'linkedRfq', select: 'rfqNumber' },
        // The Quotation Review the award was decided on (Connections)
        { path: 'quotationReview', select: 'csNumber status' },
        // The PO page's Connections list its goods receipts by number and status
        { path: 'grns', select: 'grnNumber grnStatus' },
        { path: 'sourceQuote', select: 'quoteNumber vendorRFQ', populate: { path: 'vendorRFQ', select: 'rfqNumber' } },
        { path: 'source.rfq', select: 'rfqNumber' },
        { path: 'authorizedSignatory', select: 'name email' },
        { path: 'approvedBy', select: 'name email' },
        { path: 'cancelledBy', select: 'name email' },
        { path: 'createdBy', select: 'name email' },
      ],
    });
  }

  // ------------------------------------------------------------------ helpers

  async loadSupplier(supplierId, session = null) {
    const query = Supplier().findOne({ _id: supplierId, status: { $ne: STATUS.DELETED } }).select(SUPPLIER_FIELDS).lean();
    if (session) query.session(session);
    const supplier = await query;
    if (!supplier) throw ApiError.badRequest('Supplier not found');
    return supplier;
  }

  async loadPo(id, session = null) {
    const query = PurchaseOrder.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (session) query.session(session);
    const po = await query;
    if (!po) throw ApiError.notFound('Purchase Order not found');
    return po;
  }

  async getApprovalThreshold() {
    const setting = await InventorySettings.findOne({
      settingKey: 'po_approval_threshold',
      status: { $ne: STATUS.DELETED },
    });
    return numberSetting(setting, 50000); // Default 50,000 when missing or not a number
  }

  /** Whether the person who created a PO may also approve it (setting po_allow_self_approval; off by default) */
  async allowSelfApproval() {
    const setting = await InventorySettings.findOne({ settingKey: 'po_allow_self_approval', status: { $ne: STATUS.DELETED } }).lean();
    return setting ? setting.settingValue === true || setting.settingValue === 'true' : false;
  }

  /**
   * Amounts for a PO from its inputs (items, discount, charges), its tax basis (taxBasisOf: the PO's own GSTIN /
   * place of supply / registration type, the master for what it does not hold) and the GST round-off setting
   * @param {Object} [header] - the PO's own supplierGstNo / placeOfSupply / gstRegistrationType (none: a new PO)
   */
  async priced(input, supplier, header = {}) {
    // Upper bounds of quantity and rate on every path (create, edit, revision, amend, from a quotation)
    assertLineBounds(input.items);
    // Units (#36): every line gets its factor to the item's stock unit; an unknown unit is refused here, early
    if (Array.isArray(input.items)) await require('./uom').resolveLineFactors(input.items);
    // Tax profile (R2, #15): place of supply from the GSTIN / state (refused when unknown); a composition /
    // unregistered / overseas supplier charges no GST
    const { taxProfileOf, applyTaxProfile } = require('./supplierTax');
    const profile = taxProfileOf(taxBasisOf(header, supplier), { strict: true });
    const roundOff = await roundOffGst();
    const money = calculatePo({
      items: applyTaxProfile(input.items || [], profile),
      discountPercent: input.discountPercent,
      freightCharges: input.freightCharges,
      packingCharges: input.packingCharges,
      otherCharges: input.otherCharges,
      isInterState: profile.isInterState,
      roundOff,
    });
    return { ...money, gstRegistrationType: profile.type, placeOfSupply: profile.placeOfSupply, itcEligible: profile.itcEligible, roundOff: !!roundOff };
  }

  /** The MR must be approved before anything is ordered against it */
  async assertOrderableMr(mrId, session) {
    const mr = await MaterialRequisition.findOne({ _id: mrId, status: { $ne: STATUS.DELETED } }).select('requisitionNo mrStatus approvedAt').session(session).lean();
    if (!mr) throw ApiError.badRequest('Material Requisition not found');
    if (mr.mrStatus === MR_STATUS.CLOSED) throw ApiError.badRequest(`${mr.requisitionNo} is closed: nothing more is bought for it. Re-open it first, or delete this draft.`);
    if (mr.mrStatus === MR_STATUS.CANCELLED) throw ApiError.badRequest(`${mr.requisitionNo} is cancelled: nothing is bought for it.`);
    if (!mr.approvedAt || ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus)) {
      throw ApiError.badRequest(`${mr.requisitionNo} is not approved, so nothing can be ordered against it yet`);
    }
  }

  /**
   * A PO raised directly against an MR may order only what the MR still needs bought: the same quantity the RFQ
   * screens show (Job Card MR: remaining to issue − stock − still on order − open RFQs; advance purchase:
   * quantity − ordered − open RFQs). Lines are matched to MR lines (mrItemIndex filled in when missing).
   * Every line of an MR-linked PO must be a line of that MR (user decision 2026-10-24: the factory buys only what
   * was asked for and approved; anything else needs its own advance purchase MR). Only a line already saved on this
   * PO before the rule (same line id and item, ownLines) is left as it is, so older POs stay editable.
   * @param {Array} items - the PO's new lines (mutated: mrItemIndex set)
   * @param {Array} ownLines - this PO's lines as saved before the edit (they are already counted as on order)
   */
  async assertWithinMr(mrId, items = [], ownLines = [], { excludeRfqId = null, session = null } = {}) {
    const materialRequisitionService = require('./materialRequisition.service');
    const mr = await MaterialRequisition.findOne({ _id: mrId, status: { $ne: STATUS.DELETED } }).session(session).lean();
    if (!mr) throw ApiError.badRequest('Material Requisition not found');
    // excludeRfqId: the RFQ being converted to this PO (its own asked quantity is not "still in an RFQ")
    const plan = await materialRequisitionService.getRfqPlan(mr, excludeRfqId ? { excludeRfqId } : undefined);
    const isAdvance = plan.summary.isAdvancePurchase;

    // Each line's factor to the stock unit (lines may be in the item's purchase unit, e.g. Ream for an MR in Sheets)
    const withFactors = items.map((line) => ({ ...line }));
    await uom.resolveLineFactors(withFactors).catch(() => {});
    const requested = new Map();
    items.forEach((line, lineNo) => {
      const index = materialRequisitionService.matchMrLine(mr, line);
      const hasLink = !!line.mrItemId || (line.mrItemIndex !== undefined && line.mrItemIndex !== null);
      if (index === -1) {
        // A line linked to an MR line of another item would use up that item's quantity: refused
        if (hasLink) {
          throw ApiError.badRequest(`"${line.itemName}" is not the item on line ${(Number(line.mrItemIndex) || 0) + 1} of ${mr.requisitionNo} (or that line does not exist). Pick the MR items again.`);
        }
        // A line already on this PO before (same id, same item) stays; a new one must be on the MR
        const kept = line._id && ownLines.some((own) => own._id && idOf(own._id) === idOf(line._id) && sameText(own.itemName, line.itemName));
        if (kept) return;
        throw ApiError.badRequest(`"${line.itemName || `Line ${lineNo + 1}`}" is not on ${mr.requisitionNo}; raise an advance purchase MR for it.`);
      }
      const blocked = materialRequisitionService.lineBlock(mr, index);
      if (blocked) throw ApiError.badRequest(blocked);
      // Linked to the MR line by its id (and the index, for older readers)
      line.mrItemIndex = index;
      line.mrItemId = mr.items[index]._id;
      // What the line still has on order, counted as `own` below: for a Job Card MR the part already received is off
      // the plan's need, so it is left out here too (else editing only the rate of a part-received line is refused).
      // The received quantity is the saved line's, never one sent with the request
      const saved = !isAdvance && line._id ? ownLines.find((o) => o._id && idOf(o._id) === idOf(line._id)) : null;
      const onOrder = (Number(line.quantity) || 0) - (saved ? Number(saved.receivedQty) || 0 : 0);
      requested.set(index, (requested.get(index) || 0) + Math.max(0, uom.qtyInUnitOf(onOrder, withFactors[lineNo], mr.items[index])));
    });
    const own = new Map();
    ownLines.forEach((line) => {
      const index = materialRequisitionService.matchMrLine(mr, line);
      if (index === -1) return;
      const onOrder = (Number(line.quantity) || 0) - (isAdvance ? 0 : Number(line.receivedQty) || 0);
      own.set(index, (own.get(index) || 0) + Math.max(0, uom.qtyInUnitOf(onOrder, line, mr.items[index])));
    });

    for (const [index, qty] of requested) {
      const p = plan.items[index];
      // A line stock covered at its approval that now needs buying (that stock went to an older MR) waits for the
      // approver's Send for RFQ again, like a line never sent (the plan's sendAgain; lineBlock above only knows the
      // stored flag): RFQ and Create PO refuse it, so a PO typed by hand does too (only beyond what this PO had)
      if (p.sendAgain && qty > (own.get(index) || 0) + 1e-4) {
        throw ApiError.badRequest(`"${p.itemName}" on ${mr.requisitionNo} needs buying again (the stock it had at approval went to an older MR): the approver sends it for RFQ again in Inventory › Review first.`);
      }
      const allowed = Math.max(0, round2(p.need - Math.max(0, (p.onOrder || 0) - (own.get(index) || 0)) - (p.rfqQty || 0)));
      if (qty > allowed + 1e-4) {
        const parts = [];
        if (p.onOrder - (own.get(index) || 0) > 0) parts.push(`${round2(p.onOrder - (own.get(index) || 0))} already on order`);
        if (p.rfqQty > 0) parts.push(`${p.rfqQty} in open RFQs`);
        if (!isAdvance && p.availableStock > 0) parts.push(`${p.availableStock} in stock`);
        throw ApiError.badRequest(`${p.itemName}: ${mr.requisitionNo} still needs only ${allowed} ${p.unit || ''} to be bought${parts.length ? ` (${parts.join(', ')})` : ''}; this PO orders ${round2(qty)} ${p.unit || ''}.`.replace(/ {2,}/g, ' '));
      }
    }
  }

  /**
   * Every line is a line of the MR (by line id / index, else the same item): a PO made from an RFQ of an MR orders
   * only what the MR asked for. No MR: nothing to check. Lines of a combined RFQ line carry their MRs (sources) and
   * are checked by the RFQ that made them.
   */
  async assertLinesOnMr(mrId, lines = [], session = null) {
    if (!mrId || !lines.length) return;
    const materialRequisitionService = require('./materialRequisition.service');
    const mr = await MaterialRequisition.findOne({ _id: idOf(mrId), status: { $ne: STATUS.DELETED } }).select('requisitionNo items').session(session).lean();
    if (!mr) throw ApiError.badRequest('Material Requisition not found');
    const stray = lines.find((line) => materialRequisitionService.matchMrLine(mr, line) === -1);
    if (stray) throw ApiError.badRequest(`"${stray.itemName}" is not on ${mr.requisitionNo}; raise an advance purchase MR for it.`);
  }

  /**
   * Units of a PO raised directly against an MR, by the RFQ path's rules (vendorRFQ validateRfqLines /
   * validateAgainstMR): a line for an MR line never brings its own conversion (a factor / stock unit sent by the
   * client, "100 Box × 0.01 = 1 Pcs", would change what the MR counts); its factor comes from the item master (the
   * MR line's master when the line names none), else the line is in its own unit. A unit other than the MR line's
   * needs that master conversion, else it is refused instead of counted 1 : 1 (100 Box as 100 Pcs). Lines that are
   * not on the MR are left to assertWithinMr. Mutates the lines (item, factor and stock unit).
   */
  async prepareMrLines(mrId, lines = [], session = null) {
    if (!mrId || !lines.length) return;
    const materialRequisitionService = require('./materialRequisition.service');
    const mr = await MaterialRequisition.findOne({ _id: idOf(mrId), status: { $ne: STATUS.DELETED } }).select('requisitionNo items').session(session).lean();
    if (!mr) throw ApiError.badRequest('Material Requisition not found');
    const mrLineOf = lines.map((line) => {
      const index = materialRequisitionService.matchMrLine(mr, line);
      if (index === -1) return null;
      const mrLine = mr.items[index];
      // The MR line's master item when the line names none (same name): its conversions apply, never factor 1
      if (!line.item && mrLine.item && mrLine.itemModel && sameText(mrLine.itemName, line.itemName)) {
        line.item = mrLine.item;
        line.itemModel = mrLine.itemModel;
      }
      delete line.conversionFactor;
      delete line.stockUom;
      return mrLine;
    });
    await uom.resolveLineFactors(lines.filter((l, i) => mrLineOf[i]), session);
    lines.forEach((line, i) => {
      const mrLine = mrLineOf[i];
      if (!mrLine || uom.sameUom(line.unit, mrLine.unit)) return;
      const sameMaster = !!mrLine.item && !!line.item && idOf(mrLine.item) === idOf(line.item);
      const sameStock = !mrLine.stockUom || uom.sameUom(line.stockUom, mrLine.stockUom);
      if (!sameMaster || !sameStock) {
        throw ApiError.badRequest(`${line.itemName}: ${mr.requisitionNo} asks in ${mrLine.unit}, and there is no known conversion from ${line.unit} to ${mrLine.unit}${mrLine.item ? ' on the item master' : ' (the MR line has no item master)'}. Order in ${mrLine.unit}${mrLine.item ? `, or add ${line.unit} as a purchase unit on the item master` : ''}.`);
      }
    });
  }

  /**
   * Recalculate an MR's ordered quantity (poQty) per line from all its active POs (not cancelled, not deleted):
   * re-summed every time (status-updater style), never incremented. Lines are matched by mrItemId (line id), then
   * mrItemIndex, then the master item; only lines with neither link (POs made before them) fall back to type + name.
   */
  async recomputeMrPoQty(mrId, session = null) {
    if (!mrId) return;
    const mrQuery = MaterialRequisition.findById(mrId);
    if (session) mrQuery.session(session);
    const mr = await mrQuery;
    if (!mr) return;

    const poQuery = PurchaseOrder.find({
      ...mrLinks.ofMr(mr._id),
      status: { $ne: STATUS.DELETED },
      poStatus: { $ne: PO_STATUS.CANCELLED },
    }).select('_id items materialRequisition materialRequisitions');
    if (session) poQuery.session(session);
    const pos = await poQuery.lean();

    // A quantity closed short (by the buyer, by scrapping rejected goods or by a debit note) is no longer on order.
    // After a debit note the new re-order MR covers that part (reorderCover, worked out from it): nothing is moved
    // onto this MR, the global-ERP rule (the original requisition is not edited; the PO line is closed with a reason)
    const materialRequisitionService = require('./materialRequisition.service');
    const ordered = mr.items.map(() => 0);
    const received = mr.items.map(() => 0);
    pos.forEach((po) => {
      (po.items || []).forEach((line) => {
        const qty = Number(line.quantity) || 0;
        const closed = line.shortClosedQty || 0;
        // This MR's part of the line (a line combining several MRs is split over them in order, mrLinks)
        const mine = mrLinks.sharesOfLine(po, line, Math.max(0, qty - closed));
        // What this MR received on the line (a combined line's receipts are split over its MRs in order)
        const got = mrLinks.sharesOfLine(po, line, Number(line.receivedQty) || 0);
        mine.forEach((share, i) => {
          if (share.mrId !== String(mr._id)) return;
          const index = materialRequisitionService.matchMrLine(mr, mrLinks.lineForShare(line, share));
          if (index === -1) return;
          // In the MR line's unit (a PO line may be in the item's purchase unit, e.g. Ream for an MR in Sheets)
          ordered[index] += uom.qtyInUnitOf(share.qty, line, mr.items[index]);
          received[index] += uom.qtyInUnitOf(got[i]?.qty || 0, line, mr.items[index]);
        });
      });
    });

    mr.items.forEach((item, i) => {
      item.poQty = Math.round(ordered[i] * 1e6) / 1e6;
    });
    mr.purchaseOrders = pos.map((p) => p._id);
    // An advance purchase completes on receipt (nothing is issued against it); Job Card / Sales Order MRs on issue
    const completesOnReceipt = !mr.jobCard && require('./mrPlanning.service').originOf(mr) !== 'sales_order';
    const replacedByLine = await require('./reorderCover').coverOfMr(mr, session);
    mr.refreshFulfillmentStatus(completesOnReceipt ? { receivedByLine: received, replacedByLine } : { replacedByLine });
    await mr.save(session ? { session } : {});
  }

  /** Recalculate every MR a PO (or RFQ) serves: its own MR and the MRs on its combined lines */
  async recomputeMrsOf(doc, session = null) {
    for (const mrId of mrLinks.mrIdsOf(doc)) {
      // eslint-disable-next-line no-await-in-loop
      await this.recomputeMrPoQty(mrId, session);
    }
  }

  /**
   * The lines of a PO as one MR sees them: a combined line gives its share for that MR (quantity and received
   * split in order); a single-MR line is the line itself when it is that MR's.
   */
  linesForMr(doc, items, mrId) {
    return (items || []).flatMap((line) => {
      if (!mrLinks.sourcesOf(line)) return mrLinks.idOf(doc.materialRequisition) === String(mrId) ? [line] : [];
      const received = mrLinks.sharesOfLine(doc, line, Number(line.receivedQty) || 0);
      return mrLinks.sharesOfLine(doc, line).map((share, i) => ({ share, i }))
        .filter(({ share }) => share.mrId === String(mrId))
        .map(({ share, i }) => ({ ...mrLinks.lineForShare(line, share), quantity: share.qty, receivedQty: received[i]?.qty || 0 }));
    });
  }

  /**
   * A GRN that still holds the PO (blocks cancel / revise). A posted GRN where everything was rejected put
   * nothing on the PO and does not block: its rejected quantity is handled by its purchase return.
   */
  async blockingGrn(po, session = null) {
    const query = GRN().findOne({
      purchaseOrder: po._id,
      status: { $ne: STATUS.DELETED },
      grnStatus: { $ne: 'cancelled' },
      $nor: [{ grnStatus: 'posted', 'items.acceptedQty': { $not: { $gt: 0 } } }],
    }).select('grnNumber grnStatus');
    if (session) query.session(session);
    return query.lean();
  }

  /**
   * Quantity in GRNs of this PO that are not posted yet, per PO line id: goods at the gate / in QC that already
   * claim the line (a revision cannot cut a line under them). { byLine: Map(lineId -> qty), numbers: Map(lineId -> [grnNumber]) }
   */
  async openGrnQtyByLine(po, session = null) {
    const query = GRN().find({ purchaseOrder: po._id, status: { $ne: STATUS.DELETED }, grnStatus: { $in: OPEN_GRN_STATUSES } })
      .select('grnNumber items.poItemId items.poItemIndex items.receivedQty');
    if (session) query.session(session);
    const byLine = new Map();
    const numbers = new Map();
    (await query.lean()).forEach((grn) => (grn.items || []).forEach((line) => {
      const index = this.matchPoLine(po, line);
      if (index === -1) return;
      const key = idOf(po.items[index]._id);
      byLine.set(key, round2((byLine.get(key) || 0) + (Number(line.receivedQty) || 0)));
      numbers.set(key, [...new Set([...(numbers.get(key) || []), grn.grnNumber])]);
    }));
    // Rejected goods still owed by open purchase returns (to be replaced or debited): the line cannot be cut under them
    const owed = new Map();
    const owedNumbers = new Map();
    const rq = PurchaseReturn().find({ purchaseOrder: po._id, status: { $ne: STATUS.DELETED }, returnStatus: { $in: RETURNS_OWED } }).select('returnNumber items');
    if (session) rq.session(session);
    (await rq.lean()).forEach((pr) => (pr.items || []).forEach((item) => {
      const index = this.matchPoLine(po, item);
      if (index === -1) return;
      const qty = Math.max(0, (Number(item.returnQty) || 0) + (Number(item.retestQty) || 0) - (Number(item.replacedQty) || 0));
      if (!(qty > 0)) return;
      const key = idOf(po.items[index]._id);
      owed.set(key, round2((owed.get(key) || 0) + qty));
      owedNumbers.set(key, [...new Set([...(owedNumbers.get(key) || []), pr.returnNumber])]);
    }));
    return { byLine, numbers, owed, owedNumbers };
  }

  /** What already claims a line in a revision: received + closed short + open goods receipts + owed by open returns */
  coveredOf(line, open) {
    const key = idOf(line._id);
    return round2((line.receivedQty || 0) + (line.shortClosedQty || 0) + (open?.byLine?.get(key) || 0) + (open?.owed?.get(key) || 0));
  }

  /** "6 Kg already received, 2 closed short and 20 in open goods receipts (GRN-…)": the floor of a revised line */
  floorText(line, open, unit) {
    const key = idOf(line._id);
    const inOpen = open?.byLine?.get(key) || 0;
    const parts = [`${line.receivedQty || 0} ${unit || line.unit} already received`];
    if (line.shortClosedQty) parts.push(`${line.shortClosedQty} closed short`);
    if (inOpen) parts.push(`${inOpen} in open goods receipts (${(open.numbers.get(key) || []).join(', ')})`);
    const owed = open?.owed?.get(key) || 0;
    if (owed) parts.push(`${owed} awaited from purchase returns (${(open.owedNumbers.get(key) || []).join(', ')})`);
    return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  }

  /** A return of this PO waiting for replacement goods (the PO must stay open for them) */
  async awaitingReplacement(po, session = null) {
    const query = PurchaseReturn().findOne({ purchaseOrder: po._id, status: { $ne: STATUS.DELETED }, returnStatus: 'replacement_pending' }).select('returnNumber');
    if (session) query.session(session);
    return query.lean();
  }

  /**
   * Status change as one conditional update; explains the current status when it no longer applies.
   * When set.docstatus is given (1 = submitted, 2 = cancelled) the move must be legal: a cancelled PO never
   * changes, and nothing here sets 0 (a submitted PO never goes back to draft).
   */
  async transition(id, fromStatuses, set, action, session = null) {
    const filter = { _id: id, status: { $ne: STATUS.DELETED }, poStatus: { $in: fromStatuses } };
    if (HOLD_BLOCKS.includes(action)) filter['hold.active'] = { $ne: true };
    if (set.docstatus !== undefined) {
      assertTransition([DOCSTATUS.DRAFT, DOCSTATUS.SUBMITTED], set.docstatus);
      filter.docstatus = { $ne: DOCSTATUS.CANCELLED };
    }
    const po = await PurchaseOrder.findOneAndUpdate(filter, { $set: set }, { new: true, session });
    if (po) return po;
    const current = await PurchaseOrder.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('poNumber poStatus hold').session(session).lean();
    if (!current) throw ApiError.notFound('Purchase Order not found');
    assertNotOnHold(current, action);
    throw ApiError.badRequest(`Cannot ${action} ${poLabel(current)}: it is ${STATUS_LABELS[current.poStatus] || current.poStatus}.`);
  }

  // ------------------------------------------------------------------ create / update / delete

  /**
   * Create a purchase order (manual or from an MR). POs from an RFQ are created with "Create purchase order" on the RFQ page.
   */
  /**
   * The purchase order of one supplier's award on an RFQ. vendorRFQ.service decides which awards and lines go on
   * it (and settles substitutes on the MR); this builds the lines, prices them, numbers and saves the PO and re-sums
   * its MRs. One PO per supplier, only that supplier's lines. Runs inside the caller's transaction.
   * @param {Object} input - rfq, supplier (lean), profile (supplierTax.taxProfileOf), quote (lean),
   *   lines [{ award, rfqItem, quoteItem, substitute }], poSourcesOf(rfqItem, qty, substitute), roundOff, threshold
   * @returns {Promise<Document>} the saved draft PO
   */
  async createFromAward({ rfq, supplier, profile, quote, lines, poSourcesOf, roundOff, threshold, quotationReview }, userId, session) {
    const { fillHsn } = require('./lineCopy');
    const isOrderableLine = (line) => line && line.isAvailable !== false && (Number(line.quotedQty) || 0) > 0 && (Number(line.rate) || 0) > 0;
    // Charges of the quotation are shared over its POs in proportion to what each orders (one PO: all of them)
    const quotedTotal = (quote.items || []).filter(isOrderableLine).reduce((t, l) => t + (Number(l.quotedQty) || 0) * (Number(l.rate) || 0), 0);
    const thisTotal = lines.reduce((t, { award, quoteItem }) => t + (Number(award.quantity) || 0) * (Number(quoteItem.rate) || 0), 0);
    const chargeShare = quotedTotal > 0 ? thisTotal / quotedTotal : 1;
    // HSN still missing (older quotations): from the item master (B6)
    const poLines = await fillHsn(lines.map(({ award, quoteItem, rfqItem, substitute }) => {
      const unit = quoteItem.unit || rfqItem.unit || 'Nos';
      // The RFQ line's factor to the stock unit (resolved when the RFQ was made) is the start for a line in the same
      // unit; resolveLineFactors below works it out again from the item master (#36)
      const sameUnitAsRfq = uom.sameUom(unit, rfqItem.unit);
      return {
        itemType: quoteItem.itemType || rfqItem.itemType || 'other',
        item: substitute ? undefined : rfqItem.item || undefined,
        itemModel: !substitute && rfqItem.item ? rfqItem.itemModel : undefined,
        itemName: substitute ? substitute.name : quoteItem.itemName || rfqItem.itemName,
        itemCode: quoteItem.itemCode || rfqItem.itemCode || '',
        specification: quoteItem.hasAlternateSpec
          ? [quoteItem.specification, `Supplier offers: ${quoteItem.alternateSpecReason || ''}`.trim()].filter(Boolean).join(' · ')
          : quoteItem.specification || rfqItem.specification || '',
        quantity: award.quantity,
        quotedQty: award.quantity,
        unit,
        ...(sameUnitAsRfq && Number(rfqItem.conversionFactor) > 0 ? { conversionFactor: Number(rfqItem.conversionFactor) } : {}),
        ...(sameUnitAsRfq && rfqItem.stockUom ? { stockUom: rfqItem.stockUom } : {}),
        rate: quoteItem.rate,
        gstPercent: profile.chargesGst === false ? 0 : quoteItem.gstPercent, // 0% stays 0%; no GST from a supplier that charges none
        hsnCode: quoteItem.hsnCode || rfqItem.hsnCode || '',
        mrItemIndex: substitute && !substitute.sources ? substitute.mrItemIndex : Number.isInteger(rfqItem.mrItemIndex) ? rfqItem.mrItemIndex : undefined,
        mrItemId: substitute && !substitute.sources ? substitute.mrItemId : rfqItem.mrItemId || undefined,
        sources: poSourcesOf(rfqItem, award.quantity, substitute),
        rfqItemId: rfqItem._id || undefined,
        receivedQty: 0,
        remarks: quoteItem.remarks || '',
      };
    }));
    // Units (#36): every line gets its factor to the item's stock unit, as on a PO made by hand (10 Ream = 1,000
    // Sheets on the MR and in stock, 100 Kg of paper = its sheets); a unit with no known conversion is refused here
    await uom.resolveLineFactors(poLines, session);
    // Every line is a line of the RFQ's MR (or of the MRs on a combined line): nothing that was not asked for
    await this.assertLinesOnMr(rfq.materialRequisition, poLines.filter((l) => !mrLinks.sourcesOf(l)), session);
    const money = calculatePo({
      items: poLines,
      freightCharges: Math.round((Number(quote.freightCharges) || 0) * chargeShare * 100) / 100,
      packingCharges: Math.round((Number(quote.packingCharges) || 0) * chargeShare * 100) / 100,
      otherCharges: Math.round((Number(quote.otherCharges) || 0) * chargeShare * 100) / 100,
      isInterState: profile.isInterState,
      roundOff,
    });
    Object.assign(money, { gstRegistrationType: profile.type, placeOfSupply: profile.placeOfSupply, itcEligible: profile.itcEligible, roundOff: !!roundOff });
    const expectedDeliveryDate = deliveryDateFromLeadTimes(lines.map(({ quoteItem }) => quoteItem.deliveryDays));
    const header = {
      supplierGstNo: supplier?.gstNo || '',
      supplierAddress: supplier?.officeAddress || supplier?.address || '',
      placeOfSupply: profile.placeOfSupply,
      gstRegistrationType: profile.type,
    };
    // The supplier copy needs the master's email / city / pincode too (the RFQ loads only what pricing needs)
    const fullSupplier = await this.loadSupplier(supplier._id, session).catch(() => supplier);
    // A draft has no number: it is given when the draft is submitted
    const po = new PurchaseOrder({
      supplier: supplier._id,
      supplierGstNo: header.supplierGstNo,
      supplierAddress: header.supplierAddress,
      ...partyCopiesOf(header, fullSupplier),
      contactPerson: supplier?.concernPersonName || '',
      contactPhone: supplier?.concernPersonPhoneNo || '',
      materialRequisition: rfq.materialRequisition,
      linkedRfq: rfq._id,
      ...(quotationReview ? { quotationReview } : {}),
      sourceQuote: quote._id,
      source: { kind: 'rfq' },
      ...money,
      expectedDeliveryDate,
      // Our terms from the RFQ (every quote on it was made on them); older RFQs without terms fall back as before
      paymentTerms: rfq.paymentTerms || quote.paymentTerms || supplier?.paymentTerms || 'net_30',
      termsAndConditions: quote.deliveryTerms || '',
      remarks: quote.supplierRefNumber ? `Supplier quotation ${quote.quoteNumber} (ref. ${quote.supplierRefNumber})` : `Supplier quotation ${quote.quoteNumber}`,
      poStatus: PO_STATUS.DRAFT,
      requiresApproval: false,
      approvalThreshold: threshold,
      createdBy: userId,
      updatedBy: userId,
    });
    // eslint-disable-next-line no-await-in-loop
    await po.save({ session });
    // eslint-disable-next-line no-await-in-loop
    await this.recomputeMrsOf(po, session);
    return po;
  }

  /**
   * Re-order after a debit note, "Create PO" without a new RFQ: a draft PO from one of the OLD RFQ's other quotes
   * (vendorRFQ.carryOverOptions: the debit-note supplier left out). The quote's rates, GST and lead time, for what the
   * re-order MR needs; freight / packing / other in proportion to the part ordered. The old RFQ is not edited
   * (global-ERP rule): the PO only refers to the quote it was made from (sourceQuote).
   */
  async createFromOldQuote({ materialRequisition, quoteId }, userId) {
    const vendorRFQService = require('./vendorRFQ.service');
    const sourcing = await vendorRFQService.carryOverOptions(materialRequisition);
    if (!sourcing?.applies || !sourcing.rfq) throw ApiError.badRequest('This MR has no earlier RFQ to reuse (only a re-order or an order increase has); use Create RFQ or Create PO.');
    const increase = sourcing.kind === 'order_increase';
    const what = increase ? 'order increase' : 're-order';
    const option = (sourcing.options || []).find((o) => String(o.quoteId) === String(quoteId));
    if (!option) throw ApiError.badRequest(increase ? `That quotation is not one of ${sourcing.rfq.rfqNumber}'s quotes.` : `That quotation is not offered for this re-order (the debit-note supplier's own quote is never offered).`);
    if (option.expired) throw ApiError.badRequest(`${option.quoteNumber} expired on ${new Date(option.validUntil).toLocaleDateString('en-IN')}. Ask for fresh prices with Create RFQ.`);
    // Already ordered (or in an RFQ): nothing left for this re-order to buy
    if (!(option.lines || []).some((l) => l && Number(l.need) > 0)) throw ApiError.badRequest(`This ${what} has nothing left to buy: it is already ordered.`);
    if (!option.complete) throw ApiError.badRequest(`${option.quoteNumber} does not quote every item this ${what} needs.`);
    if (!option.enough) throw ApiError.badRequest(`${option.quoteNumber} quoted less than this ${what} needs; use Create RFQ.`);
    const VendorRFQ = mongoose.model('VendorRFQ');
    const VendorQuote = mongoose.model('VendorQuote');
    const [rfq, quote] = await Promise.all([
      VendorRFQ.findById(sourcing.rfq._id).select('rfqNumber items paymentTerms').lean(),
      VendorQuote.findById(option.quoteId).lean(),
    ]);
    const quotedValue = (quote.items || []).filter((l) => l.isAvailable !== false).reduce((t, l) => t + (Number(l.quotedQty) || 0) * (Number(l.rate) || 0), 0);
    const orderedValue = option.lines.reduce((t, l) => t + l.need * l.rate, 0);
    const share = quotedValue > 0 ? orderedValue / quotedValue : 0;
    const part = (v) => Math.round((Number(v) || 0) * share * 100) / 100;
    const days = Math.max(0, ...option.lines.map((l) => Number(l.deliveryDays) || 0));
    const data = {
      supplier: String(option.supplier?._id || option.supplier),
      materialRequisition: String(materialRequisition),
      expectedDeliveryDate: new Date(Date.now() + (days || 7) * 864e5),
      // The old RFQ's payment terms: the quote reused was made on them
      paymentTerms: rfq.paymentTerms || quote.paymentTerms || 'net_30',
      deliveryTerms: quote.deliveryTerms || undefined,
      freightCharges: part(quote.freightCharges),
      packingCharges: part(quote.packingCharges),
      otherCharges: part(quote.otherCharges),
      remarks: (increase
        ? `Order increase${sourcing.orderIncrease ? ` ${Number(sourcing.orderIncrease.from).toLocaleString('en-IN')} → ${Number(sourcing.orderIncrease.to).toLocaleString('en-IN')} (${sourcing.orderIncrease.sobNo})` : ''}: rates from ${option.quoteNumber} on ${rfq.rfqNumber} (${sourcing.parentMr?.requisitionNo || 'the main MR'}).`
        : `Re-order after debit note ${sourcing.debitNoteNumber || ''} on ${sourcing.failedPo?.poNumber || 'the failed PO'}: rates from ${option.quoteNumber} on ${rfq.rfqNumber}.`).replace(/\s+/g, ' '),
      items: option.lines.map((l) => {
        const it = rfq.items[l.rfqItemIndex] || {};
        return {
          itemType: it.itemType, item: it.item || undefined, itemModel: it.itemModel || undefined, itemName: it.itemName,
          specification: it.specification || '', hsnCode: it.hsnCode || '',
          quantity: l.need, unit: it.unit || l.unit, rate: l.rate, gstPercent: l.gstPercent,
        };
      }),
    };
    // The quote and the earlier RFQ are stored with the PO (one transaction); linkedRfq stays empty: the old RFQ's
    // awards are not this PO's
    return this.create(data, userId, {
      provenance: { sourceQuote: quote._id, source: { kind: 'old_quote', rfq: rfq._id, reason: increase ? 'order_increase' : 'debit_note' } },
    });
  }

  /**
   * "Create PO" on a waiting row of the Vendor RFQ list: one click makes a DRAFT PO for what that MR (one item type)
   * still has to buy, with nothing to fill in first. The buyer checks it on the PO page and submits it.
   *  - lines: the MR's to-buy quantities (held / rejected lines and quantities already in an RFQ or PO are left out)
   *  - supplier: an active rate contract covering the most lines; else the supplier these items were last bought
   *    from; else a supplier set up for this item type in the supplier master (the one ordered from most recently)
   *  - rate: the contract rate; else the last purchase rate; else the item master's purchase rate (else 0)
   *  - delivery: the MR's required date, or a week from today when that has passed
   * The normal create runs (MR lock, MR limits, contract terms), so a double click makes one PO.
   * Preview first (user decision 2026-10-25): the button shows this draft unsaved (preview: true saves nothing, not
   * even a history line); Confirm creates it, sending back the preview's fingerprint (expected): when the draft
   * would now be different (another PO, a new rate, the MR changed) Confirm is refused and the preview is shown again.
   * @returns {Promise<{ po, supplierReason, supplierName, fingerprint }>}
   */
  async createDraftFromMr({ materialRequisition, itemType, expected = null }, userId, { preview = false } = {}) {
    const pricing = require('./purchasePricing.service');
    const { typeOf } = require('./rfqItemType');
    const { mr, lines } = await pricing.prefillFromMr(materialRequisition, { itemType });
    const label = itemType ? ` (${itemType})` : '';
    if (!lines.length) throw ApiError.badRequest(`${mr.requisitionNo}${label} has nothing left to buy: it is in stock, in an RFQ or already ordered.`);
    const types = [...new Set(lines.map((l) => typeOf(l)))];
    const now = new Date();
    const activeSupplier = async (ids) => {
      const found = await Supplier().find({ _id: { $in: ids }, status: 1 }).select('_id supplierName').lean();
      return new Map(found.map((s) => [idOf(s._id), s]));
    };

    // 1. Active rate contract covering the most lines (then the newest)
    let supplier = null; let reason = ''; const contractOf = new Map();
    let source = null; // how the supplier was chosen, stored with the PO (rate contract / last purchase / supplier master)
    const sameItem = (a, b) => (a.item && b.item ? idOf(a.item) === idOf(b.item)
      : (a.itemType || 'other') === (b.itemType || 'other') && String(a.itemName || '').trim().toLowerCase() === String(b.itemName || '').trim().toLowerCase());
    const contracts = await mongoose.model('RateContract').find({
      status: 1, contractStatus: 'active', validFrom: { $lte: now }, validTo: { $gte: new Date(now.getTime() - 864e5) },
    }).sort({ validFrom: -1 }).lean();
    const contractActive = await activeSupplier(contracts.map((c) => c.supplier));
    let best = null;
    contracts.filter((c) => contractActive.has(idOf(c.supplier))).forEach((c) => {
      const covered = lines.map((l, i) => [i, (c.items || []).find((cl) => sameItem(cl, l))]).filter(([, cl]) => cl);
      if (covered.length && (!best || covered.length > best.covered.length)) best = { c, covered };
    });
    if (best) {
      supplier = contractActive.get(idOf(best.c.supplier));
      reason = `rate contract ${best.c.contractNumber}`;
      source = { kind: 'rate_contract', ref: best.c.contractNumber };
      best.covered.forEach(([i, cl]) => contractOf.set(i, { rateContract: best.c._id, rateContractLineId: cl._id }));
    }

    // 2. The supplier these items were last bought from (the most lines, then the newest order)
    if (!supplier) {
      const votes = new Map();
      lines.forEach((l) => {
        const sid = idOf(l.lastPurchase?.supplierId);
        if (!sid) return;
        const v = votes.get(sid) || { n: 0, at: 0, poNumber: l.lastPurchase.poNumber };
        v.n += 1;
        const at = new Date(l.lastPurchase.date || 0).getTime();
        if (at > v.at) { v.at = at; v.poNumber = l.lastPurchase.poNumber; }
        votes.set(sid, v);
      });
      const active = await activeSupplier([...votes.keys()]);
      const [sid, v] = [...votes.entries()].filter(([id]) => active.has(id)).sort((a, b) => b[1].n - a[1].n || b[1].at - a[1].at)[0] || [];
      if (sid) { supplier = active.get(sid); reason = `last bought from them (${v.poNumber})`; source = { kind: 'last_purchase', ref: v.poNumber }; }
    }

    // 3. A supplier set up for this item type: the one ordered from most recently, else by name
    if (!supplier) {
      const candidates = await Supplier().find({ status: 1, itemTypes: { $in: types } }).select('_id supplierName').sort({ supplierName: 1 }).lean();
      if (candidates.length) {
        const latest = await PurchaseOrder.findOne({ supplier: { $in: candidates.map((c) => c._id) }, status: { $ne: STATUS.DELETED }, poStatus: { $ne: PO_STATUS.CANCELLED } })
          .sort({ createdAt: -1 }).select('supplier').lean();
        supplier = candidates.find((c) => latest && idOf(c._id) === idOf(latest.supplier)) || candidates[0];
        reason = `set up for ${types.join(', ')} in the supplier master`;
        source = { kind: 'supplier_master' };
      }
    }
    if (!supplier) {
      throw ApiError.badRequest(`No supplier found for ${types.join(', ')}: no rate contract, no earlier purchase and no supplier set up for it in the supplier master. Add the item type to a supplier, or use Create RFQ.`);
    }

    const today = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    // Days in India time (as `today`), never the UTC date (a day short between midnight and 5:30)
    const { istDayOf } = require('./stockDates');
    const required = mr.requiredDate ? istDayOf(mr.requiredDate) : null;
    const delivery = required && required >= today ? required : istDayOf(new Date(now.getTime() + 7 * 864e5));
    // The supplier master as it is now: what the draft is taxed on, and (no RFQ here) the payment terms agreed with
    // this supplier, else Net 30 days
    const full = await this.loadSupplier(supplier._id);
    const data = {
      supplier: idOf(supplier._id),
      materialRequisition: idOf(mr._id),
      expectedDeliveryDate: new Date(`${delivery}T00:00:00.000Z`),
      paymentTerms: String(full.paymentTerms || '').trim() || 'net_30',
      remarks: `Draft from ${mr.requisitionNo} (Create PO on the RFQ list). Supplier: ${reason}.`,
      items: lines.map((l, i) => ({
        mrItemIndex: l.mrItemIndex,
        mrItemId: l.mrItemId,
        item: l.item || undefined,
        itemModel: l.item ? l.itemModel : undefined,
        itemType: l.itemType,
        itemCode: l.itemCode || '',
        itemName: l.itemName,
        specification: l.specification || '',
        hsnCode: l.hsnCode || '',
        quantity: l.quantity,
        unit: l.unit,
        conversionFactor: l.conversionFactor,
        stockUom: l.stockUom,
        // The contract sets rate and GST (applyContracts); otherwise the last rate, else the master's rate
        rate: Number(l.lastPurchase?.rate) > 0 ? Number(l.lastPurchase.rate) : (Number(l.rate) > 0 ? Number(l.rate) : 0),
        gstPercent: Number.isFinite(Number(l.lastPurchase?.gstPercent)) && l.lastPurchase?.gstPercent != null ? Number(l.lastPurchase.gstPercent) : 18,
        ...(contractOf.get(i) ? { rateContract: idOf(contractOf.get(i).rateContract), rateContractLineId: idOf(contractOf.get(i).rateContractLineId) } : {}),
      })),
    };
    // Taxed as create prices it (newDraftFields: the master's GSTIN, its state, its registration type)
    const fingerprint = draftFingerprint(data, taxBasisOf({ supplierGstNo: full.gstNo || '' }, full));
    if (preview) {
      // The same checks and figures as create, nothing written: the MR may be ordered against, its limits hold
      await this.assertOrderableMr(data.materialRequisition, null);
      await this.prepareMrLines(data.materialRequisition, data.items);
      await this.assertWithinMr(data.materialRequisition, data.items, [], {});
      const doc = new PurchaseOrder({ ...await this.newDraftFields(data, full, userId), source });
      await doc.validate();
      doc.items.forEach((item) => { item.pendingQty = Math.max(0, (Number(item.quantity) || 0) - (Number(item.receivedQty) || 0)); });
      await doc.populate(this.options.defaultPopulate);
      return { po: doc, supplierReason: reason, supplierName: supplier.supplierName, fingerprint };
    }
    // Confirm is always of a draft that was shown: without the preview's fingerprint nothing is created (a create
    // without it would skip the "changed since you opened it" check)
    if (!expected) {
      throw ApiError.badRequest(`Open the draft for ${mr.requisitionNo}${label} first (Create PO shows it unsaved), then confirm it.`);
    }
    if (expected !== fingerprint) {
      throw ApiError.conflict(`The draft for ${mr.requisitionNo}${label} has changed since you opened it (supplier, its GST details or payment terms, quantities or rates). Look at it again, then confirm.`);
    }
    const po = await this.create(data, userId, { provenance: { source } });
    return { po, supplierReason: reason, supplierName: supplier.supplierName, fingerprint };
  }

  /**
   * The fields of a new draft PO from its inputs (create, and the Create PO preview, which saves nothing): contract
   * rates, units, supplier terms, allowed GST rates, amounts and the supplier's copies
   */
  async newDraftFields(data, supplier, userId) {
    // Supplier terms (F5): rate contracts set the rate (#27); MOQ / pack size are checked (#14). Each line's unit
    // factor first: a contract's rate and limit are converted from its own unit through it
    const terms = require('./supplierTerms.service');
    await require('./uom').resolveLineFactors(data.items || []);
    await terms.applyContracts(supplier._id, data.items || []);
    await terms.assertLineTerms(supplier._id, data.items || []);
    // GST % must be an allowed rate (setting gst_rates)
    await require('./gstSettings').assertGstRates(data.items || [], 'PO line');

    // A GSTIN typed on the PO must be well formed and the supplier's own (it decides CGST + SGST vs IGST)
    assertTypedGstin(data.supplierGstNo, supplier);
    const header = {
      supplierGstNo: String(data.supplierGstNo || '').trim().toUpperCase() || supplier.gstNo || '',
      supplierAddress: data.supplierAddress || supplier.officeAddress || supplier.address || '',
    };
    const money = await this.priced(data, supplier, { supplierGstNo: header.supplierGstNo });
    const threshold = await this.getApprovalThreshold();
    // A draft has no number: it is given when the draft is submitted
    return {
      ...pick(data, EDITABLE_FIELDS),
      materialRequisition: data.materialRequisition || undefined,
      ...header,
      ...partyCopiesOf({ ...header, placeOfSupply: money.placeOfSupply, gstRegistrationType: money.gstRegistrationType }, supplier),
      contactPerson: data.contactPerson || supplier.concernPersonName || '',
      contactPhone: data.contactPhone || supplier.concernPersonPhoneNo || '',
      ...money,
      requiresApproval: false,
      approvalThreshold: threshold,
      poStatus: PO_STATUS.DRAFT,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };
  }

  /**
   * @param {object} [opts.provenance] how the PO was made (source, sourceQuote), from the server's own create paths
   *   only (never from the request body): stored with the PO in the same transaction. A PO made by hand: manual.
   */
  async create(input, userId, { provenance = null } = {}) {
    if (input.linkedRfq) {
      throw ApiError.badRequest('A PO for an RFQ is created with "Create purchase order" on the RFQ page, so it always matches the selected quotation.');
    }
    // Line ids are the server's (R9): never twice, and a line id sent with a new PO (e.g. copied from another PO)
    // is dropped (the line gets a new one)
    assertLineIds(input.items);
    const data = { ...input, items: (input.items || []).map(({ _id, ...line }) => line) };
    const created = await withTransaction(async (session) => {
      const supplier = await this.loadSupplier(data.supplier, session);
      if (data.materialRequisition) {
        // The MR is locked first (rfqLock, as RFQ creation and MR cancel take it): two POs made at the same moment
        // (a double click) do not both order the same quantity; the second sees the first and is refused
        await MaterialRequisition.updateOne({ _id: data.materialRequisition }, { $inc: { rfqLock: 1 } }, { session });
        await this.assertOrderableMr(data.materialRequisition, session);
        // Units as on the RFQ path: no client factor on an MR line, no unit the master cannot convert
        await this.prepareMrLines(data.materialRequisition, data.items, session);
        await this.assertWithinMr(data.materialRequisition, data.items, [], { session });
      }
      const [po] = await PurchaseOrder.create([{ ...await this.newDraftFields(data, supplier, userId), ...(provenance || { source: { kind: 'manual' } }) }], { session });

      await this.recomputeMrsOf(po, session);
      return po;
    });

    logger.info('Purchase Order created', { id: created._id, poNumber: created.poNumber, totalAmount: created.totalAmount, userId });
    return this.getById(created._id);
  }

  /**
   * Update a draft PO. For a PO made from an RFQ the supplier, items, rates and GST follow the accepted quote:
   * only quantities can be lowered (never above the quoted quantity); dates and terms can change.
   *
   * An approved PO (or approved revision) that was not sent to the supplier yet can be edited too, as long as
   * nothing was received against it: saving sends it back to draft and clears the approval (submit it again).
   * The first version also goes back to docstatus 0 (the supplier never had it); a revision stays 1 (the supplier
   * still has the previous version). Once sent, the PO changes only through "Revise PO".
   */
  /**
   * Lines of an edited direct PO: a line sent with its _id stays the same line (ERPNext keeps child rows by name):
   * its id, received and short-closed quantities carry over, so the GRNs, returns and supplier bills pointing to it
   * by poItemId keep pointing at it. A line without a known _id is new. In a revision (the supplier already has the
   * order) a line with receipts cannot be removed or cut below what was received or closed.
   */
  carryLines(po, incoming, isRevision, open = null) {
    const existing = new Map((po.items || []).map((l) => [idOf(l._id), l.toObject()]));
    const seen = new Set();
    const lines = (incoming || []).map((line) => {
      const { _id, ...rest } = line;
      const kept = _id ? existing.get(idOf(_id)) : null;
      if (!kept) return rest;
      seen.add(idOf(_id));
      // Floor of a line the supplier already has: received + closed short + goods in GRNs not posted yet
      const inOpen = open?.byLine?.get(idOf(kept._id)) || 0;
      const covered = this.coveredOf(kept, open);
      if (isRevision && Number(rest.quantity) < covered - 1e-9) {
        throw ApiError.badRequest(`"${kept.itemName}": ${this.floorText(kept, open)}; the quantity cannot go below ${covered}.`);
      }
      if (isRevision && !sameText(rest.itemName, kept.itemName) && ((kept.receivedQty || 0) > 0 || inOpen > 0)) {
        throw ApiError.badRequest(`"${kept.itemName}" was already received on this line; it cannot be changed to another item. Add a new line instead.`);
      }
      return { ...rest, _id: kept._id, receivedQty: kept.receivedQty || 0, shortClosedQty: kept.shortClosedQty || 0, rfqItemId: kept.rfqItemId };
    });
    if (isRevision) {
      const dropped = [...existing.values()].filter((l) => !seen.has(idOf(l._id)) && ((l.receivedQty || 0) > 0 || (l.shortClosedQty || 0) > 0 || (open?.byLine?.get(idOf(l._id)) || 0) > 0));
      if (dropped.length) {
        throw ApiError.badRequest(`"${dropped[0].itemName}" already has receipts; it cannot be removed from the order. Reduce its quantity instead.`);
      }
    }
    return lines;
  }

  async update(id, data, userId) {
    let approvalCleared = false;
    const updated = await withTransaction(async (session) => {
      const po = await this.loadPo(id, session);
      assertVersion(po, expectedVersionOf(data), poLabel(po));
      po.increment(); // the save is refused when someone else saved in the meantime (#63)
      const reopensApproval = po.poStatus === PO_STATUS.APPROVED;
      if (po.poStatus !== PO_STATUS.DRAFT && !reopensApproval) {
        throw ApiError.badRequest(`Only draft POs, or approved POs not sent yet, can be changed. ${poLabel(po)} is ${STATUS_LABELS[po.poStatus] || po.poStatus}${REVISABLE.includes(po.poStatus) ? '; use "Revise PO" to change an order the supplier has' : ''}.`);
      }
      const previousMr = idOf(po.materialRequisition);
      // Every MR the PO served before the edit, its combined lines' MRs too (a lowered or removed line frees them)
      const servedBefore = mrLinks.mrIdsOf(po).map(String);
      // From a quotation: this RFQ's awards (linkedRfq), or an earlier RFQ's quote reused (re-order / order increase:
      // sourceQuote only). Both are locked to the quotation; only the RFQ's own PO moves its awards (sync below).
      const fromRfq = !!po.linkedRfq;
      const fromQuote = fromRfq || !!po.sourceQuote;
      const isRevision = (po.revision || 0) > 0;
      // A draft is edited freely; a submitted PO only as a revision draft (its own amend flow, rules below) or as
      // an approved PO not sent yet (back to draft on save, below); never a cancelled one
      if (docstatusOf(po) === DOCSTATUS.CANCELLED) assertEditable(po);
      // An approved first version not sent yet has received nothing; an approved revision may have received goods
      // (receiving stays open during a revision): its lines keep their floor below instead
      if (reopensApproval && !isRevision) await this.assertNothingReceived(po, session, 'edited');
      else if (!isRevision) assertEditable(po);
      // Goods in GRNs not posted yet also hold a revised line up (they are being received against it)
      const open = isRevision ? await this.openGrnQtyByLine(po, session) : null;

      // A revision changes the terms of an order the supplier already has: same supplier, same requisition
      if (isRevision) {
        if (data.supplier && idOf(data.supplier) !== idOf(po.supplier)) {
          throw ApiError.badRequest('The supplier cannot be changed in a revision. Cancel the PO and raise a new one instead.');
        }
        if (data.materialRequisition !== undefined && idOf(data.materialRequisition || null) !== previousMr) {
          throw ApiError.badRequest('The requisition cannot be changed in a revision.');
        }
      }

      if (fromQuote) {
        if (data.supplier && idOf(data.supplier) !== idOf(po.supplier)) {
          throw ApiError.badRequest('The supplier of a PO made from an RFQ cannot be changed. Cancel it and raise a new RFQ instead.');
        }
        if (data.materialRequisition !== undefined && idOf(data.materialRequisition || null) !== previousMr) {
          throw ApiError.badRequest('The requisition of a PO made from an RFQ cannot be changed.');
        }
      }
      // A PO made from a quotation (this RFQ's, or an earlier RFQ's reused) keeps that RFQ's payment terms: the
      // quotation was made on them. Only a manual PO's terms are chosen on the PO.
      if (fromQuote && data.paymentTerms !== undefined && String(data.paymentTerms || '') !== String(po.paymentTerms || '')) {
        throw ApiError.badRequest(`The payment terms of ${poLabel(po)} come from the RFQ its quotation was made on and cannot be changed here.`);
      }

      let items = po.items.map((i) => i.toObject());
      // Each line id once, and only this PO's own (R9): a repeated id would count one line's receipts twice
      if (Array.isArray(data.items)) assertLineIds(data.items, po);
      if (Array.isArray(data.items)) {
        if (fromQuote) {
          // A never-sent draft may drop lines (user request 2026-10-24): each removed line's award is selected again
          // without a PO on the RFQ (vendorRFQ.service syncAwardsToPo below). Lines are never added; a revision of a
          // sent PO keeps every line (set a quantity, or short close)
          const removing = data.items.length < po.items.length;
          if (data.items.length > po.items.length || (removing && isRevision)) {
            throw ApiError.badRequest(isRevision
              ? 'Lines of a PO the supplier already has cannot be added or removed. Set a quantity instead, or close the line short.'
              : 'Lines cannot be added to a PO made from an RFQ (they come from the accepted quotation).');
          }
          if (!data.items.length) throw ApiError.badRequest('Keep at least one line, or delete the draft PO.');
          // (an earlier RFQ's quote reused has no award per line to release: its draft lines may be dropped)
          if (removing && fromRfq && po.items.some((l) => !l.rfqItemId)) {
            throw ApiError.badRequest('This older PO\'s lines cannot be removed one by one. Delete the draft and Send for PO again instead.');
          }
          const byId = new Map(po.items.map((l) => [String(l._id), l]));
          const taken = new Set();
          items = data.items.map((incoming, i) => {
            const match = (incoming._id && byId.get(String(incoming._id)))
              || (removing ? po.items.find((l) => !taken.has(String(l._id)) && sameText(l.itemName, incoming.itemName)) : po.items[i]);
            if (!match || taken.has(String(match._id))) {
              throw ApiError.badRequest(`"${incoming.itemName || `Line ${i + 1}`}": not a line of this PO. Lines cannot be added to a PO made from an RFQ.`);
            }
            taken.add(String(match._id));
            const line = match.toObject();
            if (!sameText(incoming.itemName, line.itemName)) {
              throw ApiError.badRequest(`"${line.itemName}": the item comes from the accepted quotation and cannot be changed.`);
            }
            const rateChanged = Math.abs((Number(incoming.rate) || 0) - line.rate) > 0.0001;
            const gstChanged = incoming.gstPercent !== undefined && Number(incoming.gstPercent) !== line.gstPercent;
            // Rate and GST follow the quotation; a revision may change them (the reason is on the revision)
            if ((rateChanged || gstChanged) && !isRevision) {
              throw ApiError.badRequest(`"${line.itemName}": rate and GST come from the accepted quotation. Use "Revise PO" after sending to change them.`);
            }
            const quantity = Number(incoming.quantity);
            const maxQty = line.quotedQty || line.quantity;
            if (!(quantity > 0)) throw ApiError.badRequest(`"${line.itemName}": quantity must be more than 0`);
            if (quantity > maxQty + 1e-9) throw ApiError.badRequest(`"${line.itemName}": the supplier quoted ${maxQty} ${line.unit}; the PO cannot order more.`);
            const covered = this.coveredOf(line, open);
            if (quantity < covered - 1e-9) {
              throw ApiError.badRequest(`"${line.itemName}": ${this.floorText(line, open)}; the quantity cannot go below ${covered}.`);
            }
            const rate = rateChanged ? Number(incoming.rate) : line.rate;
            if (!(rate > 0)) throw ApiError.badRequest(`"${line.itemName}": rate must be more than 0`);
            return {
              ...line,
              quantity,
              rate,
              gstPercent: gstChanged ? Number(incoming.gstPercent) : line.gstPercent,
              remarks: incoming.remarks !== undefined ? incoming.remarks : line.remarks,
              // Delivery schedule per line (#26) is the buyer's to set on a PO from an RFQ too
              deliverySchedule: Array.isArray(incoming.deliverySchedule) ? incoming.deliverySchedule : line.deliverySchedule,
            };
          });
        } else {
          items = this.carryLines(po, data.items, isRevision, open);
        }
      }

      // A PO from an RFQ is limited by its quotation, and a raised quantity also by what the MR still needs: a
      // quantity lowered earlier may have been bought elsewhere since (raising it back would buy it twice)
      if (fromQuote && Array.isArray(data.items)) {
        const raised = items.some((l) => {
          const was = po.items.find((o) => String(o._id) === String(l._id));
          return was && (Number(l.quantity) || 0) > (Number(was.quantity) || 0) + 1e-9;
        });
        if (raised) {
          const mrIds = mrLinks.mrIdsOf(po);
          if (mrIds.length > 1) throw ApiError.badRequest(`${poLabel(po)} combines several MRs: a quantity can be lowered here, not raised. Raise a new RFQ / PO for more.`);
          if (mrIds.length === 1) await this.assertWithinMr(mrIds[0], items, po.items.map((i) => i.toObject()), { excludeRfqId: po.linkedRfq, session });
        }
      }

      const nextMr = data.materialRequisition !== undefined ? (data.materialRequisition || null) : previousMr;
      const mrChanged = !!nextMr && String(nextMr) !== String(previousMr);
      if (mrChanged) await this.assertOrderableMr(nextMr, session);
      // A direct PO stays within what the MR still needs (a PO from an RFQ is limited by the quotation): checked on
      // every edit of its lines, and on a move to another MR even when no lines were sent (the lines kept are then
      // ordered against the new MR)
      if (nextMr && !fromQuote && (Array.isArray(data.items) || mrChanged)) {
        if (mrChanged) {
          // A link to a line of the old MR means nothing on the new one (by index it could even point at another
          // item there): lines kept from the PO, and lines sent with a line id that is not on the new MR, are matched
          // on the new MR by their item again (assertWithinMr links them)
          const onNew = new Set(((await MaterialRequisition.findById(nextMr).select('items._id').session(session).lean())?.items || []).map((l) => idOf(l._id)));
          items.forEach((line) => {
            if (Array.isArray(data.items) && (!line.mrItemId || onNew.has(idOf(line.mrItemId)))) return;
            delete line.mrItemId;
            delete line.mrItemIndex;
          });
        }
        // Units as on the RFQ path: no client factor on an MR line, no unit the master cannot convert
        await this.prepareMrLines(nextMr, items, session);
        // Another MR: every line must be one of its lines (no older line is kept off the MR there)
        if (mrChanged) await this.assertLinesOnMr(nextMr, items, session);
        await this.assertWithinMr(nextMr, items, mrChanged ? [] : po.items.map((i) => i.toObject()), { session });
      }

      const supplier = await this.loadSupplier(data.supplier || po.supplier, session);
      if (Array.isArray(data.items) && !fromQuote) {
        // Supplier terms (F5): rate contracts set the rate (#27); MOQ / pack size are checked (#14). Each line's unit
        // factor first: a contract's rate and limit are converted from its own unit through it
        const terms = require('./supplierTerms.service');
        await uom.resolveLineFactors(items, session);
        await terms.applyContracts(supplier._id, items, { excludePoId: po._id });
        await terms.assertLineTerms(supplier._id, items);
      } else if (Array.isArray(data.items)) {
        // A PO from an RFQ too (#36): its lines keep their factor to the stock unit (older ones made with factor 1
        // get the right one on their next edit)
        await uom.resolveLineFactors(items, session);
      }
      // A GST % typed on the edit must be an allowed rate (setting gst_rates)
      if (Array.isArray(data.items)) await require('./gstSettings').assertGstRates(data.items, 'PO line');
      const moneyInput = { ...pick(po.toObject(), MONEY_INPUTS), ...pick(data, fromQuote && !isRevision ? ['freightCharges', 'packingCharges', 'otherCharges'] : MONEY_INPUTS), items };
      // The PO's own party header after this edit (#9): another supplier chosen on the draft brings its own GSTIN /
      // address / contact (unless typed here); otherwise the PO keeps what it holds and is priced on that
      const supplierChanged = idOf(supplier._id) !== idOf(po.supplier);
      const given = (f) => data[f] !== undefined && data[f] !== null;
      // A GSTIN typed on the edit: well formed and the supplier's own (the master's, or the one this PO holds)
      if (given('supplierGstNo')) {
        assertTypedGstin(data.supplierGstNo, supplier, supplierChanged ? null : po.supplierGstNo);
        data.supplierGstNo = String(data.supplierGstNo).trim().toUpperCase();
      }
      const header = supplierChanged
        ? {
          supplierGstNo: given('supplierGstNo') ? data.supplierGstNo : supplier.gstNo || '',
          supplierAddress: given('supplierAddress') ? data.supplierAddress : supplier.officeAddress || supplier.address || '',
          contactPerson: given('contactPerson') ? data.contactPerson : supplier.concernPersonName || '',
          contactPhone: given('contactPhone') ? data.contactPhone : supplier.concernPersonPhoneNo || '',
        }
        : {
          supplierGstNo: given('supplierGstNo') ? data.supplierGstNo : po.supplierGstNo || '',
          supplierAddress: given('supplierAddress') ? data.supplierAddress : po.supplierAddress || '',
        };
      const gstinChanged = !supplierChanged && !sameText(header.supplierGstNo, po.supplierGstNo);
      const money = await this.priced(moneyInput, supplier, supplierChanged
        ? { supplierGstNo: header.supplierGstNo }
        : { supplierGstNo: header.supplierGstNo, placeOfSupply: gstinChanged ? undefined : po.placeOfSupply, gstRegistrationType: po.gstRegistrationType });
      const threshold = await this.getApprovalThreshold();

      if (reopensApproval) {
        // Approved, not sent: back to draft with the approval cleared. One conditional write in this transaction,
        // so a Send (or anything else that moved the PO on) at the same moment cannot interleave: whichever comes
        // second sees the other's status and is refused. The first version also leaves docstatus 1 for 0 here
        // (the only 1 -> 0 move of a PO: it never reached the supplier); a revision stays 1.
        const reset = { poStatus: PO_STATUS.DRAFT, submittedAt: null, approvedBy: null, approvedAt: null, updatedBy: userId };
        if (!isRevision) reset.docstatus = DOCSTATUS.DRAFT;
        const result = await PurchaseOrder.updateOne(
          {
            _id: po._id,
            status: { $ne: STATUS.DELETED },
            poStatus: PO_STATUS.APPROVED,
            revision: po.revision ? po.revision : { $in: [0, null] },
            docstatus: { $ne: DOCSTATUS.CANCELLED },
          },
          { $set: reset },
          { session }
        );
        if (!result.modifiedCount) throw ApiError.conflict(`${poLabel(po)} changed in the meantime (e.g. it was sent to the supplier). Reload and try again.`);
        po.set(reset);
      }
      approvalCleared = reopensApproval;

      po.set({
        ...pick(data, fromQuote || isRevision ? EDITABLE_FIELDS.filter((f) => f !== 'supplier' && f !== 'materialRequisition') : EDITABLE_FIELDS),
        ...(fromQuote || isRevision ? {} : { materialRequisition: nextMr || undefined }),
        ...header,
        ...money,
        // Still a draft: the copies follow the edit (they are frozen when it is submitted)
        ...partyCopiesOf({ ...header, placeOfSupply: money.placeOfSupply, gstRegistrationType: money.gstRegistrationType }, supplier),
        requiresApproval: false,
        approvalThreshold: threshold,
        updatedBy: userId,
      });
      await po.save({ session });
      // The RFQ's award follows the PO's lines: a lowered quantity lowers it, a removed line is selected again
      // without a PO (else a later cancel would release the old quantity and the item could be bought twice)
      if (fromRfq) await require('./vendorRFQ.service').syncAwardsToPo(po, session);

      // Every MR it served before or serves now: its own MR (moved or not) and the MRs on combined lines
      const served = new Set([...servedBefore, ...mrLinks.mrIdsOf(po).map(String), previousMr, nextMr].filter(Boolean).map(String));
      for (const mrId of served) {
        // eslint-disable-next-line no-await-in-loop
        await this.recomputeMrPoQty(mrId, session);
      }
      return po;
    });

    logger.info('Purchase Order updated', { id: updated._id, poNumber: updated.poNumber, userId, ...(approvalCleared ? { approvalCleared: true } : {}) });
    return this.getById(updated._id);
  }

  /** Delete a draft PO (soft delete); an RFQ PO frees its RFQ so it can be converted again */
  async delete(id, userId = null, reason = 'No reason provided') {
    const deleted = await withTransaction(async (session) => {
      const po = await this.loadPo(id, session);
      if (po.poStatus !== PO_STATUS.DRAFT) {
        throw ApiError.badRequest(`Only draft POs can be deleted. Use Cancel for ${poLabel(po)} (${STATUS_LABELS[po.poStatus] || po.poStatus}).`);
      }
      if ((po.revision || 0) > 0) {
        throw ApiError.badRequest(`${poLabel(po)} was already sent to the supplier. Use "Discard revision" to undo the changes, or Cancel the PO.`);
      }
      assertEditable(po);
      po.status = STATUS.DELETED;
      po.updatedBy = userId;
      await po.save({ session });
      await this.recomputeMrsOf(po, session);
      // Its awards are selected on the RFQ again, as before Send for PO (Send for PO again, or Undo selection)
      await require('./vendorRFQ.service').releaseAwardsOfPo(po, session, { deletedDraft: true });
      return po;
    });
    logger.info('Purchase Order deleted', { id: deleted._id, poNumber: deleted.poNumber, reason, userId });
    return deleted;
  }

  // ------------------------------------------------------------------ workflow

  /** Submit a draft: above the approval threshold it waits for an approver, otherwise it is approved at once */
  async submitForApproval(id, userId) {
    const po = await this.loadPo(id);
    assertNotOnHold(po, 'submit');
    if (po.poStatus !== PO_STATUS.DRAFT) {
      throw ApiError.badRequest(`Only draft POs can be submitted. ${poLabel(po)} is ${STATUS_LABELS[po.poStatus] || po.poStatus}.`);
    }
    // A draft, or a revision of a submitted PO; never a cancelled one
    if (!((po.revision || 0) > 0) || docstatusOf(po) === DOCSTATUS.CANCELLED) assertEditable(po);
    // The required fields of the PO form, checked again here (user request 2026-10-23: a PO with an empty required
    // field is never sent). Checked once more inside the transaction on the PO read there (below): a save at the
    // same moment (e.g. a rate set to 0) is seen and refused instead of submitted
    const assertComplete = (doc) => {
      const missing = [!doc.supplier && 'Supplier', !doc.expectedDeliveryDate && 'Expected delivery', !doc.modeOfTransport && 'Mode of transport'].filter(Boolean);
      if (missing.length) throw ApiError.badRequest(`Fill in first: ${missing.join(', ')}.`);
      if (!doc.items || doc.items.length === 0 || doc.items.some((i) => !(i.quantity > 0))) {
        throw ApiError.badRequest('Every PO line needs a quantity above 0');
      }
      const badLine = doc.items.findIndex((i) => !i.itemType || !String(i.itemName || '').trim() || !String(i.unit || '').trim() || !(Number(i.rate) > 0));
      if (badLine !== -1) {
        const l = doc.items[badLine];
        const what = [!l.itemType && 'type', !String(l.itemName || '').trim() && 'item', !String(l.unit || '').trim() && 'unit', !(Number(l.rate) > 0) && 'rate'].filter(Boolean).join(', ');
        throw ApiError.badRequest(`Row ${badLine + 1}${l.itemName ? ` (${l.itemName})` : ''}: fill in the ${what}.`);
      }
      if (!(doc.totalAmount > 0)) throw ApiError.badRequest('The PO total is ₹0. Enter the rates first.');
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      if (!doc.expectedDeliveryDate || doc.expectedDeliveryDate < startOfToday) {
        throw ApiError.badRequest('The expected delivery date is in the past. Update it before submitting.');
      }
    };
    assertComplete(po);

    // No approval on a PO (user decision 2026-10-23): the supplier, rates and terms were decided at the RFQ
    // (Compare), or come from a rate contract / the last purchase; the submit approves it at once
    const now = new Date();
    const set = { poStatus: PO_STATUS.APPROVED, docstatus: DOCSTATUS.SUBMITTED, requiresApproval: false, approvalReason: null, submittedAt: now, approvedBy: userId, approvedAt: now, updatedBy: userId };
    // Supplier and MR(s) re-checked in the transaction of the submit (under the MRs' lock, as MR close takes it): a
    // close or a supplier deletion at the same moment is seen here or refuses itself. A draft gets its PO number now,
    // in the same transaction: a refused submit gives it back
    const result = await withTransaction(async (session) => {
      const live = await this.loadPo(id, session);
      // The PO as it is now (a save may have landed since the check above); the transition below is conditional on
      // the status only, so the lines are checked here on this same read
      assertComplete(live);
      await this.assertSendable(live, session);
      // The point-in-time copies of the supplier and our company, taken once more now and frozen from here on (a
      // revision takes its own when it is submitted; the version before keeps its copies in revisions[])
      const supplier = await this.loadSupplier(live.supplier, session);
      const copies = partyCopiesOf(live, supplier, now);
      const submitted = { ...set, ...copies };
      return this.transition(id, [PO_STATUS.DRAFT], live.poNumber ? submitted : { ...submitted, poNumber: await PurchaseOrder.generatePONumber(session) }, 'submit', session);
    });

    logger.info('Purchase Order submitted', { id: result._id, poNumber: result.poNumber, userId });
    return result;
  }

  /**
   * What must still hold when a PO is submitted or sent (inside that transaction):
   *  - its supplier is still in the supplier master and active (a deleted / deactivated supplier gets no order);
   *  - every MR it buys for (its own and those on combined lines) is still open and approved: an MR closed or
   *    cancelled since the draft was made buys nothing more. Each MR's lock (rfqLock) is taken first, the same lock
   *    MR close / cancel take, so the two never pass each other. A revision changes an order the supplier already
   *    has, so its MRs do not hold it up.
   */
  async assertSendable(po, session) {
    const supplier = po.supplier ? await Supplier().findOne({ _id: idOf(po.supplier) }).select('supplierName status').session(session).lean() : null;
    if (!supplier || supplier.status === STATUS.DELETED) {
      throw ApiError.badRequest(`The supplier of ${poLabel(po)} was deleted from the supplier master, so it cannot be sent. Delete this draft (or cancel the PO) and order from another supplier.`);
    }
    if (supplier.status !== STATUS.ACTIVE) {
      throw ApiError.badRequest(`${supplier.supplierName} is inactive in the supplier master, so ${poLabel(po)} cannot be sent. Activate the supplier first, or order from another supplier.`);
    }
    if ((po.revision || 0) > 0) return;
    for (const mrId of mrLinks.mrIdsOf(po)) {
      // eslint-disable-next-line no-await-in-loop
      await MaterialRequisition.updateOne({ _id: mrId }, { $inc: { rfqLock: 1 } }, { session });
      // eslint-disable-next-line no-await-in-loop
      await this.assertOrderableMr(mrId, session);
    }
  }

  /** Approve a PO waiting for approval (not by the person who created it, unless allowed in settings) */
  async approve(id, userId) {
    const po = await this.loadPo(id);
    assertNotOnHold(po, 'approve');
    if (po.poStatus !== PO_STATUS.PENDING_APPROVAL) {
      throw ApiError.badRequest(`Only POs waiting for approval can be approved. ${poLabel(po)} is ${STATUS_LABELS[po.poStatus] || po.poStatus}.`);
    }
    if (idOf(po.createdBy) === idOf(userId) && !(await this.allowSelfApproval())) {
      throw ApiError.forbidden('A PO must be approved by someone other than the person who created it.');
    }
    const now = new Date();
    // Approval submits the PO (docstatus 1): from here on it changes only through a revision, or cancel + amend
    const result = await this.transition(id, [PO_STATUS.PENDING_APPROVAL], { poStatus: PO_STATUS.APPROVED, docstatus: DOCSTATUS.SUBMITTED, approvedBy: userId, approvedAt: now, updatedBy: userId }, 'approve');
    logger.info('Purchase Order approved', { id: result._id, poNumber: result.poNumber, approvedBy: userId });
    return result;
  }

  // ------------------------------------------------------------------ hold / resume

  /**
   * Put a PO on hold (e.g. the client's payment is pending), at any open step: it keeps its status but is not
   * submitted, approved, sent or received against until resumed. A supplier that already has the order is told
   * (the way the PO was sent) and reminded while it stays on hold; the reason stays internal.
   */
  async hold(id, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for the hold (at least 5 characters)');
    const now = new Date();
    const po = await withTransaction(async (session) => {
      const held = await PurchaseOrder.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED }, poStatus: { $in: HOLDABLE }, 'hold.active': { $ne: true } },
        {
          $set: { hold: { active: true, reason: text, by: userId, at: now, reminders: 0, remindedAt: null }, updatedBy: userId },
          $push: { holdHistory: { action: 'held', reason: text, by: userId, at: now } },
        },
        { new: true, session }
      );
      if (!held) {
        const current = await PurchaseOrder.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('poNumber poStatus hold').session(session).lean();
        if (!current) throw ApiError.notFound('Purchase Order not found');
        if (current.hold?.active) throw ApiError.badRequest(`${poLabel(current)} is already on hold.`);
        throw ApiError.badRequest(`${poLabel(current)} is ${STATUS_LABELS[current.poStatus] || current.poStatus}: there is nothing left to hold.`);
      }
      // The supplier has the order: tell it not to dispatch (after the commit, retried by the outbox worker)
      if (held.sentToVendorAt) await outbox.enqueue('po.holdNotice', { poId: String(held._id), kind: 'held', userId: String(userId) }, { session, createdBy: userId });
      return held;
    });
    logger.info('Purchase Order put on hold', { id: po._id, poNumber: po.poNumber, userId });
    return po;
  }

  /** Resume a held PO: it continues from the step it was on; a supplier that has the order is told to go ahead */
  async resume(id, userId, note) {
    const text = String(note || '').trim();
    const now = new Date();
    const po = await withTransaction(async (session) => {
      const resumed = await PurchaseOrder.findOneAndUpdate(
        // A finished order has nothing to resume (its hold ended with it)
        { _id: id, status: { $ne: STATUS.DELETED }, 'hold.active': true, poStatus: { $nin: ['received', 'closed', 'cancelled'] } },
        {
          $set: { 'hold.active': false, updatedBy: userId },
          $push: { holdHistory: { action: 'resumed', reason: text || undefined, by: userId, at: now } },
        },
        { new: true, session }
      );
      if (!resumed) {
        const current = await PurchaseOrder.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('poNumber poStatus hold').session(session).lean();
        if (!current) throw ApiError.notFound('Purchase Order not found');
        if (['received', 'closed', 'cancelled'].includes(current.poStatus)) throw ApiError.badRequest(`${poLabel(current)} is ${STATUS_LABELS[current.poStatus] || current.poStatus}: there is nothing to resume.`);
        throw ApiError.badRequest(`${poLabel(current)} is not on hold.`);
      }
      if (resumed.sentToVendorAt && resumed.poStatus !== PO_STATUS.CANCELLED) {
        await outbox.enqueue('po.holdNotice', { poId: String(resumed._id), kind: 'resumed', userId: String(userId) }, { session, createdBy: userId });
      }
      return resumed;
    });
    logger.info('Purchase Order resumed', { id: po._id, poNumber: po.poNumber, userId });
    return po;
  }

  /** Send a PO back to draft with a reason */
  async reject(id, userId, reason) {
    if (!reason || reason.trim().length < 10) throw ApiError.badRequest('Rejection reason must be at least 10 characters');
    const result = await this.transition(id, [PO_STATUS.PENDING_APPROVAL], {
      poStatus: PO_STATUS.DRAFT, rejectedBy: userId, rejectedAt: new Date(), rejectionReason: reason.trim(), updatedBy: userId,
    }, 'reject');
    logger.info('Purchase Order rejected', { id: result._id, poNumber: result.poNumber, rejectedBy: userId });
    return result;
  }

  /**
   * Send a PO to the supplier: an approved one, or a draft (submitted first: it gets its PO number).
   * @param {'email'|'manual'} sendVia - email: PDF + link to view and confirm; manual: the buyer sends it themselves
   * @returns {Promise<{ po, email }>} email = delivery result when emailed
   */
  async sendToVendor(id, userId, sendVia = 'manual', { cc } = {}) {
    const communication = require('./poCommunication.service');
    const current = await PurchaseOrder.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('poNumber poStatus hold').lean();
    assertNotOnHold(current, 'send');
    // "Send to supplier" on a draft (user decision 2026-10-23): it is submitted (gets its PO number) and sent in one go
    const fromDraft = current?.poStatus === PO_STATUS.DRAFT;
    const viaEmail = sendVia === 'email' || sendVia === 'both';
    const viaWhatsApp = sendVia === 'whatsapp' || sendVia === 'both';
    if (viaEmail || viaWhatsApp) {
      // Check before changing the status, so a PO is never numbered or marked as sent when it cannot go out
      const full = await communication.loadPoFull(id);
      if (!fromDraft && full.poStatus !== PO_STATUS.APPROVED) {
        throw ApiError.badRequest(`Only approved POs can be sent. ${poLabel(full)} is ${STATUS_LABELS[full.poStatus] || full.poStatus}.`);
      }
      const problem = (viaEmail && communication.emailProblem(full)) || (viaWhatsApp && (await communication.whatsappProblem(full)));
      if (problem) throw ApiError.badRequest(problem);
    }
    if (fromDraft) await this.submitForApproval(id, userId);

    // A revision of a partly received PO goes out as "partly received" (its receipts stand, including those made
    // while the revision was prepared: receiving stays open during a revision); the supplier's answer is asked for
    // again through supplierResponse. Read and written in one transaction, so a GRN posted at the same moment is
    // either seen here or retried after the send.
    let completed = false;
    let queued = null;
    const result = await withTransaction(async (session) => {
      const before = await PurchaseOrder.findOne({ _id: id, status: { $ne: STATUS.DELETED } })
        .select('poNumber poStatus revision supplier materialRequisition materialRequisitions items.quantity items.receivedQty items.shortClosedQty items.sources')
        .session(session).lean();
      if (!before) throw ApiError.notFound('Purchase Order not found');
      if (before.poStatus !== PO_STATUS.APPROVED) throw ApiError.badRequest(`Cannot send ${poLabel(before)}: it is ${STATUS_LABELS[before.poStatus] || before.poStatus}.`);
      // Approved earlier: its supplier and MR(s) may have changed since (deleted / closed)
      await this.assertSendable(before, session);
      const lines = before.items || [];
      const hasReceipts = lines.some((l) => (l.receivedQty || 0) > 0);
      // Everything arrived while the revision was prepared: the new version is sent for the record, the order is complete
      completed = hasReceipts && lines.every((l) => (l.receivedQty || 0) + (l.shortClosedQty || 0) >= (l.quantity || 0) - 1e-9);
      let poStatus = PO_STATUS.SENT_TO_VENDOR;
      if (completed) poStatus = settledStatus(before);
      else if (hasReceipts) poStatus = PO_STATUS.PARTIALLY_RECEIVED;
      const sent = await PurchaseOrder.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED }, poStatus: PO_STATUS.APPROVED, docstatus: { $ne: DOCSTATUS.CANCELLED }, 'hold.active': { $ne: true } },
        {
          $set: {
            poStatus,
            docstatus: DOCSTATUS.SUBMITTED,
            sentToVendorAt: new Date(),
            sentVia: ['email', 'whatsapp', 'both'].includes(sendVia) ? sendVia : 'manual',
            // A new version needs a new answer from the supplier
            supplierResponse: { status: 'pending' },
            confirmedDeliveryDate: null,
            vendorAcknowledgedAt: null,
            updatedBy: userId,
          },
        },
        { new: true, session }
      );
      if (!sent) throw ApiError.conflict(`${poLabel(before)} changed in the meantime. Reload and try again.`);
      // The email / WhatsApp are queued with the send and go out in the background (the button does not wait for them)
      if (viaEmail || viaWhatsApp) queued = await communication.queueOrder(id, userId, { sendVia, cc }, session);
      return sent;
    });

    // Background (the server): started now, the PO page shows the status as it goes. MESSAGES_IN_BACKGROUND=false
    // (the tests): sent before answering, with the outcome
    const ran = await require('../../../core/utils/outbox').afterCommit(queued);
    const { email = null, whatsapp = null, fallback = false } = ran?.result || {};
    const sending = !!queued && (!ran || ran.status !== 'done');
    if (!viaEmail && !viaWhatsApp) {
      await communication.logPo(id, [{ type: 'manual_sent', by: userId, detail: `${result.revision ? `Revision ${result.revision} marked` : 'Marked'} as sent; the buyer sends the PO to the supplier` }]);
    }
    // Nothing more to confirm or deliver: the supplier's PO link stops working (P-12), as when the last GRN posts
    if (completed) await require('./poLink.service').revokeForPo(result._id, 'Order complete');
    logger.info('Purchase Order sent to supplier', { id: result._id, poNumber: result.poNumber, sendVia, emailed: email?.success, whatsapped: whatsapp?.success, sending, userId });
    return { po: await this.getById(id), email, whatsapp, fallback: !!(fallback && email?.success), sending };
  }

  // ------------------------------------------------------------------ revisions (change orders)

  /** Block changes once goods have arrived (or a receipt is being entered) */
  async assertNothingReceived(po, session, action) {
    if (po.items.some((item) => (item.receivedQty || 0) > 0)) {
      throw ApiError.badRequest(`Goods were already received against ${poLabel(po)}, so it cannot be ${action}.`);
    }
    const openGrn = await this.blockingGrn(po, session);
    if (openGrn) throw ApiError.badRequest(`${openGrn.grnNumber} is a goods receipt for ${poLabel(po)}; cancel it first.`);
    const waiting = await this.awaitingReplacement(po, session);
    if (waiting) throw ApiError.badRequest(`${waiting.returnNumber} is waiting for replacement goods on ${poLabel(po)}, so it cannot be ${action}. Settle that return first (e.g. switch it to a debit note).`);
  }

  /**
   * Revise a sent PO (change order): the current version is kept in the history and the PO opens for editing
   * as the next revision. It then goes through submit (approval only if it costs more) and is sent again.
   * docstatus stays 1 throughout: the version the supplier has remains the order in force until the new one is sent.
   */
  async revise(id, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 10) throw ApiError.badRequest('Give the reason for the revision (at least 10 characters)');

    const revised = await withTransaction(async (session) => {
      const po = await this.loadPo(id, session);
      if (!REVISABLE.includes(po.poStatus)) {
        throw ApiError.badRequest(`${poLabel(po)} is ${STATUS_LABELS[po.poStatus] || po.poStatus}; only a PO with the supplier (sent, confirmed or partly received) can be revised.`);
      }
      // Received goods stay received (the lines keep their floor); a receipt in progress or a replacement on its
      // way would land on quantities being changed, so those settle first
      const openGrn = await GRN().findOne({ purchaseOrder: po._id, status: { $ne: STATUS.DELETED }, grnStatus: { $nin: ['posted', 'cancelled'] } }).select('grnNumber grnStatus').session(session).lean();
      if (openGrn) throw ApiError.badRequest(`${openGrn.grnNumber} is a goods receipt in progress for ${poLabel(po)}; post or cancel it before revising.`);
      const waiting = await this.awaitingReplacement(po, session);
      if (waiting) throw ApiError.badRequest(`${waiting.returnNumber} is waiting for replacement goods on ${poLabel(po)}; settle that return before revising.`);

      const current = po.toObject({ virtuals: false, depopulate: true });
      const snapshot = pick(current, SNAPSHOT_FIELDS);
      const now = new Date();
      // Conditional write: two people revising at the same moment cannot both succeed
      const result = await PurchaseOrder.updateOne(
        // POs created before revisions existed have no revision field: that counts as 0
        { _id: po._id, poStatus: po.poStatus, revision: po.revision ? po.revision : { $in: [0, null] } },
        {
          $push: {
            revisions: {
              revision: po.revision || 0,
              snapshot,
              totalAmount: po.totalAmount,
              sentToVendorAt: po.sentToVendorAt,
              supplierResponse: current.supplierResponse,
              replacedReason: text,
              replacedBy: userId,
              replacedAt: now,
            },
          },
          $set: {
            poStatus: PO_STATUS.DRAFT,
            revision: (po.revision || 0) + 1,
            revisionReason: text,
            revisedAt: now,
            revisedBy: userId,
            submittedAt: null,
            approvedBy: null,
            approvedAt: null,
            rejectedBy: null,
            rejectedAt: null,
            rejectionReason: null,
            updatedBy: userId,
          },
        },
        { session }
      );
      if (!result.modifiedCount) throw ApiError.conflict(`${poLabel(po)} changed in the meantime. Reload and try again.`);
      return po;
    });

    const communication = require('./poCommunication.service');
    await communication.logPo(revised._id, [{ type: 'revision_started', by: userId, detail: `Revision ${(revised.revision || 0) + 1}: ${text}` }]);
    logger.info('Purchase Order revision started', { id: revised._id, poNumber: revised.poNumber, revision: (revised.revision || 0) + 1, userId });
    return this.getById(revised._id);
  }

  /** Undo a revision that was not sent yet: the PO goes back to the version the supplier has */
  async discardRevision(id, userId) {
    const restored = await withTransaction(async (session) => {
      const po = await this.loadPo(id, session);
      if (!(po.revision > 0) || !po.revisions.length) throw ApiError.badRequest(`${poLabel(po)} has no revision to discard.`);
      if (!REVISION_OPEN.includes(po.poStatus)) {
        throw ApiError.badRequest(`Revision ${po.revision} of ${poLabel(po)} was already sent to the supplier; it cannot be discarded.`);
      }
      const last = po.revisions[po.revisions.length - 1];
      // Receiving stays open during a revision: what was received (or is being received) meanwhile is kept, so the
      // version the supplier has must hold it; its lines take the current closed-short figures (a debit note may
      // have closed part of a line meanwhile) and the received figures are re-summed from the GRNs below
      const restoredItems = await this.restorableLines(po, last, session);
      // Fields that were empty in that version are emptied again (the party header only when the version kept one:
      // a revision made before 2026-10-24 has none, and the header then stays as it is)
      const keptHeader = HEADER_SNAPSHOT_FIELDS.some((f) => f in last.snapshot);
      const emptied = SNAPSHOT_FIELDS.filter((f) => !(f in last.snapshot) && (keptHeader || !HEADER_SNAPSHOT_FIELDS.includes(f)));
      const result = await PurchaseOrder.updateOne(
        { _id: po._id, poStatus: po.poStatus, revision: po.revision },
        {
          $set: { ...last.snapshot, items: restoredItems, revision: last.revision, updatedBy: userId },
          ...(emptied.length ? { $unset: Object.fromEntries(emptied.map((f) => [f, ''])) } : {}),
          $pop: { revisions: 1 },
        },
        { session }
      );
      if (!result.modifiedCount) throw ApiError.conflict(`${poLabel(po)} changed in the meantime. Reload and try again.`);
      // The snapshot carries the received figures of its day; receipts posted or cancelled since then are re-summed
      // now (and the status follows: e.g. sent → partly received when goods came during the revision)
      await this.updateReceivedQty(po._id, null, null, userId, session, { cancelling: true });
      await this.recomputeMrsOf(po, session);
      // The award goes back with the lines (a revision may have lowered a quantity)
      if (po.linkedRfq) await require('./vendorRFQ.service').syncAwardsToPo(await PurchaseOrder.findById(po._id).session(session), session);
      return { po, discarded: po.revision, back: last.revision };
    });

    const communication = require('./poCommunication.service');
    await communication.logPo(restored.po._id, [{
      type: 'revision_discarded',
      by: userId,
      detail: `Revision ${restored.discarded} discarded; back to ${restored.back ? `revision ${restored.back}` : 'the original order'}`,
    }]);
    logger.info('Purchase Order revision discarded', { id: restored.po._id, poNumber: restored.po.poNumber, userId });
    return this.getById(restored.po._id);
  }

  /**
   * The lines of the version a discarded revision goes back to, refused when goods received (or in GRNs not posted
   * yet) during the revision do not fit in it: on a line the revision added, or above that version's quantity
   * (with the over-receipt tolerance). Closed-short figures are taken from the current lines.
   */
  async restorableLines(po, last, session) {
    const { overReceiptTolerance, maxReceivableOf } = require('./inventorySettings.service');
    const tolerance = await overReceiptTolerance(session);
    const open = await this.openGrnQtyByLine(po, session);
    const snapshotLines = (last.snapshot.items || []).map((l) => ({ ...l }));
    const byId = new Map(snapshotLines.map((l) => [idOf(l._id), l]));
    const version = last.revision ? `revision ${last.revision}` : 'the original order';
    po.items.forEach((line) => {
      const key = idOf(line._id);
      const claimed = round2((line.receivedQty || 0) + (open.byLine.get(key) || 0));
      const target = byId.get(key);
      if (!target) {
        if (claimed > 0 || (line.shortClosedQty || 0) > 0) {
          throw ApiError.badRequest(`"${line.itemName}" was added in revision ${po.revision} and ${this.floorText(line, open)}; the revision cannot be discarded. Send it instead, or cancel those goods receipts first.`);
        }
        return;
      }
      target.shortClosedQty = line.shortClosedQty || 0;
      const allowed = maxReceivableOf(target.quantity, tolerance, target.shortClosedQty);
      if (claimed > allowed + 1e-9) {
        throw ApiError.badRequest(`"${line.itemName}": ${this.floorText(line, open)}, more than the ${allowed} ${line.unit} of ${version}; the revision cannot be discarded. Send it instead, or cancel a goods receipt first.`);
      }
    });
    return snapshotLines;
  }

  /**
   * Send the same order to the supplier again after it was rejected (e.g. agreed on the phone): the supplier
   * can answer again. Emailed with the buyer's note when the PO went out by email.
   */
  async reopen(id, userId, note) {
    const text = String(note || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Add a short note for the supplier (at least 5 characters)');
    const communication = require('./poCommunication.service');
    const full = await communication.loadPoFull(id);
    assertNotOnHold(full, 'send again');
    const viaEmail = ['email', 'both'].includes(full.sentVia);
    const viaWhatsApp = ['whatsapp', 'both'].includes(full.sentVia);
    const problem = (viaEmail && communication.emailProblem(full)) || (viaWhatsApp && (await communication.whatsappProblem(full)));
    if (problem) throw ApiError.badRequest(problem);

    // A partly received PO whose revision the supplier declined keeps its status; only the answer is asked again
    const result = full.poStatus === PO_STATUS.PARTIALLY_RECEIVED && full.supplierResponse?.status === 'declined'
      ? await (async () => {
        const po = await PurchaseOrder.findOneAndUpdate(
          { _id: id, status: { $ne: STATUS.DELETED }, poStatus: PO_STATUS.PARTIALLY_RECEIVED, 'supplierResponse.status': 'declined' },
          { $set: { supplierResponse: { status: 'pending' }, updatedBy: userId } },
          { new: true }
        );
        if (!po) throw ApiError.conflict(`${poLabel(full)} changed in the meantime. Reload and try again.`);
        return po;
      })()
      : await this.transition(id, [PO_STATUS.SUPPLIER_REJECTED], {
        poStatus: PO_STATUS.SENT_TO_VENDOR,
        supplierResponse: { status: 'pending' },
        updatedBy: userId,
      }, 'send again');
    await communication.logPo(id, [{ type: 'reopened', by: userId, detail: text }]);

    const whatsapp = viaWhatsApp ? await communication.sendOrderWhatsApp(id, { userId, note: text }) : null;
    const email = viaEmail ? await communication.sendOrderEmail(id, { userId, resend: true, note: text }) : null;
    logger.info('Purchase Order sent again after rejection', { id: result._id, poNumber: result.poNumber, emailed: email?.success, whatsapped: whatsapp?.success, userId });
    return { po: await this.getById(id), email, whatsapp };
  }

  /**
   * Which PO line a GRN / return line belongs to: its poItemId (line id), else its poItemIndex. -1 when neither
   * points to a line of this PO.
   */
  /** One rule for "goods can be received against this PO now" (see isOpenForReceipt at the top) */
  isOpenForReceipt(po) { return isOpenForReceipt(po); }

  /** Why goods cannot be received against the PO now (null when they can) */
  receiptRefusal(po) { return receiptRefusal(po); }

  matchPoLine(po, line) {
    const items = po?.items || [];
    if (!line) return -1;
    if (line.poItemId) {
      const byId = items.findIndex((item) => item._id && idOf(item._id) === idOf(line.poItemId));
      if (byId !== -1) return byId;
    }
    return Number.isInteger(line.poItemIndex) && items[line.poItemIndex] ? line.poItemIndex : -1;
  }

  /**
   * Received quantities of a PO, RE-SUMMED from its GRNs (status-updater style, never incremented): per PO line,
   * the accepted quantity of every GRN that is posted and not cancelled, matched by poItemId (else poItemIndex).
   * Called inside the GRN's transaction when a GRN is posted (the GRN is already saved as posted) and when a posted
   * GRN is cancelled (already saved as cancelled). Running it again changes nothing.
   *
   * Posting (default): the PO must be with the supplier, and a line may not end above what is still expected
   * (ordered − closed short). Cancelling (options.cancelling): quantities only go down, and a PO that was
   * (partially) received goes back to partially received / sent (acknowledged when the supplier had confirmed it).
   *
   * @param {*} id - the PO
   * @param {Array} _receivedItems - not used any more (kept for callers of the old signature)
   * @param {*} grnId - the GRN being posted / cancelled (only for the log)
   */
  async updateReceivedQty(id, _receivedItems, grnId, userId, session = null, options = {}) {
    const po = await this.loadPo(id, session);
    const cancelling = !!options.cancelling;
    // Rejected goods kept after review are already here: not a new receipt, so a PO that says received / closed still
    // takes them; never one on hold or cancelled
    if (options.acceptingRejected) {
      if (po.hold?.active) throw ApiError.badRequest(`${poLabel(po)} is on hold${po.hold.reason ? ` (${po.hold.reason})` : ''}; resume it before keeping its rejected goods.`);
      if (po.poStatus === PO_STATUS.CANCELLED) throw ApiError.badRequest(`${poLabel(po)} is cancelled.`);
    } else if (!cancelling && !isOpenForReceipt(po)) throw ApiError.badRequest(receiptRefusal(po));

    const grnQuery = GRN().find({ purchaseOrder: po._id, status: { $ne: STATUS.DELETED }, grnStatus: 'posted', docstatus: { $ne: DOCSTATUS.CANCELLED } })
      .select('_id items.poItemId items.poItemIndex items.acceptedQty items.sampleDestroyedQty').lean();
    if (session) grnQuery.session(session);
    const grns = await grnQuery;

    const totals = po.items.map(() => 0);
    grns.forEach((grn) => (grn.items || []).forEach((line) => {
      const index = this.matchPoLine(po, line);
      if (index !== -1) totals[index] += (Number(line.acceptedQty) || 0) + (Number(line.sampleDestroyedQty) || 0);
    }));

    // Goods rejected at QC but KEPT after all were taken into stock, so they count as received: a whole draft return
    // cancelled as "kept" (disposition 'hold': its returnQty) and the parts kept on review / passed a retest (keptQty,
    // any status). Only for returns of GRNs that still count (posted, not cancelled)
    if (grns.length) {
      const keptQuery = PurchaseReturn().find({
        purchaseOrder: po._id, grn: { $in: grns.map((g) => g._id) }, status: { $ne: STATUS.DELETED },
        $or: [{ returnStatus: 'cancelled', disposition: 'hold' }, { 'items.keptQty': { $gt: 0 } }],
      }).select('returnStatus disposition items.poItemId items.poItemIndex items.returnQty items.keptQty').lean();
      if (session) keptQuery.session(session);
      (await keptQuery).forEach((pr) => (pr.items || []).forEach((line) => {
        const index = this.matchPoLine(po, line);
        if (index === -1) return;
        if (pr.returnStatus === 'cancelled' && pr.disposition === 'hold') totals[index] += Number(line.returnQty) || 0;
        totals[index] += Number(line.keptQty) || 0;
      }));
    }

    // Over-receipt tolerance (setting): the line may take up to ordered × (1 + %) in all
    const { overReceiptTolerance, maxReceivableOf } = require('./inventorySettings.service');
    const tolerance = cancelling ? 0 : await overReceiptTolerance(session);
    po.items.forEach((line, i) => {
      const total = Math.round(totals[i] * 1e6) / 1e6;
      const before = Number(line.receivedQty) || 0;
      const closedShort = line.shortClosedQty || 0;
      // Room = (ordered − closed short) × (1 + tolerance); a short close opens no room for more
      const allowed = maxReceivableOf(line.quantity, tolerance, closedShort);
      if (!cancelling && total > before + 1e-9 && total > allowed + 1e-9) {
        throw ApiError.badRequest(`"${line.itemName}": receiving ${Math.round((total - before) * 1e6) / 1e6} would make ${total} ${line.unit}, more than the ${allowed} still expected on ${poLabel(po)}${tolerance ? ` (ordered ${line.quantity}${closedShort ? `, closed short ${closedShort}` : ''}, +${tolerance}% allowed)` : ''}.`);
      }
      line.receivedQty = total;
      line.pendingQty = Math.max(0, line.quantity - total - closedShort);
    });

    po.grns = grns.map((g) => g._id);
    if (isRevisionOpen(po)) {
      // A revision is being prepared: the PO keeps its draft / approval status (receiving stays open meanwhile);
      // sending the revision sets partly received / received from these figures (sendToVendor)
    } else if (po.isFullyReceived) {
      po.poStatus = settledStatus(po);
      // Nothing more to confirm or deliver: the supplier's PO link stops working (P-12)
      await require('./poLink.service').revokeForPo(po._id, 'Order complete', session);
    }
    else if (po.isPartiallyReceived) po.poStatus = PO_STATUS.PARTIALLY_RECEIVED;
    else if ([PO_STATUS.RECEIVED, PO_STATUS.CLOSED, PO_STATUS.PARTIALLY_RECEIVED].includes(po.poStatus)) {
      // Nothing received any more (the only posted GRN was cancelled): back with the supplier
      po.poStatus = po.vendorAcknowledgedAt ? PO_STATUS.ACKNOWLEDGED : PO_STATUS.SENT_TO_VENDOR;
    }
    po.updatedBy = userId;
    await po.save(session ? { session } : {});

    logger.info('Purchase Order received qty recalculated', { id: po._id, poNumber: po.poNumber, grnId, cancelling, receivedQty: totals, newStatus: po.poStatus });
    return po;
  }

  /**
   * Cancel a PO that has received nothing; its quantities go back to the MR (and can be requested again).
   */
  async cancel(id, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Please give a reason for cancelling (at least 5 characters)');

    const cancelled = await withTransaction(async (session) => {
      const po = await this.loadPo(id, session);
      if (!CANCELLABLE.includes(po.poStatus)) {
        throw ApiError.badRequest(`${poLabel(po)} is ${STATUS_LABELS[po.poStatus] || po.poStatus} and cannot be cancelled.`);
      }
      if (po.items.some((item) => (item.receivedQty || 0) > 0)) {
        throw ApiError.badRequest(`Goods were already received against ${poLabel(po)}, so it cannot be cancelled.`);
      }
      const openGrn = await this.blockingGrn(po, session);
      if (openGrn) throw ApiError.badRequest(`Cancel ${openGrn.grnNumber} first: it is a goods receipt for this PO.`);
      // A delivery still standing at the gate for this PO (as SAP refuses while an inbound delivery is open): it is
      // sent back or cancelled at the gate first, else it would stay open against a cancelled PO
      const atGate = await mongoose.model('GateEntry').findOne({ purchaseOrder: po._id, entryStatus: 'open', status: { $ne: STATUS.DELETED } })
        .select('gateEntryNumber').session(session).lean();
      if (atGate) throw ApiError.badRequest(`${atGate.gateEntryNumber} is a delivery for ${poLabel(po)} still open at the gate. Send it back or cancel it on the Gate entry page first, then cancel the PO.`);
      const waiting = await this.awaitingReplacement(po, session);
      if (waiting) throw ApiError.badRequest(`${waiting.returnNumber} is waiting for replacement goods on ${poLabel(po)}. Settle that return first (e.g. switch it to a debit note), then cancel the PO.`);
      assertTransition(docstatusOf(po), DOCSTATUS.CANCELLED, poLabel(po));

      po.set({
        poStatus: PO_STATUS.CANCELLED,
        docstatus: DOCSTATUS.CANCELLED,
        cancelledBy: userId,
        cancelledAt: new Date(),
        cancellationReason: text,
        remarks: po.remarks ? `${po.remarks}\nCancelled: ${text}` : `Cancelled: ${text}`,
        updatedBy: userId,
      });
      await po.save({ session });
      await this.recomputeMrsOf(po, session);
      // Its awards are open on the RFQ again (L2 fallback: another supplier of the same RFQ may get them)
      await require('./vendorRFQ.service').releaseAwardsOfPo(po, session);
      // A supplier that received the PO by e-mail is told it is cancelled: queued with the cancel itself, sent by the
      // outbox worker (retried if the mail server is down), never lost
      if (po.sentToVendorAt || po.emailSentAt) {
        await outbox.enqueue('po.cancellationEmail', { poId: po._id, reason: text, userId }, { session, createdBy: userId });
      }
      // The supplier's PO link stops working (P-12)
      await require('./poLink.service').revokeForPo(po._id, 'Purchase order cancelled', session);
      return po;
    });

    logger.info('Purchase Order cancelled', { id: cancelled._id, poNumber: cancelled.poNumber, cancelledBy: userId });
    const po = (await this.getById(cancelled._id)).toObject();
    po.cancellationEmail = cancelled.sentToVendorAt || cancelled.emailSentAt ? { queued: true } : null;
    return po;
  }

  /**
   * Close the rest of a partially received PO short: the supplier will not deliver it and the buyer stops waiting.
   * Each line closes at most what is still open on it, less what GRNs not posted yet already claim and what
   * purchase returns still expect as replacement. The closed quantity no longer counts as ordered on the MR (it can
   * be requested again). The PO stays submitted (docstatus 1); once nothing is open it is Closed (Received only when everything arrived).
   * @param {Object} data - { lines: [{ poItemId, qty }], reason }
   */
  async shortClose(id, userId, { lines = [], reason } = {}) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for closing short (at least 5 characters)');
    if (!Array.isArray(lines) || !lines.length) throw ApiError.badRequest('Choose at least one line to close short');

    const closed = await withTransaction(async (session) => {
      const po = await this.loadPo(id, session);
      if (po.poStatus !== PO_STATUS.PARTIALLY_RECEIVED) {
        throw ApiError.badRequest(`${poLabel(po)} is ${STATUS_LABELS[po.poStatus] || po.poStatus}; only a partially received PO can be closed short${[PO_STATUS.SENT_TO_VENDOR, PO_STATUS.ACKNOWLEDGED].includes(po.poStatus) ? ' (a PO that received nothing is cancelled instead)' : ''}.`);
      }
      if (docstatusOf(po) !== DOCSTATUS.SUBMITTED) assertTransition(docstatusOf(po), DOCSTATUS.SUBMITTED, poLabel(po));

      // Quantities still claimed on each line: receipts being entered, and rejected goods awaiting replacement
      const claimed = po.items.map(() => 0);
      const grns = await GRN().find({ purchaseOrder: po._id, status: { $ne: STATUS.DELETED }, grnStatus: { $in: OPEN_GRN_STATUSES } })
        .select('grnNumber items.poItemId items.poItemIndex items.receivedQty').session(session).lean();
      grns.forEach((g) => (g.items || []).forEach((i) => {
        const index = this.matchPoLine(po, i); // by line id (R9); the position only for GRNs made before ids existed
        if (index !== -1) claimed[index] += Number(i.receivedQty) || 0;
      }));
      const owed = po.items.map(() => 0);
      const returns = await PurchaseReturn().find({ purchaseOrder: po._id, status: { $ne: STATUS.DELETED }, returnStatus: { $in: RETURNS_OWED } })
        .select('returnNumber items').session(session).lean();
      returns.forEach((pr) => (pr.items || []).forEach((item) => {
        const index = returnLineOf(po, item);
        // Goods sent for retest are owed too (as openGrnQtyByLine counts them): a retest that passes is received on
        // this line, so its quantity cannot be closed short meanwhile
        if (owed[index] !== undefined) owed[index] += Math.max(0, (item.returnQty || 0) + (item.retestQty || 0) - (item.replacedQty || 0));
      }));
      // Goods standing at the gate for this PO (open gate entries, as cancel counts them): closing them short would
      // leave a truck that can never be received. (A gate entry made at the same moment locks the PO: grnLock.)
      const atGate = po.items.map(() => []);
      const gates = await mongoose.model('GateEntry').find({ purchaseOrder: po._id, entryStatus: 'open', status: { $ne: STATUS.DELETED } })
        .select('gateEntryNumber items.poItemId items.challanQty').session(session).lean();
      gates.forEach((g) => (g.items || []).forEach((i) => {
        const index = i.poItemId ? po.items.findIndex((l) => String(l._id) === String(i.poItemId)) : -1;
        if (index !== -1 && Number(i.challanQty) > 0) atGate[index].push({ number: g.gateEntryNumber, qty: Number(i.challanQty) });
      }));

      const seen = new Set();
      const done = [];
      lines.forEach(({ poItemId, qty }) => {
        const index = po.items.findIndex((l) => String(l._id) === String(poItemId));
        if (index === -1) throw ApiError.badRequest(`A chosen line is not on ${poLabel(po)}. Reload and try again.`);
        if (seen.has(index)) throw ApiError.badRequest(`"${po.items[index].itemName}" is chosen twice`);
        seen.add(index);
        const line = po.items[index];
        const quantity = round2(Number(qty));
        if (!(quantity > 0)) throw ApiError.badRequest(`"${line.itemName}": the quantity to close must be more than 0`);
        const open = round2(Math.max(0, (line.quantity || 0) - (line.receivedQty || 0) - (line.shortClosedQty || 0)));
        const standing = round2(atGate[index].reduce((t, g) => t + g.qty, 0));
        const closable = round2(Math.max(0, open - claimed[index] - owed[index] - standing));
        if (quantity > closable + 1e-9 && standing > 0) {
          const which = atGate[index].map((g) => `${g.number} with ${round2(g.qty)} ${line.unit}`).join(', ');
          throw ApiError.badRequest(`"${line.itemName}": ${which} ${atGate[index].length > 1 ? 'are' : 'is'} still at the gate: receive or send it back first${closable > 0 ? ` (only ${closable} ${line.unit} can be closed short now)` : ''}.`);
        }
        if (quantity > closable + 1e-9) {
          const parts = [`${open} ${line.unit} open`];
          if (claimed[index] > 0) parts.push(`${round2(claimed[index])} in goods receipts not posted yet (${grns.map((g) => g.grnNumber).join(', ')})`);
          if (owed[index] > 0) parts.push(`${round2(owed[index])} awaited from purchase returns (${returns.map((r) => r.returnNumber).join(', ')})`);
          throw ApiError.badRequest(`"${line.itemName}": only ${closable} ${line.unit} can be closed short (${parts.join(', ')}).`);
        }
        line.shortClosedQty = Math.round(((line.shortClosedQty || 0) + quantity) * 1e6) / 1e6;
        done.push(`${quantity} ${line.unit} ${line.itemName}`);
      });

      if (po.isFullyReceived) po.poStatus = settledStatus(po);
      // Nothing more to confirm or deliver: the supplier's link stops working (P-12), as after the last GRN
      if ([PO_STATUS.CLOSED, PO_STATUS.RECEIVED].includes(po.poStatus)) await require('./poLink.service').revokeForPo(po._id, 'Order closed short', session);
      const note = `Closed short: ${done.join(', ')} (${text})`;
      po.remarks = po.remarks ? `${po.remarks}\n${note}` : note;
      po.updatedBy = userId;
      await po.save({ session });
      await this.recomputeMrsOf(po, session);
      // The quantity closed short is open on the RFQ again (L2 fallback), what was received stays ordered
      await require('./vendorRFQ.service').releaseAwardsOfPo(po, session, { closedShort: true });
      return po;
    });

    logger.info('Purchase Order closed short', { id: closed._id, poNumber: closed.poNumber, poStatus: closed.poStatus, lines, userId });
    return this.getById(closed._id);
  }

  /**
   * Amend a cancelled PO: a draft copy numbered <number>-1 (amendedFrom = the cancelled PO) with the same supplier,
   * lines (and their MR / RFQ line links), rates and terms, to correct and send again. Nothing received or sent
   * is copied. The order must still be possible: the MR still approved and still needing the quantities (the
   * cancelled PO no longer counts on it). A PO made from an RFQ stays tied to that RFQ and quotation.
   * A PO that is still with the supplier is changed with "Revise PO" instead.
   */
  async amend(id, userId) {
    const amended = await withTransaction(async (session) => {
      const original = await this.loadPo(id, session);
      if (original.poStatus !== PO_STATUS.CANCELLED) {
        throw ApiError.badRequest(`${poLabel(original)} is ${STATUS_LABELS[original.poStatus] || original.poStatus}. Only a cancelled PO can be amended${REVISABLE.includes(original.poStatus) ? '; use "Revise PO" to change an order the supplier has' : ''}.`);
      }
      // A draft cancelled before it was submitted has no number to amend: a new PO is made instead
      if (!original.poNumber) throw ApiError.badRequest('This PO was cancelled as a draft, before it had a number: there is nothing to amend. Make a new PO instead.');
      await assertAmendable(PurchaseOrder, original, session);
      const supplier = await this.loadSupplier(original.supplier, session);
      const lines = original.items.map((line) => {
        const { _id, receivedQty, pendingQty, shortClosedQty, ...rest } = line.toObject();
        return rest;
      });
      // A PO from an RFQ: cancelling it released its awards on the RFQ (no PO, releasedFrom = this PO), so they count
      // there as "still in an RFQ". The amendment takes exactly those awards back (same supplier, quotation and
      // quantity); refused when they were re-awarded, dropped or released to a new RFQ since the cancel
      const rfq = original.linkedRfq ? await this.releasedAwardsFor(original, lines, session) : null;
      // Every MR it serves must still be open and need what it orders (its share of combined lines); its own RFQ's
      // released quantity is not "still in an RFQ" (it is the quantity being taken back)
      for (const mrId of mrLinks.mrIdsOf(original)) {
        // eslint-disable-next-line no-await-in-loop
        await this.assertOrderableMr(mrId, session);
        // eslint-disable-next-line no-await-in-loop
        await this.assertWithinMr(mrId, this.linesForMr(original, lines, mrId), [], { session, ...(rfq ? { excludeRfqId: rfq.doc._id } : {}) });
      }
      // Priced on the cancelled PO's own GSTIN / place of supply / registration type, the ones the copy carries (#9)
      const money = await this.priced({ ...pick(original.toObject(), MONEY_INPUTS), items: lines }, supplier, pick(original.toObject(), ['supplierGstNo', 'placeOfSupply', 'gstRegistrationType']));
      const threshold = await this.getApprovalThreshold();
      const remarks = String(original.remarks || '').replace(/\n?Cancelled: [\s\S]*$/, '').trim() || undefined;
      const po = await createAmendment(PurchaseOrder, original, {
        ...money,
        // A new draft: fresh copies of the parties (frozen again when it is submitted); never emailed yet
        ...partyCopiesOf({ ...original.toObject(), placeOfSupply: money.placeOfSupply, gstRegistrationType: money.gstRegistrationType }, supplier),
        sentByName: undefined,
        poStatus: PO_STATUS.DRAFT,
        remarks,
        requiresApproval: false,
        approvalThreshold: threshold,
        createdBy: userId,
        updatedBy: userId,
      }, session);
      // The released awards now point at the amendment (deleting the amendment frees them again, as for any RFQ PO).
      // Saved in this transaction: a re-award / drop of the same awards at the same moment conflicts and runs again
      if (rfq) {
        const { doc, claims } = rfq;
        claims.forEach(({ award, quantity }) => {
          // An award larger than the line (older data): the rest stays released from the cancelled PO
          if (award.quantity > quantity + 1e-6) {
            const { _id: ignored, ...rest } = award.toObject();
            // Split off the award, not a new award: awardedQty 0 (the award keeps what was awarded; as releaseAwardsOfPo)
            doc.awards.push({ ...rest, quantity: Math.round((award.quantity - quantity) * 1e6) / 1e6, awardedQty: 0 });
            award.quantity = quantity;
          }
          award.purchaseOrder = po._id;
          award.releasedFrom = undefined;
        });
        doc.purchaseOrders = [...(doc.purchaseOrders || []).filter((p) => idOf(p) !== idOf(original._id)), po._id];
        if (!doc.purchaseOrder || idOf(doc.purchaseOrder) === idOf(original._id)) doc.purchaseOrder = po._id;
        doc.purchaseOrderGenerated = doc.awards.length > 0 && doc.awards.every((x) => x.purchaseOrder);
        doc.rfqStatus = doc.purchaseOrderGenerated ? 'po_generated' : 'closed';
        doc.updatedBy = userId;
        await doc.save({ session });
        // The RFQ's Quotation Review follows its awards
        await require('./quotationReview.service').syncFromRfq(doc._id, session, { by: userId });
      }
      await this.recomputeMrsOf(po, session);
      return po;
    });
    logger.info('Purchase Order amended', { id: amended._id, poNumber: amended.poNumber, amendedFrom: id, userId });
    return this.getById(amended._id);
  }

  /**
   * The awards a cancelled RFQ PO released, one per line of its amendment (read in the amend transaction).
   * Refused, saying what to do instead, when the RFQ is gone / cancelled or a line's award is no longer open
   * (re-awarded to another quotation, dropped, released to a new RFQ, or taken by another PO).
   * @returns {{ doc, claims: [{ award, quantity }] }} the RFQ document (saved by amend) and the awards to take back
   */
  async releasedAwardsFor(original, lines, session) {
    const rfqService = require('./vendorRFQ.service');
    const doc = await VendorRFQ().findOne({ _id: original.linkedRfq, status: { $ne: STATUS.DELETED } }).session(session);
    if (!doc || doc.rfqStatus === 'cancelled') {
      throw ApiError.badRequest(`${poLabel(original)} was made from an RFQ that is ${doc ? `cancelled (${doc.rfqNumber})` : 'no longer there'}; it cannot be amended. Raise a new RFQ (or a PO) for what is still needed.`);
    }
    const open = (doc.awards || []).filter((a) => !a.purchaseOrder && idOf(a.releasedFrom) === idOf(original._id));
    const taken = new Set();
    const claims = lines.map((line) => {
      const index = rfqService.rfqLineOfPoLine(doc, line);
      const award = open.find((a) => a.rfqItemIndex === index && !taken.has(a) && idOf(a.supplier) === idOf(original.supplier));
      const quantity = Number(line.quantity) || 0;
      if (index === -1 || !award || (Number(award.quantity) || 0) < quantity - 1e-6) {
        throw ApiError.badRequest(`"${line.itemName}" of ${poLabel(original)} is no longer open on ${doc.rfqNumber}: since the cancel it was given to another quotation, dropped, or released to a new RFQ. ${poLabel(original)} cannot be amended; order it through ${doc.rfqNumber} (select a quotation, then Send for PO) or a new RFQ.`);
      }
      taken.add(award);
      return { award, quantity };
    });
    return { doc, claims };
  }

  // ------------------------------------------------------------------ lists

  async getPendingApprovals(query = {}) {
    return this.getAll({ ...query, filter: JSON.stringify({ poStatus: PO_STATUS.PENDING_APPROVAL }) });
  }

  async getBySupplier(supplierId, query = {}) {
    return this.getAll({ ...query, filter: JSON.stringify({ supplier: supplierId }) });
  }

  /** POs that can still receive goods (for GRN creation), including those whose revision is being prepared */
  async getPendingReceipt(query = {}) {
    // The client filter only takes plain fields: the rule (an $expr on the last version) picks the ids first
    const rows = await PurchaseOrder.find({ ...OPEN_FOR_RECEIPT_QUERY, status: { $ne: STATUS.DELETED } }).select('_id').sort({ expectedDeliveryDate: 1 }).limit(500).lean();
    return this.getAll({ ...query, filter: JSON.stringify({ _id: { $in: rows.map((r) => String(r._id)) } }) });
  }

  async getDropdownForGRN(supplierId = null) {
    const query = { ...OPEN_FOR_RECEIPT_QUERY, status: { $ne: STATUS.DELETED } };
    if (supplierId) query.supplier = supplierId;
    return PurchaseOrder.find(query)
      .select('_id poNumber supplier expectedDeliveryDate items totalAmount')
      .populate('supplier', 'supplierName')
      .sort({ expectedDeliveryDate: 1 });
  }

  /** Counts for the KPI cards */
  async getStats() {
    const rows = await PurchaseOrder.aggregate([
      { $match: { status: STATUS.ACTIVE } },
      { $group: { _id: '$poStatus', count: { $sum: 1 } } },
    ]);
    const by = Object.fromEntries(rows.map((r) => [r._id, r.count]));
    const total = rows.reduce((sum, r) => sum + r.count, 0);
    return {
      total,
      draft: by.draft || 0,
      pendingApproval: by.pending_approval || 0,
      approved: by.approved || 0,
      sent: (by.sent_to_vendor || 0) + (by.acknowledged || 0),
      partiallyReceived: by.partially_received || 0,
      received: by.received || 0,
      cancelled: by.cancelled || 0,
      supplierRejected: by.supplier_rejected || 0,
      // Still to be fully received
      open: total - (by.received || 0) - (by.cancelled || 0),
      // The PO list's buttons (user request 2026-10-23), exclusive: a PO on hold is only under "On hold" until it
      // is done; each number is what its button lists (listConfigs PO_VIEWS)
      views: await this.viewCounts(),
    };
  }

  /** Ids of the POs that are overdue now (PurchaseOrder.overdueOf: with the supplier, a due date passed) */
  async overdueIds() {
    const open = await PurchaseOrder.find({ status: STATUS.ACTIVE, poStatus: { $in: PurchaseOrder.WITH_SUPPLIER }, 'hold.active': { $ne: true } })
      .select('poStatus hold expectedDeliveryDate items.quantity items.receivedQty items.shortClosedQty items.deliverySchedule').lean();
    const now = new Date();
    return open.filter((po) => PurchaseOrder.overdueOf(po, now)).map((po) => po._id);
  }

  /**
   * The PO list; ?overdue=true: only the overdue ones (the "Overdue" button, user decision 2026-10-24). Each row
   * shows the supplier as the PO has it (rowParty)
   */
  async getAll(query = {}, options = {}) {
    const { overdue, ...rest } = query || {};
    const result = String(overdue) !== 'true'
      ? await super.getAll(rest, options)
      : await super.getAll(rest, { ...options, where: { ...(options.where || {}), _id: { $in: await this.overdueIds() } } });
    if (Array.isArray(result?.data)) result.data = result.data.map(rowParty);
    return result;
  }

  async viewCounts() {
    const rows = await PurchaseOrder.aggregate([
      { $match: { status: STATUS.ACTIVE } },
      { $group: { _id: { s: '$poStatus', h: { $eq: ['$hold.active', true] } }, count: { $sum: 1 } } },
    ]);
    const DONE = ['cancelled', 'received', 'closed'];
    const sum = (test) => rows.filter((r) => test(r._id.s, r._id.h)).reduce((t, r) => t + r.count, 0);
    const open = (statuses) => (s, held) => statuses.includes(s) && !held;
    return {
      draft: sum(open(['draft', 'pending_approval', 'approved'])),
      // A rare decline on the supplier's link stays here (no "Supplier rejected" button: a sent PO counts as accepted)
      sent: sum(open(['sent_to_vendor', 'acknowledged', 'supplier_rejected'])),
      partlyReceived: sum(open(['partially_received'])),
      onHold: sum((s, held) => held && !DONE.includes(s)),
      received: sum((s) => ['received', 'closed'].includes(s)),
      cancelled: sum((s) => s === 'cancelled'),
      // Not one of the exclusive buttons: an overdue PO is also under Sent / Partly received
      overdue: (await this.overdueIds()).length,
    };
  }
}

module.exports = new PurchaseOrderService();
module.exports.withTransaction = withTransaction;
module.exports.STATUS_LABELS = STATUS_LABELS;
module.exports.settledStatus = settledStatus;
module.exports.RECEIPT_FIELDS = RECEIPT_FIELDS;
module.exports.OPEN_FOR_RECEIPT_QUERY = OPEN_FOR_RECEIPT_QUERY;
module.exports.deliveryDateFromLeadTimes = deliveryDateFromLeadTimes;
