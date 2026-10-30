const mongoose = require('mongoose');
const { InventoryStock } = require('../models');
const { PurchaseReturn, PurchaseOrder, GRN, DebitNote, MaterialRequisition, InventorySettings } = require('../models');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const mailer = require('../../../core/utils/mailer');
const { STATUS, PURCHASE_RETURN_STATUS: PR, DEBIT_NOTE_STATUS, MR_STATUS, PO_STATUS } = require('../../../core/config/constants');
const { priceReturn, priceStoredReturn, pinReceiptRate } = require('./returnCalc');
const { supplierSnapshot, companySnapshot, supplierOf, companyOf } = require('./partySnapshot');
const { poLabel } = require('./poLabel');
const { roundOffGst } = require('./gstSettings');
const { numberSetting } = require('./inventorySettings.service');
const mrLinks = require('./mrLinks');
const { round2 } = require('./poCalc');
const { quarantineBatchOf } = require('./shared');
// Quantities to 6 decimals (QC's precision: 37 Sheets rejected on a Ream line is 0.074 Ream); money to 2
const round6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const returnLinks = require('./returnLink.service');
const templates = require('./returnEmail.templates');
const { emailBlocker: rfqEmailBlocker } = require('./rfqCommunication.service');
const { DOCSTATUS, docstatusFilter, docstatusOf, transitionDocstatus } = require('../../../core/utils/docLifecycle');
const { sameUom } = require('./uom');

/**
 * Purchase return flow (goods rejected at the GRN quality check):
 *
 *   GRN posted with rejections → return created (draft: rejection details)
 *     → sent to the supplier (email + private page)
 *     → the supplier chooses (one choice for the whole return):
 *         • replacement by a date → the quantity stays open on the PO; the replacement GRN closes the return
 *           (deliveries fill the PO's normal balance first; only what arrives beyond it counts as replacement)
 *         • debit note → debit note raised for the amount; the PO line is closed short; an urgent MR is
 *           created (already approved) so the quantity is bought from another supplier
 *
 * Status changes are single conditional updates (two clicks / the supplier and staff at the same moment can
 * never both decide), and everything that moves PO / MR / debit note quantities runs in one transaction.
 *
 * docstatus: the return is a draft (0) until it is sent to the supplier or a decision is recorded, then submitted
 * (1); cancelling (only before sending) makes it 2. The debit note it raises is submitted at once (the supplier
 * agreed to it), and so is the urgent MR (approved automatically unless the setting reorder_mr_auto_approve is off).
 */

const DECIDABLE = [PR.DRAFT, PR.SUBMITTED, PR.SENT_TO_VENDOR, PR.ACKNOWLEDGED];
const SENT = [PR.SENT_TO_VENDOR, PR.ACKNOWLEDGED, PR.SUBMITTED];
const MAX_PROMISE_DAYS = 180;
const REMINDER_GAP_MS = 10 * 60 * 1000;
const SUPPLIER_FIELDS = 'supplierName email concernPersonEmail concernPersonName phoneNo concernPersonPhoneNo gstNo gstRegistrationType officeAddress city state pincode';
// The supplier's name as on the return (its copy; older returns: the master), for emails, the log and the supplier page
const supplierNameOf = (pr) => supplierOf(pr).name || 'Supplier';
const supplierEmail = (s) => (s?.email || s?.concernPersonEmail || '').trim();
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const DAY = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const inr = (v) => `₹${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Returns made before poItemIndex existed stored the PO line in grnItemIndex
// "YYYY-MM-DD" from a string or a Date (Joi converts dates)
const ymd = (value) => (value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10));
const poIndexOf = (item) => (Number.isInteger(item.poItemIndex) ? item.poItemIndex : item.grnItemIndex);
/**
 * Position of a return line's PO line on the PO as it is NOW: by its poItemId (a revision may reorder or drop lines,
 * so the stored position can point at another line), by position only for old returns saved without a line id.
 * -1 when the line is no longer on the PO.
 */
const poLineIndexOf = (po, item) => {
  const items = po?.items || [];
  if (!item) return -1;
  if (item.poItemId) return items.findIndex((l) => l._id && String(l._id) === String(item.poItemId));
  const index = poIndexOf(item);
  return Number.isInteger(index) && items[index] ? index : -1;
};
const poLineOf = (po, item) => {
  const index = poLineIndexOf(po, item);
  return index === -1 ? null : po.items[index];
};
// Debit note lines shown in its email: the quantity and value debited, not the whole return
const mailLines = (lines, money) => lines.map(({ item, qty }, i) => ({ ...item, returnQty: qty, ...money.lines[i] }));
const qtyText = (items) => items.map((i) => `${Number(i.qty ?? i.returnQty).toLocaleString('en-IN')} ${i.unit} ${i.itemName}`).join(', ');

/** Reason the return cannot be emailed, or null (same checks as RFQs, wording for returns) */
const emailBlocker = () => {
  const blocker = rfqEmailBlocker();
  if (!blocker) return null;
  return /SMTP/.test(blocker)
    ? 'Email is not set up on the server yet (SMTP settings are missing). Choose "I will send it myself" and share the return link instead.'
    : 'The public address for supplier links (PUBLIC_APP_URL) is not set, so the supplier could not open the return page.';
};

const withTransaction = require('../../../core/utils/withTransaction');

const log = (prId, entries, session = null) => PurchaseReturn.collection.updateOne(
  { _id: oid(prId) },
  { $push: { communicationLog: { $each: entries.map((e) => ({ at: new Date(), ...e })) } } },
  session ? { session } : {}
);

/** Return with what the screens, emails and the supplier page need */
const loadFull = async (id, session = null) => {
  const q = PurchaseReturn.findOne({ _id: id, status: { $ne: 2 } })
    .populate('grn', 'grnNumber receiptDate')
    .populate('purchaseOrder', 'poNumber poStatus isInterState createdBy materialRequisition')
    .populate('supplier', SUPPLIER_FIELDS)
    .populate('createdBy', 'name email')
    .populate('debitNote', 'debitNoteNumber debitNoteStatus totalAmount settledAmount pendingAmount debitNoteDate')
    .populate('urgentRequisition', 'requisitionNo mrStatus urgencyLevel')
    .populate('replacement.grns', 'grnNumber receiptDate')
    .populate('decision.by', 'name')
    .populate('reviewLog.by', 'name')
    .populate('sentToVendorBy', 'name')
    .populate('resolvedBy', 'name')
    .populate('closedBy', 'name')
    .populate('cancelledBy', 'name')
    .populate('supplierDispute.resolvedBy', 'name')
    .lean();
  if (session) q.session(session);
  const pr = await q;
  if (!pr) throw ApiError.notFound('Purchase Return not found');
  return pr;
};

const buyerOf = (pr) => (pr.createdBy && typeof pr.createdBy === 'object' ? pr.createdBy : null);
const adminUrl = (pr) => {
  const base = (process.env.ADMIN_APP_URL || process.env.FRONTEND_URL || '').replace(/\/+$/, '');
  return base ? `${base}/admin/inventory/purchase-return/edit/${pr._id}` : null;
};

// ------------------------------------------------------------------ creation (from the GRN)

/**
 * Create the return for the rejected lines of a GRN being posted (same transaction as the posting).
 * Amounts come from the PO version the supplier had at receipt (GRN poRevision; receiving stays open while a revision is
 * prepared, and its unsent prices never apply to goods already received); each line
 * keeps that taxable rate, GST % and HSN, which every later amount of the return and its debit note is worked out
 * from. The supplier and our company are copied as they are now. Returns null when nothing was rejected.
 */
const createFromGrn = async (grn, po, userId, session) => {
  if (grn.purchaseReturn) return null;
  const rejected = grn.items.map((item, index) => ({ item, index })).filter(({ item }) => (item.rejectedQty || 0) > 0);
  if (!rejected.length) return null;

  const { matchPoLine } = require('./purchaseOrder.service');
  const poLineOfGrn = (item) => po.items[matchPoLine(po, item)] || null; // by line id (R9), never the stale position
  // Money from the PO version the supplier had when the goods came (GRN poRevision): a revision being prepared, or
  // sent after the receipt, never re-prices goods already received (point-in-time rule)
  const { poVersionAt, VERSION_FIELDS } = require('./landedCost');
  const versions = await PurchaseOrder.findById(po._id).select(`items isInterState ${VERSION_FIELDS}`).session(session).lean();
  const priced = versions ? poVersionAt(versions, grn.poRevision) : po;
  const pricedLineOf = (item) => (priced?.items || [])[matchPoLine(priced, item)] || poLineOfGrn(item);
  const isInterState = !!(priced?.isInterState ?? po.isInterState);
  const money = priceReturn(rejected.map(({ item }) => ({ qty: item.rejectedQty, poLine: pricedLineOf(item), fallbackRate: item.rate })), isInterState, await roundOffGst());
  const items = rejected.map(({ item, index }, i) => {
    const poLine = poLineOfGrn(item) || {};
    // Over-receipt tolerance: rejected goods beyond what the PO line still needs (it already has everything it ordered
    // after this receipt) are only taken back. The supplier is never asked to replace them (the PO has no room) and
    // they are never debited or re-ordered (nothing is short); see neededOnPo
    const stillNeeded = Math.max(0, (Number(poLine.quantity) || 0) - (Number(poLine.shortClosedQty) || 0) - (Number(poLine.receivedQty) || 0));
    const excessQty = poLine._id ? round6(Math.max(0, item.rejectedQty - stillNeeded)) : 0;
    return {
      grnItemIndex: index,
      grnItemId: item._id,
      poItemIndex: item.poItemIndex,
      poItemId: item.poItemId || poLine._id,
      itemType: item.itemType,
      item: item.item || undefined,
      itemModel: item.item ? item.itemModel : undefined,
      itemCode: item.itemCode,
      itemName: item.itemName,
      specification: item.specification,
      unit: item.unit,
      rejectedQty: item.rejectedQty,
      returnQty: item.rejectedQty,
      replacedQty: 0,
      excessQty,
      rejectionReason: item.rejectionReason,
      rejectionReasonCode: item.rejectionReasonCode,
      // The GRN line's HSN (copied from the PO line at receipt)
      hsnCode: item.hsnCode || poLine.hsnCode || '',
      ...money.lines[i],
    };
  });
  const master = await mongoose.model('Supplier').findById(grn.supplier?._id || grn.supplier).lean().session(session);

  const [pr] = await PurchaseReturn.create([{
    returnNumber: await PurchaseReturn.generateReturnNumber(session),
    grn: grn._id,
    purchaseOrder: po._id,
    supplier: grn.supplier?._id || grn.supplier,
    supplierSnapshot: supplierSnapshot(master),
    companySnapshot: companySnapshot(),
    returnDate: new Date(),
    // Every rejected unit beyond the order (over-receipt tolerance): an excess return (goods only go back)
    returnType: items.every((it) => it.excessQty >= it.returnQty - 1e-9) ? 'excess' : 'rejection',
    items,
    subtotal: money.subtotal,
    cgstAmount: money.cgstAmount,
    sgstAmount: money.sgstAmount,
    igstAmount: money.igstAmount,
    totalGstAmount: money.totalGstAmount,
    totalAmount: money.totalAmount,
    computedTotals: true,
    isInterState,
    returnStatus: PR.DRAFT,
    disposition: 'return_to_vendor',
    status: 1,
    communicationLog: [{
      type: 'created',
      by: userId,
      detail: `Created from ${grn.grnNumber}: ${qtyText(items)} rejected at QC${items.some((it) => it.excessQty > 0) ? ` · ${qtyText(items.filter((it) => it.excessQty > 0).map((it) => ({ ...it, qty: it.excessQty })))} beyond the order (over-receipt): only taken back, not replaced, debited or re-ordered` : ''}`,
      at: new Date(),
    }],
    createdBy: userId,
    updatedBy: userId,
  }], { session });
  await GRN.updateOne({ _id: grn._id }, { $set: { purchaseReturn: pr._id } }, { session });
  logger.info('Purchase Return created from GRN', { returnNumber: pr.returnNumber, grnNumber: grn.grnNumber, total: pr.totalAmount });
  return pr;
};

// ------------------------------------------------------------------ sending to the supplier

const sendNotice = async (pr, { userId, note }) => {
  const to = supplierEmail(pr.supplier);
  const supplierName = supplierNameOf(pr);
  const { url } = await returnLinks.getOrCreateLink({ returnId: pr._id, supplierId: pr.supplier?._id || pr.supplier, userId });
  const message = templates.returnNotice({ pr, supplierName, url, buyer: buyerOf(pr), note, company: companyOf(pr) });
  const sent = await mailer.sendMail({ to, subject: message.subject, html: message.html, text: message.text, replyTo: process.env.RFQ_REPLY_TO || buyerOf(pr)?.email });
  await PurchaseReturn.collection.updateOne(
    { _id: oid(pr._id) },
    {
      $set: sent.success
        ? { emailTo: to, emailStatus: 'sent', emailError: null, emailSentAt: new Date() }
        : { emailTo: to, emailStatus: 'failed', emailError: sent.error },
      ...(sent.success ? { $inc: { emailCount: 1 } } : {}),
    }
  );
  await log(pr._id, [{ type: sent.success ? 'email_sent' : 'email_failed', by: userId, detail: sent.success ? `Return emailed to ${to}${note ? ` · note: ${note}` : ''}` : `Email to ${to} failed: ${sent.error}` }]);
  return { success: sent.success, error: sent.error, email: to, url };
};

/**
 * Send the return to the supplier: by email (details + link to choose), or "manual" (the buyer shares the
 * link / records the supplier's answer).
 */
const sendToSupplier = async (id, userId, { sendVia = 'email', note } = {}) => {
  const pr = await loadFull(id);
  if (![PR.DRAFT, PR.SUBMITTED].includes(pr.returnStatus)) {
    throw ApiError.badRequest(`${pr.returnNumber} was already sent to the supplier.`);
  }
  if (retestOpen(pr)) throw ApiError.badRequest(`Part of ${pr.returnNumber} is being re-tested in Quality Check. Record the retest result before sending the return.`);
  if (!(pr.items || []).some((i) => (Number(i.returnQty) || 0) > 0)) throw ApiError.badRequest(`Nothing is left to return on ${pr.returnNumber}.`);
  if (sendVia === 'email') {
    const blocker = emailBlocker();
    if (blocker) throw ApiError.badRequest(blocker);
    if (!supplierEmail(pr.supplier)) throw ApiError.badRequest(`${pr.supplier?.supplierName || 'The supplier'} has no email address in the supplier master.`);
  }
  const claimed = await PurchaseReturn.updateOne(
    { _id: pr._id, returnStatus: { $in: [PR.DRAFT, PR.SUBMITTED] }, 'items.retestQty': { $not: { $gt: 0 } }, ...docstatusFilter(DOCSTATUS.DRAFT) },
    { $set: { returnStatus: PR.SENT_TO_VENDOR, docstatus: DOCSTATUS.SUBMITTED, sentToVendorAt: new Date(), sentToVendorBy: userId, updatedBy: userId } }
  );
  if (!claimed.modifiedCount) throw ApiError.conflict(`${pr.returnNumber} was sent in the meantime.`);
  const email = sendVia === 'email' ? await sendNotice(pr, { userId, note }) : null;
  if (!email) await log(pr._id, [{ type: 'email_sent', by: userId, detail: 'Marked as sent; the buyer shares the return with the supplier' }]);
  return { pr: await loadFull(id), email };
};

const resendEmail = async (id, userId) => {
  const pr = await loadFull(id);
  if (pr.returnStatus === PR.DRAFT || pr.returnStatus === PR.CANCELLED) throw ApiError.badRequest('Send the return to the supplier first.');
  const blocker = emailBlocker();
  if (blocker) throw ApiError.badRequest(blocker);
  if (!supplierEmail(pr.supplier)) throw ApiError.badRequest('The supplier has no email address in the supplier master.');
  const sent = await sendNotice(pr, { userId });
  if (!sent.success) throw ApiError.badRequest(`Email failed: ${sent.error}`);
  return sent;
};

const getSupplierLink = async (id, userId) => {
  const pr = await loadFull(id);
  if (pr.returnStatus === PR.DRAFT) throw ApiError.badRequest('Send the return to the supplier first.');
  const { url } = await returnLinks.getOrCreateLink({ returnId: pr._id, supplierId: pr.supplier?._id || pr.supplier, userId });
  return { url };
};

// ------------------------------------------------------------------ replacement rule

// Returns whose quantity is still open on the PO line (no debit note yet, not fully replaced)
const OWING = [...DECIDABLE, PR.REPLACEMENT_PENDING];

/**
 * Replacement rule: REPLACEMENT COUNTS LAST (the rule chosen 2026-10-15). Deliveries on a PO line are taken in
 * the order they were posted. Each delivery (everything received on the GRN line: accepted, rejected, sample)
 * first fills the line's normal quantity (ordered − closed short other than by a return's debit note); only
 * what arrives beyond it is replacement. Inside that replacement part, rejected goods replace nothing; the good
 * ones go to the line's returns raised BEFORE that delivery, oldest first, each up to what it still owes
 * (returnQty − debited). So a lot of the normal balance never closes a return, a rejected replacement leaves the
 * return waiting (its own rejection is a new return), and a later return is replaced only after the earlier one.
 * Cancelled returns owe nothing. Sets item.replacedQty (never lowered) on the PO's open returns without saving
 * them; pr.$locals.before is each return's replaced total before the call.
 */
const allocateReplacements = async (po, session) => {
  const returns = await PurchaseReturn.find({ purchaseOrder: po._id, returnStatus: { $in: OWING }, status: { $ne: 2 } })
    .sort({ createdAt: 1 }).session(session);
  if (!returns.length) return returns;
  const open = new Map(returns.map((pr) => [String(pr._id), pr]));
  returns.forEach((pr) => { pr.$locals.before = round6(pr.items.reduce((t, i) => t + (i.replacedQty || 0), 0)); });
  // Every return of the PO that still counts (replaced / closed ones too: they took replacement goods earlier)
  const all = await PurchaseReturn.find({ purchaseOrder: po._id, returnStatus: { $ne: PR.CANCELLED }, status: { $ne: 2 } })
    .sort({ createdAt: 1 }).session(session);
  const grns = await GRN.find({ purchaseOrder: po._id, grnStatus: 'posted', status: { $ne: 2 } })
    .select('postedAt createdAt items.poItemId items.poItemIndex items.receivedQty items.acceptedQty items.rejectedQty items.sampleDestroyedQty')
    .session(session).lean();

  // PO lines are matched by line id on both sides (GRN lines and return lines), so a revision that reordered the PO
  // lines still pairs each delivery with its own line
  const { matchPoLine } = require('./purchaseOrder.service');
  const lotsOf = new Map(); // PO line index (as the PO is now) -> deliveries in posting order
  grns.forEach((g) => (g.items || []).forEach((it) => {
    const received = Number(it.receivedQty) || ((Number(it.acceptedQty) || 0) + (Number(it.rejectedQty) || 0) + (Number(it.sampleDestroyedQty) || 0));
    if (!(received > 0)) return;
    const index = matchPoLine(po, it);
    if (index === -1) return;
    if (!lotsOf.has(index)) lotsOf.set(index, []);
    lotsOf.get(index).push({ at: new Date(g.postedAt || g.createdAt), received, rejected: Number(it.rejectedQty) || 0 });
  }));
  const entriesOf = new Map(); // PO line index -> return items, oldest return first
  all.forEach((doc) => {
    const pr = open.get(String(doc._id)) || doc;
    pr.items.forEach((item) => {
      const index = poLineIndexOf(po, item);
      if (index === -1) return;
      if (!entriesOf.has(index)) entriesOf.set(index, []);
      entriesOf.get(index).push({ item, raisedAt: new Date(doc.createdAt), isOpen: open.has(String(doc._id)), got: 0 });
    });
  });

  entriesOf.forEach((entries, index) => {
    const line = po.items?.[index];
    if (!line) return;
    const owedOf = (item) => Math.max(0, round6((item.returnQty || 0) - (item.shortClosedQty || 0)));
    // Closed short by a return's debit note or its review scrap is not part of the normal quantity's reduction (it
    // closed rejected goods, not ordered ones still to come)
    const debited = entries.reduce((t, e) => t + (Number(e.item.shortClosedQty) || 0) + (Number(e.item.scrapClosedQty) || 0), 0);
    let normalLeft = Math.max(0, round6((Number(line.quantity) || 0) - Math.max(0, (Number(line.shortClosedQty) || 0) - debited)));
    const lots = (lotsOf.get(index) || []).sort((a, b) => a.at - b.at);
    lots.forEach((lot) => {
      const normalPart = Math.min(lot.received, normalLeft);
      normalLeft = round6(normalLeft - normalPart);
      let good = Math.max(0, round6(lot.received - normalPart - lot.rejected));
      entries.forEach((e) => {
        if (good <= 0 || e.raisedAt >= lot.at) return;
        const take = Math.min(good, round6(owedOf(e.item) - e.got));
        if (take <= 0) return;
        e.got = round6(e.got + take);
        good = round6(good - take);
      });
    });
    // The PO line has everything it ordered (received + closed short): nothing more can be received against it, so a
    // replacement still waited for is not owed any more (e.g. a replacement delivery with its own rejections, made
    // good by a later delivery that the oldest return took)
    // Only for a return that goods actually came after (a PO merely revised down replaces nothing)
    const full = (Number(line.receivedQty) || 0) + (Number(line.shortClosedQty) || 0) >= (Number(line.quantity) || 0) - 1e-9;
    if (full) entries.forEach((e) => { if (e.isOpen && lots.some((lot) => lot.at > e.raisedAt)) e.got = Math.max(e.got, owedOf(e.item)); });
    entries.forEach((e) => { if (e.isOpen && e.got > (e.item.replacedQty || 0)) e.item.replacedQty = e.got; });
  });
  return returns;
};

// ------------------------------------------------------------------ the decision

/** Calendar date (UTC midnight) from "YYYY-MM-DD"; replacement must be today..+180 days (India) */
const promiseDate = (value) => {
  const text = ymd(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw ApiError.badRequest('Enter the date the replacement will arrive');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (text < today) throw ApiError.badRequest('The replacement date cannot be in the past');
  const date = new Date(`${text}T00:00:00.000Z`);
  if (date - new Date(`${today}T00:00:00.000Z`) > MAX_PROMISE_DAYS * 864e5) throw ApiError.badRequest(`The replacement date must be within ${MAX_PROMISE_DAYS} days`);
  return date;
};

/**
 * What a re-order MR line takes from the original MR line: only what describes the item (its master, name, unit,
 * conversion, HSN, size / GSM / finish …). Never that line's own figures or history: its review, the figures frozen
 * at its review (stockAtReview), its Send for RFQ (rfqSendPending / rfqSentAt), its rejections, its substitute
 * sign-off. The re-order MR is reviewed and sent on its own (a copied stockAtReview showed the original's
 * "To RFQ 1,000 at review" on a 350-sheet re-order, MR-2026-0011, 2026-10-29). A kept list, not a dropped one: a line
 * field added later is never copied by accident.
 */
const REORDER_LINE_FIELDS = [
  'itemType', 'item', 'itemModel', 'itemCode', 'itemName', 'conversionFactor', 'stockUom', 'hsnCode', 'specification',
  'size', 'length', 'width', 'gsm', 'paperType', 'finish', 'color', 'colour', 'packing', 'plateType', 'filmType',
  'description', 'noOfColours', 'unit',
];
const reorderLineCopy = (line) => Object.fromEntries(REORDER_LINE_FIELDS.filter((f) => line[f] !== undefined).map((f) => [f, line[f]]));

/**
 * Urgent MR (already approved) for quantities that will not come from this supplier any more.
 * It is a re-order: the full quantity is bought again whatever is in stock (the goods in stock belong to the
 * original requisition), linked to that requisition and to the return.
 */
const createUrgentRequisition = async (pr, po, lines, actorId, session) => {
  // The MR that hands the quantity over: the PO's own MR, or on a line combining several MRs the one whose part
  // the debit note cut (the line is filled oldest MR first, so a cut comes off the newest MR). recomputeMrPoQty
  // counts the same quantity as handed over by that MR, so the two always agree.
  const firstItem = lines[0]?.item;
  const firstLine = (firstItem && poLineOf(po, firstItem)) || {};
  const qty = Number(firstLine.quantity) || 0;
  const closed = Number(firstLine.shortClosedQty) || 0;
  const before = mrLinks.sharesOfLine(po, firstLine, Math.max(0, qty - closed + (Number(lines[0]?.qty) || 0)));
  const after = mrLinks.sharesOfLine(po, firstLine, Math.max(0, qty - closed));
  const loser = before.map((share, i) => ({ share, cut: share.qty - (after[i]?.qty || 0) })).sort((a, b) => b.cut - a.cut)[0];
  const parentId = (loser && loser.cut > 0 ? loser.share.mrId : before[0]?.mrId) || mrLinks.idOf(po.materialRequisition);
  const parent = parentId ? await MaterialRequisition.findById(parentId).session(session).lean() : null;
  const now = new Date();
  const inThreeDays = new Date(`${new Date(now.getTime() + 3 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}T00:00:00.000Z`);
  const requiredDate = parent?.requiredDate && new Date(parent.requiredDate) > now ? parent.requiredDate : inThreeDays;
  const materialRequisitionService = require('./materialRequisition.service');
  const items = lines.map(({ item, qty }) => {
    const poLine = poLineOf(po, item) || {};
    // The original MR line, by the PO line's mrItemId (else its index / master item)
    const share = mrLinks.sharesOfLine(po, poLine).find((sh) => sh.mrId === mrLinks.idOf(parent?._id));
    const linked = share ? mrLinks.lineForShare(poLine, share) : poLine;
    const parentIndex = parent && (linked.mrItemId || Number.isInteger(linked.mrItemIndex)) ? materialRequisitionService.matchMrLine(parent, linked) : -1;
    const parentLine = parentIndex !== -1 ? parent.items[parentIndex] : null;
    const copy = parentLine ? reorderLineCopy(parentLine) : {};
    return {
      ...copy,
      itemType: item.itemType,
      item: item.item || copy.item,
      itemModel: item.item ? item.itemModel : copy.itemModel,
      itemName: copy.itemName || item.itemName,
      unit: item.unit,
      // In the PO's unit with the PO line's factor (0.4 Ream = 200 Sheets): the original line's own factor (Sheets: 1)
      // would make the re-order cover only 0.4 Sheets of it, and the 200 Sheets would be bought twice
      ...(Number(poLine.conversionFactor) > 0 ? { conversionFactor: Number(poLine.conversionFactor) } : {}),
      quantity: qty,
      issuedQty: 0,
      poQty: 0,
      // The new PO is checked against this rate (reorder_price_tolerance_percent)
      referenceRate: Number(poLine.rate) || undefined,
      remarks: `Re-order: rejected at QC (${pr.returnNumber}), supplier settled by debit note`,
    };
  });
  // A re-order of a supplementary MR points at the Job Card's main MR; a re-order of a RE-ORDER MR points at that
  // re-order MR (its PO line was cut, so its own plan must see the cover; pointing at the main MR would leave the
  // re-order MR asking for the same quantity again)
  const rootId = parent ? (parent.mrType === 'supplementary' && !parent.isReorder && parent.parentRequisition ? parent.parentRequisition : parent._id) : undefined;
  // The need was approved on the original MR (same item, same quantity, same job): approved at once unless
  // the setting reorder_mr_auto_approve is off, then it waits for the normal MR approval
  // Off by default: the re-order goes to Review like any MR (the setting turns on automatic approval)
  const autoSetting = await InventorySettings.findOne({ settingKey: 'reorder_mr_auto_approve', status: { $ne: STATUS.DELETED } }).session(session).lean();
  const autoApprove = !!autoSetting && (autoSetting.settingValue === true || autoSetting.settingValue === 'true');
  const comment = `Approved automatically: re-order of goods rejected in ${pr.returnNumber} (supplier chose a debit note)`;
  const approval = autoApprove
    ? {
      mrStatus: MR_STATUS.APPROVED,
      docstatus: DOCSTATUS.SUBMITTED,
      approvedAt: now,
      approvedBy: actorId,
      approvalComment: comment,
      reviewHistory: [{ action: 'approved', comment, by: actorId, at: now }],
    }
    : {
      mrStatus: MR_STATUS.PENDING_APPROVAL,
      docstatus: DOCSTATUS.DRAFT,
    };
  // One line per item (the MR rule, 2026-10-26): lines of the same item are added up
  const reorderItems = require('./mrDuplicateLines').mergeDuplicateLines(items);
  const [mr] = await MaterialRequisition.create([{
    requisitionNo: await MaterialRequisition.generateRequisitionNo(session),
    requestedBy: parent?.requestedBy || actorId,
    department: parent?.department,
    requestingDepartment: parent?.requestingDepartment,
    customerName: parent?.customerName,
    requiredDate,
    urgencyLevel: 'critical',
    // Same job as the original requisition (the re-ordered goods are for that Job Card)
    jobCard: parent?.jobCard || undefined,
    items: reorderItems,
    remarks: `Urgent re-order for ${pr.returnNumber} (PO ${po.poNumber}${parent ? `, original ${parent.requisitionNo}` : ''}). Buy from another supplier.`,
    ...approval,
    submittedAt: now,
    isReorder: true,
    // Extra on purpose: replaces goods the supplier did not deliver acceptably (outside the Job Card paper limit)
    mrType: 'supplementary',
    supplementaryReason: { category: 'reorder', text: `Re-order: rejected at QC (${pr.returnNumber}), settled by debit note` },
    parentRequisition: rootId,
    sourcePurchaseReturn: pr._id,
    status: 1,
    createdBy: actorId,
    updatedBy: actorId,
  }], { session });
  return { mr, parentId };
};

/**
 * Once the debit note is on the return, the PO's MRs are counted again: the debited quantity is handed over to
 * the urgent re-order MR (no longer on order, no longer needed by the original MR), so the original MR can
 * complete when the rest is issued.
 */
const handOverToReorder = async (pr, session) => {
  const po = await PurchaseOrder.findById(pr.purchaseOrder._id || pr.purchaseOrder).select('materialRequisition materialRequisitions items.sources').session(session).lean();
  if (po) await require('./purchaseOrder.service').recomputeMrsOf(po, session);
};

/** GST % of recovered charges on a debit note (setting; 0 = not creditable) */
const recoveredChargesGst = async (session = null) => Math.min(100, Math.max(0, numberSetting(await InventorySettings.findOne({ settingKey: 'debit_note_recovered_charges_gst_percent', status: { $ne: STATUS.DELETED } }).select('settingValue').session(session).lean(), 0)));

/**
 * Debit note for the given lines; closes those quantities short on the PO (the reason written on the PO) and raises
 * the urgent MR for what was closed. Refused while a goods receipt of the same line is still in progress.
 * @param {Array} lines - [{ item (return line), qty }]: only what the PO line still needs (neededOnPo)
 */
const settleByDebitNote = async (pr, lines, actorId, session, recoveredCharges = null, { via = 'staff' } = {}) => {
  const po = await PurchaseOrder.findById(pr.purchaseOrder._id || pr.purchaseOrder).session(session);
  await assertNoReceiptInProgress(pr, po, lines, session, via);
  const roundOff = await roundOffGst();
  // Goods: at the figures the return line kept from the receipt (taxable rate per unit, GST %, HSN), never the PO
  // as it is now: a revision after the receipt does not change what the rejected goods cost, nor the amount the
  // supplier saw on its return page and accepted. Recovered charges (freight / unloading paid on the rejected goods,
  // the supplier's fault): their own lines at the setting's GST % (0 = not creditable)
  const chargeGst = await recoveredChargesGst(session);
  const charges = [
    ['Inward freight on rejected goods', Number(recoveredCharges?.freight) || 0],
    ['Unloading / handling on rejected goods', Number(recoveredCharges?.unloading) || 0],
  ].filter(([, amount]) => amount > 0).map(([description, amount]) => ({ description, amount: round2(amount) }));
  const money = priceStoredReturn(lines, !!pr.isInterState, roundOff);
  const { priceTaxableLines } = require('./gstEngine');
  const all = priceTaxableLines(
    [...money.lines.map((l) => ({ amount: l.amount, gstPercent: l.gstPercent })), ...charges.map((c) => ({ amount: c.amount, gstPercent: chargeGst }))],
    { isInterState: !!pr.isInterState, roundOff }
  );
  // The supplier (as now: the day the debit note is raised) and our company, kept on the debit note
  const master = await mongoose.model('Supplier').findById(pr.supplier?._id || pr.supplier).lean().session(session);

  const [dn] = await DebitNote.create([{
    debitNoteNumber: await DebitNote.generateDebitNoteNumber(session),
    purchaseReturn: pr._id,
    supplier: pr.supplier._id || pr.supplier,
    supplierSnapshot: supplierSnapshot(master),
    companySnapshot: companySnapshot(),
    purchaseOrder: po._id,
    grn: pr.grn?._id || pr.grn,
    debitNoteDate: new Date(),
    debitNoteType: 'goods_return',
    items: [
      ...lines.map(({ item, qty }, i) => ({
        description: `${item.itemName} (rejected: ${templates.reasonText(item)})`,
        quantity: qty,
        unit: item.unit,
        hsnCode: item.hsnCode || '',
        // rate / GST % / amount at the return line's receipt figures
        ...money.lines[i],
        cgstAmount: all.lines[i].cgstAmount,
        sgstAmount: all.lines[i].sgstAmount,
        igstAmount: all.lines[i].igstAmount,
      })),
      ...charges.map((c, j) => ({
        description: c.description,
        quantity: 1,
        unit: 'Nos',
        hsnCode: '',
        rate: c.amount,
        amount: c.amount,
        gstPercent: chargeGst,
        cgstAmount: all.lines[lines.length + j].cgstAmount,
        sgstAmount: all.lines[lines.length + j].sgstAmount,
        igstAmount: all.lines[lines.length + j].igstAmount,
      })),
    ],
    subtotal: all.subtotal,
    cgstAmount: all.cgstAmount,
    sgstAmount: all.sgstAmount,
    igstAmount: all.igstAmount,
    totalGstAmount: all.totalGstAmount,
    totalAmount: all.totalAmount,
    pendingAmount: all.totalAmount,
    settledAmount: 0,
    computedTotals: true,
    isInterState: !!pr.isInterState,
    // The supplier agreed to it when choosing the debit note
    debitNoteStatus: DEBIT_NOTE_STATUS.ACCEPTED,
    docstatus: DOCSTATUS.SUBMITTED,
    vendorAcknowledgedAt: new Date(),
    status: 1,
    createdBy: actorId,
    updatedBy: actorId,
  }], { session });

  // The PO stops waiting for these quantities; each return line remembers exactly what it closed short
  const closedByLine = new Map();
  const closedLines = [];
  lines.forEach(({ item, qty }) => {
    const line = poLineOf(po, item);
    if (!line) return;
    const open = Math.max(0, line.quantity - (line.receivedQty || 0) - (line.shortClosedQty || 0));
    const close = round6(Math.min(qty, open));
    line.shortClosedQty = round6((line.shortClosedQty || 0) + close);
    closedByLine.set(String(item._id), close);
    if (close > 0) closedLines.push({ item, qty: close });
  });
  if (closedByLine.size) {
    await PurchaseReturn.updateOne({ _id: pr._id }, {
      $set: Object.fromEntries([...closedByLine].map(([lineId, close]) => [`items.$[l${lineId.slice(-6)}].shortClosedQty`, close])),
    }, { session, arrayFilters: [...closedByLine.keys()].map((lineId) => ({ [`l${lineId.slice(-6)}._id`]: new mongoose.Types.ObjectId(lineId) })) });
  }
  if ([PO_STATUS.PARTIALLY_RECEIVED, PO_STATUS.SENT_TO_VENDOR, PO_STATUS.ACKNOWLEDGED].includes(po.poStatus) && po.isFullyReceived) {
    po.poStatus = require('./purchaseOrder.service').settledStatus(po);
  }

  // A NEW requisition for the shortage (global-ERP rule): the original MR and the old RFQ are not edited. The old
  // RFQ stays as it was (history); the new MR finds it through the debit note's PO, and its new RFQ can carry the
  // other suppliers' quotes over from it. Only for what the PO line actually stopped waiting for (closed short):
  // nothing closed = nothing short, nothing to buy again
  const mr = closedLines.length ? (await createUrgentRequisition(pr, po, closedLines, actorId, session)).mr : null;
  // Why the line was closed short, on the PO where a manual short close writes its reason
  if (closedLines.length) {
    appendPoRemark(po, `Closed short: ${qtyText(closedLines.map((l) => ({ ...l.item, qty: l.qty })))} (debit note ${dn.debitNoteNumber} on ${pr.returnNumber}: rejected at QC${mr ? `, re-ordered on ${mr.requisitionNo}` : ''})`);
  }
  po.updatedBy = actorId;
  await po.save({ session });
  // The PO line may now have everything it ordered: older returns still waiting on it are owed nothing more (4b)
  await saveReplacementCounts(po, actorId, session, { why: `${pr.returnNumber} settled by debit note ${dn.debitNoteNumber}` });
  return { dn, mr, money: all };
};

/** One more line in the PO's remarks (the reason of a short close, as purchaseOrder.shortClose writes it) */
const appendPoRemark = (po, note) => { po.remarks = po.remarks ? `${po.remarks}\n${note}` : note; };

/**
 * Goods receipts of the PO not posted yet (at the gate / in Quality Check) on the lines a debit note would close.
 * Refused rather than debited: such a receipt is usually the replacement itself; once it posts, its good goods count
 * as replaced (and are not debited), and closing the line now would leave it unable to post (the PO would have no
 * room for goods the supplier did deliver, while the debit note asks the money back for them).
 */
const assertNoReceiptInProgress = async (pr, po, lines, session, via) => {
  const open = await require('./purchaseOrder.service').openGrnQtyByLine(po, session);
  const blocked = lines.map(({ item, qty }) => {
    const line = poLineOf(po, item);
    const inGrns = line ? open.byLine.get(String(line._id)) || 0 : 0;
    if (!(inGrns > 0)) return null;
    const room = Math.max(0, line.quantity - (line.receivedQty || 0) - (line.shortClosedQty || 0) - inGrns);
    return qty > room + 1e-9 ? `${(open.numbers.get(String(line._id)) || []).join(', ')} (${inGrns} ${item.unit} ${item.itemName})` : null;
  }).filter(Boolean);
  if (!blocked.length) return;
  throw ApiError.badRequest(via === 'supplier_link'
    ? 'Your delivery for this order is still being checked at our store. Please choose once the check is done, or contact the buyer.'
    : `${blocked.join(', ')} ${blocked.length > 1 ? 'are' : 'is'} still being received / in Quality Check on ${poLabel(po)}. Post it first (good goods there count as the replacement and are not debited) or cancel it, then raise the debit note for what is still missing on ${pr.returnNumber}.`);
};

/**
 * Of what a return still owes per line, the part its PO line still waits for (ordered − received − closed short).
 * The rest is beyond the order (rejected from an over-receipt within the tolerance, or the line was completed in
 * the meantime): it is only taken back. It cannot be replaced (the PO has no room for it), it is not debited (it
 * was never part of what we pay for) and it is not re-ordered (nothing is short). Lines of the same PO line share
 * its open quantity.
 * @returns {Array<{ item, qty, excess }>} qty = still needed on the PO
 */
const neededOnPo = (po, owedLines) => {
  const left = new Map();
  return owedLines.map(({ item, qty }) => {
    const line = poLineOf(po, item);
    if (!line) return { item, qty, excess: 0 };
    const key = String(line._id);
    if (!left.has(key)) left.set(key, Math.max(0, round6(line.quantity - (line.receivedQty || 0) - (line.shortClosedQty || 0))));
    const needed = round6(Math.min(qty, left.get(key)));
    left.set(key, round6(left.get(key) - needed));
    return { item, qty: needed, excess: round6(qty - needed) };
  });
};

/**
 * Proposed charge recovery for the rejected goods: the PO's freight shared in proportion to the rejected
 * quantity of each line (unloading is not on the PO, so 0 unless typed). Shown to the buyer, editable.
 */
const proposedRecoveredCharges = (pr, po, lines) => {
  const freight = Number(po?.freightCharges) || 0;
  if (!freight || !lines.length) return { freight: 0, unloading: 0 };
  const share = lines.reduce((t, { item, qty }) => {
    const poLine = poLineOf(po, item);
    const ordered = Number(poLine?.quantity) || 0;
    return t + (ordered > 0 ? qty / ordered : 0);
  }, 0) / Math.max(1, new Set(lines.map(({ item }) => poLineIndexOf(po, item))).size);
  return { freight: round2(freight * share), unloading: 0 };
};

/**
 * What a debit note recorded now would be raised at for the goods (the decision dialog shows it): the quantity
 * still owed (to return − replaced, only what the PO line still waits for), at the return lines' receipt figures,
 * the same calculation as settleByDebitNote. Recovered charges come on top: their own lines at chargesGstPercent,
 * priced together with `lines` by the GST engine (isInterState, roundOff), as the debit note will be.
 * @returns {{ quantity, lines: Array<{ amount, gstPercent }>, subtotal, totalGstAmount, totalAmount, chargesGstPercent, isInterState, roundOff }}
 */
const debitNotePreview = async (pr, po) => {
  const owed = (pr.items || []).map((item) => ({ item, qty: round6(Math.max(0, (item.returnQty || 0) - (item.replacedQty || 0))) })).filter((l) => l.qty > 0);
  const lines = (po ? neededOnPo(po, owed) : owed).filter((l) => l.qty > 0);
  const roundOff = await roundOffGst();
  const money = priceStoredReturn(lines, !!pr.isInterState, roundOff);
  return {
    quantity: round6(lines.reduce((t, l) => t + l.qty, 0)),
    lines: money.lines.map((l) => ({ amount: l.amount, gstPercent: l.gstPercent })),
    subtotal: money.subtotal,
    totalGstAmount: money.totalGstAmount,
    totalAmount: money.totalAmount,
    chargesGstPercent: await recoveredChargesGst(),
    isInterState: !!pr.isInterState,
    roundOff: !!roundOff,
  };
};

/**
 * Record the supplier's decision (from its page, or by staff when it answered by phone).
 * @param {Object} data - { type: 'replacement'|'debit_note', promisedDate?, remarks?, byName? }
 * @param {Object} ctx - { via: 'supplier_link'|'staff', userId? }
 */
const recordDecision = async (id, data, { via, userId }) => {
  const type = data.type;
  if (!['replacement', 'debit_note'].includes(type)) throw ApiError.badRequest('Choose replacement or debit note');
  const promised = type === 'replacement' ? promiseDate(data.promisedDate) : null;
  const remarks = String(data.remarks || '').trim().slice(0, 500) || undefined;
  const byName = String(data.byName || '').trim().slice(0, 100) || undefined;
  // Charges recovered on the debit note: only staff decide that (the supplier's page never adds them)
  const recovered = type === 'debit_note' && via === 'staff' && data.recoveredCharges
    ? { freight: Math.max(0, Number(data.recoveredCharges.freight) || 0), unloading: Math.max(0, Number(data.recoveredCharges.unloading) || 0) }
    : null;

  const outcome = await withTransaction(async (session) => {
    const pr = await loadFull(id, session);
    if (retestOpen(pr)) throw ApiError.badRequest(`Part of ${pr.returnNumber} is being re-tested in Quality Check. ${via === 'supplier_link' ? 'Please wait for the buyer.' : 'Record the retest result before the decision.'}`);
    if (via === 'supplier_link' && !SENT.includes(pr.returnStatus)) {
      throw ApiError.badRequest(pr.decision?.type ? 'You have already answered for this return.' : 'This return is not open for an answer.');
    }
    const actorId = userId || buyerOf(pr)?._id || pr.createdBy;
    const now = new Date();

    // Goods the supplier already re-sent beyond the PO's normal balance count as replaced: only the rest is
    // still owed (and debited, for a debit note). Nothing owed = the return is already complete.
    const po = await PurchaseOrder.findById(pr.purchaseOrder._id || pr.purchaseOrder).session(session);
    // A PO on hold receives nothing: a replacement could not be received (the supplier was told not to dispatch)
    if (type === 'replacement' && po?.hold?.active) {
      throw ApiError.badRequest(via === 'supplier_link' ? 'The buyer has put this order on hold. Please wait before sending a replacement.' : `${po.poNumber} is on hold; a replacement cannot be received. Resume the PO, or choose a debit note.`);
    }
    if (type === 'replacement' && po && po.poStatus === PO_STATUS.CANCELLED) {
      throw ApiError.badRequest(`${po.poNumber} is cancelled, so replacement goods cannot be received against it. Choose a debit note instead.`);
    }
    const mine = po ? (await allocateReplacements(po, session)).find((r) => String(r._id) === String(pr._id)) : null;
    const replacedQty = pr.items.map((item, i) => (mine ? mine.items[i]?.replacedQty || 0 : item.replacedQty || 0));
    const stillOwed = pr.items
      .map((item, i) => ({ item, qty: round6(Math.max(0, (item.returnQty || 0) - replacedQty[i])) }))
      .filter((l) => l.qty > 0);
    const alreadyReplaced = stillOwed.length === 0;
    // Only what the PO line still waits for is replaced / debited; goods beyond the order only go back (#5)
    const split = po ? neededOnPo(po, stillOwed) : stillOwed.map((l) => ({ ...l, excess: 0 }));
    const owedLines = split.filter((l) => l.qty > 0);
    const excessLines = split.filter((l) => l.excess > 0);
    const excessOnly = !alreadyReplaced && owedLines.length === 0;
    const totalReplaced = round6(replacedQty.reduce((s, q) => s + q, 0));
    const nextStatus = alreadyReplaced ? PR.REPLACEMENT_RECEIVED
      : excessOnly ? PR.CLOSED
        : type === 'replacement' ? PR.REPLACEMENT_PENDING : PR.DEBIT_NOTE_RAISED;

    const claimed = await PurchaseReturn.updateOne(
      { _id: pr._id, returnStatus: { $in: DECIDABLE }, 'decision.type': { $in: [null] }, 'items.retestQty': { $not: { $gt: 0 } }, ...docstatusFilter([DOCSTATUS.DRAFT, DOCSTATUS.SUBMITTED]) },
      {
        $set: {
          decision: { type, at: now, via, by: via === 'staff' ? userId : undefined, byName, promisedDate: promised || undefined, remarks },
          returnStatus: nextStatus,
          docstatus: DOCSTATUS.SUBMITTED,
          ...(excessOnly
            ? { returnType: 'excess', dispositionRemarks: 'Beyond the order: the goods only go back (nothing to replace, debit or re-order)' }
            : { resolutionType: type === 'replacement' || alreadyReplaced ? 'replacement' : 'credit_note' }),
          resolutionDate: now,
          // Expected back: what was replaced so far + what the PO line still needs (goods beyond the order never come)
          'replacement.expectedQty': type === 'replacement' || alreadyReplaced ? round6(totalReplaced + (type === 'replacement' ? owedLines.reduce((s, l) => s + l.qty, 0) : 0)) : 0,
          'replacement.receivedQty': totalReplaced,
          ...Object.fromEntries(replacedQty.map((q, i) => [`items.${i}.replacedQty`, q])),
          ...(alreadyReplaced ? { 'replacement.receivedAt': now } : {}),
          ...(alreadyReplaced || excessOnly ? { closedAt: now, closedBy: actorId } : {}),
          ...(pr.returnStatus === PR.DRAFT ? { sentToVendorAt: now, sentToVendorBy: userId } : {}),
          updatedBy: actorId,
        },
      },
      { session }
    );
    if (!claimed.modifiedCount) {
      throw ApiError.conflict(pr.decision?.type ? `${pr.returnNumber} already has a decision.` : `${pr.returnNumber} cannot take a decision now.`);
    }

    let settled = null;
    if (type === 'debit_note' && owedLines.length) {
      // Only what is still owed: goods already re-sent are neither debited nor re-ordered
      settled = await settleByDebitNote(pr, owedLines, actorId, session, recovered, { via });
      await PurchaseReturn.updateOne({ _id: pr._id }, { $set: { debitNote: settled.dn._id, ...(settled.mr ? { urgentRequisition: settled.mr._id } : {}), ...(recovered ? { 'decision.recoveredCharges': recovered } : {}) } }, { session });
      await handOverToReorder(pr, session);
    }
    const who = via === 'staff' ? 'recorded by staff' : `by ${byName || supplierOf(pr).name || 'the supplier'}`;
    const replacedNote = totalReplaced > 0 ? ` · ${totalReplaced} already re-delivered` : '';
    const excessNote = excessLines.length ? ` · ${qtyText(excessLines.map((l) => ({ ...l.item, qty: l.excess })))} beyond the order: only taken back` : '';
    let detail;
    if (alreadyReplaced) {
      detail = `${type === 'replacement' ? 'Replacement' : 'Debit note'} chosen (${who}), but the supplier already re-delivered everything: return complete, no debit note needed${remarks ? ` · ${remarks}` : ''}`;
    } else if (excessOnly) {
      detail = `${type === 'replacement' ? 'Replacement' : 'Debit note'} chosen (${who}), but ${poLabel(po)} already has everything it ordered: the rejected goods (${qtyText(excessLines.map((l) => ({ ...l.item, qty: l.excess })))}) only go back; nothing is replaced, debited or re-ordered${remarks ? ` · ${remarks}` : ''}`;
    } else if (type === 'replacement') {
      detail = `Replacement by ${DAY.format(promised)} (${who})${replacedNote}${excessNote}${remarks ? ` · ${remarks}` : ''}`;
    } else {
      detail = `Debit note ${settled.dn.debitNoteNumber} for ${qtyText(owedLines.map((l) => ({ ...l.item, qty: l.qty })))} (${inr(settled.dn.totalAmount)}, ${who})${replacedNote}${excessNote}${settled.mr ? `; urgent ${settled.mr.requisitionNo} raised` : ''}${remarks ? ` · ${remarks}` : ''}`;
    }
    await log(pr._id, [{
      type: 'decision',
      by: via === 'staff' ? userId : undefined,
      byName: via === 'supplier_link' ? (byName || supplierOf(pr).name || undefined) : undefined,
      detail,
    }], session);
    return { prId: pr._id, settled, lines: owedLines };
  });

  // Emails after the decision is saved
  const pr = await loadFull(outcome.prId);
  const supplierName = supplierNameOf(pr);
  const buyer = buyerOf(pr);
  const alertTo = process.env.BUYER_ALERT_TO || buyer?.email;
  if (mailer.isEmailConfigured()) {
    if (alertTo && via === 'supplier_link') {
      const m = templates.buyerDecisionAlert({ pr, supplierName, adminUrl: adminUrl(pr), company: companyOf(pr) });
      mailer.sendMail({ to: alertTo, subject: m.subject, html: m.html, text: m.text }).catch(() => {});
    }
    if (outcome.settled && supplierEmail(pr.supplier)) {
      const dn = outcome.settled.dn;
      const prForMail = { ...pr, items: mailLines(outcome.lines, outcome.settled.money), subtotal: dn.subtotal, cgstAmount: dn.cgstAmount, sgstAmount: dn.sgstAmount, igstAmount: dn.igstAmount, totalAmount: dn.totalAmount };
      // The debit note's own copies (supplier / company as on the day it was raised)
      const m = templates.debitNoteNotice({ pr: prForMail, dn, supplierName: supplierOf(dn).name || supplierName, buyer, company: companyOf(dn) });
      const sent = await mailer.sendMail({ to: supplierEmail(pr.supplier), subject: m.subject, html: m.html, text: m.text, replyTo: process.env.RFQ_REPLY_TO || buyer?.email });
      await log(pr._id, [{ type: sent.success ? 'email_sent' : 'email_failed', detail: sent.success ? `Debit note ${dn.debitNoteNumber} emailed to ${supplierEmail(pr.supplier)}` : `Debit note email failed: ${sent.error}` }]);
    }
  }
  logger.info('Purchase Return decision recorded', { returnNumber: pr.returnNumber, type, via });
  return pr;
};

/**
 * A replacement that is late (or will not come): settle what is still missing by debit note instead.
 */
const switchToDebitNote = async (id, userId, reason) => {
  const text = String(reason || '').trim();
  if (text.length < 5) throw ApiError.badRequest('Give the reason (at least 5 characters)');
  const outcome = await withTransaction(async (session) => {
    const pr = await loadFull(id, session);
    if (pr.returnStatus === PR.REPLACEMENT_RECEIVED) throw ApiError.badRequest(`${pr.returnNumber}: everything was already replaced (nothing is owed on it).`);
    if (pr.returnStatus !== PR.REPLACEMENT_PENDING) throw ApiError.badRequest(`${pr.returnNumber} is not waiting for a replacement.`);
    // Recount first (as the decision does): goods that came since are replaced, not debited
    const po = await PurchaseOrder.findById(pr.purchaseOrder._id || pr.purchaseOrder).session(session);
    const mine = po ? (await allocateReplacements(po, session)).find((r) => String(r._id) === String(pr._id)) : null;
    if (mine) pr.items.forEach((item, i) => { item.replacedQty = Math.max(item.replacedQty || 0, mine.items[i]?.replacedQty || 0); });
    const owed = pr.items.map((item) => ({ item, qty: round6((item.returnQty || 0) - (item.replacedQty || 0)) })).filter((l) => l.qty > 0);
    if (!owed.length) throw ApiError.badRequest('Everything was already replaced.');
    // Goods beyond the order are not debited or re-ordered (#5): only what the PO line still waits for
    const lines = (po ? neededOnPo(po, owed) : owed).filter((l) => l.qty > 0);
    if (!lines.length) throw ApiError.badRequest(`${po ? poLabel(po) : 'The PO'} already has everything it ordered: nothing is missing to debit on ${pr.returnNumber}. Its rejected goods only go back to the supplier.`);
    const now = new Date();
    const claimed = await PurchaseReturn.updateOne(
      { _id: pr._id, returnStatus: PR.REPLACEMENT_PENDING },
      {
        $push: { decisionHistory: { ...pr.decision, replacedBecause: text, replacedBy: userId, replacedAt: now } },
        $set: {
          decision: { type: 'debit_note', at: now, via: 'staff', by: userId, remarks: text },
          returnStatus: PR.DEBIT_NOTE_RAISED,
          resolutionType: 'credit_note',
          resolutionDate: now,
          updatedBy: userId,
        },
      },
      { session }
    );
    if (!claimed.modifiedCount) throw ApiError.conflict(`${pr.returnNumber} changed in the meantime.`);
    const settled = await settleByDebitNote(pr, lines, userId, session);
    await PurchaseReturn.updateOne({ _id: pr._id }, { $set: { debitNote: settled.dn._id, ...(settled.mr ? { urgentRequisition: settled.mr._id } : {}) } }, { session });
    await handOverToReorder(pr, session);
    await log(pr._id, [{ type: 'decision_changed', by: userId, detail: `Replacement switched to debit note ${settled.dn.debitNoteNumber} for ${qtyText(lines.map((l) => ({ ...l.item, qty: l.qty })))} (${inr(settled.dn.totalAmount)}): ${text}${settled.mr ? `; urgent ${settled.mr.requisitionNo} raised` : ''}` }], session);
    return { prId: pr._id, settled, lines };
  });
  const pr = await loadFull(outcome.prId);
  if (mailer.isEmailConfigured() && supplierEmail(pr.supplier)) {
    const dn = outcome.settled.dn;
    const m = templates.debitNoteNotice({ pr: { ...pr, items: mailLines(outcome.lines, outcome.settled.money), subtotal: dn.subtotal, cgstAmount: dn.cgstAmount, sgstAmount: dn.sgstAmount, igstAmount: dn.igstAmount, totalAmount: dn.totalAmount }, dn, supplierName: supplierOf(dn).name || supplierNameOf(pr), buyer: buyerOf(pr), company: companyOf(dn) });
    const sent = await mailer.sendMail({ to: supplierEmail(pr.supplier), subject: m.subject, html: m.html, text: m.text, replyTo: process.env.RFQ_REPLY_TO || buyerOf(pr)?.email });
    await log(pr._id, [{ type: sent.success ? 'email_sent' : 'email_failed', by: userId, detail: sent.success ? `Debit note ${dn.debitNoteNumber} emailed to ${supplierEmail(pr.supplier)}` : `Debit note email failed: ${sent.error}` }]);
  }
  return pr;
};

// ------------------------------------------------------------------ replacement goods

/**
 * A GRN for the same PO was posted (PO received quantities and its own return already saved): recount what
 * the open returns of that PO have been replaced with, by the rule in allocateReplacements. A return waiting
 * for its replacement closes once everything came. Same transaction as the posting.
 */
const applyReplacementReceipts = async (grn, userId, session) => {
  const po = await PurchaseOrder.findById(grn.purchaseOrder?._id || grn.purchaseOrder).session(session);
  if (!po) return [];
  return saveReplacementCounts(po, userId, session, { grn });
};

/**
 * Recount the PO's open returns (allocateReplacements) and save those that changed: a return waiting for its
 * replacement closes once everything came, or once its PO line has everything it ordered (e.g. after a debit note on
 * a later return closed the rest short). cause: { grn } (a receipt was posted) or { why } (a debit note closed a line).
 */
const saveReplacementCounts = async (po, userId, session, { grn = null, why = '' } = {}) => {
  const returns = await allocateReplacements(po, session);
  const touched = [];
  for (const pr of returns) {
    const received = round6(pr.items.reduce((s, i) => s + (i.replacedQty || 0), 0));
    if (received <= pr.$locals.before + 1e-9) continue;
    const total = round6(pr.items.reduce((s, i) => s + (i.returnQty || 0), 0));
    const waiting = pr.returnStatus === PR.REPLACEMENT_PENDING;
    const done = pr.items.every((i) => (i.replacedQty || 0) >= (i.returnQty || 0));
    pr.replacement.receivedQty = received;
    if (grn && !pr.replacement.grns.some((g) => String(g) === String(grn._id))) pr.replacement.grns.push(grn._id);
    if (waiting && done) {
      pr.returnStatus = PR.REPLACEMENT_RECEIVED;
      pr.replacement.receivedAt = new Date();
      pr.closedAt = new Date();
      pr.closedBy = userId;
    }
    pr.updatedBy = userId;
    // eslint-disable-next-line no-await-in-loop
    await pr.save({ session });
    const source = grn ? grn.grnNumber : why;
    // eslint-disable-next-line no-await-in-loop
    await log(pr._id, [{
      type: 'replacement_received',
      by: userId,
      detail: waiting
        ? `${source}: ${received} of ${pr.replacement.expectedQty || total} replaced${done ? ` · return complete${grn ? '' : ` (${poLabel(po)} has everything it ordered, nothing more is owed)`}` : ''}`
        : `${source}: the supplier re-delivered ${received} of ${total} before answering`,
    }], session);
    touched.push(pr.returnNumber);
  }
  return touched;
};

/** Remind the supplier of a replacement due or late */
const remindReplacement = async (id, userId) => {
  const pr = await loadFull(id);
  if (pr.returnStatus !== PR.REPLACEMENT_PENDING) throw ApiError.badRequest(`${pr.returnNumber} is not waiting for a replacement.`);
  const heldPo = await PurchaseOrder.findById(pr.purchaseOrder?._id || pr.purchaseOrder).select('poNumber hold').lean();
  if (heldPo?.hold?.active) throw ApiError.badRequest(`${heldPo.poNumber} is on hold: the supplier is not asked for the replacement until it is resumed.`);
  if (pr.replacement?.lastReminderAt && Date.now() - new Date(pr.replacement.lastReminderAt) < REMINDER_GAP_MS) {
    throw ApiError.badRequest('A reminder was sent a few minutes ago.');
  }
  const blocker = emailBlocker();
  if (blocker) throw ApiError.badRequest(blocker);
  const to = supplierEmail(pr.supplier);
  if (!to) throw ApiError.badRequest('The supplier has no email address in the supplier master.');
  const { url } = await returnLinks.getOrCreateLink({ returnId: pr._id, supplierId: pr.supplier?._id || pr.supplier, userId });
  const m = templates.replacementReminder({ pr, supplierName: supplierNameOf(pr), url, buyer: buyerOf(pr), company: companyOf(pr) });
  const sent = await mailer.sendMail({ to, subject: m.subject, html: m.html, text: m.text, replyTo: process.env.RFQ_REPLY_TO || buyerOf(pr)?.email });
  if (!sent.success) throw ApiError.badRequest(`Email failed: ${sent.error}`);
  await PurchaseReturn.collection.updateOne({ _id: oid(pr._id) }, { $set: { 'replacement.lastReminderAt': new Date() }, $inc: { 'replacement.reminderCount': 1 } });
  await log(pr._id, [{ type: 'reminder_sent', by: userId, detail: `Replacement reminder emailed to ${to}` }]);
  return { email: to };
};

// ------------------------------------------------------------------ other steps

/** Whether the rejected goods of a return left our store (recorded with "Goods dispatched") */
const isDispatched = (pr) => !!pr?.dispatchDate;
const retestOpen = (pr) => (pr?.items || []).some((i) => (Number(i.retestQty) || 0) > 0);
const dispatchedText = (pr) => `The rejected goods of ${pr.returnNumber} were already sent back to the supplier${pr.dispatchDate ? ` on ${DAY.format(new Date(pr.dispatchDate))}` : ''}`;

/**
 * A debit-note return is complete only when both happened: the debit note is settled in full AND the rejected goods
 * left our store. Called (in the same transaction) by whichever of the two comes last; closes the return and logs
 * it. @returns {Promise<boolean>} closed now
 */
const closeIfComplete = async (prId, userId, session, why) => {
  const pr = await PurchaseReturn.findById(prId).select('returnNumber returnStatus dispatchDate debitNote').session(session).lean();
  if (!pr || pr.returnStatus !== PR.DEBIT_NOTE_RAISED || !isDispatched(pr) || !pr.debitNote) return false;
  const dn = await DebitNote.findById(pr.debitNote).select('debitNoteNumber debitNoteStatus settledAmount').session(session).lean();
  if (!dn || dn.debitNoteStatus !== DEBIT_NOTE_STATUS.SETTLED) return false;
  const r = await PurchaseReturn.updateOne(
    { _id: pr._id, returnStatus: PR.DEBIT_NOTE_RAISED, dispatchDate: { $ne: null } },
    { $set: { returnStatus: PR.CLOSED, closedAt: new Date(), closedBy: userId } },
    { session }
  );
  if (!r.modifiedCount) return false;
  await log(pr._id, [{ type: 'debit_note_settled', by: userId, detail: `Return closed: ${why} (debit note ${dn.debitNoteNumber} settled, ${inr(dn.settledAmount)}; goods sent back)` }], session);
  return true;
};

/**
 * The rejected goods physically left our store. Recorded once more to correct the details while the return is open;
 * a closed return takes it only when its goods were never recorded as dispatched (returns closed before the R10
 * rule). Closes a debit-note return whose debit note is already settled.
 */
const recordGoodsReturned = async (id, userId, data = {}) => {
  const pr = await loadFull(id);
  if ([PR.DRAFT, PR.CANCELLED].includes(pr.returnStatus)) throw ApiError.badRequest('Send the return to the supplier first.');
  if (!(pr.items || []).some((i) => (Number(i.returnQty) || 0) > 0)) throw ApiError.badRequest(`Nothing is to be returned on ${pr.returnNumber}: the rejected goods were kept or scrapped on review.`);
  if (pr.returnStatus === PR.CLOSED && isDispatched(pr)) throw ApiError.badRequest(`${pr.returnNumber} is closed; its dispatch details can no longer be changed (R10).`);
  const dispatchDate = /^\d{4}-\d{2}-\d{2}$/.test(ymd(data.dispatchDate)) ? new Date(`${ymd(data.dispatchDate)}T00:00:00.000Z`) : new Date();
  const set = {
    dispatchDate,
    dispatchChallanNo: data.dispatchChallanNo || undefined,
    transporterName: data.transporterName || undefined,
    vehicleNumber: data.vehicleNumber || undefined,
    lrNumber: data.lrNumber || undefined,
    updatedBy: userId,
  };
  // One transaction: the dispatch, the goods leaving quarantine and the close (when the debit note is settled). A
  // settlement at the same moment writes the same return, so one of the two retries and sees the other.
  const closed = await withTransaction(async (session) => {
    const written = await PurchaseReturn.updateOne({
      _id: pr._id,
      $or: [{ returnStatus: { $nin: [PR.DRAFT, PR.CANCELLED, PR.CLOSED] } }, { returnStatus: PR.CLOSED, dispatchDate: null }],
    }, { $set: set }, { session });
    if (!written.matchedCount) throw ApiError.conflict(`${pr.returnNumber} changed in the meantime. Reload and try again.`);
    // The rejected goods leave the quarantine bin (2b); returns made before quarantine existed have nothing there
    await moveOutOfQuarantine(pr, 'return_to_supplier', (i) => `PurchaseReturn:${pr._id}:dispatch:line-${i}`, userId, `${pr.returnNumber}: rejected goods sent back to the supplier`, session);
    await log(pr._id, [{ type: 'goods_returned', by: userId, detail: `Goods sent back on ${DAY.format(dispatchDate)}${data.dispatchChallanNo ? ` · challan ${data.dispatchChallanNo}` : ''}${data.vehicleNumber ? ` · vehicle ${data.vehicleNumber}` : ''}` }], session);
    // An excess return (goods beyond the order, #5) owes nothing: once its goods left, it is complete
    if (pr.returnType === 'excess' && !pr.decision?.type) {
      const done = await PurchaseReturn.updateOne(
        { _id: pr._id, returnType: 'excess', returnStatus: { $in: SENT }, 'decision.type': { $in: [null] } },
        { $set: { returnStatus: PR.CLOSED, closedAt: new Date(), closedBy: userId, dispositionRemarks: 'Beyond the order: the goods went back (nothing to replace, debit or re-order)' } },
        { session }
      );
      if (done.modifiedCount) {
        await log(pr._id, [{ type: 'closed', by: userId, detail: 'Return complete: the goods delivered beyond the order went back; nothing is replaced, debited or re-ordered' }], session);
        return true;
      }
    }
    return closeIfComplete(pr._id, userId, session, 'the goods were dispatched after the debit note was settled');
  });
  if (closed) logger.info('Purchase Return closed on dispatch', { returnNumber: pr.returnNumber, userId });
  return loadFull(id);
};

/**
 * Rejected goods held in quarantine for a return leave it: sent back to the supplier, scrapped, or (kept) moved to
 * storage by the caller. Each line is one movement with its own idempotency key; a line whose goods were never put
 * in quarantine (returns older than the quarantine bin) is skipped. The return's quantity (PO unit) is converted to
 * the quarantine row's stock unit (stockUnitsOf).
 * @param {Object} [out] - filled per line index: { rate, moved, units } (stock unit) for lines that had a quarantine row
 * @returns {Promise<number>} quantity moved out (stock units)
 */
const moveOutOfQuarantine = async (pr, movementType, keyOf, userId, remarks, session = null, out = null) => {
  const { postStockMovement, identityQuery } = require('./stockLedger.service');
  const quarantine = await require('./inventoryLocation.service').ensureQuarantine(session);
  const grn = await GRN.findById(pr.grn?._id || pr.grn).select('items').session(session).lean();
  let moved = 0;
  for (const [i, item] of (pr.items || []).entries()) {
    const qty = round6(item.returnQty || 0);
    if (!(qty > 0)) continue;
    const line = grnLineOf(grn, item) || {};
    const identity = { item: line.item || item.item || undefined, itemType: line.itemType || item.itemType, itemName: line.itemName || item.itemName, location: quarantine._id, batchNumber: quarantineBatchOf(line) };
    // eslint-disable-next-line no-await-in-loop
    const row = await InventoryStock.findOne(identityQuery(identity)).session(session).lean();
    // The return counts in the PO unit (2 Ream), the quarantine row in the stock unit (1000 Sheets)
    const units = row ? stockUnitsOf(item, line, row) : null;
    const there = row ? Math.min(units.toStock(qty), Number(row.quantity) || 0) : 0;
    // A row exists (even emptied): the line's goods were put in quarantine; only what is still there can leave.
    // out[i]: per STOCK unit (the row's rate, the stock quantity that left) and the line's units
    if (row && out) out[i] = { rate: Number(row.rate) || 0, moved: there, units };
    if (!(there > 0)) continue;
    // eslint-disable-next-line no-await-in-loop
    await postStockMovement({
      stockId: row._id, itemName: row.itemName, qty: -there, uom: row.unit, conversionFactor: 1, movementType, transactionType: movementType === 'scrap' ? 'adjustment' : 'return',
      referenceType: 'GRN', referenceId: grn?._id || pr.grn, referenceNumber: pr.returnNumber, idempotencyKey: keyOf(i), userId, remarks,
    }, session);
    moved += there;
  }
  return moved;
};

/**
 * Units of a return line against the stock row holding its goods. Return lines (and the PO) count in the GRN line's
 * unit (Ream); stock rows count in the item's stock unit (Sheets): stock qty = return qty × the GRN line's
 * conversionFactor (the same factor the GRN posted the rejection into quarantine with). The one conversion used by
 * every path that moves a return's goods (dispatch, keep, scrap, retest, dispute, cancel).
 */
const stockUnitsOf = (item, line, row) => {
  const docUom = line?.unit || item.unit;
  const stockUom = row?.unit || line?.stockUom || docUom;
  let factor = 1;
  if (!sameUom(docUom, stockUom)) {
    factor = Number(line?.conversionFactor) || 0;
    if (!(factor > 0)) throw ApiError.badRequest(`"${item.itemName}" is stocked in ${stockUom} but ${docUom} on the return, and its goods receipt line has no conversion between them. Correct the item's purchase units first.`);
  }
  return {
    factor,
    docUom,
    stockUom,
    toStock: (qty) => round6(qty * factor),
    toDoc: (qty) => round6(qty / factor),
  };
};

/** The GRN line a return line came from: by its grnItemId (line id) when present, else its grnItemIndex */
const grnLineOf = (grn, item) => {
  const items = grn?.items || [];
  if (item.grnItemId) {
    const byId = items.find((l) => l._id && String(l._id) === String(item.grnItemId));
    if (byId) return byId;
  }
  return Number.isInteger(item.grnItemIndex) ? items[item.grnItemIndex] || null : null;
};

const DISPOSITIONS = ['kept', 'scrapped'];

/**
 * Cancel a return not sent yet, saying what happens to the rejected goods (one transaction):
 *  - kept: the goods are used after all: the rejected quantity is posted into stock (stock ledger, at the PO rate,
 *    same location / batch as the GRN line) and counts as received on the PO (nothing is closed short).
 *  - scrapped: the goods are thrown away: the PO line is closed short by the quantity still owed, so the PO stops
 *    waiting for it (the MR then needs it again).
 * @param {String} disposition - 'kept' | 'scrapped'
 */
const cancel = async (id, userId, reason, disposition, { fromDispute = false, disputeNote = null } = {}) => {
  const text = String(reason || '').trim();
  if (text.length < 5) throw ApiError.badRequest('Give the reason for cancelling (at least 5 characters)');
  const pr0 = await loadFull(id);
  const notCancellable = () => ApiError.badRequest(`${pr0.returnNumber} was already sent to the supplier; it cannot be cancelled. Settle it by replacement or debit note.`);
  // A disputed return the buyer accepts (#47) is cancelled as "kept" from its sent state
  const fromStatuses = fromDispute ? [PR.DISPUTED] : [PR.DRAFT, PR.SUBMITTED];
  if (!fromStatuses.includes(pr0.returnStatus) || (!fromDispute && docstatusOf(pr0, 'PurchaseReturn') !== DOCSTATUS.DRAFT)) throw notCancellable();
  if (!DISPOSITIONS.includes(disposition)) {
    throw ApiError.badRequest('Say what happens to the rejected goods: "kept" (taken into stock after all) or "scrapped" (thrown away).');
  }
  // Goods already at the supplier cannot be taken into our stock (B3)
  if (retestOpen(pr0)) throw ApiError.badRequest(`Part of ${pr0.returnNumber} is being re-tested in Quality Check. Record the retest result first.`);
  if (disposition === 'kept' && isDispatched(pr0)) {
    throw ApiError.badRequest(`${dispatchedText(pr0)}, so they cannot be kept. ${fromDispute ? 'Uphold the rejection: the supplier then sends a replacement or accepts a debit note.' : 'Settle the return by replacement or debit note.'}`);
  }

  await withTransaction(async (session) => {
    const now = new Date();
    // Only while nothing is in retest (as send and decision): a review sending goods to retest after the check above
    // must not leave them in quarantine with no return holding them
    const r = await PurchaseReturn.updateOne(
      { _id: pr0._id, returnStatus: { $in: fromStatuses }, 'items.retestQty': { $not: { $gt: 0 } }, ...(disposition === 'kept' ? { dispatchDate: null } : {}), ...(fromDispute ? {} : docstatusFilter(DOCSTATUS.DRAFT)) },
      {
        $set: {
          returnStatus: PR.CANCELLED,
          docstatus: DOCSTATUS.CANCELLED,
          cancelledAt: now,
          cancelledBy: userId,
          cancellationReason: text,
          disposition: disposition === 'scrapped' ? 'scrap' : 'hold',
          dispositionRemarks: disposition === 'scrapped' ? 'Scrapped: the PO stops waiting for it' : 'Kept: taken into stock',
          // A dispute accepted (#47) is resolved in the same write as the cancel (never one without the other)
          ...(fromDispute && disputeNote ? { 'supplierDispute.resolution': 'accepted', 'supplierDispute.resolutionNote': disputeNote, 'supplierDispute.resolvedAt': now, 'supplierDispute.resolvedBy': userId } : {}),
          updatedBy: userId,
        },
      },
      { session }
    );
    if (!r.modifiedCount) {
      // Say what is in the way now: a retest started in the meantime, or the return was sent
      const latest = await PurchaseReturn.findById(pr0._id).select('items.retestQty').session(session).lean();
      if (retestOpen(latest)) throw ApiError.conflict(`Part of ${pr0.returnNumber} was sent to retest in the meantime. Record the retest result first.`);
      throw notCancellable();
    }
    const pr = await PurchaseReturn.findById(pr0._id).session(session).lean();
    if (retestOpen(pr)) throw ApiError.conflict(`Part of ${pr0.returnNumber} is being re-tested in Quality Check. Record the retest result first.`);
    const details = [];

    if (disposition === 'kept') {
      const { postStockMovement } = require('./stockLedger.service');
      const grn = await GRN.findById(pr.grn).session(session).lean();
      if (!grn) throw ApiError.badRequest(`The goods receipt of ${pr.returnNumber} no longer exists, so its goods cannot be taken into stock.`);
      const purchaseOrderService = require('./purchaseOrder.service');
      // Kept goods count as received: the PO line must have room for them, after the receipts still in progress
      // (the same rule as keeping goods on review)
      const po = await PurchaseOrder.findById(pr.purchaseOrder).session(session);
      assertPoOpenForReview(po);
      const openGrns = await purchaseOrderService.openGrnQtyByLine(po, session);
      for (const item of pr.items) {
        // eslint-disable-next-line no-await-in-loop
        if ((item.returnQty || 0) > 0) await assertKeepRoom(po, openGrns, item, item.returnQty, session);
      }
      // Out of quarantine first (2b); what was never there (older returns) simply enters stock below
      // The value they left quarantine with (the landed rate of the receipt, per stock unit), so stock value does not jump
      const out = {};
      await moveOutOfQuarantine(pr, 'from_quarantine', (i) => `PurchaseReturn:${pr._id}:kept:line-${i}:out`, userId, `${pr.returnNumber}: kept after all, released from quarantine (${text})`, session, out);
      for (const [i, item] of pr.items.entries()) {
        const docQty = round6(item.returnQty || 0);
        if (!(docQty > 0)) continue;
        const line = grnLineOf(grn, item) || {};
        const q = out[i];
        const inQuarantine = !!q;
        // The PO counts the whole returnQty as kept (received): exactly that must come into stock. Less in quarantine
        // (an adjustment took some) is refused, as a keep on review is, instead of counting goods that are not there
        if (q && q.moved < q.units.toStock(docQty) - 1e-6) {
          throw ApiError.badRequest(`Only ${q.units.toDoc(q.moved)} ${item.unit} of "${item.itemName}" are in quarantine; ${docQty} cannot be kept. Check the quarantine stock first.`);
        }
        // eslint-disable-next-line no-await-in-loop
        await postStockMovement({
          item: line.item || item.item || undefined,
          itemType: line.itemType || item.itemType,
          itemModel: line.item ? line.itemModel : item.itemModel,
          itemCode: line.itemCode || item.itemCode,
          itemName: line.itemName || item.itemName,
          specification: line.specification || item.specification,
          location: line.storageLocation || undefined,
          locationName: line.locationName,
          batchNumber: line.batchNumber,
          expiryDate: line.expiryDate,
          // From quarantine: the stock quantity that left it, at its per-stock-unit rate. Never in quarantine (older
          // returns): the return quantity in its own unit at the PO rate, converted by the ledger
          ...(inQuarantine
            ? { unit: q.units.stockUom, qty: q.moved, uom: q.units.stockUom, conversionFactor: 1, stockUom: q.units.stockUom, rate: q.rate }
            : { unit: item.unit || line.unit, qty: docQty, uom: line.unit || item.unit, conversionFactor: line.conversionFactor || 1, stockUom: line.stockUom || line.unit || item.unit, rate: item.rate }),
          movementType: 'from_quarantine',
          retestDate: line.retestDate || undefined,
          transactionType: 'grn',
          referenceType: 'GRN',
          referenceId: grn._id,
          referenceNumber: grn.grnNumber,
          idempotencyKey: `PurchaseReturn:${pr._id}:kept:line-${i}`,
          userId,
          remarks: `${pr.returnNumber}: goods rejected at QC kept after all (${text})`,
        }, session);
        details.push(`${docQty} ${item.unit} ${item.itemName} taken into stock`);
      }
      // Kept goods count as received, so the PO stops waiting for them (and the MR does not count them twice). Not a
      // new receipt: a PO that says received / closed still takes them (the rule of a keep on review), never one on
      // hold or cancelled
      await purchaseOrderService.updateReceivedQty(pr.purchaseOrder, null, grn._id, userId, session, { acceptingRejected: true });
      await purchaseOrderService.recomputeMrsOf(await PurchaseOrder.findById(pr.purchaseOrder).select('materialRequisition materialRequisitions items.sources').session(session).lean(), session);
    } else {
      // Scrapped: the goods leave quarantine for good (2b)
      await moveOutOfQuarantine(pr, 'scrap', (i) => `PurchaseReturn:${pr._id}:scrapped:line-${i}`, userId, `${pr.returnNumber}: rejected goods scrapped (${text})`, session);
      const po = await PurchaseOrder.findById(pr.purchaseOrder).session(session);
      if (po) {
        // What this return closes short is remembered per line, so cancelling the GRN can give it back
        const closedByItem = {};
        const closed = [];
        pr.items.forEach((item, i) => {
          const line = poLineOf(po, item);
          if (!line) return;
          const owed = Math.max(0, (item.returnQty || 0) - (item.replacedQty || 0));
          const open = Math.max(0, (line.quantity || 0) - (line.receivedQty || 0) - (line.shortClosedQty || 0));
          const close = round6(Math.min(owed, open));
          if (!(close > 0)) return;
          line.shortClosedQty = round6((line.shortClosedQty || 0) + close);
          closedByItem[`items.${i}.shortClosedQty`] = close;
          closed.push({ ...item, qty: close });
          details.push(`${close} ${item.unit} ${item.itemName} closed short on ${po.poNumber}`);
        });
        if (Object.keys(closedByItem).length) {
          await PurchaseReturn.updateOne({ _id: pr._id }, { $set: closedByItem }, { session });
          appendPoRemark(po, `Closed short: ${qtyText(closed)} (rejected goods of ${pr.returnNumber} scrapped: ${text})`);
        }
        if ([PO_STATUS.PARTIALLY_RECEIVED, PO_STATUS.SENT_TO_VENDOR, PO_STATUS.ACKNOWLEDGED].includes(po.poStatus) && po.isFullyReceived) {
          po.poStatus = require('./purchaseOrder.service').settledStatus(po);
        }
        po.updatedBy = userId;
        await po.save({ session });
        await require('./purchaseOrder.service').recomputeMrsOf(po, session);
      }
    }
    await log(pr._id, [
      ...(fromDispute && disputeNote ? [{ type: 'dispute_resolved', by: userId, detail: `Dispute accepted: goods kept: ${disputeNote}` }] : []),
      { type: 'cancelled', by: userId, detail: `${disposition === 'kept' ? 'Goods kept' : 'Goods scrapped'}: ${text}${details.length ? ` · ${details.join(', ')}` : ''}` },
    ], session);
  });
  return loadFull(id);
};

/**
 * The debit note was settled in full (same transaction as the settlement). The return closes only when its rejected
 * goods were also dispatched; otherwise it stays open (the goods are still the supplier's, in quarantine) and closes
 * when "Goods dispatched" is recorded.
 */
const onDebitNoteSettled = async (dn, userId, session = null) => {
  const prId = dn.purchaseReturn?._id || dn.purchaseReturn;
  if (!prId || dn.debitNoteStatus !== DEBIT_NOTE_STATUS.SETTLED) return;
  const run = async (s) => {
    // Written first (even when it does not close): a dispatch recorded at the same moment writes the same return,
    // so the two cannot both miss each other
    const pr = await PurchaseReturn.findOneAndUpdate({ _id: prId, returnStatus: PR.DEBIT_NOTE_RAISED }, { $set: { updatedBy: userId } }, { new: true, session: s }).select('returnNumber dispatchDate').lean();
    if (!pr) return;
    if (await closeIfComplete(prId, userId, s, 'the debit note was settled after the goods were dispatched')) return;
    await log(prId, [{ type: 'debit_note_settled', by: userId, detail: `Debit note ${dn.debitNoteNumber} settled (${inr(dn.settledAmount)}); the return closes once the rejected goods are dispatched` }], s);
  };
  if (session) await run(session);
  else await withTransaction(run);
};

/**
 * A disputed debit note raised from this return was cancelled (same transaction): the return opens again for the
 * supplier's decision. The PO line takes the debited quantity back (it is owed again), and the urgent re-order MR
 * is cancelled with it. Refused while the re-order is being bought (on an RFQ or a PO): the quantity would be owed
 * twice (W5, 2026-10-26).
 */
const onDebitNoteCancelled = async (dn, userId, reason, session) => {
  const prId = dn.purchaseReturn?._id || dn.purchaseReturn;
  if (!prId) return null;
  const pr = await PurchaseReturn.findOne({ _id: prId, status: { $ne: 2 } }).session(session).lean();
  if (!pr || pr.returnStatus !== PR.DEBIT_NOTE_RAISED || String(pr.debitNote) !== String(dn._id)) {
    throw ApiError.badRequest(`${dn.debitNoteNumber} is not the open debit note of its purchase return, so the return cannot be reopened.`);
  }
  // The re-order MR is already being bought (on an RFQ, or ordered on a PO): withdrawing the debit note would owe the
  // quantity twice (the old PO waits for it again AND the re-order buys it). Refused, naming what to cancel first;
  // nothing has changed yet. Only a re-order nobody started buying is cancelled with the debit note (below)
  if (pr.urgentRequisition) {
    const reorder = await MaterialRequisition.findById(pr.urgentRequisition).select('requisitionNo mrStatus items.issuedQty').session(session).lean();
    // Material already issued on the re-order: the job got it, so the old supplier owing it again would owe it twice
    if (reorder && reorder.mrStatus !== MR_STATUS.CANCELLED && (reorder.items || []).some((l) => (Number(l.issuedQty) || 0) > 0)) {
      throw ApiError.badRequest(`The re-order MR ${reorder.requisitionNo} already issued material for the job: cancelling the debit note would owe the quantity twice. Settle the debit note instead.`);
    }
    if (reorder && reorder.mrStatus !== MR_STATUS.CANCELLED) {
      const [order, rfq] = await Promise.all([
        PurchaseOrder.findOne({ ...mrLinks.ofMr(reorder._id), status: { $ne: 2 }, poStatus: { $ne: PO_STATUS.CANCELLED } }).select('poNumber poStatus revision').session(session).lean(),
        mongoose.model('VendorRFQ').findOne({ ...mrLinks.ofMr(reorder._id), status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } }).select('rfqNumber').session(session).lean(),
      ]);
      if (order) throw ApiError.badRequest(`The quantity was already ordered again on ${poLabel(order)} for the re-order MR ${reorder.requisitionNo}: cancelling the debit note would owe it twice. Cancel ${poLabel(order)} first.`);
      if (rfq) throw ApiError.badRequest(`The re-order MR ${reorder.requisitionNo} is already on ${rfq.rfqNumber}: cancelling the debit note would owe the quantity twice (from ${dn.debitNoteNumber}'s supplier again and from the re-order). Cancel ${rfq.rfqNumber} first, then cancel the debit note.`);
    }
  }
  const now = new Date();
  const claimed = await PurchaseReturn.updateOne(
    { _id: pr._id, returnStatus: PR.DEBIT_NOTE_RAISED, debitNote: dn._id },
    {
      $push: { decisionHistory: { ...(pr.decision || {}), replacedBecause: `Debit note ${dn.debitNoteNumber} cancelled: ${reason}`, replacedBy: userId, replacedAt: now } },
      $set: { returnStatus: PR.SENT_TO_VENDOR, updatedBy: userId },
      $unset: { decision: '', debitNote: '', resolutionType: '', resolutionDate: '' },
    },
    { session }
  );
  if (!claimed.modifiedCount) throw ApiError.conflict(`${pr.returnNumber} changed in the meantime. Reload and try again.`);

  // The PO waits for the debited quantity again: exactly what this return closed short (a buyer's own short
  // close on the same line stays)
  const po = await PurchaseOrder.findById(pr.purchaseOrder).session(session);
  if (po) {
    const restored = [];
    pr.items.forEach((item) => {
      const line = poLineOf(po, item);
      const qty = round6(item.shortClosedQty || 0);
      if (line && qty > 0) {
        line.shortClosedQty = round6(Math.max(0, (line.shortClosedQty || 0) - qty));
        restored.push({ poLineId: line._id, quantity: qty, itemName: item.itemName, unit: item.unit });
      }
    });
    if (restored.length) appendPoRemark(po, `Open again: ${qtyText(restored.map((r) => ({ ...r, qty: r.quantity })))} (debit note ${dn.debitNoteNumber} of ${pr.returnNumber} cancelled: ${reason})`);
    await PurchaseReturn.updateOne({ _id: pr._id }, { $set: { 'items.$[].shortClosedQty': 0 } }, { session });
    if ([PO_STATUS.RECEIVED, PO_STATUS.CLOSED].includes(po.poStatus) && !po.isFullyReceived) {
      po.poStatus = po.isPartiallyReceived ? PO_STATUS.PARTIALLY_RECEIVED : (po.vendorAcknowledgedAt ? PO_STATUS.ACKNOWLEDGED : PO_STATUS.SENT_TO_VENDOR);
    }
    po.updatedBy = userId;
    await po.save({ session });
    // #16 reverse: the award goes back on the PO and the RFQ line's demand back to the original MR (refused when
    // the quantity was already re-awarded to another supplier)
    await require('./vendorRFQ.service').reattachAwardsOfPo(po, session, { restored, fromMrId: pr.urgentRequisition });
  }

  // The urgent re-order: nothing was bought on it (checked above), so it goes with the debit note
  let mrNote = '';
  if (pr.urgentRequisition) {
    const mr = await MaterialRequisition.findById(pr.urgentRequisition).select('requisitionNo mrStatus docstatus').session(session).lean();
    // Rejected in Review, or closed: it buys nothing and never changes status again (the agreed rule); it stays as it
    // is and only stops being this return's re-order
    if (mr && [MR_STATUS.REJECTED, MR_STATUS.CLOSED].includes(mr.mrStatus)) {
      await PurchaseReturn.updateOne({ _id: pr._id }, { $unset: { urgentRequisition: '' } }, { session });
      mrNote = ` · urgent ${mr.requisitionNo} was ${mr.mrStatus} (left as it is)`;
    } else if (mr && mr.mrStatus !== MR_STATUS.CANCELLED) {
      await transitionDocstatus(MaterialRequisition, mr._id, [DOCSTATUS.DRAFT, DOCSTATUS.SUBMITTED], DOCSTATUS.CANCELLED,
        { mrStatus: MR_STATUS.CANCELLED, remarks: `Cancelled: debit note ${dn.debitNoteNumber} cancelled (${reason})`, updatedBy: userId },
        session, { label: mr.requisitionNo, filter: { mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.DRAFT, MR_STATUS.PENDING_APPROVAL, MR_STATUS.UNDER_REVIEW] } } });
      await PurchaseReturn.updateOne({ _id: pr._id }, { $unset: { urgentRequisition: '' } }, { session });
      mrNote = ` · urgent ${mr.requisitionNo} cancelled`;
    }
  }
  if (po) await require('./purchaseOrder.service').recomputeMrsOf(po, session);
  await log(pr._id, [{ type: 'decision_changed', by: userId, detail: `Debit note ${dn.debitNoteNumber} cancelled after a dispute (${reason}); the return is open again for the supplier's decision${mrNote}` }], session);
  return pr.returnNumber;
};

/**
 * #47: the supplier disputes the rejection on its return page (it says the goods are fine). The return waits:
 * no replacement / debit-note answer is taken until the buyer resolves it.
 */
const recordDispute = async (id, { reason, byName }) => {
  const text = String(reason || '').trim();
  if (text.length < 10) throw ApiError.badRequest('Please explain why you dispute the rejection (at least 10 characters).');
  const pr = await loadFull(id);
  if (pr.supplierDispute?.at) throw ApiError.badRequest('This rejection was already disputed once; please contact the buyer.');
  // B3: once the goods are back with the supplier a dispute could only end in "kept", which cannot happen any more
  if (isDispatched(pr)) throw ApiError.badRequest(`The rejected goods were already sent back to you${pr.dispatchDate ? ` on ${DAY.format(new Date(pr.dispatchDate))}` : ''}, so the rejection can no longer be disputed. Please choose replacement or debit note, or contact the buyer.`);
  const r = await PurchaseReturn.updateOne(
    { _id: pr._id, returnStatus: { $in: SENT }, dispatchDate: null, 'decision.type': { $exists: false }, 'supplierDispute.at': { $exists: false } },
    { $set: { returnStatus: PR.DISPUTED, supplierDispute: { reason: text, byName: String(byName || '').trim().slice(0, 100) || undefined, at: new Date() } } }
  );
  if (!r.modifiedCount) throw ApiError.badRequest('This return can no longer be disputed.');
  await log(pr._id, [{ type: 'supplier_disputed', byName: byName || supplierOf(pr).name || undefined, detail: `Disputed the rejection: ${text}` }]);
  return loadFull(id);
};

/**
 * The buyer answers a dispute: uphold (the rejection stands; the supplier is asked again for replacement or debit
 * note) or accept (the goods are good after all: they leave quarantine into stock and count as received).
 */
const resolveSupplierDispute = async (id, { accept, reason }, userId) => {
  const text = String(reason || '').trim();
  if (text.length < 5) throw ApiError.badRequest('Give the reason for the decision (at least 5 characters)');
  const pr = await loadFull(id);
  if (pr.returnStatus !== PR.DISPUTED) throw ApiError.badRequest(`${pr.returnNumber} is not disputed.`);
  if (accept && isDispatched(pr)) {
    throw ApiError.badRequest(`${dispatchedText(pr)}, so the dispute cannot be accepted (the goods cannot be kept). Uphold the rejection: the supplier then sends a replacement or accepts a debit note.`);
  }
  // Accepted: the cancel as kept writes the resolution and its history in its own transaction (one business action)
  if (accept) return cancel(id, userId, `Supplier's dispute accepted: ${text}`, 'kept', { fromDispute: true, disputeNote: text });
  const now = new Date();
  await withTransaction(async (session) => {
    const r = await PurchaseReturn.updateOne(
      { _id: pr._id, returnStatus: PR.DISPUTED },
      { $set: { returnStatus: PR.SENT_TO_VENDOR, 'supplierDispute.resolution': 'upheld', 'supplierDispute.resolutionNote': text, 'supplierDispute.resolvedAt': now, 'supplierDispute.resolvedBy': userId, updatedBy: userId } },
      { session }
    );
    if (!r.modifiedCount) throw ApiError.conflict(`${pr.returnNumber} changed in the meantime. Reload and try again.`);
    await log(pr._id, [{ type: 'dispute_resolved', by: userId, detail: `Rejection upheld: ${text}` }], session);
  });
  return loadFull(id);
};

/**
 * A GRN is being cancelled: whatever its cancelled return closed short on the PO is open again (the receipt never
 * happened, so neither did the rejection). Both parts, whatever the return's disposition: what the cancel as
 * scrapped closed (shortClosedQty) and what a review's scrap closed (scrapClosedQty). Returns the restored quantities
 * per PO line.
 */
const reverseScrapShortClose = async (grnId, userId, session) => {
  const scrapped = await PurchaseReturn.find({
    grn: grnId, returnStatus: PR.CANCELLED, status: { $ne: STATUS.DELETED },
    $or: [{ 'items.shortClosedQty': { $gt: 0 } }, { 'items.scrapClosedQty': { $gt: 0 } }],
  }).session(session);
  const restored = [];
  for (const pr of scrapped) {
    // eslint-disable-next-line no-await-in-loop
    const po = await PurchaseOrder.findById(pr.purchaseOrder).session(session);
    if (!po) continue;
    const mine = [];
    pr.items.forEach((item) => {
      const line = poLineOf(po, item);
      const qty = round6((item.shortClosedQty || 0) + (item.scrapClosedQty || 0));
      if (!line || !(qty > 0)) return;
      line.shortClosedQty = round6(Math.max(0, (line.shortClosedQty || 0) - qty));
      mine.push({ poLineId: line._id, quantity: qty, itemName: item.itemName, unit: item.unit });
    });
    restored.push(...mine);
    if (mine.length) appendPoRemark(po, `Open again: ${qtyText(mine.map((r) => ({ ...r, qty: r.quantity })))} (the goods receipt of ${pr.returnNumber} was cancelled)`);
    po.updatedBy = userId;
    // eslint-disable-next-line no-await-in-loop
    await po.save({ session });
    // eslint-disable-next-line no-await-in-loop
    // Given back: neither part counts any more (the PO's closed-short split, vendorRFQ closedShortParts, reads both)
    await PurchaseReturn.updateOne({ _id: pr._id }, { $set: { 'items.$[].shortClosedQty': 0, 'items.$[].scrapClosedQty': 0 } }, { session });
    // eslint-disable-next-line no-await-in-loop
    await log(pr._id, [{ type: 'cancelled', by: userId, detail: `Its goods receipt was cancelled: ${mine.map((r) => `${r.quantity} ${r.unit} ${r.itemName}`).join(', ')} open again on ${po.poNumber}` }], session);
  }
  return restored;
};

// ------------------------------------------------------------------ review of the rejected goods (Material Review)

// The manager reviews rejected goods before the supplier decides and before they leave: use as is (kept, with a
// deviation note), retest (back to Quality Check), scrap, or return (what is left). Retest only before the return
// is sent (the supplier must know the quantity it is asked about).
const REVIEWABLE = [PR.DRAFT, PR.SUBMITTED, PR.SENT_TO_VENDOR, PR.ACKNOWLEDGED];
const RETESTABLE = [PR.DRAFT, PR.SUBMITTED];
const EPS = 1e-9;
// Quantities at the precision QC records (1e-6), not money rounding
const num = (v) => round6(Math.max(0, Number(v) || 0));

/** The quarantine row holding a return line's goods (GRN line's item + batch in the quarantine bin), or null */
const quarantineRowOf = async (item, grn, quarantineId, session) => {
  const { identityQuery } = require('./stockLedger.service');
  const line = grnLineOf(grn, item) || {};
  const identity = { item: line.item || item.item || undefined, itemType: line.itemType || item.itemType, itemName: line.itemName || item.itemName, location: quarantineId, batchNumber: quarantineBatchOf(line) };
  return InventoryStock.findOne(identityQuery(identity)).session(session).lean();
};

/**
 * Part of a return line leaves quarantine: into usable stock (kept: the GRN line's bin and batch, at the value it
 * left with) or written off (scrap). Goods of older returns never put in quarantine simply enter stock when kept.
 */
const releaseFromQuarantine = async (pr, grn, i, qty, kind, key, userId, remarks, session) => {
  const { postStockMovement } = require('./stockLedger.service');
  const item = pr.items[i];
  const quarantine = await require('./inventoryLocation.service').ensureQuarantine(session);
  const row = await quarantineRowOf(item, grn, quarantine._id, session);
  const line = grnLineOf(grn, item) || {};
  // qty is in the return's (PO) unit; the quarantine row counts in the stock unit (2 Ream = 1000 Sheets)
  const units = row ? stockUnitsOf(item, line, row) : null;
  const wanted = row ? units.toStock(qty) : 0;
  const there = row ? Math.min(wanted, Number(row.quantity) || 0) : 0;
  // The goods must still be in quarantine (an adjustment or release may have taken them): never create stock
  if (row && wanted > there + 1e-6) {
    throw ApiError.badRequest(`Only ${units.toDoc(there)} ${item.unit} of "${item.itemName}" are in quarantine; ${qty} cannot be ${kind === 'scrap' ? 'scrapped' : 'kept'}. Check the quarantine stock first.`);
  }
  if (there > 0) {
    await postStockMovement({
      stockId: row._id, itemName: row.itemName, qty: -there, uom: row.unit, conversionFactor: 1, movementType: kind === 'scrap' ? 'scrap' : 'from_quarantine',
      transactionType: kind === 'scrap' ? 'adjustment' : 'return', referenceType: 'GRN', referenceId: grn._id, referenceNumber: pr.returnNumber,
      idempotencyKey: `${key}:out`, userId, remarks,
    }, session);
  }
  if (kind !== 'kept') return;
  await postStockMovement({
    item: line.item || item.item || undefined,
    itemType: line.itemType || item.itemType,
    itemModel: line.item ? line.itemModel : item.itemModel,
    itemCode: line.itemCode || item.itemCode,
    itemName: line.itemName || item.itemName,
    specification: line.specification || item.specification,
    location: line.storageLocation || undefined,
    locationName: line.locationName,
    batchNumber: line.batchNumber,
    expiryDate: line.expiryDate,
    retestDate: line.retestDate || undefined,
    // From quarantine: the stock quantity that left it at the row's per-stock-unit rate (value unchanged). Never in
    // quarantine (older returns): the return quantity in its own unit at the PO rate, converted by the ledger
    ...(row
      ? { unit: units.stockUom, qty: there, uom: units.stockUom, conversionFactor: 1, stockUom: units.stockUom, rate: Number(row.rate) || 0 }
      : { unit: item.unit || line.unit, qty, uom: line.unit || item.unit, conversionFactor: line.conversionFactor || 1, stockUom: line.stockUom || line.unit || item.unit, rate: item.rate }),
    movementType: 'from_quarantine',
    transactionType: 'grn',
    referenceType: 'GRN',
    referenceId: grn._id,
    referenceNumber: grn.grnNumber,
    idempotencyKey: `${key}:in`,
    userId,
    remarks,
  }, session);
};

/**
 * Amounts of the return for what is still to go back (returnQty), at each line's own receipt figures (taxable rate,
 * GST %): only the quantity changes, never the price (a PO revised after the receipt is not read). Lines must have
 * their rate pinned (pinReceiptRate) before their quantity changed.
 */
const repriceReturn = async (pr, session) => {
  const money = priceStoredReturn(pr.items.map((it) => ({ qty: it.returnQty || 0, item: it })), !!pr.isInterState, await roundOffGst(session));
  pr.items.forEach((it, i) => Object.assign(it, money.lines[i]));
  Object.assign(pr, { subtotal: money.subtotal, cgstAmount: money.cgstAmount, sgstAmount: money.sgstAmount, igstAmount: money.igstAmount, totalGstAmount: money.totalGstAmount, totalAmount: money.totalAmount });
};

/**
 * The PO and MRs after a review: scrapped goods close the PO line short (it stops waiting for them), kept goods
 * count as received (also while the PO's status says received / closed, never while it is on hold or cancelled).
 */
const applyReviewToPo = async (pr, scrapByLine, keptAny, userId, session) => {
  const poSvc = require('./purchaseOrder.service');
  if (Object.keys(scrapByLine).length) {
    const po = await PurchaseOrder.findById(pr.purchaseOrder).session(session);
    if (po) {
      const closed = [];
      Object.entries(scrapByLine).forEach(([i, qty]) => {
        const item = pr.items[i];
        const line = poLineOf(po, item);
        if (!line) return;
        const open = Math.max(0, (line.quantity || 0) - (line.receivedQty || 0) - (line.shortClosedQty || 0));
        const close = round6(Math.min(qty, open));
        if (!(close > 0)) return;
        line.shortClosedQty = round6((line.shortClosedQty || 0) + close);
        item.scrapClosedQty = round6((item.scrapClosedQty || 0) + close);
        closed.push({ itemName: item.itemName, unit: item.unit, qty: close });
      });
      if (closed.length) appendPoRemark(po, `Closed short: ${qtyText(closed)} (rejected goods of ${pr.returnNumber} scrapped on review)`);
      if ([PO_STATUS.PARTIALLY_RECEIVED, PO_STATUS.SENT_TO_VENDOR, PO_STATUS.ACKNOWLEDGED].includes(po.poStatus) && po.isFullyReceived) po.poStatus = poSvc.settledStatus(po);
      po.updatedBy = userId;
      await po.save({ session });
    }
  }
  if (keptAny) await poSvc.updateReceivedQty(pr.purchaseOrder, null, pr.grn, userId, session, { acceptingRejected: true });
  await poSvc.recomputeMrsOf(await PurchaseOrder.findById(pr.purchaseOrder).select('materialRequisition materialRequisitions items.sources').session(session).lean(), session);
};

/** Nothing left to return or re-test: the return is closed (the supplier is asked for nothing) */
const closeIfNothingLeft = (pr, now) => {
  if (pr.items.some((it) => (it.returnQty || 0) > EPS || (it.retestQty || 0) > EPS)) return false;
  const kept = pr.items.reduce((t, it) => t + (it.keptQty || 0), 0);
  const scrapped = pr.items.reduce((t, it) => t + (it.scrappedQty || 0), 0);
  pr.returnStatus = PR.CLOSED;
  pr.docstatus = DOCSTATUS.SUBMITTED;
  pr.closedAt = now;
  pr.dispositionRemarks = `Nothing to return after review${kept ? ': kept (use as is)' : ''}${kept && scrapped ? ' and' : ''}${scrapped ? ' scrapped' : ''}`;
  return true;
};

/** The PO of a return under review: not on hold (nothing moves), not cancelled */
const assertPoOpenForReview = (po) => {
  if (po?.hold?.active) throw ApiError.badRequest(`${po.poNumber} is on hold${po.hold.reason ? ` (${po.hold.reason})` : ''}. Resume it before reviewing its rejected goods.`);
  if (po?.poStatus === PO_STATUS.CANCELLED) throw ApiError.badRequest(`${po.poNumber} is cancelled.`);
};

/**
 * Kept goods count as received: the PO line must still have room for them (ordered + over-receipt tolerance, less
 * received, closed short and goods receipts still in progress, which would otherwise be refused when they post)
 */
const assertKeepRoom = async (po, open, item, qty, session) => {
  const line = po ? poLineOf(po, item) : null;
  if (!line) return;
  const { overReceiptTolerance, maxReceivableOf } = require('./inventorySettings.service');
  const tolerance = await overReceiptTolerance(session);
  const inGrns = open?.byLine?.get(String(line._id)) || 0;
  const room = round6(maxReceivableOf(line.quantity, tolerance, line.shortClosedQty || 0) - (line.receivedQty || 0) - inGrns);
  if (qty > room + 1e-6) {
    const grns = (open?.numbers?.get(String(line._id)) || []).join(', ');
    throw ApiError.badRequest(`"${item.itemName}": only ${Math.max(0, room)} ${item.unit} can be kept on ${po.poNumber}${inGrns ? ` (${inGrns} ${item.unit} are in goods receipts still in progress: ${grns}; post or cancel them first)` : ''}.`);
  }
};

const lineByIdOf = (pr, lineId) => pr.items.findIndex((it) => String(it._id) === String(lineId));

/**
 * Review of rejected goods (manager, purchaseReturn_resolve): per line, how much is kept (use as is, with the
 * deviation note), sent to retest, scrapped; the rest stays to be returned. Before the supplier decides and before
 * the goods leave. Kept goods move from quarantine to the GRN line's bin at their quarantine value and count as
 * received on the PO (the MR and Job Card reservation follow); scrapped goods are written off and the PO stops
 * waiting for them; the return keeps (and is priced for) only what still goes back, and closes when nothing does.
 * @param {{ lines: Array<{ lineId, keep?, retest?, scrap? }>, note }} data
 */
const reviewRejected = async (id, userId, { lines = [], note, reviewSeq } = {}) => {
  const text = String(note || '').trim();
  if (text.length < 5) throw ApiError.badRequest('Write the review note: why the goods are kept, re-tested or scrapped (at least 5 characters).');
  const pr0 = await loadFull(id);
  const check = (pr) => {
    if (!REVIEWABLE.includes(pr.returnStatus)) {
      throw ApiError.badRequest(`${pr.returnNumber} is ${String(pr.returnStatus).replace(/_/g, ' ')}: rejected goods are reviewed before the supplier decides (replacement or debit note).`);
    }
    if (isDispatched(pr)) throw ApiError.badRequest(`${dispatchedText(pr)}, so they cannot be reviewed any more.`);
  };
  check(pr0);
  // reviewSeq: how many review entries the user's page showed (sent by the page); else the state at this request
  const expectedSeq = Number.isInteger(reviewSeq) ? reviewSeq : (pr0.reviewLog || []).length;
  const wanted = new Map();
  lines.forEach((l) => {
    const i = lineByIdOf(pr0, l.lineId);
    if (i === -1) throw ApiError.badRequest(`An item is no longer on ${pr0.returnNumber}. Reload the return.`);
    if (wanted.has(i)) throw ApiError.badRequest(`"${pr0.items[i].itemName}" was given twice.`);
    const part = { keep: num(l.keep), retest: num(l.retest), scrap: num(l.scrap) };
    if (part.keep + part.retest + part.scrap > 0) wanted.set(i, part);
  });
  if (!wanted.size) throw ApiError.badRequest('Enter a quantity to keep, re-test or scrap on at least one line.');
  if ([...wanted.values()].some((p) => p.retest > 0) && !RETESTABLE.includes(pr0.returnStatus)) {
    throw ApiError.badRequest(`${pr0.returnNumber} was already sent to the supplier: a retest is chosen before it is sent. Keep or scrap the goods instead, or let the supplier take them back.`);
  }

  const now = new Date();
  const summary = [];
  await withTransaction(async (session) => {
    const pr = await PurchaseReturn.findOne({ _id: pr0._id, status: { $ne: STATUS.DELETED } }).session(session);
    if (!pr) throw ApiError.notFound('Purchase return not found');
    check(pr);
    // Checked again on the state inside the transaction: a send at the same moment must not leave a sent return with
    // an open retest (it could then never be recorded)
    if ([...wanted.values()].some((p) => p.retest > 0) && !RETESTABLE.includes(pr.returnStatus)) {
      throw ApiError.conflict(`${pr.returnNumber} was sent to the supplier in the meantime: a retest is chosen before it is sent. Reload it.`);
    }
    // The review the user saw: a second click, a retry or someone else's review in the meantime is refused
    const seq = (pr.reviewLog || []).length;
    if (seq !== expectedSeq) throw ApiError.conflict(`${pr.returnNumber} was reviewed in the meantime. Reload it and check before reviewing again.`);
    const grn = await GRN.findById(pr.grn).session(session).lean();
    if (!grn) throw ApiError.badRequest(`The goods receipt of ${pr.returnNumber} no longer exists.`);
    const po = await PurchaseOrder.findById(pr.purchaseOrder).session(session);
    assertPoOpenForReview(po);
    // Keep: the PO line must have room, after the goods receipts still in progress (they would be refused later)
    const openGrns = await require('./purchaseOrder.service').openGrnQtyByLine(po, session);
    const scrapByLine = {};
    let keptAny = false;
    // The price of each line stays the receipt's: kept before its quantity changes (older returns had none stored)
    pr.items.forEach(pinReceiptRate);
    for (const [i, part] of wanted) {
      const it = pr.items[i];
      // What can still be decided: not yet replaced by the supplier's goods (those must go back)
      const open = round6((it.returnQty || 0) - (it.replacedQty || 0));
      const total = round6(part.keep + part.retest + part.scrap);
      if (total > open + EPS) {
        throw ApiError.badRequest(`"${it.itemName}": ${total} ${it.unit} is more than the ${Math.max(0, open)} ${it.unit} still to decide${it.replacedQty ? ` (${it.replacedQty} were already replaced by the supplier)` : ''}.`);
      }
      const key = `PurchaseReturn:${pr._id}:review-${seq}:line-${i}`;
      // eslint-disable-next-line no-await-in-loop
      if (part.keep > 0) await assertKeepRoom(po, openGrns, it, part.keep, session);
      if (part.keep > 0) {
        // eslint-disable-next-line no-await-in-loop
        await releaseFromQuarantine(pr, grn, i, part.keep, 'kept', `${key}:kept`, userId, `${pr.returnNumber}: rejected goods kept after review (use as is): ${text}`, session);
        it.keptQty = round6((it.keptQty || 0) + part.keep);
        keptAny = true;
        pr.reviewLog.push({ action: 'accepted', lineId: it._id, itemName: it.itemName, qty: part.keep, unit: it.unit, note: text, by: userId, at: now });
        summary.push(`${part.keep} ${it.unit} ${it.itemName} kept (use as is)`);
      }
      if (part.scrap > 0) {
        // eslint-disable-next-line no-await-in-loop
        await releaseFromQuarantine(pr, grn, i, part.scrap, 'scrap', `${key}:scrap`, userId, `${pr.returnNumber}: rejected goods scrapped after review: ${text}`, session);
        it.scrappedQty = round6((it.scrappedQty || 0) + part.scrap);
        scrapByLine[i] = part.scrap;
        pr.reviewLog.push({ action: 'scrapped', lineId: it._id, itemName: it.itemName, qty: part.scrap, unit: it.unit, note: text, by: userId, at: now });
        summary.push(`${part.scrap} ${it.unit} ${it.itemName} scrapped`);
      }
      if (part.retest > 0) {
        it.retestQty = round6((it.retestQty || 0) + part.retest);
        pr.reviewLog.push({ action: 'retest', lineId: it._id, itemName: it.itemName, qty: part.retest, unit: it.unit, note: text, by: userId, at: now });
        summary.push(`${part.retest} ${it.unit} ${it.itemName} sent to retest`);
      }
      it.returnQty = round6((it.returnQty || 0) - total);
    }
    await repriceReturn(pr, session);
    const closed = closeIfNothingLeft(pr, now);
    pr.updatedBy = userId;
    pr.communicationLog.push({ type: 'reviewed', by: userId, detail: `Reviewed: ${summary.join(', ')}. ${text}${closed ? ' · nothing left to return: closed' : ''}`, at: now });
    await pr.save({ session });
    await GRN.updateOne({ _id: grn._id }, { $set: { retestPending: retestOpen(pr) } }, { session });
    await applyReviewToPo(pr, scrapByLine, keptAny, userId, session);
    // Scrap closed PO lines short: remembered on the return line (given back if the GRN is ever cancelled)
    if (Object.keys(scrapByLine).length) await PurchaseReturn.updateOne({ _id: pr._id }, { $set: Object.fromEntries(pr.items.map((it, i) => [`items.${i}.scrapClosedQty`, it.scrapClosedQty || 0])) }, { session });
  });
  logger.info('Purchase return reviewed', { returnNumber: pr0.returnNumber, userId, summary });

  const pr = await loadFull(id);
  // The supplier already has the return: tell it what it is (no longer) asked to take back
  if ([PR.SENT_TO_VENDOR, PR.ACKNOWLEDGED].includes(pr0.returnStatus) && pr0.emailStatus === 'sent' && !emailBlocker()) {
    const left = (pr.items || []).filter((i) => (i.returnQty || 0) > 0);
    await sendNotice(pr, { userId, note: left.length ? `Updated: after our review we keep part of the rejected goods (${summary.join(', ')}). Only the quantities below are to be returned.` : `Updated: after our review we keep the rejected goods (${summary.join(', ')}). Nothing is to be returned; please disregard this return.` }).catch((error) => logger.error('Review notice email failed', { returnNumber: pr.returnNumber, error: error.message }));
    return loadFull(id);
  }
  return pr;
};

/**
 * Retest result (Quality Check, grn_update): of what the manager sent to retest, how much passed (kept: into stock,
 * counts as received) and how much failed again (back to be returned). The whole retest quantity of a line is
 * decided at once.
 * @param {{ lines: Array<{ lineId, passed, failed }>, note }} data
 */
const recordRetestResult = async (id, userId, { lines = [], note } = {}) => {
  const text = String(note || '').trim();
  const pr0 = await loadFull(id);
  if (!retestOpen(pr0)) throw ApiError.badRequest(`Nothing of ${pr0.returnNumber} is waiting for a retest.`);
  // A retest is a quality check of the same receipt: whoever received the GRN records it only with the own right
  // grn_qcOwn ("QC own receipt"), exactly like Complete QC (grn.service assertNotReceiver). 403 before anything moves
  const receipt = await GRN.findById(pr0.grn?._id || pr0.grn).select('grnNumber createdBy receivedBy').lean();
  if (receipt) {
    const people = [receipt.createdBy, receipt.receivedBy].filter(Boolean).map(String);
    const missing = await require('../../../core/utils/hasPermission').missingOwnRight(userId, 'qc', people.includes(String(userId)));
    if (missing) throw ApiError.forbidden(`You received ${receipt.grnNumber}: only a role with '${missing.label}' may record the retest of its rejected goods (the receiver is not the inspector). Ask a QC inspector, or log in as one.`);
  }
  const results = new Map();
  lines.forEach((l) => {
    const i = lineByIdOf(pr0, l.lineId);
    if (i === -1) throw ApiError.badRequest(`An item is no longer on ${pr0.returnNumber}. Reload the page.`);
    results.set(i, { passed: num(l.passed), failed: num(l.failed) });
  });
  const now = new Date();
  const summary = [];
  await withTransaction(async (session) => {
    const pr = await PurchaseReturn.findOne({ _id: pr0._id, status: { $ne: STATUS.DELETED } }).session(session);
    if (!pr || !RETESTABLE.includes(pr.returnStatus) || !retestOpen(pr)) throw ApiError.conflict(`${pr0.returnNumber} changed in the meantime. Reload the page.`);
    const grn = await GRN.findById(pr.grn).session(session).lean();
    const po = await PurchaseOrder.findById(pr.purchaseOrder).session(session);
    assertPoOpenForReview(po);
    const openGrns = await require('./purchaseOrder.service').openGrnQtyByLine(po, session);
    const seq = (pr.reviewLog || []).length;
    let keptAny = false;
    pr.items.forEach(pinReceiptRate);
    pr.items.forEach((it, i) => {
      if ((it.retestQty || 0) > EPS && !results.has(i)) throw ApiError.badRequest(`Give the retest result for "${it.itemName}" too (${it.retestQty} ${it.unit}).`);
    });
    for (const [i, r] of results) {
      const it = pr.items[i];
      const waiting = round6(it.retestQty || 0);
      if (!(waiting > 0)) throw ApiError.badRequest(`"${it.itemName}" is not waiting for a retest.`);
      if (Math.abs(r.passed + r.failed - waiting) > 1e-6) throw ApiError.badRequest(`"${it.itemName}": passed + failed must be the ${waiting} ${it.unit} re-tested (got ${round6(r.passed + r.failed)}).`);
      if (r.passed > 0) {
        // eslint-disable-next-line no-await-in-loop
        await assertKeepRoom(po, openGrns, it, r.passed, session);
        // eslint-disable-next-line no-await-in-loop
        await releaseFromQuarantine(pr, grn, i, r.passed, 'kept', `PurchaseReturn:${pr._id}:retest-${seq}:line-${i}:kept`, userId, `${pr.returnNumber}: passed the retest${text ? `: ${text}` : ''}`, session);
        it.keptQty = round6((it.keptQty || 0) + r.passed);
        keptAny = true;
        pr.reviewLog.push({ action: 'retest_passed', lineId: it._id, itemName: it.itemName, qty: r.passed, unit: it.unit, note: text || undefined, by: userId, at: now });
        summary.push(`${r.passed} ${it.unit} ${it.itemName} passed`);
      }
      if (r.failed > 0) {
        it.returnQty = round6((it.returnQty || 0) + r.failed);
        pr.reviewLog.push({ action: 'retest_failed', lineId: it._id, itemName: it.itemName, qty: r.failed, unit: it.unit, note: text || undefined, by: userId, at: now });
        summary.push(`${r.failed} ${it.unit} ${it.itemName} failed again (to be returned)`);
      }
      it.retestQty = 0;
    }
    await repriceReturn(pr, session);
    const closed = closeIfNothingLeft(pr, now);
    pr.updatedBy = userId;
    pr.communicationLog.push({ type: 'retest_result', by: userId, detail: `Retest: ${summary.join(', ')}${text ? `. ${text}` : ''}${closed ? ' · nothing left to return: closed' : ''}`, at: now });
    await pr.save({ session });
    await GRN.updateOne({ _id: pr.grn }, { $set: { retestPending: false } }, { session });
    if (keptAny) await applyReviewToPo(pr, {}, true, userId, session);
  });
  logger.info('Purchase return retest recorded', { returnNumber: pr0.returnNumber, userId, summary });
  return loadFull(id);
};

module.exports = {
  reviewRejected,
  recordRetestResult,
  retestOpen,
  reverseScrapShortClose,
  recordDispute,
  resolveSupplierDispute,
  proposedRecoveredCharges,
  debitNotePreview,
  loadFull,
  createFromGrn,
  sendToSupplier,
  resendEmail,
  getSupplierLink,
  recordDecision,
  switchToDebitNote,
  applyReplacementReceipts,
  remindReplacement,
  recordGoodsReturned,
  cancel,
  onDebitNoteSettled,
  onDebitNoteCancelled,
  log,
  DECIDABLE,
  SENT,
};
