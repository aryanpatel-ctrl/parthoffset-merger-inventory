/**
 * Where the current app's code is (the MongoDB app the data move comes from), for the checks that run it beside the
 * platform: the data move test, the parity kit and the GST engine comparison. It is not in this folder: OLD_APP_DIR,
 * else the old merged folder next to this one (parthoffset-erp-merge/backend, the code of the main branch)
 */
const fs = require('node:fs');
const path = require('node:path');

const oldAppDir = path.resolve(process.env.OLD_APP_DIR || path.join(__dirname, '../../../parthoffset-erp-merge/backend'));
if (!fs.existsSync(path.join(oldAppDir, 'app.js'))) {
  throw new Error(`The current app's code is not at ${oldAppDir}: set OLD_APP_DIR to its backend folder`);
}

module.exports = { oldAppDir };
