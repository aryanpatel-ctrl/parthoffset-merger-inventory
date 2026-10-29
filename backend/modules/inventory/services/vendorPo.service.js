const { PurchaseOrder } = require('../models');
const ApiError = require('../../../core/utils/ApiError');
const { PO_STATUS } = require('../../../core/config/constants');
const poLinks = require('./poLink.service');
const { buildPoPdf, PAYMENT_TERMS, versionOf, rfqNumberOf } = require('./poPdf.service');
const { supplierOf, companyOf } = require('./partySnapshot');
const communication = require('./poCommunication.service');

/**
 * Supplier's purchase order page (public, private link): view the PO and download the PDF.
 * No confirmation is asked (owner decision 2026-10-28: we do not take the supplier's approval of a PO; it is sent
 * and stands). An answer a supplier gave before that (confirmed / cannot accept) is still shown.
 * Shows only this PO: never prices of other suppliers, the MR or internal notes.
 */

const LINK_NOT_FOUND_MESSAGE = 'This purchase order link is not valid. It may have been replaced by a newer link. Please contact the buyer.';
const linkNotFound = () => ApiError.notFound(LINK_NOT_FOUND_MESSAGE);
const TRANSPORT = { road: 'Road', rail: 'Rail', air: 'Air', sea: 'Sea', courier: 'Courier', other: 'Other' };

const resolve = async (token) => {
  const link = await poLinks.findActiveByToken(token);
  if (!link) throw linkNotFound();
  const po = await communication.loadPoFull(link.purchaseOrder).catch(() => null);
  if (!po) throw linkNotFound();
  return po;
};

// A partly received PO revised and sent again before 2026-10-28 may still hold the supplier's answer then
const partlyReceivedAnswer = (po) => (po.poStatus === PO_STATUS.PARTIALLY_RECEIVED ? po.supplierResponse?.status : null);

const pageState = (po) => {
  if (po.poStatus === PO_STATUS.CANCELLED) return 'cancelled';
  // On hold (the reason is internal): nothing to dispatch until the buyer resumes it
  if (po.hold?.active && ![PO_STATUS.RECEIVED, PO_STATUS.CLOSED].includes(po.poStatus)) return 'on_hold';
  // A supplier that said it cannot accept (before 2026-10-28): the buyer revises, resends or cancels the order
  if (po.poStatus === PO_STATUS.SUPPLIER_REJECTED || partlyReceivedAnswer(po) === 'declined') return 'declined';
  // Sent: the supplier supplies as per the order (acknowledged = confirmed before 2026-10-28)
  if ([PO_STATUS.SENT_TO_VENDOR, PO_STATUS.ACKNOWLEDGED, PO_STATUS.PARTIALLY_RECEIVED].includes(po.poStatus)) return 'open';
  if ([PO_STATUS.RECEIVED, PO_STATUS.CLOSED].includes(po.poStatus)) return 'received';
  // A sent order being changed by the buyer (draft / approval of the next revision)
  if ((po.revision || 0) > 0) return 'being_revised';
  return 'not_open';
};

const STATE_MESSAGES = {
  cancelled: 'This purchase order has been cancelled. Please do not dispatch these items.',
  on_hold: 'The buyer has put this purchase order on hold. Please do not dispatch these items until the buyer tells you to go ahead.',
  not_open: 'This purchase order is not open yet.',
  declined: 'You told the buyer you cannot accept this order. The buyer will send you a revised order or cancel it.',
  received: 'This order has been received in full. Thank you.',
  // Receiving stays open during a revision (purchaseOrder.service isOpenForReceipt): goods of the order shown here
  // are still accepted; the changes come in the revised order
  being_revised: 'The buyer is revising this purchase order. You will receive the revised order by email. Goods already dispatched against the order shown here are still received; please check with the buyer before dispatching more.',
};

/**
 * The version the supplier has: while the buyer prepares a revision (not sent yet) the supplier keeps seeing
 * the last version that was sent, never the unsent changes: its lines and money, and its party header (GSTIN,
 * address, contact, the supplier and company copies) as it was sent.
 */
const supplierVersion = (po) => {
  if (pageState(po) !== 'being_revised') return po;
  const last = (po.revisions || [])[po.revisions.length - 1];
  const sent = last ? versionOf(po, last.revision) : null;
  return sent ? { ...sent, poStatus: po.poStatus } : po;
};

const publicView = (current) => {
  const state = pageState(current);
  const po = supplierVersion(current);
  // Our company and the supplier as the version shown has them (point-in-time rule 2026-10-24)
  const c = companyOf(po);
  return {
    state,
    stateMessage: STATE_MESSAGES[state] || null,
    company: { name: c.name, address: c.address, phone: c.phone, email: c.email, gstin: c.gstin },
    // The buyer the order was signed by when it was emailed (sentByName), else the buyer's name now
    buyer: po.createdBy ? { name: po.sentByName || po.createdBy.name || '', email: po.createdBy.email || '' } : null,
    // The contact the order names (the PO's own), not whoever is the master's contact now
    supplier: { name: supplierOf(po).name || 'Supplier', contactName: po.contactPerson || '' },
    po: {
      poNumber: po.poNumber,
      // While a revision is being prepared the supplier still sees the version it has
      revision: po.revision || 0,
      revisedAt: po.revision ? po.revisedAt || null : null,
      // The order's date: the day it was submitted (a draft may be older)
      date: po.submittedAt || po.createdAt,
      expectedDeliveryDate: po.expectedDeliveryDate,
      confirmedDeliveryDate: po.confirmedDeliveryDate || null,
      deliveryAddress: po.deliveryAddress || '',
      paymentTerms: PAYMENT_TERMS[po.paymentTerms] || po.paymentTerms || '',
      transport: TRANSPORT[po.modeOfTransport] || '',
      references: {
        rfq: rfqNumberOf(po),
        quotation: po.sourceQuote?.quoteNumber || '',
      },
      items: (po.items || []).map((i) => ({
        itemName: i.itemName,
        specification: i.specification || '',
        hsnCode: i.hsnCode || '',
        quantity: i.quantity,
        unit: i.unit,
        rate: i.rate,
        gstPercent: i.gstPercent ?? 0,
        taxableAmount: i.taxableAmount,
        amount: i.amount,
      })),
      subtotal: po.subtotal,
      discountAmount: po.discountAmount,
      taxableAmount: po.taxableAmount,
      isInterState: !!po.isInterState,
      cgstAmount: po.cgstAmount,
      sgstAmount: po.sgstAmount,
      igstAmount: po.igstAmount,
      totalGstAmount: po.totalGstAmount,
      freightCharges: po.freightCharges || 0,
      packingCharges: po.packingCharges || 0,
      otherCharges: po.otherCharges || 0,
      totalAmount: po.totalAmount,
      termsAndConditions: po.termsAndConditions || '',
      specialInstructions: po.specialInstructions || '',
    },
    response: {
      status: po.supplierResponse?.status || 'pending',
      at: po.supplierResponse?.at || null,
      byName: po.supplierResponse?.byName || '',
      reason: po.supplierResponse?.reason || '',
      referenceNo: po.vendorReferenceNo || '',
    },
  };
};

/** Page data; records that the supplier opened it */
const getPage = async (token) => {
  const po = await resolve(token);
  const now = new Date();
  const first = !po.supplierFirstViewedAt;
  await PurchaseOrder.collection.updateOne(
    { _id: po._id },
    { $set: { supplierLastViewedAt: now, ...(first ? { supplierFirstViewedAt: now } : {}) }, $inc: { supplierViewCount: 1 } }
  );
  if (first) await communication.logPo(po._id, [{ type: 'link_opened', byName: supplierOf(po).name, detail: 'Opened the purchase order' }]);
  return publicView(po);
};

const getPdf = async (token) => {
  const po = supplierVersion(await resolve(token));
  return { pdf: await buildPoPdf(po), fileName: `${po.poNumber}${po.revision ? `-R${po.revision}` : ''}.pdf` };
};

module.exports = { getPage, getPdf, LINK_NOT_FOUND_MESSAGE };
