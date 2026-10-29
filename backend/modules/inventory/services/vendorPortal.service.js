const fs = require('fs');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC
const path = require('path');
const mongoose = require('mongoose');
const { Joi } = require('../../../validators');
const { VendorRFQ, VendorQuote } = require('../models');
// Registered by the master module; looked up when used so load order does not matter
const Supplier = () => mongoose.model('Supplier');
const ApiError = require('../../../core/utils/ApiError');
const { RFQ_STATUS, QUOTE_STATUS } = require('../../../core/config/constants');
const mailer = require('../../../core/utils/mailer');
const vendorLinks = require('./vendorLink.service');
const templates = require('./rfqEmail.templates');
const { rfqStatusFromResponses } = require('./vendorRFQ.service');
const { paymentTermsLabel } = require('./enums');
const { logCommunication } = require('./rfqCommunication.service');
const logger = require('../../../utils/logger');
const storage = require('../../../core/utils/fileStorage');

/**
 * Supplier quotation page (public, reached through a private link).
 *
 * What a supplier can see: our company name, the RFQ number, deadline, items, terms, the buyer's name
 * and their own quote. Never: other suppliers, their prices, the MR, Job Card or any internal data.
 */

const UPLOAD_ROOT = path.join(__dirname, '../../../uploads/vendor-quotes');
const MAX_ATTACHMENTS = 5;
// All of one supplier's attachments on its quotation together (each file is at most 10 MB)
const MAX_TOTAL_ATTACHMENT_MB = 25;
const MAX_TOTAL_ATTACHMENT_BYTES = MAX_TOTAL_ATTACHMENT_MB * 1024 * 1024;
const MAX_QUOTE_VALIDITY_DAYS = 365;

// One generic message for unknown, replaced and malformed links (no hint about which)
const LINK_NOT_FOUND_MESSAGE = 'This quotation link is not valid. It may have been replaced by a newer link. Please contact the buyer.';
const linkNotFound = () => ApiError.notFound(LINK_NOT_FOUND_MESSAGE);

/** Page state from the RFQ status, the supplier's entry and the deadline */
const pageState = (rfq, entry, now = new Date()) => {
  if (rfq.rfqStatus === RFQ_STATUS.DRAFT) return 'not_open';
  if (rfq.rfqStatus === RFQ_STATUS.CANCELLED) return 'cancelled';
  if (entry?.responseStatus === 'withdrawn') return 'withdrawn';
  // The buyer sent the quotations for Quotation Review: nothing changes until the reviewer sends it back
  if (rfq.quotationReviewLock) return 'in_review';
  // Reopened for revision by the buyer (#12): open for this supplier until then, deadline or award notwithstanding
  if (isReopened(entry, now)) return 'open';
  if ([RFQ_STATUS.CLOSED, RFQ_STATUS.PO_GENERATED].includes(rfq.rfqStatus)) return 'closed';
  if (rfq.validUntil && new Date(rfq.validUntil) < now) return 'deadline_passed';
  return 'open';
};
const isReopened = (entry, now = new Date()) => !!(entry?.revisionOpenUntil && new Date(entry.revisionOpenUntil) > now);
/** The deadline this supplier sees: its revision window when reopened, else the RFQ deadline */
const effectiveDeadline = (rfq, entry, now = new Date()) => (isReopened(entry, now) ? entry.revisionOpenUntil : rfq.validUntil);

const STATE_MESSAGES = {
  not_open: 'This RFQ is not open for quotations yet.',
  cancelled: 'This RFQ has been cancelled. No quotation is needed.',
  withdrawn: 'The buyer no longer needs a quotation from you for this RFQ. No action is needed. Thank you.',
  closed: 'This RFQ is closed. Thank you for your response.',
  in_review: 'The buyer is reviewing the quotations received. Your quotation cannot be changed now; please contact the buyer if needed.',
  deadline_passed: 'The deadline for this RFQ has passed. Please contact the buyer if you still want to quote.',
};

/** Resolve a token to its RFQ and supplier entry (throws the generic not-found error) */
const resolve = async (token, { session = null } = {}) => {
  const link = await vendorLinks.findActiveByToken(token);
  if (!link) throw linkNotFound();
  const query = VendorRFQ.findOne({ _id: link.vendorRFQ, status: { $ne: 2 } })
    .populate('createdBy', 'name email')
    .lean();
  if (session) query.session(session);
  const rfq = await query;
  if (!rfq) throw linkNotFound();
  const entry = (rfq.suppliers || []).find((s) => String(s._id) === String(link.supplierEntry));
  if (!entry) throw linkNotFound();
  return { link, rfq, entry };
};

const toNumber = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

const publicItem = (item, index) => ({
  index,
  itemName: item.itemName,
  itemType: item.itemType,
  itemCode: item.itemCode || '',
  specification: item.specification || '',
  requestedGsm: toNumber(item.requestedGsm),
  requestedSizeLength: item.requestedSizeLength || '',
  requestedSizeWidth: item.requestedSizeWidth || '',
  quantity: item.quantity,
  unit: item.unit,
  deliveryLocation: item.deliveryLocation || '',
  remarks: item.remarks || '',
});

const publicQuote = (quote) => {
  if (!quote) return null;
  return {
    quoteNumber: quote.quoteNumber,
    submittedAt: quote.createdAt,
    lastRevisedAt: quote.lastRevisedAt || null,
    revision: quote.revision || 0,
    status: quote.quoteStatus || 'received',
    validityHistory: (quote.validityHistory || []).map((h) => ({ from: h.from || null, to: h.to, at: h.at, by: h.by })),
    submittedVia: quote.submittedVia || 'manual',
    supplierRefNumber: quote.supplierRefNumber || '',
    quoteDate: quote.quoteDate || quote.createdAt,
    validUntil: quote.validUntil,
    freightCharges: quote.freightCharges || 0,
    packingCharges: quote.packingCharges || 0,
    otherCharges: quote.otherCharges || 0,
    paymentTerms: quote.paymentTerms || '',
    deliveryTerms: quote.deliveryTerms || '',
    warrantyTerms: quote.warrantyTerms || '',
    remarks: quote.remarks || '',
    contact: {
      name: quote.submittedBy?.name || '',
      email: quote.submittedBy?.email || '',
      phone: quote.submittedBy?.phone || '',
    },
    subtotal: quote.subtotal,
    totalGst: quote.totalGst,
    grandTotal: quote.grandTotal,
    items: (quote.items || []).map((i) => ({
      rfqItemIndex: i.rfqItemIndex,
      isAvailable: i.isAvailable !== false,
      quotedQty: i.quotedQty,
      rate: i.rate,
      gstPercent: i.gstPercent,
      deliveryDays: i.deliveryDays ?? null,
      hasAlternateSpec: !!i.hasAlternateSpec,
      offeredGsm: toNumber(i.offeredGsm),
      offeredSizeLength: i.offeredSizeLength || '',
      offeredSizeWidth: i.offeredSizeWidth || '',
      alternateSpecReason: i.alternateSpecReason || '',
      remarks: i.remarks || '',
      amount: i.amount,
      gstAmount: i.gstAmount,
      totalAmount: i.totalAmount,
    })),
    attachments: (quote.attachments || []).map((a) => ({ id: String(a._id), fileName: a.fileName, fileType: a.fileType })),
  };
};

/** Data for the quotation page; also records that the supplier opened it */
const getPage = async (token) => {
  const { rfq, entry } = await resolve(token);
  const supplier = await Supplier().findById(entry.supplier).select('supplierName concernPersonName email concernPersonEmail phoneNo concernPersonPhoneNo state gstNo gstRegistrationType').lean();
  const quote = entry.quoteId
    ? await VendorQuote.findOne({ _id: entry.quoteId, status: { $ne: 2 } }).lean()
    : await VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: entry.supplier, status: { $ne: 2 } }).lean();

  // View tracking (bookkeeping only: not part of the RFQ's change history)
  const now = new Date();
  const firstView = !entry.firstViewedAt;
  await VendorRFQ.collection.updateOne(
    { _id: rfq._id, 'suppliers._id': entry._id },
    {
      $set: { 'suppliers.$.lastViewedAt': now, ...(firstView ? { 'suppliers.$.firstViewedAt': now } : {}) },
      $inc: { 'suppliers.$.viewCount': 1 },
    }
  );
  if (firstView && rfq.rfqStatus !== RFQ_STATUS.DRAFT) {
    await logCommunication(rfq._id, [{ type: 'link_opened', supplier: entry.supplier, supplierName: supplier?.supplierName, detail: 'Opened the quotation page' }]);
  }

  const state = pageState(rfq, entry, now);
  const c = templates.company();
  const reopened = isReopened(entry, now);
  const quoteLocked = quote && quote.quoteStatus !== QUOTE_STATUS.RECEIVED && !reopened;
  // Awarded quantities of this supplier's quotation: a revision must keep offering at least these
  const awarded = quote ? (rfq.awards || []).filter((a) => String(a.quote) === String(quote._id)).map((a) => ({ rfqItemIndex: a.rfqItemIndex, quantity: a.quantity })) : [];
  return {
    state,
    stateMessage: STATE_MESSAGES[state] || null,
    canSubmit: state === 'open' && !quoteLocked,
    // GST % the supplier may choose (Inventory settings gst_rates)
    gstRates: await require('./gstSettings').gstRateList(),
    // Validity extension (#12): any quotation that exists, while the RFQ is live (the buyer may still order on it
    // or re-award to it)
    canExtend: !!quote && !['cancelled', 'withdrawn', 'not_open', 'in_review'].includes(state),
    reopened: reopened ? { until: entry.revisionOpenUntil, reason: entry.revisionReason || '' } : null,
    awarded,
    serverTime: now.toISOString(),
    company: { name: c.name, address: c.address, phone: c.phone, email: c.email, gstin: c.gstin },
    buyer: rfq.createdBy ? { name: rfq.createdBy.name || '', email: rfq.createdBy.email || '' } : null,
    // GST preview on the page uses the same engine as the ERP (CGST + SGST, or IGST for another state). Once a
    // quotation exists it keeps the basis it was priced on (vendorQuote.model taxBasis): a revision is priced on it
    // too, so the preview is the quote's own basis, not today's supplier master / settings
    gst: await (async () => {
      const b = quote?.taxBasis;
      if (b?.at) return { isInterState: !!b.isInterState, chargesGst: b.chargesGst !== false, roundOff: !!b.roundOff, placeOfSupply: b.placeOfSupply || null, asOf: b.at };
      const p = require('./supplierTax').taxProfileOf(supplier);
      return { isInterState: p.isInterState, chargesGst: p.chargesGst !== false, roundOff: await require('./gstSettings').roundOffGst(), placeOfSupply: p.placeOfSupply || null, asOf: null };
    })(),
    supplier: {
      name: supplier?.supplierName || 'Supplier',
      contactName: supplier?.concernPersonName || '',
      email: supplier?.email || supplier?.concernPersonEmail || '',
      phone: supplier?.concernPersonPhoneNo || supplier?.phoneNo || '',
    },
    rfq: {
      rfqNumber: rfq.rfqNumber,
      rfqDate: rfq.rfqDate,
      validUntil: effectiveDeadline(rfq, entry, now),
      expectedDeliveryDate: rfq.expectedDeliveryDate || null,
      paymentTerms: rfq.paymentTerms || '',
      // Our payment terms, shown to the supplier read-only (they quote on them; they cannot choose them)
      paymentTermsLabel: paymentTermsLabel(rfq.paymentTerms),
      deliveryTerms: rfq.deliveryTerms || '',
      specialInstructions: rfq.specialInstructions || '',
      // Days the quotation should stay valid (asked by the buyer)
      quotationValidity: rfq.quotationValidity || null,
      items: (rfq.items || []).map(publicItem),
    },
    response: {
      status: entry.quoteReceived ? 'quoted' : entry.responseStatus || 'pending',
      respondedAt: entry.respondedAt || null,
      declineReason: entry.declineReason || '',
    },
    quote: publicQuote(quote),
    limits: { maxAttachments: MAX_ATTACHMENTS, maxFileSizeMb: 10, maxTotalSizeMb: MAX_TOTAL_ATTACHMENT_MB },
  };
};

// ------------------------------------------------------------------ validation

const text = (max) => Joi.string().trim().max(max).allow('', null);

const portalItemSchema = Joi.object({
  rfqItemIndex: Joi.number().integer().min(0).required(),
  isAvailable: Joi.boolean().required(),
  quotedQty: Joi.when('isAvailable', {
    is: true,
    then: Joi.number().positive().max(1e9).required().messages({ 'any.required': 'Quantity is required', 'number.positive': 'Quantity must be more than 0' }),
    otherwise: Joi.any().strip(),
  }),
  rate: Joi.when('isAvailable', {
    is: true,
    then: Joi.number().positive().max(1e9).precision(4).required().messages({ 'any.required': 'Rate is required', 'number.positive': 'Rate must be more than 0' }),
    otherwise: Joi.any().strip(),
  }),
  gstPercent: Joi.when('isAvailable', {
    is: true,
    then: Joi.number().min(0).max(28).required().messages({ 'any.required': 'GST % is required' }),
    otherwise: Joi.any().strip(),
  }),
  deliveryDays: Joi.when('isAvailable', {
    is: true,
    then: Joi.number().integer().min(0).max(365).required().messages({ 'any.required': 'Delivery days are required' }),
    otherwise: Joi.any().strip(),
  }),
  hasAlternateSpec: Joi.boolean().default(false),
  offeredGsm: Joi.number().min(0).max(5000).allow(null, ''),
  offeredSizeLength: text(30),
  offeredSizeWidth: text(30),
  alternateSpecReason: Joi.when('hasAlternateSpec', {
    is: true,
    then: Joi.string().trim().min(3).max(300).required().messages({ 'any.required': 'Explain the different specification you offer', 'string.empty': 'Explain the different specification you offer' }),
    otherwise: text(300),
  }),
  remarks: text(300),
});

const submitSchema = Joi.object({
  // Optional: defaults to the contact person in the supplier master
  contactName: Joi.string().trim().max(100).allow('', null),
  quoteDate: Joi.date().iso().custom(notAfterToday).allow(null, '').messages({ 'date.max': 'Quote date cannot be in the future' }),
  contactEmail: Joi.string().trim().email({ tlds: { allow: false } }).max(150).allow('', null),
  contactPhone: Joi.string().trim().pattern(/^[0-9+\-\s()]{6,20}$/).allow('', null).messages({ 'string.pattern.base': 'Phone number looks wrong' }),
  supplierRefNumber: text(50),
  validUntil: Joi.date().iso().required().messages({ 'any.required': 'Quotation validity date is required' }),
  freightCharges: Joi.number().min(0).max(1e9).default(0),
  packingCharges: Joi.number().min(0).max(1e9).default(0),
  otherCharges: Joi.number().min(0).max(1e9).default(0),
  // No paymentTerms: they are set by the buyer on the RFQ; a value sent by the page is dropped (stripUnknown)
  deliveryTerms: text(500),
  warrantyTerms: text(500),
  remarks: text(1000),
  items: Joi.array().items(portalItemSchema).min(1).required(),
  removeAttachmentIds: Joi.array().items(Joi.string().hex().length(24)).default([]),
});

const declineSchema = Joi.object({
  contactName: Joi.string().trim().max(100).allow('', null),
  reason: Joi.string().trim().min(5).max(500).required().messages({ 'any.required': 'Please tell us why', 'string.min': 'Please give a short reason (at least 5 characters)', 'string.empty': 'Please tell us why' }),
});

const validationError = (error) => {
  const messages = error.details.map((d) => d.message.replace(/["]/g, ''));
  const err = ApiError.badRequest(messages[0]);
  err.errors = messages;
  return err;
};

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/** Delete files uploaded with a request that was refused */
const discardFiles = (files = []) => {
  files.forEach((f) => fs.promises.unlink(f.path).catch(() => {}));
};

/** Full path of a stored quotation attachment, or null when it points outside the quotation upload folder */
const attachmentPath = (file) => {
  if (!file?.fileUrl) return null;
  const fullPath = path.resolve(path.join(__dirname, '../../../uploads'), file.fileUrl);
  return fullPath.startsWith(path.resolve(UPLOAD_ROOT) + path.sep) ? fullPath : null;
};

/** Size of stored attachments (on disk: its file; on Cloudinary: as recorded; a missing file counts as 0) */
const storedSize = async (attachments = []) => {
  const sizes = await Promise.all(attachments.map((a) => {
    if (a.provider === 'cloudinary') return Number(a.size) || 0;
    const full = attachmentPath(a);
    return full ? fs.promises.stat(full).then((st) => st.size).catch(() => 0) : 0;
  }));
  return sizes.reduce((sum, n) => sum + n, 0);
};

/** Remove the files of attachments that were replaced / removed (after the change is saved) */
const removeStoredFiles = (attachments = []) => {
  attachments.forEach((a) => {
    if (a.provider === 'cloudinary') { storage.remove(a); return; }
    const full = attachmentPath(a);
    if (full) fs.promises.unlink(full).catch(() => {});
  });
};

/**
 * New quotation files go to Cloudinary when it is set up (the server disk is wiped on a Render restart). Done after
 * the quotation is saved: a file that cannot be moved simply stays on disk, nothing is lost.
 */
const moveToCloud = async (quoteId, fileUrls = []) => {
  if (!storage.isCloud() || !quoteId || !fileUrls.length) return;
  const quote = await VendorQuote.findById(quoteId).select('vendorRFQ attachments').lean();
  for (const a of (quote?.attachments || []).filter((x) => fileUrls.includes(x.fileUrl) && x.provider !== 'cloudinary')) {
    const full = attachmentPath(a);
    if (!full) continue; // eslint-disable-line no-continue
    try {
      const stored = await storage.put({ path: full, fileName: a.fileName }, `vendor-quotes/${quote.vendorRFQ}`); // eslint-disable-line no-await-in-loop
      // eslint-disable-next-line no-await-in-loop
      await VendorQuote.updateOne({ _id: quoteId, 'attachments._id': a._id }, { $set: { 'attachments.$.provider': stored.provider, 'attachments.$.key': stored.key, 'attachments.$.size': stored.size } });
    } catch (error) {
      logger.warn('Quotation file kept on disk (Cloudinary upload failed)', { quoteId: String(quoteId), file: a.fileName, error: error.message });
    }
  }
};

/** Send one quotation file (Cloudinary, or the disk inside the quotation folder only) */
const sendQuoteFile = async (res, file) => {
  if (!file) throw ApiError.notFound('File not found');
  if (file.provider !== 'cloudinary' && !attachmentPath(file)) throw ApiError.notFound('File not found');
  try {
    await storage.send(res, { provider: file.provider === 'cloudinary' ? 'cloudinary' : 'disk', key: file.key || file.fileUrl, fileName: file.fileName, mimeType: file.fileType });
  } catch (error) {
    if (error.statusCode === 404) throw ApiError.notFound(error.message);
    throw error;
  }
};

const notifyBuyer = (rfq, supplierName, action, { total, reason } = {}) => {
  // BUYER_ALERT_TO sends every alert to one mailbox (e.g. a purchase team inbox, or while testing)
  const to = process.env.BUYER_ALERT_TO || rfq.createdBy?.email;
  if (!to || !mailer.isEmailConfigured()) return;
  const adminBase = (process.env.ADMIN_APP_URL || process.env.FRONTEND_URL || process.env.frontend_url || '').replace(/\/+$/, '');
  const adminUrl = adminBase ? `${adminBase}/admin/inventory/vendor-rfq?viewId=${rfq._id}` : null;
  const message = templates.buyerResponseAlert({ rfq, supplierName, action, total, adminUrl, reason });
  // Fire and forget: the supplier's submission must not wait for (or fail because of) our email
  mailer.sendMail({ to, subject: message.subject, html: message.html, text: message.text }).catch(() => {});
};

// ------------------------------------------------------------------ submit / decline

/**
 * Create or revise the supplier's quotation.
 * @param {Object} body - parsed form payload
 * @param {Array} files - uploaded attachments (multer)
 */
const submitQuote = async (token, body, files = [], meta = {}) => {
  const { value, error } = submitSchema.validate(body, { abortEarly: false, stripUnknown: true, convert: true });
  if (error) {
    discardFiles(files);
    throw validationError(error);
  }
  // GST % must be an allowed rate (setting gst_rates); the page offers only those
  try {
    await require('./gstSettings').assertGstRates(value.items.filter((i) => i.isAvailable), 'Item');
  } catch (e) {
    discardFiles(files);
    throw e;
  }

  // A quote valid "until 25 Oct" is valid for the whole of 25 Oct (India time)
  const validity = new Date(`${new Date(value.validUntil).toISOString().slice(0, 10)}T23:59:59.999+05:30`);
  const maxValidity = new Date(Date.now() + MAX_QUOTE_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  if (validity < startOfToday() || validity > maxValidity) {
    discardFiles(files);
    throw ApiError.badRequest('Quotation validity must be a date from today up to one year ahead');
  }

  const session = await mongoose.startSession();
  let outcome;
  try {
    await session.withTransaction(async () => {
      const { rfq, entry } = await resolve(token, { session });
      const state = pageState(rfq, entry);
      if (state !== 'open') throw ApiError.badRequest(STATE_MESSAGES[state]);

      // Every RFQ line answered exactly once; item details always come from the RFQ, never the browser
      const byIndex = new Map();
      for (const item of value.items) {
        if (item.rfqItemIndex >= rfq.items.length) throw ApiError.badRequest('The quotation contains an unknown item. Please reload the page.');
        if (byIndex.has(item.rfqItemIndex)) throw ApiError.badRequest('An item appears twice. Please reload the page.');
        byIndex.set(item.rfqItemIndex, item);
      }
      if (byIndex.size !== rfq.items.length) throw ApiError.badRequest('Please answer every item (quote it, or mark it as not available).');
      if (![...byIndex.values()].some((i) => i.isAvailable)) {
        throw ApiError.badRequest('All items are marked as not available. If you cannot supply anything, use "Not able to quote" instead.');
      }
      // A quantity below the requested one is fine (partial supply); above it is not
      for (const [index, answer] of byIndex) {
        const rfqItem = rfq.items[index];
        if (answer.isAvailable && Number(answer.quotedQty) > (Number(rfqItem.quantity) || 0) + 1e-9) {
          throw ApiError.badRequest(`${rfqItem.itemName}: we need ${rfqItem.quantity} ${rfqItem.unit || ''}. Please quote that quantity or less.`.replace(/ \./, '.'));
        }
      }

      const items = rfq.items.map((rfqItem, index) => {
        const answer = byIndex.get(index);
        const available = answer.isAvailable;
        return {
          rfqItemIndex: index,
          // Linked to the RFQ line by its id as well (the index stays for this page and older quotes)
          rfqItemId: rfqItem._id,
          itemType: rfqItem.itemType,
          itemName: rfqItem.itemName,
          itemCode: rfqItem.itemCode,
          specification: rfqItem.specification,
          requestedGsm: rfqItem.requestedGsm,
          requestedSizeLength: rfqItem.requestedSizeLength,
          requestedSizeWidth: rfqItem.requestedSizeWidth,
          requestedQty: rfqItem.quantity,
          unit: rfqItem.unit,
          // GST classification and unit factor of the RFQ line (B6, #36): a supplier never types them
          hsnCode: rfqItem.hsnCode || undefined,
          conversionFactor: rfqItem.conversionFactor || 1,
          stockUom: rfqItem.stockUom || undefined,
          isAvailable: available,
          quotedQty: available ? answer.quotedQty : 0,
          rate: available ? answer.rate : 0,
          gstPercent: available ? answer.gstPercent : 0,
          deliveryDays: available ? answer.deliveryDays : undefined,
          hasAlternateSpec: available && !!answer.hasAlternateSpec,
          offeredGsm: available && answer.hasAlternateSpec && answer.offeredGsm !== '' ? answer.offeredGsm : undefined,
          offeredSizeLength: available && answer.hasAlternateSpec ? answer.offeredSizeLength || undefined : undefined,
          offeredSizeWidth: available && answer.hasAlternateSpec ? answer.offeredSizeWidth || undefined : undefined,
          alternateSpecReason: available && answer.hasAlternateSpec ? answer.alternateSpecReason : undefined,
          remarks: answer.remarks || undefined,
        };
      });

      const supplierDoc = await Supplier().findById(entry.supplier).select('supplierName concernPersonName').session(session).lean();
      const contactName = value.contactName || supplierDoc?.concernPersonName || supplierDoc?.supplierName || 'Supplier';
      const existing = await VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: entry.supplier, status: { $ne: 2 } }).session(session);
      if (existing && existing.quoteStatus !== QUOTE_STATUS.RECEIVED && !isReopened(entry)) {
        throw ApiError.badRequest('Your quotation can no longer be changed. Please contact the buyer.');
      }
      // An awarded quotation revised after the award (#12) must still offer what was awarded
      if (existing && existing.quoteStatus === QUOTE_STATUS.SELECTED) {
        (rfq.awards || []).filter((a) => String(a.quote) === String(existing._id)).forEach((a) => {
          const rfqItem = rfq.items[a.rfqItemIndex] || {};
          const line = items.find((i) => i.rfqItemIndex === a.rfqItemIndex);
          if (!line || line.isAvailable === false || (Number(line.quotedQty) || 0) + 1e-9 < a.quantity) {
            throw ApiError.badRequest(`You were awarded ${a.quantity} ${rfqItem.unit || ''} of ${rfqItem.itemName || 'this item'}; the revised quotation must still offer at least that quantity.`.replace(/\s+of/, ' of'));
          }
        });
      }

      // Attachments: keep the ones not removed, add the new uploads (limit applies to the total)
      const kept = (existing?.attachments || []).filter((a) => !value.removeAttachmentIds.includes(String(a._id)));
      if (kept.length + files.length > MAX_ATTACHMENTS) {
        throw ApiError.badRequest(`You can attach at most ${MAX_ATTACHMENTS} files`);
      }
      const totalBytes = (await storedSize(kept)) + files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
      if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        throw ApiError.badRequest(`All attachments together can be at most ${MAX_TOTAL_ATTACHMENT_MB} MB. Remove a file or attach smaller files.`);
      }
      const removed = (existing?.attachments || []).filter((a) => value.removeAttachmentIds.includes(String(a._id)));
      const added = files.map((f) => ({
        fileName: f.originalname.slice(0, 150),
        fileUrl: `vendor-quotes/${rfq._id}/${f.filename}`,
        fileType: f.mimetype,
        uploadedAt: new Date(),
      }));

      const fields = {
        supplierRefNumber: value.supplierRefNumber || undefined,
        validUntil: validity,
        items,
        freightCharges: value.freightCharges,
        packingCharges: value.packingCharges,
        otherCharges: value.otherCharges,
        // The quote keeps the RFQ's payment terms as they were when it came in (point in time)
        paymentTerms: rfq.paymentTerms || undefined,
        deliveryTerms: value.deliveryTerms || undefined,
        // The page has no warranty field: keep what the purchase team entered instead of clearing it
        warrantyTerms: value.warrantyTerms !== undefined ? (value.warrantyTerms || undefined) : existing?.warrantyTerms,
        remarks: value.remarks || undefined,
        attachments: [...kept, ...added],
        submittedVia: 'vendor_link',
        submittedBy: { name: contactName, email: value.contactEmail || undefined, phone: value.contactPhone || undefined },
      };

      let quote;
      let revised = false;
      if (existing) {
        Object.assign(existing, fields);
        existing.revision = (existing.revision || 0) + 1;
        existing.lastRevisedAt = new Date();
        existing.quoteDate = value.quoteDate ? new Date(value.quoteDate) : new Date();
        quote = await existing.save({ session });
        revised = true;
      } else {
        quote = new VendorQuote({
          ...fields,
          quoteNumber: await VendorQuote.generateQuoteNumber(session),
          vendorRFQ: rfq._id,
          supplier: entry.supplier,
          quoteDate: value.quoteDate ? new Date(value.quoteDate) : new Date(),
          quoteStatus: QUOTE_STATUS.RECEIVED,
        });
        await quote.save({ session });
      }

      // Supplier entry + RFQ status (bookkeeping write, same transaction)
      const suppliers = rfq.suppliers.map((s) =>
        String(s._id) === String(entry._id) ? { ...s, quoteReceived: true, responseStatus: 'quoted' } : s
      );
      // An awarded RFQ stays awarded when a reopened quotation is revised
      const nextStatus = [RFQ_STATUS.CLOSED, RFQ_STATUS.PO_GENERATED].includes(rfq.rfqStatus) ? rfq.rfqStatus : rfqStatusFromResponses(suppliers);
      await VendorRFQ.collection.updateOne(
        {
          _id: rfq._id,
          rfqStatus: rfq.rfqStatus,
          responseRev: rfq.responseRev ?? null,
          quotationReviewLock: null,
          suppliers: { $elemMatch: { _id: entry._id, responseStatus: { $ne: 'withdrawn' } } },
        },
        {
          $inc: { responseRev: 1 },
          $set: {
            rfqStatus: nextStatus,
            'suppliers.$.quoteReceived': true,
            'suppliers.$.quoteId': quote._id,
            'suppliers.$.responseStatus': 'quoted',
            'suppliers.$.respondedAt': new Date(),
            'suppliers.$.respondedVia': 'vendor_link',
          },
          $unset: { 'suppliers.$.declineReason': '' },
        },
        { session }
      ).then((r) => {
        // The RFQ changed (e.g. a supplier was selected) while this was being saved
        if (!r.matchedCount) throw ApiError.conflict('The RFQ changed while you were submitting. Please reload the page and try again.');
      });

      await logCommunication(rfq._id, [{
        type: revised ? 'quote_revised' : 'quote_submitted',
        supplier: entry.supplier,
        supplierName: supplierDoc?.supplierName,
        byName: contactName,
        // The quotation and its total at this step (the history keeps them)
        quote: quote._id,
        amount: quote.grandTotal,
        detail: `${revised ? `Revised quotation ${quote.quoteNumber} (version ${quote.revision + 1})` : `Submitted quotation ${quote.quoteNumber}`} · total ₹${Number(quote.grandTotal || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        // Where it came from, for the audit trail only (not part of the text shown in Activity)
        ip: meta.ip || undefined,
      }], session);

      outcome = { rfq, supplierName: supplierDoc?.supplierName || 'Supplier', revised, total: quote.grandTotal, removed: removed.map((a) => (a.toObject ? a.toObject() : a)), quoteId: quote._id, added: added.map((a) => a.fileUrl) };
    });
  } catch (err) {
    discardFiles(files);
    // One live quotation per supplier per RFQ (unique index): the buyer entered this supplier's quotation at the same
    // moment. A clear "reload" for the supplier, never a 500
    if (err?.code === 11000) throw ApiError.conflict('Your quotation was just recorded by the buyer at the same moment. Please reload the page to see it, then revise it if needed.');
    throw err;
  } finally {
    await session.endSession();
  }

  // Files the supplier removed (or replaced) are deleted only now that the quotation no longer points at them
  removeStoredFiles(outcome.removed);
  await moveToCloud(outcome.quoteId, outcome.added);
  notifyBuyer(outcome.rfq, outcome.supplierName, outcome.revised ? 'revised' : 'submitted', { total: outcome.total });
  logger.info('Supplier quotation received through link', { rfq: outcome.rfq.rfqNumber, supplier: outcome.supplierName, revised: outcome.revised });
  return getPage(token);
};

const extendSchema = Joi.object({
  validUntil: Joi.date().iso().required().messages({ 'any.required': 'Choose the new validity date' }),
  contactName: Joi.string().trim().max(100).allow('', null),
});

/**
 * Supplier keeps its quotation valid for longer (#12, option 1): same rates and terms, new validity date. Allowed
 * on any quotation that exists while the RFQ is live, also after the deadline or the award.
 */
const extendValidity = async (token, body) => {
  const { value, error } = extendSchema.validate(body, { abortEarly: false, stripUnknown: true, convert: true });
  if (error) throw validationError(error);
  const { rfq, entry } = await resolve(token);
  const state = pageState(rfq, entry);
  if (['cancelled', 'withdrawn', 'not_open', 'in_review'].includes(state)) throw ApiError.badRequest(STATE_MESSAGES[state]);
  const quote = entry.quoteId ? await VendorQuote.findOne({ _id: entry.quoteId, status: { $ne: 2 } }) : null;
  if (!quote) throw ApiError.badRequest('There is no quotation to extend yet. Please submit your quotation first.');

  const to = new Date(`${new Date(value.validUntil).toISOString().slice(0, 10)}T23:59:59.999+05:30`);
  if (to < startOfToday()) throw ApiError.badRequest('The new validity date must be today or later.');
  if (quote.validUntil && to <= new Date(quote.validUntil)) {
    throw ApiError.badRequest(`The new date must be after the current validity (${new Date(quote.validUntil).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}).`);
  }
  if (to > new Date(Date.now() + MAX_QUOTE_VALIDITY_DAYS * 24 * 60 * 60 * 1000)) throw ApiError.badRequest('A quotation can be extended by at most one year.');

  const supplierDoc = await Supplier().findById(entry.supplier).select('supplierName concernPersonName').lean();
  const contactName = value.contactName || supplierDoc?.concernPersonName || supplierDoc?.supplierName || 'Supplier';
  const from = quote.validUntil;
  quote.validUntil = to;
  quote.validityHistory.push({ from, to, by: 'supplier', byName: contactName });
  // One transaction with the Quotation Review guard: sent for review at the same moment, this is refused (or the
  // review sees the new validity)
  await require('../../../core/utils/withTransaction')(async (session) => {
    await require('./quotationReview.service').assertQuotesUnlocked(rfq._id, { session }).catch((e) => { throw e?.statusCode === 400 ? ApiError.badRequest(STATE_MESSAGES.in_review) : e; });
    await quote.save({ session });
  });
  await logCommunication(rfq._id, [{
    type: 'quote_extended',
    supplier: entry.supplier,
    supplierName: supplierDoc?.supplierName,
    byName: contactName,
    detail: `${quote.quoteNumber} valid until ${to.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} (was ${from ? new Date(from).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '-'})`,
  }]);
  notifyBuyer(rfq, supplierDoc?.supplierName || 'Supplier', 'extended', { total: quote.grandTotal });
  logger.info('Supplier extended quotation validity through link', { rfq: rfq.rfqNumber, quote: quote.quoteNumber, to });
  return getPage(token);
};

/** Supplier says it cannot quote */
const decline = async (token, body) => {
  const { value, error } = declineSchema.validate(body, { abortEarly: false, stripUnknown: true });
  if (error) throw validationError(error);

  const { rfq, entry } = await resolve(token);
  const state = pageState(rfq, entry);
  if (state !== 'open') throw ApiError.badRequest(STATE_MESSAGES[state]);
  if (entry.quoteReceived || entry.responseStatus === 'quoted') {
    throw ApiError.badRequest('You have already submitted a quotation. You can change it, or contact the buyer to withdraw it.');
  }

  // Retry when another supplier responds at the same moment (the RFQ status depends on all responses)
  for (let attempt = 0; ; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    const current = attempt === 0 ? { rfq, entry } : await resolve(token);
    const currentState = pageState(current.rfq, current.entry);
    if (currentState !== 'open') throw ApiError.badRequest(STATE_MESSAGES[currentState]);
    const suppliers = current.rfq.suppliers.map((s) => (String(s._id) === String(entry._id) ? { ...s, responseStatus: 'declined' } : s));
    // eslint-disable-next-line no-await-in-loop
    const result = await VendorRFQ.collection.updateOne(
      {
        _id: current.rfq._id,
        rfqStatus: current.rfq.rfqStatus,
        responseRev: current.rfq.responseRev ?? null,
        quotationReviewLock: null,
        suppliers: { $elemMatch: { _id: entry._id, quoteReceived: { $ne: true }, responseStatus: { $nin: ['quoted', 'withdrawn'] } } },
      },
      {
        $inc: { responseRev: 1 },
        $set: {
          rfqStatus: rfqStatusFromResponses(suppliers),
          'suppliers.$.responseStatus': 'declined',
          'suppliers.$.respondedAt': new Date(),
          'suppliers.$.respondedVia': 'vendor_link',
          'suppliers.$.declineReason': value.reason,
        },
      }
    );
    if (result.matchedCount) break;
    if (attempt >= 2) throw ApiError.conflict('The RFQ changed in the meantime. Please reload the page.');
  }

  const supplierDoc = await Supplier().findById(entry.supplier).select('supplierName concernPersonName').lean();
  await logCommunication(rfq._id, [{
    type: 'declined',
    supplier: entry.supplier,
    supplierName: supplierDoc?.supplierName,
    byName: value.contactName || supplierDoc?.concernPersonName || undefined,
    detail: value.reason,
  }]);
  notifyBuyer(rfq, supplierDoc?.supplierName || 'Supplier', 'declined', { reason: value.reason });
  return getPage(token);
};

/** Path of one of the supplier's own attachments (for download from the page) */
const getAttachment = async (token, attachmentId) => {
  const { rfq, entry } = await resolve(token);
  const quote = await VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: entry.supplier, status: { $ne: 2 } }).lean();
  const file = (quote?.attachments || []).find((a) => String(a._id) === String(attachmentId));
  if (!file) throw ApiError.notFound('File not found');
  return file;
};

/**
 * An attachment of a quotation for staff (logged-in route with RFQ read permission). Quotation files are never
 * served from the public /uploads folder: only through this, or the supplier's own link.
 */
const getAttachmentForStaff = async (quoteId, attachmentId) => {
  const quote = await VendorQuote.findOne({ _id: quoteId, status: { $ne: 2 } }).select('attachments').lean();
  if (!quote) throw ApiError.notFound('Vendor quote not found');
  const file = (quote.attachments || []).find((a) => String(a._id) === String(attachmentId));
  if (!file) throw ApiError.notFound('File not found');
  return file;
};

/** Folder for a link's uploads (created on demand); null for unknown links */
const uploadFolderFor = async (token) => {
  const link = await vendorLinks.findActiveByToken(token);
  if (!link) return null;
  const folder = path.join(UPLOAD_ROOT, String(link.vendorRFQ));
  await fs.promises.mkdir(folder, { recursive: true });
  return folder;
};

module.exports = {
  getPage,
  submitQuote,
  extendValidity,
  decline,
  getAttachment,
  getAttachmentForStaff,
  sendQuoteFile,
  uploadFolderFor,
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_MB,
  LINK_NOT_FOUND_MESSAGE,
};
