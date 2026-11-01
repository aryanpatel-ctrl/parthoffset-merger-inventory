import { Module } from '@nestjs/common';
import { CompatAdminModule } from './admin/compat-admin.module';
import { CompatAuthModule } from './auth/compat-auth.module';
import { CompatInventoryModule } from './inventory/compat-inventory.module';
import { CompatOrdersModule } from './orders/compat-orders.module';

/**
 * The compatibility layer ("clean core"): the current screens (frontend/, unchanged) on the platform. It answers the
 * current app's paths, in its shapes and HTTP codes, under /compat/admin (the screens' VITE_SERVER_URL is
 * http://host/compat/admin); the platform's own /admin API is untouched.
 *
 * Rules for every compat controller (docs/compat-routes.md has the route list and how to add one):
 *  - @CompatController('<the current app\'s path>') (compat-http.ts), not @Controller: the prefix, the old error shape
 *    and codes (422 → 400, a missing right → 403 "You do not have permission for this action")
 *  - it only calls the platform's services, in DbService.inContext / forTenant: no business rule, no table of its own
 *  - each route has exactly one of @Public / @RequirePermission / @SignedIn / @RightInService: the same right as the
 *    platform route it calls (test/unit/route-rights.test.ts lists the compat routes too)
 *  - answers in the current app's shapes: _id (and id), its field names, its list shape and paging, its status values
 *    (compat-shapes.ts: withMongoId, mongoIds, renamed, oldPage, collectPages, oldWord, oldCode); rights in its keys
 *    (rights-map.ts)
 *  - ids (compat-ids.ts, lead decision 2026-10-31): the screens and their tests keep 24-hex MongoDB-style ids. Every id
 *    answered is the record's legacy id, the first 24 hex characters of its UUID (legacyId; withMongoId / mongoIds do
 *    it for `_id`, `id` and every UUID-valued field, nested too); every id received goes through
 *    platformId(tx, table, id, 'X not found') before a service is called: a primary-key range query
 *    (<legacy>00000000 … <legacy>ffffffff), the old 404 when nothing is there. Moved records get the UUID
 *    <MongoDB _id> + 00000000 in the data move, so their old ids and old links resolve unchanged
 *
 * One sub-module per phase, each listing its own controllers, so the phases add one line here:
 *   S1 CompatAuthModule (auth, current user, passwords, notifications)
 *   S2 CompatInventoryModule (inventory: MR to stock, and the masters its forms read)
 *   S3 CompatOrdersModule (orders and production: masters, orders, SOB, ArtWork, Job Sheet / Card, process steps, dispatch)
 *   S4 CompatAdminModule (users, roles, rights, departments, designations, audit logs, dashboard, reports)
 */
@Module({
  imports: [CompatAuthModule, CompatInventoryModule, CompatOrdersModule, CompatAdminModule],
})
export class CompatModule {}
