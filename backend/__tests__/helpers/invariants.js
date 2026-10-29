/**
 * The invariants every end-to-end step must leave true. Called after each step with a label, so a broken step
 * is named in the failure.
 *   - every stock row equals its ledger (the daily integrity check, run now)
 *   - stock value = quantity × rate on every row; no negative quantity
 *   - a PO line's receivedQty = accepted + sample of its posted GRNs (+ goods kept from a cancelled return)
 *   - an MR line's poQty = its live POs' quantities less what they closed short; a PO line serving several MRs
 *     (sources) counts for each MR line only its share, split by the service's own rule (mrLinks.sharesOfLine)
 */
const fx = require('./fixtures');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const { qtyInUnitOf } = require('../../modules/inventory/services/uom');
const { sharesOfLine } = require('../../modules/inventory/services/mrLinks');

const { InventoryStock, PurchaseOrder, MaterialRequisition, GRN, PurchaseReturn } = fx.models;
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

const expectConsistent = async (label) => {
  const rec = await ledger.reconcile();
  expect({ step: label, mismatches: rec.mismatches }).toEqual({ step: label, mismatches: [] });

  const rows = await InventoryStock.find({ status: 1 }).lean();
  rows.forEach((r) => {
    expect({ step: label, item: r.itemName, batch: r.batchNumber, value: r2(r.value) }).toEqual({ step: label, item: r.itemName, batch: r.batchNumber, value: r2(r.quantity * r.rate) });
    expect({ step: label, item: r.itemName, quantity: r.quantity >= 0 }).toEqual({ step: label, item: r.itemName, quantity: true });
  });

  const pos = await PurchaseOrder.find({ status: 1, poStatus: { $ne: 'cancelled' } }).lean();
  for (const po of pos) {
    // eslint-disable-next-line no-await-in-loop
    const grns = await GRN.find({ purchaseOrder: po._id, grnStatus: 'posted', status: 1 }).lean();
    // eslint-disable-next-line no-await-in-loop
    const kept = await PurchaseReturn.find({ purchaseOrder: po._id, status: 1, grn: { $in: grns.map((g) => g._id) } }).lean();
    po.items.forEach((line, i) => {
      const fromGrns = grns.reduce((t, g) => t + (g.items || []).filter((l) => String(l.poItemId) === String(line._id)).reduce((s, l) => s + (l.acceptedQty || 0) + (l.sampleDestroyedQty || 0), 0), 0);
      // Kept after all: a whole return cancelled as kept (its returnQty) + parts kept on review / passed a retest (keptQty)
      const fromKept = kept.reduce((t, pr) => t + (pr.items || []).filter((l) => String(l.poItemId) === String(line._id))
        .reduce((s, l) => s + (pr.returnStatus === 'cancelled' && pr.disposition === 'hold' ? (l.returnQty || 0) : 0) + (l.keptQty || 0), 0), 0);
      expect({ step: label, po: po.poNumber, line: i, receivedQty: r2(line.receivedQty) }).toEqual({ step: label, po: po.poNumber, line: i, receivedQty: r2(fromGrns + fromKept) });
    });
  }

  const mrs = await MaterialRequisition.find({ status: 1, mrStatus: { $ne: 'cancelled' } }).lean();
  for (const mr of mrs) {
    // eslint-disable-next-line no-await-in-loop
    const live = await PurchaseOrder.find({ status: 1, poStatus: { $ne: 'cancelled' }, $or: [{ materialRequisition: mr._id }, { materialRequisitions: mr._id }] }).lean();
    mr.items.forEach((line, i) => {
      const sameLine = (link) => (link.mrItemId ? String(link.mrItemId) === String(line._id) : link.mrItemIndex === i);
      const ordered = live.reduce((t, po) => t + (po.items || []).reduce((s, l) => {
        const liveQty = Math.max(0, (l.quantity || 0) - (l.shortClosedQty || 0));
        // In the MR line's unit (a PO line may be in the item's purchase unit, e.g. Ream for an MR in Sheets)
        const inMrUnit = (q) => qtyInUnitOf(q, l, line);
        if ((l.sources || []).length === 0) {
          const mine = String(po.materialRequisition) === String(mr._id) && (String(l.mrItemId) === String(line._id) || (!l.mrItemId && l.mrItemIndex === i));
          return s + (mine ? inMrUnit(liveQty) : 0);
        }
        // This MR's share of a combined line (the line is filled oldest source first, as the service does)
        return s + sharesOfLine(po, l, liveQty).filter((share) => share.mrId === String(mr._id) && sameLine(share)).reduce((q, share) => q + inMrUnit(share.qty), 0);
      }, 0), 0);
      expect({ step: label, mr: mr.requisitionNo, line: i, poQty: r2(line.poQty) }).toEqual({ step: label, mr: mr.requisitionNo, line: i, poQty: r2(ordered) });
    });
  }
};

module.exports = { expectConsistent };
