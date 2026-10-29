/**
 * The logged-in user with roles, loaded once and kept for a short time.
 *
 * Every API call checks the token (user + tokenVersion) and the permission (user + roles). Without this,
 * each call made 3 database trips for the same user before doing any work (about 0.2 s with Atlas).
 *
 * Safety:
 *  - any write to the users or roles collection clears the whole cache at once (plugin below, on both
 *    schemas), so logout (tokenVersion), blocking a user, or changing a role or permission takes effect
 *    on the very next request
 *  - entries also expire after TTL_MS, in case a write bypasses Mongoose (shell / other service)
 *  - a load that overlaps a write is not cached (generation check)
 */

const TTL_MS = 30 * 1000;
const MAX_ENTRIES = 1000;
const cache = new Map(); // userId -> { at, user }
let generation = 0;

const clear = () => {
  generation += 1;
  cache.clear();
};

/**
 * @param {string|ObjectId} userId
 * @returns {Promise<Object|null>} lean user { _id, status, tokenVersion, roles: [{ _id, roleName, permissions }], extraPermissions, revokedPermissions }
 */
const getAuthUser = async (userId) => {
  if (!userId) return null;
  const key = String(userId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.user;

  // Required lazily: this file is loaded by the models' plugin before the User model exists
  const { User } = require('../models');
  const startedAt = generation;
  const user = await User.findById(userId)
    .select('status tokenVersion roles extraPermissions revokedPermissions')
    .populate('roles', 'roleName permissions')
    .lean();
  if (user && startedAt === generation) {
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), user });
  }
  return user;
};

/** Mongoose plugin: clear the cache after any write (document or query) on the schema */
const clearAuthCachePlugin = (schema) => {
  const writes = ['save', 'insertMany', 'updateOne', 'updateMany', 'replaceOne', 'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'deleteOne', 'deleteMany'];
  writes.forEach((op) => {
    schema.pre(op, function clearBefore() { clear(); });
    schema.post(op, function clearAfter() { clear(); });
  });
};

module.exports = { getAuthUser, clearAuthCache: clear, clearAuthCachePlugin, TTL_MS };
