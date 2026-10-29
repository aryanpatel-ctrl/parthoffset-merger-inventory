/**
 * Encrypted settings for the production server (owner decision 2026-10-27): the server keeps only `.env.enc`; the key
 * (ENV_KEY, 64 hex characters) lives in GitHub Secrets and is handed to the app by the deploy pipeline when it starts,
 * never written on the server. AES-256-GCM: a copied `.env.enc` is useless without the key, and any change to it is
 * refused (authentication tag).
 *
 *   node scripts/env-crypt.js genkey                         a new key (keep it in GitHub Secrets as PROD_ENV_KEY)
 *   ENV_KEY=<key> node scripts/env-crypt.js encrypt .env .env.enc
 *   ENV_KEY=<key> node scripts/env-crypt.js decrypt .env.enc .env.plain   (to change a setting, then encrypt again)
 *
 * File layout: "PEV1" | 12-byte IV | 16-byte tag | ciphertext.
 */
const crypto = require('crypto');
const fs = require('fs');

const MAGIC = Buffer.from('PEV1');

const keyOf = (hex = process.env.ENV_KEY) => {
  const key = Buffer.from(String(hex || '').trim(), 'hex');
  if (key.length !== 32) throw new Error('ENV_KEY must be 64 hex characters (node scripts/env-crypt.js genkey)');
  return key;
};

const encrypt = (plain, key) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), data]);
};

const decrypt = (blob, key) => {
  if (!Buffer.isBuffer(blob) || blob.length < 32 || !blob.subarray(0, 4).equals(MAGIC)) throw new Error('Not an encrypted settings file (PEV1)');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(4, 16));
  decipher.setAuthTag(blob.subarray(16, 32));
  // A wrong key or a changed file fails here (the tag does not match)
  return Buffer.concat([decipher.update(blob.subarray(32)), decipher.final()]).toString('utf8');
};

module.exports = { keyOf, encrypt, decrypt };

if (require.main === module) {
  const [cmd, from, to] = process.argv.slice(2);
  try {
    if (cmd === 'genkey') {
      process.stdout.write(`${crypto.randomBytes(32).toString('hex')}\n`);
    } else if (cmd === 'encrypt' && from && to) {
      fs.writeFileSync(to, encrypt(fs.readFileSync(from, 'utf8'), keyOf()), { mode: 0o600 });
      console.error(`Encrypted ${from} → ${to}`);
    } else if (cmd === 'decrypt' && from && to) {
      fs.writeFileSync(to, decrypt(fs.readFileSync(from), keyOf()), { mode: 0o600 });
      console.error(`Decrypted ${from} → ${to} (delete it when done)`);
    } else {
      console.error('Usage: genkey | encrypt <.env> <.env.enc> | decrypt <.env.enc> <out>  (ENV_KEY in the environment)');
      process.exit(2);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
