/**
 * The browser-test control endpoints of phase S2 (inventory), for scripts/e2e-platform-server.mjs: the current app's
 * backend/scripts/e2e-server.js endpoints of the same names, on the platform's services. Ids in and out are 24-hex
 * legacy ids (src/compat/compat-ids.ts): legacyId out, platformId in. One file per area in ./e2e-s2/ (each exports
 * handlers(kit) → { 'POST /path': async (body) => answer }), merged here.
 *
 * kit = {
 *   app, requirePlatform, schema, legacyId, platformId,
 *   session(): the current session (token, user, approver, supplier, bin, org: legacy ids),
 *   tenantId(): the seeded tenant's id (UUID),
 *   asAdmin(work): work(ctx, principal) as the seeded Super Admin, in one transaction,
 *   get(Service): app.get(Service, { strict: false }) of a dist/ class
 * }
 */
import fs from 'node:fs';

export const s2Handlers = async (kit) => {
  const dir = new URL('./e2e-s2/', import.meta.url);
  const out = {};
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort()) {
    const mod = await import(new URL(file, dir).href);
    Object.assign(out, mod.handlers(kit));
  }
  return out;
};
