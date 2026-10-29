/**
 * One-off (2026-10-24, point-in-time rule): POs made before 2026-10-24 have no copy of the supplier / our company
 * (supplierSnapshot / companySnapshot) and no stored round-off choice (roundOff). Until they get one they show the
 * supplier master and the company settings as they are NOW (partySnapshot.js supplierOf / companyOf fall back), so a
 * later master change still reaches their page, PDF and emails. This script gives them a copy, taken from the master
 * and settings as they are today (the values those POs already show), so from then on they stop following the master.
 * Dry run by default: nothing is written.
 *
 *   node scripts/backfill-po-snapshots.js            list what would be copied (and the company copy in full)
 *   node scripts/backfill-po-snapshots.js --apply --confirm=<database> --company-name="<the company name shown>"
 *                                                    write supplierSnapshot / companySnapshot / roundOff
 *
 * Copies: the supplier copy keeps the PO's own GSTIN / address (an empty one stays empty) and takes the name, email,
 * city, state, pincode from the master today; the company copy is COMPANY_* of backend/.env (run it with the same
 * .env as the server). That copy stays on the old POs for good and no company setting is kept in the database to
 * check it against, so --apply also needs the company name typed back (--company-name=...) exactly as the dry run
 * shows it: a .env with another company's values (e.g. an older one on a Mac) is caught before anything is written.
 * roundOff is set only when pricing the PO again gives its stored GST with exactly one of the
 * two choices (with / without round-off); otherwise it is left unset and listed. Cancelled and deleted POs are skipped;
 * revisions kept before 2026-10-24 are not touched (their snapshot has no party header; the PO's own shows).
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb, failScript, flagValue, refusal } = require('./scriptDb');

(async () => {
  // MONGO_DB_NAME applied, database printed; writes only with --apply --confirm=<database> (scriptDb.js)
  const { apply, applyFlags } = await connectScriptDb();
  require('../modules/master/models');
  require('../modules/inventory/models');
  const { supplierSnapshot, companySnapshot } = require('../modules/inventory/services/partySnapshot');
  const { stateOfGstin } = require('../modules/inventory/services/supplierTax');
  const { calculateDocument, round2 } = require('../modules/inventory/services/gstEngine');
  const PurchaseOrder = mongoose.model('PurchaseOrder');
  const Supplier = mongoose.model('Supplier');

  const pos = await PurchaseOrder.find({ status: { $ne: 2 }, poStatus: { $ne: 'cancelled' }, 'supplierSnapshot.name': { $in: [null, ''] } })
    .select('poNumber poStatus supplier supplierGstNo supplierAddress placeOfSupply gstRegistrationType submittedAt createdAt roundOff isInterState discountPercent freightCharges packingCharges otherCharges items totalGstAmount')
    .lean();
  const suppliers = new Map((await Supplier.find({ _id: { $in: [...new Set(pos.map((p) => String(p.supplier)))] } })
    .select('supplierName gstNo gstRegistrationType officeAddress address city state pincode email concernPersonEmail').lean())
    .map((s) => [String(s._id), s]));
  const company = companySnapshot(new Date());
  console.log(`Company copy (COMPANY_* of this .env): ${company.name} · ${company.address || 'no address'} · ${company.phone || 'no phone'} · ${company.email || 'no email'} · ${company.gstin || 'no GSTIN'} · ${company.state}`);
  const companyFlag = `--company-name="${company.name}"`;
  if (apply && flagValue(process.argv, '--company-name') !== company.name) {
    throw refusal(`Not run: --apply stamps the company above on ${pos.length} PO(s) for good. If it is right, add ${companyFlag}; if not, set COMPANY_NAME / ADDRESS / PHONE / EMAIL / GSTIN / STATE in backend/.env first.`);
  }

  let written = 0; let noSupplier = 0; let roundOffUnknown = 0;
  for (const po of pos) {
    const master = suppliers.get(String(po.supplier));
    const label = `  ${po.poNumber || `draft ${po._id}`} (${po.poStatus})`;
    if (!master) noSupplier += 1;
    const at = po.submittedAt || po.createdAt || new Date();
    const masterState = (typeof master?.state === 'string' ? master.state : master?.state?.name) || '';
    const copy = supplierSnapshot(master, {
      state: stateOfGstin(po.supplierGstNo) || (['Import', 'SEZ'].includes(po.placeOfSupply) ? '' : po.placeOfSupply) || masterState,
      email: master?.email || master?.concernPersonEmail || '',
    }, at);
    const set = {
      supplierSnapshot: { ...copy, gstNo: String(po.supplierGstNo || '').trim(), address: String(po.supplierAddress || '').trim(), gstRegistrationType: po.gstRegistrationType || copy.gstRegistrationType },
      companySnapshot: { ...company, at },
    };
    // No supplier in the master to copy from: the PO keeps showing what it holds (no empty copy is written)
    if (!master) delete set.supplierSnapshot;
    if (po.roundOff === undefined || po.roundOff === null) {
      const gstWith = (roundOff) => calculateDocument({ ...po, isInterState: !!po.isInterState, roundOff }).totalGstAmount;
      const stored = round2(po.totalGstAmount || 0);
      const matches = [false, true].filter((r) => Math.abs(round2(gstWith(r)) - stored) < 0.005);
      if (matches.length === 1) set.roundOff = matches[0];
      else roundOffUnknown += 1;
    }
    console.log(`${label}: ${set.supplierSnapshot ? `supplier "${set.supplierSnapshot.name}", GSTIN ${set.supplierSnapshot.gstNo || '-'}` : 'supplier not in the master (no supplier copy)'}, round-off ${set.roundOff === undefined ? 'left unset' : set.roundOff}`);
    if (apply) {
      // eslint-disable-next-line no-await-in-loop
      await PurchaseOrder.collection.updateOne({ _id: po._id, 'supplierSnapshot.name': { $in: [null, ''] } }, { $set: set });
      written += 1;
    }
  }
  console.log(`\n${pos.length} PO(s) without a copy; ${apply ? `${written} written` : `nothing written (dry run; to write: ${applyFlags} ${companyFlag})`}; ${noSupplier} with no supplier in the master (company copy only); ${roundOffUnknown} with round-off left unset (both or neither choice gives the stored GST).`);
  await mongoose.disconnect();
})().catch((error) => failScript(error));
