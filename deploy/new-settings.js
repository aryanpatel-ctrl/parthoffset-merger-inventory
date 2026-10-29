/**
 * Run on the server by deploy/new-settings.sh (never by hand): makes the encrypted settings of parthoffset_merged from
 * the current test app's, decrypted only in memory. Changes, by line, keeping every other line exactly as it is:
 *   - MONGO_DB_NAME=parthoffset_merged_test           its own new test database on the same cluster
 *   - newerp(api).parthoffset.shridaay.com           → mergeerp(api).parthoffset.shridaay.com in every value
 *   - JWT_SECRET, REFRESH_TOKEN_SECRET, ENCRYPTION_SECRET   new random values (the two apps' logins never mix)
 *   - DISABLE_EMAIL_POLLER=true                       (also pinned in deploy/ecosystem.config.js)
 *   - PORT removed                                    (pinned in deploy/ecosystem.config.js)
 * Prints the names of the settings it changed, never a value. Refuses to replace an existing file.
 * Needs: ENV_KEY (the settings key), FROM_FILE, TO_FILE; run from a backend folder (scripts/env-crypt.js, dotenv).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dotenv = require(path.join(process.cwd(), 'node_modules', 'dotenv'));
const { keyOf, encrypt, decrypt } = require(path.join(process.cwd(), 'scripts', 'env-crypt'));

const { FROM_FILE, TO_FILE } = process.env;
const fail = (msg) => { console.error(`Not done: ${msg}`); process.exit(1); };
if (!FROM_FILE || !TO_FILE) fail('FROM_FILE and TO_FILE are needed');
if (fs.existsSync(TO_FILE)) fail(`${TO_FILE} already exists (never replaced)`);

const key = keyOf();
const before = decrypt(fs.readFileSync(FROM_FILE), key);
let text = before
  .replace(/newerpapi\.parthoffset\.shridaay\.com/g, 'mergeerpapi.parthoffset.shridaay.com')
  .replace(/newerp\.parthoffset\.shridaay\.com/g, 'mergeerp.parthoffset.shridaay.com');

const changed = new Set();
const a = dotenv.parse(before);
const b = dotenv.parse(text);
Object.keys(b).forEach((name) => { if (a[name] !== b[name]) changed.add(`${name} (address)`); });

const lineOf = (name) => new RegExp(`^[ \\t]*(export[ \\t]+)?${name}[ \\t]*=.*$`, 'gm');
const setLine = (name, value, why) => {
  const line = `${name}=${value}`;
  if (lineOf(name).test(text)) text = text.replace(lineOf(name), line);
  else text = `${text.replace(/\n*$/, '\n')}${line}\n`;
  changed.add(`${name} (${why})`);
};
setLine('MONGO_DB_NAME', 'parthoffset_merged_test', 'new test database');
['JWT_SECRET', 'REFRESH_TOKEN_SECRET', 'ENCRYPTION_SECRET'].forEach((name) => setLine(name, crypto.randomBytes(32).toString('hex'), 'new random'));
setLine('DISABLE_EMAIL_POLLER', 'true', 'inbox reader off');
if (lineOf('PORT').test(text)) {
  text = text.replace(new RegExp(`^[ \\t]*(export[ \\t]+)?PORT[ \\t]*=.*\\n?`, 'gm'), '');
  changed.add('PORT (removed: pinned to 4120)');
}

// Checked before anything is written
const after = dotenv.parse(text);
if (after.MONGO_DB_NAME !== 'parthoffset_merged_test') fail('MONGO_DB_NAME did not come out as parthoffset_merged_test');
if (after.MONGO_URI !== a.MONGO_URI) fail('MONGO_URI changed by accident');
if (/newerp(api)?\.parthoffset\.shridaay\.com/.test(text)) fail('an address of the old app is still in the settings');
const lost = Object.keys(a).filter((name) => name !== 'PORT' && !(name in after));
if (lost.length) fail(`settings went missing: ${lost.join(', ')}`);

fs.mkdirSync(path.dirname(TO_FILE), { recursive: true });
fs.writeFileSync(TO_FILE, encrypt(text, key), { mode: 0o600, flag: 'wx' });
console.log(`Written ${TO_FILE} (${Object.keys(after).length} settings, same key as the current test app). Changed:`);
[...changed].sort().forEach((c) => console.log(`  ${c}`));
console.log('  everything else (database cluster, mail, WhatsApp, Cloudinary, company) is the same as the current test app');
