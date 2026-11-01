/**
 * The browser-test control endpoints of phase S2 (inventory), for scripts/e2e-platform-server.mjs: the current app's
 * main:backend/scripts/e2e-server.js endpoints of the same names, on the platform's services. Ids in and out are 24-hex
 * legacy ids (src/compat/compat-ids.ts): legacyId out, platformId in. One file per area in ./e2e-s2/ (each exports
 * handlers(kit) → { 'POST /path': async (body) => answer }, and may export afterSeed(kit): run after every seed, for
 * what the current seed has that the platform's test reset has not), merged here: { handlers, afterSeed: [fn] }.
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
  const out = { handlers: {}, afterSeed: [] };
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort()) {
    const mod = await import(new URL(file, dir).href);
    if (mod.handlers) Object.assign(out.handlers, mod.handlers(kit));
    if (mod.afterSeed) out.afterSeed.push(() => mod.afterSeed(kit));
  }
  return out;
};
