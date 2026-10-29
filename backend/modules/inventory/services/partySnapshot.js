/**
 * Point-in-time copies of the parties on a document (user rule 2026-10-24): the supplier and our company as they
 * were when the step happened, the way ERPNext keeps supplier_name / address_display and SAP copies the partner into
 * the document. A document shows, prints and emails its own copy; the supplier master or the company settings can
 * change later without changing what was sent.
 *
 * Every inventory document uses the same two fields:
 *   supplierSnapshot: { name, gstNo, gstRegistrationType, address, city, state, pincode, email, at }
 *   companySnapshot:  { name, address, phone, email, gstin, state, at }
 * Documents made before the copy existed have none: supplierOf / companyOf fall back to the master and say so
 * (fromMaster: true), so a page can label it.
 */
const { company } = require('./rfqEmail.templates');

const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
// The supplier master keeps its state / city as { name, ... }; documents keep the name
const stateName = (v) => (v && typeof v === 'object' ? text(v.name) : text(v));

/** Mongoose definition of the supplier copy (spread into a schema: supplierSnapshot: supplierSnapshotDef) */
const supplierSnapshotDef = {
  name: { type: String },
  gstNo: { type: String },
  gstRegistrationType: { type: String },
  address: { type: String },
  city: { type: String },
  state: { type: String },
  pincode: { type: String },
  email: { type: String },
  at: { type: Date },
};

/** Mongoose definition of our company's copy */
const companySnapshotDef = {
  name: { type: String },
  address: { type: String },
  phone: { type: String },
  email: { type: String },
  gstin: { type: String },
  state: { type: String },
  at: { type: Date },
};

/**
 * The supplier as it is now, to be stored on a document at this step
 * @param {Object} supplier - the supplier master (lean or document)
 * @param {Object} [own] - values the document already holds for this step (e.g. the PO's own GSTIN / address),
 *   which win over the master
 */
const supplierSnapshot = (supplier, own = {}, at = new Date()) => {
  const s = supplier || {};
  return {
    name: text(own.name) || text(s.supplierName),
    gstNo: text(own.gstNo) || text(s.gstNo),
    gstRegistrationType: text(own.gstRegistrationType) || text(s.gstRegistrationType),
    address: text(own.address) || text(s.officeAddress),
    city: stateName(own.city) || stateName(s.city),
    state: stateName(own.state) || stateName(s.state),
    pincode: text(own.pincode) || text(s.pincode),
    email: text(own.email) || text(s.email),
    at,
  };
};

/** Our company as it is now (settings / .env), to be stored on a document at this step */
const companySnapshot = (at = new Date()) => ({
  ...company(),
  state: text(process.env.COMPANY_STATE) || 'Gujarat',
  at,
});

const hasCopy = (snap) => !!(snap && (text(snap.name) || snap.at));

/**
 * The supplier a document shows: its own copy, else the (populated) master for an older document
 * @returns {Object} the snapshot fields + fromMaster
 */
const supplierOf = (doc) => {
  if (hasCopy(doc?.supplierSnapshot)) return { ...doc.supplierSnapshot, fromMaster: false };
  const master = doc?.supplier && typeof doc.supplier === 'object' ? doc.supplier : null;
  return { ...supplierSnapshot(master, {}, null), fromMaster: true };
};

/** Our company a document shows: its own copy, else the current settings for an older document */
const companyOf = (doc) => {
  if (hasCopy(doc?.companySnapshot)) return { ...doc.companySnapshot, fromMaster: false };
  return { ...companySnapshot(null), fromMaster: true };
};

module.exports = { supplierSnapshotDef, companySnapshotDef, supplierSnapshot, companySnapshot, supplierOf, companyOf };
