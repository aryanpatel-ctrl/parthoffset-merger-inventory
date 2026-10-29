const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const DebitNote = require('../models').DebitNote;
const PurchaseReturn = require('../models').PurchaseReturn;
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { STATUS, DEBIT_NOTE_STATUS } = require('../../../core/config/constants');
const { DOCSTATUS, docstatusOf, assertEditable, assertTransition, docstatusFilter } = require('../../../core/utils/docLifecycle');
const withTransaction = require('../../../core/utils/withTransaction');
const { gstOf } = require('./gstEngine');
const { poLabel } = require('./poLabel');

/**
 * Debit Note Service
 * Handles debit notes for claiming credit from vendors
 *
 * docstatus: draft / sent = 0; accepted by the supplier (also settled, partly settled) = 1; cancelled = 2.
 * Debit notes raised from a purchase return are created accepted (1). Manual debit notes are disabled, so there
 * is no Amend for debit notes.
 */
class DebitNoteService extends BaseService {
  constructor() {
    super(DebitNote, 'DebitNote', {
      searchFields: ['debitNoteNumber', 'remarks', 'settledAgainst'],
      defaultPopulate: [
        { path: 'purchaseReturn', select: 'returnNumber returnStatus totalAmount' },
        { path: 'supplier', select: 'supplierName supplierCode email gstNo' },
        { path: 'vendor', select: 'vendorName email phone address gstNo' },
        { path: 'purchaseOrder', select: 'poNumber' },
        { path: 'grn', select: 'grnNumber' },
        { path: 'createdBy', select: 'name email' },
        { path: 'settledBy', select: 'name email' },
        { path: 'sentToVendorBy', select: 'name' },
        { path: 'cancelledBy', select: 'name' },
        { path: 'settlementHistory.settledBy', select: 'name' },
      ],
    });
  }

  /**
   * What was bought to replace the goods this debit note is for (the agreed flow: debit note -> re-order MR ->
   * new RFQ -> PO from another supplier). The debit note itself stays on the original PO / GRN: it is a claim on
   * the supplier for that supply; this only shows what followed.
   * @returns {Promise<null|{ requisition, rfqs, purchaseOrders, grns }>}
   */
  async replacementOf(dn) {
    const prId = dn?.purchaseReturn?._id || dn?.purchaseReturn;
    if (!prId) return null;
    const MaterialRequisition = mongoose.model('MaterialRequisition');
    const mr = await MaterialRequisition.findOne({ sourcePurchaseReturn: prId, isReorder: true, status: { $ne: STATUS.DELETED } })
      .select('requisitionNo mrStatus createdAt items.itemName items.quantity items.unit').lean();
    if (!mr) return null;
    const mrLinks = require('./mrLinks');
    const [rfqs, pos] = await Promise.all([
      // The re-order's own RFQs (the old RFQ it took its quantity over from is the failed PO's, not a replacement)
      mongoose.model('VendorRFQ').find({ status: { $ne: STATUS.DELETED }, createdAt: { $gte: mr.createdAt }, ...mrLinks.ofMr([mr._id]) })
        .select('rfqNumber rfqStatus').sort({ createdAt: 1 }).lean(),
      mongoose.model('PurchaseOrder').find({ status: { $ne: STATUS.DELETED }, createdAt: { $gte: mr.createdAt }, ...mrLinks.ofMr([mr._id]) })
        .select('poNumber poStatus totalAmount supplier items.itemName items.quantity items.receivedQty items.unit')
        .populate('supplier', 'supplierName').sort({ createdAt: 1 }).lean(),
    ]);
    const grns = pos.length
      ? await mongoose.model('GRN').find({ purchaseOrder: { $in: pos.map((p) => p._id) }, status: { $ne: STATUS.DELETED }, grnStatus: { $ne: 'cancelled' } })
        .select('grnNumber grnStatus purchaseOrder').sort({ createdAt: 1 }).lean()
      : [];
    return {
      requisition: { _id: mr._id, requisitionNo: mr.requisitionNo, mrStatus: mr.mrStatus, items: mr.items },
      rfqs: rfqs.map((r) => ({ _id: r._id, rfqNumber: r.rfqNumber, rfqStatus: r.rfqStatus })),
      purchaseOrders: pos.map((p) => ({
        _id: p._id, poNumber: poLabel(p), poStatus: p.poStatus, totalAmount: p.totalAmount, supplierName: p.supplier?.supplierName,
        ordered: (p.items || []).reduce((t, l) => t + (Number(l.quantity) || 0), 0),
        received: (p.items || []).reduce((t, l) => t + (Number(l.receivedQty) || 0), 0),
        unit: p.items?.[0]?.unit || '',
      })),
      grns: grns.map((g) => ({ _id: g._id, grnNumber: g.grnNumber, grnStatus: g.grnStatus })),
    };
  }

  /**
   * A debit note raised from a purchase return keeps its amounts (the return lines' receipt figures) and its copies
   * of the supplier and our company; only remarks change
   */
  async update(id, data, userId) {
    const dn = await this.getById(id);
    if (dn.purchaseReturn) {
      // Remarks are an "allow on submit" field; a cancelled debit note does not change
      assertEditable(dn, { allowOnSubmit: ['remarks'], changes: ['remarks'], canAmend: false });
      await DebitNote.updateOne({ _id: dn._id, docstatus: { $ne: DOCSTATUS.CANCELLED } }, { $set: { remarks: String(data?.remarks ?? dn.remarks ?? '').trim(), updatedBy: userId } });
      return this.getById(id);
    }
    if (dn.debitNoteStatus !== DEBIT_NOTE_STATUS.DRAFT) {
      throw ApiError.badRequest(`Only draft debit notes can be edited. ${dn.debitNoteNumber} is ${dn.debitNoteStatus}.`);
    }
    assertEditable(dn, { canAmend: false });
    const changes = { ...data };
    ['debitNoteStatus', 'docstatus', 'amendedFrom', 'status', 'purchaseReturn', 'debitNoteNumber', 'settledAmount', 'settledBy', 'settledAt'].forEach((f) => delete changes[f]);
    // Amounts are never taken from the screen: the save hook prices the lines with the GST engine
    ['subtotal', 'cgstAmount', 'sgstAmount', 'igstAmount', 'totalGstAmount', 'totalAmount', 'pendingAmount', 'computedTotals', 'createdBy', 'createdAt', '_id']
      .forEach((f) => delete changes[f]);
    if (Array.isArray(changes.items)) {
      changes.items = changes.items.map(({ amount, cgstAmount, sgstAmount, igstAmount, ...line }) => line);
    }
    const doc = await DebitNote.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    // Older notes kept "other state" only as IGST on their lines: keep it as the flag before re-pricing
    if (!doc.isInterState && ((doc.igstAmount || 0) > 0 || (doc.items || []).some((l) => (l.igstAmount || 0) > 0))) doc.isInterState = true;
    delete changes.isInterState;
    doc.set({ ...changes, updatedBy: userId });
    if (Array.isArray(changes.items)) doc.markModified('items');
    await doc.save();
    return this.getById(id);
  }

  /**
   * Delete: drafts only, and never a debit note raised from a purchase return (the return's
   * decision points at it; deleting it would leave the return stuck). Cancel it instead.
   */
  async delete(id, userId, reason = 'No reason provided') {
    const dn = await DebitNote.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('debitNoteNumber debitNoteStatus purchaseReturn').lean();
    if (!dn) throw ApiError.notFound('Debit note not found');
    if (dn.purchaseReturn) {
      throw ApiError.badRequest(`${dn.debitNoteNumber} was raised from a purchase return and cannot be deleted. Cancel it instead.`);
    }
    if (dn.debitNoteStatus !== DEBIT_NOTE_STATUS.DRAFT) {
      throw ApiError.badRequest(`${dn.debitNoteNumber} is ${dn.debitNoteStatus}; only draft debit notes can be deleted.`);
    }
    const deleted = await DebitNote.findOneAndUpdate(
      { _id: id, status: { $ne: STATUS.DELETED }, debitNoteStatus: DEBIT_NOTE_STATUS.DRAFT, purchaseReturn: null, ...docstatusFilter(DOCSTATUS.DRAFT) },
      { $set: { status: STATUS.DELETED, updatedBy: userId } },
      { new: true, context: { reason, userId } }
    );
    if (!deleted) throw ApiError.badRequest(`${dn.debitNoteNumber} is no longer a draft; it cannot be deleted.`);
    logger.info('Debit note deleted', { id, debitNoteNumber: dn.debitNoteNumber, userId });
    return deleted;
  }

  /**
   * Send debit note to vendor
   * @param {string} id - Debit Note ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async send(id, userId) {
    const dn = await this.getById(id);

    if (dn.debitNoteStatus !== DEBIT_NOTE_STATUS.DRAFT) {
      throw ApiError.badRequest(
        `Cannot send debit note in '${dn.debitNoteStatus}' status`
      );
    }

    dn.debitNoteStatus = DEBIT_NOTE_STATUS.SENT;
    dn.sentToVendorAt = new Date();
    dn.sentToVendorBy = userId;
    dn.updatedBy = userId;
    await dn.save();

    logger.info('Debit Note sent to vendor', {
      id: dn._id,
      debitNoteNumber: dn.debitNoteNumber,
      vendorId: dn.vendor,
      userId,
    });

    return dn;
  }

  /**
   * Record vendor acceptance
   * @param {string} id - Debit Note ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async recordAcceptance(id, userId) {
    const dn = await this.getById(id);

    if (dn.debitNoteStatus !== DEBIT_NOTE_STATUS.SENT) {
      throw ApiError.badRequest(
        `Cannot record acceptance for debit note in '${dn.debitNoteStatus}' status`
      );
    }

    // Accepted by the supplier: the debit note takes effect (docstatus 1)
    assertTransition(docstatusOf(dn), DOCSTATUS.SUBMITTED, dn.debitNoteNumber);
    dn.debitNoteStatus = DEBIT_NOTE_STATUS.ACCEPTED;
    dn.docstatus = DOCSTATUS.SUBMITTED;
    dn.vendorAcknowledgedAt = new Date();
    dn.updatedBy = userId;
    await dn.save();

    logger.info('Debit Note accepted by vendor', {
      id: dn._id,
      debitNoteNumber: dn.debitNoteNumber,
      userId,
    });

    return dn;
  }

  /**
   * Record settlement (full or partial)
   * @param {string} id - Debit Note ID
   * @param {Object} data - Settlement details
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async recordSettlement(id, data, userId) {
    const dn = await this.getById(id);

    const settleableStatuses = [
      DEBIT_NOTE_STATUS.SENT,
      DEBIT_NOTE_STATUS.ACCEPTED,
      DEBIT_NOTE_STATUS.PARTIALLY_SETTLED,
    ];
    if (!settleableStatuses.includes(dn.debitNoteStatus)) {
      throw ApiError.badRequest(
        `Cannot settle debit note in '${dn.debitNoteStatus}' status`
      );
    }

const { round2 } = require('./shared');
    const settlementAmount = round2(parseFloat(data.settledAmount));
    if (settlementAmount <= 0) {
      throw ApiError.badRequest('Settlement amount must be greater than 0');
    }

    const currentSettled = round2(dn.settledAmount);
    const newTotalSettled = round2(currentSettled + settlementAmount);

    if (newTotalSettled > round2(dn.totalAmount)) {
      throw ApiError.badRequest(
        `Settlement amount (${settlementAmount}) exceeds pending amount (${round2(dn.totalAmount - currentSettled)})`
      );
    }

    const fullySettled = newTotalSettled >= round2(dn.totalAmount);
    const now = new Date();
    const set = {
      settledAmount: newTotalSettled,
      pendingAmount: round2(dn.totalAmount - newTotalSettled),
      settledAgainst: data.settledAgainst || dn.settledAgainst,
      settledDate: now,
      settlementRemarks: data.settlementRemarks || '',
      settledBy: userId,
      debitNoteStatus: fullySettled ? DEBIT_NOTE_STATUS.SETTLED : DEBIT_NOTE_STATUS.PARTIALLY_SETTLED,
      // Settling (even from "sent") means the supplier accepted it: submitted
      docstatus: DOCSTATUS.SUBMITTED,
      updatedBy: userId,
      ...(data.bankDetails ? { bankDetails: data.bankDetails } : {}),
    };
    // Only if nobody settled in the meantime (two clicks / two users cannot over-settle). The settlement and the
    // closing of its purchase return are one transaction: both happen, or neither.
    await withTransaction(async (session) => {
      const r = await DebitNote.updateOne(
        { _id: dn._id, debitNoteStatus: { $in: settleableStatuses }, settledAmount: dn.settledAmount || { $in: [0, null] }, docstatus: { $ne: DOCSTATUS.CANCELLED } },
        {
          $set: set,
          $push: { settlementHistory: { amount: settlementAmount, settledAgainst: data.settledAgainst || '', settledDate: now, remarks: data.settlementRemarks || '', settledBy: userId } },
        },
        { session }
      );
      if (!r.modifiedCount) throw ApiError.conflict(`${dn.debitNoteNumber} changed in the meantime. Reload and try again.`);
      if (fullySettled) {
        await require('./purchaseReturnFlow.service').onDebitNoteSettled(
          { _id: dn._id, purchaseReturn: dn.purchaseReturn, debitNoteNumber: dn.debitNoteNumber, debitNoteStatus: DEBIT_NOTE_STATUS.SETTLED, settledAmount: newTotalSettled },
          userId,
          session
        );
      }
    });
    const saved = await this.getById(id);

    logger.info('Debit Note settlement recorded', {
      id: dn._id,
      debitNoteNumber: dn.debitNoteNumber,
      settlementAmount,
      totalSettled: newTotalSettled,
      isFullySettled: fullySettled,
      userId,
    });

    return saved;
  }

  /**
   * Mark as disputed
   * @param {string} id - Debit Note ID
   * @param {string} reason - Dispute reason
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async markDisputed(id, reason, userId) {
    const dn = await this.getById(id);

    const disputableStatuses = [DEBIT_NOTE_STATUS.SENT, DEBIT_NOTE_STATUS.ACCEPTED];
    if (!disputableStatuses.includes(dn.debitNoteStatus)) {
      throw ApiError.badRequest(
        `Cannot mark debit note as disputed in '${dn.debitNoteStatus}' status`
      );
    }

    // One conditional write: only while nothing is settled and the status is still disputable, so a settlement at the
    // same moment is never overwritten (the later one is refused)
    const remarks = reason ? (dn.remarks ? `${dn.remarks}\nDisputed: ${reason}` : `Disputed: ${reason}`) : dn.remarks;
    const written = await this.model.findOneAndUpdate(
      { _id: dn._id, debitNoteStatus: { $in: disputableStatuses }, settledAmount: { $in: [0, null] } },
      { $set: { debitNoteStatus: DEBIT_NOTE_STATUS.DISPUTED, remarks, updatedBy: userId } },
      { new: true }
    );
    if (!written) throw ApiError.conflict(`${dn.debitNoteNumber} changed in the meantime (a settlement may have been recorded). Reload it.`);

    logger.info('Debit Note marked as disputed', {
      id: dn._id,
      debitNoteNumber: dn.debitNoteNumber,
      reason,
      userId,
    });

    return written;
  }

  /**
   * Settle a dispute: the supplier agreed after all (back to accepted), or the debit note is withdrawn (cancelled
   * with a reason). Cancelling one raised from a purchase return reopens that return for a new decision (the PO
   * waits for the quantity again; see purchaseReturnFlow.onDebitNoteCancelled), all in one transaction.
   * @param {Object} data - { action: 'accept' | 'cancel', reason }
   */
  async resolveDispute(id, { action, reason } = {}, userId) {
    const text = String(reason || '').trim();
    if (!['accept', 'cancel'].includes(action)) throw ApiError.badRequest('Choose "accept" (the supplier agreed) or "cancel" (withdraw the debit note)');
    if (action === 'cancel' && text.length < 5) throw ApiError.badRequest('Give the reason for cancelling the debit note (at least 5 characters)');
    const dn = await DebitNote.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).lean();
    if (!dn) throw ApiError.notFound('Debit note not found');
    if (dn.debitNoteStatus !== DEBIT_NOTE_STATUS.DISPUTED) {
      throw ApiError.badRequest(`${dn.debitNoteNumber} is ${dn.debitNoteStatus}; only a disputed debit note can be resolved this way.`);
    }
    const now = new Date();
    let reopened = null;
    await withTransaction(async (session) => {
      if (action === 'accept') {
        assertTransition(docstatusOf(dn, 'DebitNote'), DOCSTATUS.SUBMITTED, dn.debitNoteNumber);
        const r = await DebitNote.updateOne(
          { _id: dn._id, debitNoteStatus: DEBIT_NOTE_STATUS.DISPUTED, docstatus: { $ne: DOCSTATUS.CANCELLED } },
          {
            $set: {
              debitNoteStatus: DEBIT_NOTE_STATUS.ACCEPTED,
              docstatus: DOCSTATUS.SUBMITTED,
              vendorAcknowledgedAt: dn.vendorAcknowledgedAt || now,
              remarks: text ? (dn.remarks ? `${dn.remarks}\nDispute settled: ${text}` : `Dispute settled: ${text}`) : dn.remarks,
              updatedBy: userId,
            },
          },
          { session }
        );
        if (!r.modifiedCount) throw ApiError.conflict(`${dn.debitNoteNumber} changed in the meantime. Reload and try again.`);
        return;
      }
      if ((dn.settledAmount || 0) > 0) throw ApiError.badRequest(`${dn.debitNoteNumber} is already partly settled; it cannot be cancelled.`);
      assertTransition(docstatusOf(dn, 'DebitNote'), DOCSTATUS.CANCELLED, dn.debitNoteNumber);
      const r = await DebitNote.updateOne(
        { _id: dn._id, debitNoteStatus: DEBIT_NOTE_STATUS.DISPUTED, ...docstatusFilter([DOCSTATUS.DRAFT, DOCSTATUS.SUBMITTED]) },
        { $set: { debitNoteStatus: DEBIT_NOTE_STATUS.CANCELLED, docstatus: DOCSTATUS.CANCELLED, cancelledAt: now, cancelledBy: userId, cancellationReason: text, updatedBy: userId } },
        { session }
      );
      if (!r.modifiedCount) throw ApiError.conflict(`${dn.debitNoteNumber} changed in the meantime. Reload and try again.`);
      if (dn.purchaseReturn) reopened = await require('./purchaseReturnFlow.service').onDebitNoteCancelled(dn, userId, text, session);
    });
    logger.info('Debit note dispute resolved', { id: dn._id, debitNoteNumber: dn.debitNoteNumber, action, reopened, userId });
    return this.getById(id);
  }

  /**
   * Cancel debit note: a draft, or a disputed one (then with a reason, and its purchase return opens again)
   * @param {string} id - Debit Note ID
   * @param {string} reason - Cancellation reason
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async cancel(id, reason, userId) {
    const dn = await this.getById(id);
    if (dn.debitNoteStatus === DEBIT_NOTE_STATUS.DISPUTED) return this.resolveDispute(id, { action: 'cancel', reason }, userId);

    if (dn.debitNoteStatus !== DEBIT_NOTE_STATUS.DRAFT) {
      throw ApiError.badRequest(
        `Cannot cancel debit note in '${dn.debitNoteStatus}' status. Only draft or disputed notes can be cancelled.`
      );
    }

    assertTransition(docstatusOf(dn), DOCSTATUS.CANCELLED, dn.debitNoteNumber);
    // One transaction: the note cancelled (only if still a draft: two clicks cancel once) and its purchase return
    // released from it, never one without the other
    await withTransaction(async (session) => {
      const r = await DebitNote.updateOne(
        { _id: dn._id, debitNoteStatus: DEBIT_NOTE_STATUS.DRAFT, docstatus: { $ne: DOCSTATUS.CANCELLED } },
        { $set: { debitNoteStatus: DEBIT_NOTE_STATUS.CANCELLED, docstatus: DOCSTATUS.CANCELLED, cancelledAt: new Date(), cancelledBy: userId, cancellationReason: reason || '', updatedBy: userId } },
        { session }
      );
      if (!r.modifiedCount) throw ApiError.conflict(`${dn.debitNoteNumber} changed in the meantime. Reload and try again.`);
      // Remove DN reference from Purchase Return (only when it still points at this note)
      if (dn.purchaseReturn) {
        await PurchaseReturn.updateOne({ _id: dn.purchaseReturn._id || dn.purchaseReturn, debitNote: dn._id }, { $unset: { debitNote: 1 } }, { session });
      }
    });

    logger.info('Debit Note cancelled', {
      id: dn._id,
      debitNoteNumber: dn.debitNoteNumber,
      reason,
      userId,
    });

    return this.getById(id);
  }

  /**
   * Get debit notes by vendor
   * @param {string} vendorId - Vendor ID
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getByVendor(vendorId, query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({ $or: [{ supplier: vendorId }, { vendor: vendorId }] }),
    });
  }

  /**
   * Get debit note by purchase return
   * @param {string} prId - Purchase Return ID
   * @returns {Promise<Document>}
   */
  async getByPurchaseReturn(prId) {
    return DebitNote.findOne({
      purchaseReturn: prId,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Get pending debit notes
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getPending(query = {}) {
    const pendingStatuses = [
      DEBIT_NOTE_STATUS.DRAFT,
      DEBIT_NOTE_STATUS.SENT,
      DEBIT_NOTE_STATUS.ACCEPTED,
      DEBIT_NOTE_STATUS.PARTIALLY_SETTLED,
    ];
    return this.getAll({
      ...query,
      filter: JSON.stringify({ debitNoteStatus: { $in: pendingStatuses } }),
    });
  }

  /**
   * Get statistics for dashboard
   * @returns {Promise<Object>}
   */
  async getStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [pendingStats, settledThisMonth, recoveryRate] = await Promise.all([
      // Pending notes (count + value)
      DebitNote.aggregate([
        {
          $match: {
            debitNoteStatus: {
              $in: [
                DEBIT_NOTE_STATUS.DRAFT,
                DEBIT_NOTE_STATUS.SENT,
                DEBIT_NOTE_STATUS.ACCEPTED,
                DEBIT_NOTE_STATUS.PARTIALLY_SETTLED,
              ],
            },
            status: { $ne: STATUS.DELETED },
          },
        },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            totalValue: { $sum: '$totalAmount' },
            pendingValue: { $sum: '$pendingAmount' },
          },
        },
      ]),

      // Settled this month
      DebitNote.aggregate([
        {
          $match: {
            settledDate: { $gte: startOfMonth },
            debitNoteStatus: { $in: [DEBIT_NOTE_STATUS.SETTLED, DEBIT_NOTE_STATUS.PARTIALLY_SETTLED] },
            status: { $ne: STATUS.DELETED },
          },
        },
        {
          $group: {
            _id: null,
            settledValue: { $sum: '$settledAmount' },
          },
        },
      ]),

      // Overall recovery rate
      DebitNote.aggregate([
        {
          $match: {
            debitNoteStatus: { $ne: DEBIT_NOTE_STATUS.CANCELLED },
            status: { $ne: STATUS.DELETED },
          },
        },
        {
          $group: {
            _id: null,
            totalClaimed: { $sum: '$totalAmount' },
            totalRecovered: { $sum: '$settledAmount' },
          },
        },
      ]),
    ]);

    const pending = pendingStats[0] || { count: 0, totalValue: 0, pendingValue: 0 };
    const settled = settledThisMonth[0]?.settledValue || 0;
    const recovery = recoveryRate[0] || { totalClaimed: 0, totalRecovered: 0 };
    const recoveryPercent =
      recovery.totalClaimed > 0
        ? Math.round((recovery.totalRecovered / recovery.totalClaimed) * 100)
        : 0;

    return {
      pendingCount: pending.count,
      pendingValue: pending.pendingValue,
      settledThisMonth: settled,
      recoveryPercent,
    };
  }

  /** Debit note list status buttons: documents per debitNoteStatus (one $group; soft-deleted ones never) */
  async counts() {
    return require('./listCounts').statusCounts(DebitNote, 'debitNoteStatus');
  }
}

module.exports = new DebitNoteService();
