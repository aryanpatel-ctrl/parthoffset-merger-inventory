/**
 * Encrypted settings for the production server (scripts/env-crypt.js): the round trip gives the file back; a wrong
 * key, a changed byte or a plain file are refused (nothing half-read).
 */
const crypto = require('crypto');
const { keyOf, encrypt, decrypt } = require('../../scripts/env-crypt');

const key = crypto.randomBytes(32);
const plain = 'MONGO_URI=mongodb+srv://u:p@host/x\nMONGO_DB_NAME=parthoffset_live_test\nPORT=4110\n';

test('round trip', () => {
  const blob = encrypt(plain, key);
  expect(blob.subarray(0, 4).toString()).toBe('PEV1');
  expect(blob.includes(Buffer.from('parthoffset_live_test'))).toBe(false);
  expect(decrypt(blob, key)).toBe(plain);
});

test('a wrong key, a changed byte or a plain file are refused', () => {
  const blob = encrypt(plain, key);
  expect(() => decrypt(blob, crypto.randomBytes(32))).toThrow();
  const changed = Buffer.from(blob);
  changed[changed.length - 1] ^= 1;
  expect(() => decrypt(changed, key)).toThrow();
  expect(() => decrypt(Buffer.from(plain), key)).toThrow(/Not an encrypted settings file/);
});

test('the key must be 64 hex characters', () => {
  expect(() => keyOf('abc')).toThrow(/64 hex characters/);
  expect(keyOf(key.toString('hex')).equals(key)).toBe(true);
});
