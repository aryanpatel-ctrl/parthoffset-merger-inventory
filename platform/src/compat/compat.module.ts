import { Module } from '@nestjs/common';
import { CompatAuthModule } from './auth/compat-auth.module';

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
 *
 * One sub-module per phase, each listing its own controllers, so the phases add one line here:
 *   S1 CompatAuthModule (auth, current user, passwords, notifications)
 */
@Module({
  imports: [CompatAuthModule],
})
export class CompatModule {}
