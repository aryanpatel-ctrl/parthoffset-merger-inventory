/**
 * Production start with encrypted settings (scripts/env-crypt.js): reads `.env.enc` next to the app (ENV_FILE to
 * point elsewhere), decrypts it in memory with ENV_KEY (given by the deploy pipeline, never stored on the server),
 * puts the settings in process.env and starts server.js. No plain `.env` exists on the server; values already in the
 * environment win, as with dotenv.
 */
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { keyOf, decrypt } = require('./env-crypt');

const file = process.env.ENV_FILE || path.join(process.cwd(), '.env.enc');
try {
  const settings = dotenv.parse(decrypt(fs.readFileSync(file), keyOf()));
  // A value already set wins over the file: PORT and REQUIRED_DB_NAME pinned in deploy/ecosystem.config.js stay as
  // pinned (the file cannot loosen the database guard); MONGO_DB_NAME is not pinned there, so the file's is used
  Object.entries(settings).forEach(([name, value]) => {
    if (process.env[name] === undefined) process.env[name] = value;
  });
} catch (error) {
  console.error(`Settings not loaded from ${file}: ${error.message}. Start the app through the deploy pipeline (restart).`);
  process.exit(1);
}
// The key is not needed any more by the app
delete process.env.ENV_KEY;

require(path.join(__dirname, '..', 'server.js'));
