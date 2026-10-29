/**
 * One-off (2026-10-28): POs made before 2026-10-28 do not store how they were made (po.source), so the PO list showed
 * "-" for a PO bought from an earlier RFQ's quote. From 2026-10-28 every new PO stores it when it is created. This
 * script gives the older ones the same, worked out from what they already hold. Dry run by default: nothing is written.
 *
 *   node scripts/backfill-po-source.js            list what each PO would get
 *   node scripts/backfill-po-source.js --apply --confirm=<database>    write po.source (only on POs that have none)
 *
 * How it is worked out:
 *   linkedRfq set                              rfq
 *   sourceQuote set, no linkedRfq              old_quote: the earlier RFQ = that quote's RFQ; why = the MR (order
 *                                              increase, else re-order after a debit note)
 *   remarks "Draft from MR… Supplier: rate contract RC-…"         rate_contract (ref = contract number)
 *   remarks "… Supplier: last bought from them (PO-…)"           last_purchase (ref = that PO number)
 *   remarks "… Supplier: set up for … in the supplier master"    supplier_master
 *   anything else                              manual
 * Only po.source is written (nothing else on the PO changes). Deleted POs are skipped; cancelled ones are included
 * (their page and list row show it too).
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * --apply writes only with --confirm=<database name> as well.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb, failScript } = require('./scriptDb');

/** The source of one PO from what it holds (exported for the test) */
const sourceOf = (po, { quoteRfqOf, mrOf }) => {
  if (po.linkedRfq) return { kind: 'rfq' };
  if (po.sourceQuote) {
    const mr = mrOf(po.materialRequisition);
    const increase = mr?.supplementaryReason?.category === 'order_increase' || /^Order increase/.test(po.remarks || '');
    return { kind: 'old_quote', rfq: quoteRfqOf(po.sourceQuote) || undefined, reason: increase ? 'order_increase' : 'debit_note' };
  }
  const remarks = String(po.remarks || '');
  if (/^Draft from /.test(remarks)) {
    const contract = remarks.match(/Supplier: rate contract (\S+?)\.?(\s|$)/);
    if (contract) return { kind: 'rate_contract', ref: contract[1] };
    const last = remarks.match(/Supplier: last bought from them \(([^)]+)\)/);
    if (last) return { kind: 'last_purchase', ref: last[1] };
    if (/Supplier: set up for .* in the supplier master/.test(remarks)) return { kind: 'supplier_master' };
  }
  return { kind: 'manual' };
};

const run = async () => {
  // MONGO_DB_NAME applied, database printed; writes only with --apply --confirm=<database> (scriptDb.js)
  const { apply, applyFlags } = await connectScriptDb();
  require('../modules/master/models');
  require('../modules/inventory/models');
  const PurchaseOrder = mongoose.model('PurchaseOrder');
  const VendorQuote = mongoose.model('VendorQuote');
  const MaterialRequisition = mongoose.model('MaterialRequisition');

  const pos = await PurchaseOrder.find({ status: { $ne: 2 }, 'source.kind': { $in: [null, ''] } })
    .select('poNumber poStatus linkedRfq sourceQuote materialRequisition remarks').lean();
  const quotes = new Map((await VendorQuote.find({ _id: { $in: pos.map((p) => p.sourceQuote).filter(Boolean) } }).select('vendorRFQ').lean())
    .map((q) => [String(q._id), q.vendorRFQ]));
  const mrs = new Map((await MaterialRequisition.find({ _id: { $in: pos.filter((p) => p.sourceQuote && !p.linkedRfq).map((p) => p.materialRequisition).filter(Boolean) } })
    .select('supplementaryReason').lean()).map((m) => [String(m._id), m]));

  const counts = {};
  let written = 0;
  for (const po of pos) {
    const source = sourceOf(po, { quoteRfqOf: (id) => quotes.get(String(id)), mrOf: (id) => mrs.get(String(id)) });
    counts[source.kind] = (counts[source.kind] || 0) + 1;
    console.log(`  ${po.poNumber || `draft ${po._id}`} (${po.poStatus}): ${source.kind}${source.ref ? ` ${source.ref}` : ''}${source.reason ? ` · ${source.reason}` : ''}${source.kind === 'old_quote' && !source.rfq ? ' · earlier RFQ not found' : ''}`);
    if (apply) {
      // eslint-disable-next-line no-await-in-loop
      await PurchaseOrder.collection.updateOne({ _id: po._id, 'source.kind': { $in: [null, ''] } }, { $set: { source } });
      written += 1;
    }
  }
  console.log(`\n${pos.length} PO(s) without a source: ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}; ${apply ? `${written} written` : `nothing written (dry run; add ${applyFlags} to write)`}.`);
  await mongoose.disconnect();
};

if (require.main === module) run().catch((e) => failScript(e));

module.exports = { sourceOf };
