/**
 * GST integrity check: lists POs, supplier quotes, purchase returns and debit notes whose stored tax breaks
 * the GST rules or differs from the GST engine (see modules/inventory/services/gstIntegrity.service.js).
 *
 *   node scripts/check-gst-integrity.js          report (read-only: nothing is ever written)
 *   node scripts/check-gst-integrity.js --all    also list the 1-2 paise "old rounding" documents one by one
 *
 * Exit code 1 when a real problem is found (anything but old_rounding), so it can run on a schedule.
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 */
const path = require('path');
const mongoose = require('mongoose');

const LABELS = {
  mixed: 'CGST/SGST and IGST mixed up for the supplier state',
  unequal: 'CGST and SGST not equal',
  lines_vs_total: "lines' tax does not add up to the document",
  total: 'parts do not add up to the total',
  recalc: 'GST differs from the engine by more than 2 paise',
  old_rounding: 'GST 1-2 paise off: made by the earlier "total / 2" rule (leave as it is)',
};

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  const { connectScriptDb, failScript } = require('./scriptDb');

  (async () => {
    // The app's database (MONGO_DB_NAME applied; MONGO_URI alone is the cluster's default one); prints its name
    await connectScriptDb({ readOnly: true });
    require('../core/models');
    require('../modules/inventory/models');
    const { checkAll } = require('../modules/inventory/services/gstIntegrity.service');
    const showAll = process.argv.includes('--all');

    const { checked, withProblems, counts } = await checkAll();
    console.log(`Documents checked: ${checked}`);
    if (!withProblems.length) console.log('No GST problems found.');
    Object.entries(counts).forEach(([code, n]) => console.log(`  ${String(n).padStart(4)}  ${LABELS[code] || code}`));

    const real = withProblems.filter((r) => r.problems.some((p) => p.code !== 'old_rounding'));
    const shown = showAll ? withProblems : real;
    if (shown.length) console.log('');
    shown.forEach((r) => {
      console.log(`${r.type} ${r.number} (${r.status})`);
      r.problems.filter((p) => showAll || p.code !== 'old_rounding').forEach((p) => console.log(`    - ${LABELS[p.code] || p.code}: ${p.detail}`));
    });
    await mongoose.disconnect();
    process.exit(real.length ? 1 : 0);
  })().catch((error) => failScript(error, 2));
}
