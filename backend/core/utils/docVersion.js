/**
 * Optimistic concurrency for document edits (#63): a form sends back the `__v` it loaded; the save is refused with
 * 409 VERSION_CONFLICT when the document was changed by someone else since. Without `__v` (older clients, scripts)
 * nothing changes. Status transitions are guarded separately by their conditional writes.
 */
const ApiError = require('./ApiError');
const { ERROR_CODES } = require('../config/constants');

const CONFLICT_MESSAGE = (label) => `${label || 'This document'} was changed by someone else after you opened it. Reload to see their changes.`;

/** The version the client loaded (`__v`), or null when it sent none */
const expectedVersionOf = (data) => {
  const v = data?.__v;
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

/** Refuse when the loaded document is already newer than what the client saw */
const assertVersion = (doc, expected, label) => {
  if (expected === null || expected === undefined || !doc) return;
  if (Number(doc.__v ?? 0) !== expected) throw ApiError.conflict(CONFLICT_MESSAGE(label), ERROR_CODES.VERSION_CONFLICT);
};

/** Filter part for a conditional update: the document is still at the version the service loaded */
const versionFilter = (doc) => (doc && doc.__v !== undefined ? { __v: doc.__v } : {});

/** Add `$inc: { __v: 1 }` to an update (a plain object is wrapped in $set) */
const bumpVersion = (update) => {
  const hasOperators = Object.keys(update || {}).some((k) => k.startsWith('$'));
  const base = hasOperators ? { ...update } : { $set: update };
  return { ...base, $inc: { ...(base.$inc || {}), __v: 1 } };
};

const versionConflict = (label) => ApiError.conflict(CONFLICT_MESSAGE(label), ERROR_CODES.VERSION_CONFLICT);

module.exports = { expectedVersionOf, assertVersion, versionFilter, bumpVersion, versionConflict, CONFLICT_MESSAGE };
