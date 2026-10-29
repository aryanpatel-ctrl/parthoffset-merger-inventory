/**
 * Run one maintenance script with the encrypted settings, the way start-encrypted.js starts the app: reads `.env.enc`
 * next to the app (ENV_FILE to point elsewhere), decrypts it in memory with ENV_KEY, puts the settings in process.env
 * and runs the script. Nothing is written in plain text; values already in the environment win, as with dotenv.
 *
 *   On the server, in /root/parthoffset_merged/current/backend (deploy/deploy-from-mac.sh seed does this):
 *     ENV_KEY=<key> node scripts/run-encrypted.js scripts/seed-live-test.js --db=parthoffset_merged_test
 */
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { keyOf, decrypt } = require('./env-crypt');

const [script, ...args] = process.argv.slice(2);
if (!script) {
  console.error('Usage: node scripts/run-encrypted.js scripts/<script>.js [arguments]');
  process.exit(2);
}

const file = process.env.ENV_FILE || path.join(process.cwd(), '.env.enc');
try {
  const settings = dotenv.parse(decrypt(fs.readFileSync(file), keyOf()));
  Object.entries(settings).forEach(([name, value]) => {
    if (process.env[name] === undefined) process.env[name] = value;
  });
} catch (error) {
  console.error(`Settings not loaded from ${file}: ${error.message}`);
  process.exit(1);
}
// The key is not needed any more; the scripts must not look for a plain .env either
delete process.env.ENV_KEY;
process.env.SEED_SKIP_DOTENV = '1';

const target = path.resolve(script);
process.argv = [process.argv[0], target, ...args];
require(target);
