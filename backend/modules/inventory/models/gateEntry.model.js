/**
 * Gate Entry (#29): the truck at the gate, before any stock moves — vehicle, driver, the supplier's challan and
 * bill, packages, and what the challan says is on board. A GRN is made FROM it (its header and challan
 * quantities copy over). A delivery with no PO or with items not on the PO (#34) is recorded here as unordered
 * and is either sent back at the gate or linked to a PO before anything is received.
 */
const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const { Counter } = require('../../../core/models');
const auditPlugin = require('../../../utils/auditPlugin');
const { supplierSnapshotDef } = require('../services/partySnapshot');

const gateEntrySchema = new mongoose.Schema(
  {
    gateEntryNumber: { type: String, required: true, unique: true, trim: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier' },
    // The name on the challan (typed for a delivery from no known supplier, else the supplier's name at the gate)
    supplierName: { type: String, trim: true },
    // The supplier as at the gate (a known supplier only)
    supplierSnapshot: supplierSnapshotDef,
    purchaseOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' },
    gateInAt: { type: Date, default: Date.now },
    vehicleNumber: { type: String, trim: true },
    driverName: { type: String, trim: true },
    driverPhone: { type: String, trim: true },
    transporterName: { type: String, trim: true },
    lrNumber: { type: String, trim: true },
    challanNumber: { type: String, trim: true },
    challanDate: { type: Date },
    supplierInvoiceNo: { type: String, trim: true },
    supplierInvoiceDate: { type: Date },
    numberOfPackages: { type: Number, min: 0 },
    items: [{
      poItemId: { type: mongoose.Schema.Types.ObjectId },
      itemName: { type: String, trim: true, required: true },
      unit: { type: String, trim: true },
      challanQty: { type: Number, required: true, min: 0 },
    }],
    // No PO, or something on the challan that is not on the PO (#34)
    unordered: { type: Boolean, default: false },
    entryStatus: { type: String, enum: ['open', 'received', 'returned', 'cancelled'], default: 'open' },
    grn: { type: mongoose.Schema.Types.ObjectId, ref: 'GRN' },
    returnReason: { type: String, trim: true },
    returnedAt: Date,
    returnedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    remarks: { type: String, trim: true },
    status: { type: Number, enum: [0, 1, 2], default: 1 },
    // The form's one id per "Record at gate" (double click / retry / two tabs): the same user + id returns the same entry
    clientRequestId: { type: String, trim: true, maxlength: 64 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);
gateEntrySchema.index({ entryStatus: 1, gateInAt: -1 });
gateEntrySchema.index({ purchaseOrder: 1 });
gateEntrySchema.index({ grn: 1 });
// One gate entry per form submission (partial: entries without a client id are not constrained)
gateEntrySchema.index({ createdBy: 1, clientRequestId: 1 }, { unique: true, partialFilterExpression: { clientRequestId: { $type: 'string' } } });

gateEntrySchema.statics.generateNumber = async function (session) {
  const year = new Date().getFullYear();
  const counter = await Counter.findOneAndUpdate({ name: `gateEntry_${year}` }, { $inc: { seq: 1 } }, { new: true, upsert: true, session: txSession(session) });
  return `GE-${year}-${String(counter.seq).padStart(4, '0')}`;
};

// Who recorded / changed the challan, vehicle or lines, linked a PO, sent the truck back (Activity)
gateEntrySchema.plugin(auditPlugin, { modelName: 'GateEntry' });

module.exports = mongoose.model('GateEntry', gateEntrySchema);
