/**
 * The supplier an inbound document (gate entry, GRN, purchase return, debit note) shows: its own copy, stored when
 * the document was made (partySnapshot.js), never the supplier master as it is now (user rule 2026-10-24).
 *
 * The screens read the populated `supplier` (supplierName, gstNo, …): the response carries the document's copy in
 * those fields, so every page, print and API reader shows the same thing. Contact details used to reach the supplier
 * now (email / phone to send to) stay live unless `withEmail` (a debit note prints the email it was raised for).
 * A copy that had no GSTIN / address shows none (the master may have one by now). Documents made before the copy
 * existed keep the master (supplierOf says fromMaster).
 */
const { supplierOf } = require('./partySnapshot');

const COPY_TO_MASTER = {
  name: 'supplierName', gstNo: 'gstNo', gstRegistrationType: 'gstRegistrationType', address: 'officeAddress', city: 'city', state: 'state', pincode: 'pincode',
};
const plain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : doc);
const isPopulated = (s) => !!s && typeof s === 'object' && 'supplierName' in s;

/**
 * @param {Object} doc - the document (lean or mongoose) with `supplier` populated
 * @param {{ withEmail?: boolean }} [options]
 * @returns {Object} plain document: `supplier` shows the stored copy, `supplierSnapshot` = supplierOf(doc)
 */
const showOwnSupplier = (doc, { withEmail = false } = {}) => {
  const d = plain(doc);
  if (!d) return d;
  const copy = supplierOf(d);
  if (copy.fromMaster) return { ...d, supplierSnapshot: copy };
  const fields = { ...COPY_TO_MASTER, ...(withEmail ? { email: 'email' } : {}) };
  const shown = Object.fromEntries(Object.entries(fields).map(([k, master]) => [master, copy[k] || '']));
  return { ...d, supplier: isPopulated(d.supplier) ? { ...d.supplier, ...shown } : d.supplier, supplierSnapshot: copy };
};

module.exports = { showOwnSupplier };
