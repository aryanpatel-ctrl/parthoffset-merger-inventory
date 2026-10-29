/**
 * The earlier RFQ a re-order / order-increase MR comes from, in full, for the Create RFQ page (owner request
 * 2026-10-28: the yellow box showed only supplier, quote, first-line rate, total and validity; "if we have all the last
 * quote information here it is easy to use"). Read only, one call per page:
 *
 *   why        debit note: the purchase return (lines, rejected qty, reason), who chose the debit note and how, the
 *              debit note, the failed PO; order increase: SOB from → to, the main MR
 *   rfq        the earlier RFQ: number, dates, status, who made it, our terms, the items asked
 *   suppliers  each supplier asked: sent how / when, quoted / declined (reason) / withdrawn (reason) / no reply, and
 *              whether its quote is left out now (and why)
 *   quotes     every quotation on it, every line (qty, rate, GST, delivery days, alternate offer, remarks), charges,
 *              totals, terms, validity (expired?), selected / rejected (why)
 *   review     the Quotation Review (CS) that decided it: who selected whom, when, why
 *   after      the POs bought on it (this RFQ's, or its quotes reused), what was received / accepted / rejected
 *
 * Money of the purchase return / debit note is only for users who may read debit notes (owner default 2026-10-28);
 * quotation and PO figures (rates, charges, totals, PO amounts) only for users who may read RFQs, as on those pages: an
 * MR reader without that right sees which RFQ, suppliers, quotes and POs there were, without their money.
 */
const mongoose = require('mongoose');
const { paymentTermsLabel } = require('./enums');

const model = (name) => mongoose.model(name);
const idOf = (v) => (v && typeof v === 'object' && v._id ? String(v._id) : v ? String(v) : null);
const nameOf = (v) => (v && typeof v === 'object' ? v.supplierName || v.name || '' : '');
const r6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const sum = (list, f) => r6((list || []).reduce((t, x) => t + (Number(f(x)) || 0), 0));

/** A quote "valid until" a date stays valid for that whole day (India time) */
const isPastValidityDay = (validUntil) => {
  if (!validUntil) return false;
  const day = new Date(validUntil).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return new Date(`${day}T23:59:59.999+05:30`) < new Date();
};

const whyDebitNote = async (mr, { canSeeMoney, canSeeRates }) => {
  const pr = mr.sourcePurchaseReturn
    ? await model('PurchaseReturn').findById(mr.sourcePurchaseReturn)
      .select('returnNumber returnDate returnStatus items totalAmount decision grn purchaseOrder debitNote')
      .populate('grn', 'grnNumber receiptDate')
      .populate('debitNote', 'debitNoteNumber debitNoteDate debitNoteStatus totalAmount settledAmount pendingAmount')
      .populate('decision.by', 'name')
      .lean()
    : null;
  const po = pr?.purchaseOrder
    ? await model('PurchaseOrder').findById(pr.purchaseOrder).select('poNumber poStatus supplier items.itemName items.rate items.unit').populate('supplier', 'supplierName').lean()
    : null;
  const dn = pr?.debitNote && typeof pr.debitNote === 'object' ? pr.debitNote : null;
  return {
    kind: 'debit_note',
    purchaseReturn: pr ? {
      _id: pr._id,
      returnNumber: pr.returnNumber,
      returnDate: pr.returnDate,
      returnStatus: pr.returnStatus,
      grn: pr.grn && typeof pr.grn === 'object' ? { _id: pr.grn._id, grnNumber: pr.grn.grnNumber, receiptDate: pr.grn.receiptDate } : null,
      lines: (pr.items || []).map((l) => ({
        itemName: l.itemName,
        unit: l.unit,
        rejectedQty: r6(l.rejectedQty),
        returnQty: r6(l.returnQty),
        reason: l.rejectionReason || l.rejectionReasonCode || '',
        ...(canSeeMoney ? { rate: l.rate, amount: l.amount } : {}),
      })),
      ...(canSeeMoney ? { totalAmount: pr.totalAmount } : {}),
      decision: pr.decision?.type ? {
        type: pr.decision.type,
        at: pr.decision.at,
        via: pr.decision.via,
        by: pr.decision.via === 'supplier_link' ? pr.decision.byName || 'The supplier' : nameOf(pr.decision.by) || pr.decision.byName || '',
        remarks: pr.decision.remarks || '',
      } : null,
    } : null,
    debitNote: dn ? {
      _id: dn._id,
      debitNoteNumber: dn.debitNoteNumber,
      debitNoteDate: dn.debitNoteDate,
      debitNoteStatus: dn.debitNoteStatus,
      ...(canSeeMoney ? { totalAmount: dn.totalAmount, settledAmount: dn.settledAmount, pendingAmount: dn.pendingAmount } : {}),
    } : null,
    failedPo: po ? {
      _id: po._id,
      poNumber: po.poNumber,
      poStatus: po.poStatus,
      supplierName: nameOf(po.supplier),
      supplier: idOf(po.supplier),
      // The rejected PO's rate per line: what the new price is compared with (RFQ readers only)
      rates: (po.items || []).map((i) => ({ itemName: i.itemName, unit: i.unit, ...(canSeeRates ? { rate: i.rate } : {}) })),
    } : null,
  };
};

const whyOrderIncrease = async (mr) => {
  const parent = mr.parentRequisition ? await model('MaterialRequisition').findById(mr.parentRequisition).select('requisitionNo').lean() : null;
  return {
    kind: 'order_increase',
    orderIncrease: mr.orderIncrease || null,
    parentMr: parent ? { _id: parent._id, requisitionNo: parent.requisitionNo } : null,
    text: mr.supplementaryReason?.text || '',
  };
};

/**
 * @param {string} mrId
 * @param {{ sourcing: object, canSeeMoney: boolean, canSeeRates: boolean }} opts  sourcing = vendorRFQ.carryOverOptions(mrId)
 *   (which RFQ, which quotes are offered now, the failed supplier); canSeeMoney: debit note / return money;
 *   canSeeRates: quotation and PO money (vendorRFQ_read)
 */
const contextOf = async (mrId, { sourcing, canSeeMoney = false, canSeeRates = false }) => {
  if (!sourcing?.applies) return { applies: false };
  const mr = await model('MaterialRequisition').findById(mrId)
    .select('requisitionNo remarks isReorder sourcePurchaseReturn supplementaryReason parentRequisition orderIncrease').lean();
  const increase = sourcing.kind === 'order_increase';
  const why = increase ? await whyOrderIncrease(mr) : await whyDebitNote(mr, { canSeeMoney, canSeeRates });
  const rfqId = idOf(sourcing.rfq);
  if (!rfqId) return { applies: true, why, rfq: null, suppliers: [], quotes: [], review: null, after: [] };

  const rfq = await model('VendorRFQ').findById(rfqId)
    .select('rfqNumber rfqDate validUntil rfqStatus createdBy paymentTerms deliveryTerms quotationValidity specialInstructions items suppliers selectionReason selectedAt selectedBy cancelReason')
    .populate('createdBy', 'name')
    .populate('selectedBy', 'name')
    .populate('suppliers.supplier', 'supplierName')
    .lean();
  if (!rfq) return { applies: true, why, rfq: null, suppliers: [], quotes: [], review: null, after: [] };

  const [quotes, review, pos] = await Promise.all([
    // Cheapest first only for those who see the money (the order would tell the ranking)
    model('VendorQuote').find({ vendorRFQ: rfq._id, status: { $ne: 2 } }).populate('supplier', 'supplierName').sort(canSeeRates ? { grandTotal: 1 } : { createdAt: 1 }).lean(),
    model('QuotationReview').findOne({ vendorRFQ: rfq._id }).sort({ createdAt: -1 })
      .select('csNumber status selectedSuppliers selectedBy selectedAt selectionReason split').populate('selectedBy', 'name').lean(),
    model('PurchaseOrder').find({ $or: [{ linkedRfq: rfq._id }, { 'source.rfq': rfq._id }], status: { $ne: 2 } })
      .select('poNumber poStatus supplier totalAmount expectedDeliveryDate items linkedRfq source cancellationReason createdAt')
      .populate('supplier', 'supplierName').sort({ createdAt: 1 }).lean(),
  ]);
  const grns = pos.length
    ? await model('GRN').find({ purchaseOrder: { $in: pos.map((p) => p._id) }, status: { $ne: 2 } })
      .select('grnNumber receiptDate grnStatus purchaseOrder items.receivedQty items.acceptedQty items.rejectedQty').lean()
    : [];

  // Which quotes are offered for this MR now (sourcing.options), and why a quote is left out
  const offered = new Map((sourcing.options || []).map((o) => [String(o.quoteId), o]));
  const failedSupplier = idOf(sourcing.failedPo?.supplier);
  const debitNoted = new Set((sourcing.excludedSuppliers || []).map(String));
  const leftOut = (q) => {
    if (offered.has(String(q._id))) return null;
    if (failedSupplier && idOf(q.supplier) === failedSupplier) return 'this supplier\'s goods were rejected (debit note)';
    if (debitNoted.has(idOf(q.supplier))) return 'this supplier\'s goods on this RFQ were already rejected (debit note)';
    return 'does not quote every item this MR needs';
  };

  return {
    applies: true,
    kind: increase ? 'order_increase' : 'debit_note',
    why,
    rfq: {
      _id: rfq._id,
      rfqNumber: rfq.rfqNumber,
      rfqDate: rfq.rfqDate,
      validUntil: rfq.validUntil,
      rfqStatus: rfq.rfqStatus,
      createdBy: nameOf(rfq.createdBy),
      paymentTerms: rfq.paymentTerms || '',
      paymentTermsLabel: paymentTermsLabel(rfq.paymentTerms),
      deliveryTerms: rfq.deliveryTerms || '',
      quotationValidity: rfq.quotationValidity || null,
      specialInstructions: rfq.specialInstructions || '',
      cancelReason: rfq.cancelReason || '',
      items: (rfq.items || []).map((it, idx) => ({ idx, itemName: it.itemName, quantity: it.quantity, unit: it.unit, specification: it.specification || '' })),
    },
    suppliers: (rfq.suppliers || []).map((s) => ({
      supplierName: nameOf(s.supplier) || s.supplierSnapshot?.name || '',
      sentAt: s.sentAt || null,
      sentVia: s.sentVia || '',
      responseStatus: s.responseStatus || 'pending',
      respondedAt: s.respondedAt || null,
      declineReason: s.declineReason || '',
      withdrawReason: s.withdrawReason || '',
      addedAfterSend: !!s.addedAfterSend,
    })),
    quotes: quotes.map((q) => ({
      _id: q._id,
      quoteNumber: q.quoteNumber,
      supplierName: nameOf(q.supplier),
      supplierRefNumber: q.supplierRefNumber || '',
      quoteDate: q.quoteDate,
      validUntil: q.validUntil,
      expired: isPastValidityDay(q.validUntil),
      revision: q.revision || 0,
      submittedVia: q.submittedVia || 'manual',
      quoteStatus: q.quoteStatus,
      selectionReason: q.selectionReason || '',
      rejectionReason: q.rejectionReason || '',
      lines: (q.items || []).map((l) => ({
        rfqItemIndex: l.rfqItemIndex,
        itemName: l.itemName || rfq.items?.[l.rfqItemIndex]?.itemName || '',
        unit: l.unit || rfq.items?.[l.rfqItemIndex]?.unit || '',
        isAvailable: l.isAvailable !== false,
        quotedQty: l.quotedQty,
        ...(canSeeRates ? { rate: l.rate } : {}),
        gstPercent: l.gstPercent,
        deliveryDays: l.deliveryDays,
        offeredGsm: l.offeredGsm || null,
        remarks: l.remarks || '',
      })),
      ...(canSeeRates ? {
        subtotal: q.subtotal,
        totalGst: q.totalGst,
        freightCharges: q.freightCharges || 0,
        packingCharges: q.packingCharges || 0,
        otherCharges: q.otherCharges || 0,
        grandTotal: q.grandTotal,
        landedTotal: q.landedTotal ?? null,
      } : {}),
      paymentTermsLabel: paymentTermsLabel(q.paymentTerms),
      deliveryTerms: q.deliveryTerms || '',
      warrantyTerms: q.warrantyTerms || '',
      remarks: q.remarks || '',
      // Offered for this MR now (the tick list), or left out and why
      offered: offered.has(String(q._id)),
      leftOut: leftOut(q),
    })),
    review: review ? {
      _id: review._id,
      csNumber: review.csNumber,
      status: review.status,
      selectedSuppliers: review.selectedSuppliers || [],
      selectedBy: nameOf(review.selectedBy),
      selectedAt: review.selectedAt || null,
      selectionReason: review.selectionReason || '',
      split: !!review.split,
    } : (rfq.selectedAt ? { _id: null, csNumber: '', status: 'selected_on_rfq', selectedSuppliers: [], selectedBy: nameOf(rfq.selectedBy), selectedAt: rfq.selectedAt, selectionReason: rfq.selectionReason || '', split: false } : null),
    after: pos.map((p) => {
      const mine = grns.filter((g) => idOf(g.purchaseOrder) === String(p._id));
      return {
        _id: p._id,
        poNumber: p.poNumber || 'Draft PO',
        poStatus: p.poStatus,
        supplierName: nameOf(p.supplier),
        // Bought on this RFQ (its awards), or one of its quotes reused later (re-order / order increase)
        how: p.linkedRfq ? 'rfq' : 'quote_reused',
        reusedFor: p.source?.reason || null,
        ...(canSeeRates ? { totalAmount: p.totalAmount } : {}),
        expectedDeliveryDate: p.expectedDeliveryDate,
        cancellationReason: p.cancellationReason || '',
        lines: (p.items || []).map((i) => ({ itemName: i.itemName, unit: i.unit, quantity: i.quantity, ...(canSeeRates ? { rate: i.rate } : {}), receivedQty: r6(i.receivedQty), shortClosedQty: r6(i.shortClosedQty) })),
        grns: mine.map((g) => ({
          _id: g._id,
          grnNumber: g.grnNumber,
          receiptDate: g.receiptDate,
          grnStatus: g.grnStatus,
          received: sum(g.items, (i) => i.receivedQty),
          accepted: sum(g.items, (i) => i.acceptedQty),
          rejected: sum(g.items, (i) => i.rejectedQty),
        })),
      };
    }),
  };
};

module.exports = { contextOf };
