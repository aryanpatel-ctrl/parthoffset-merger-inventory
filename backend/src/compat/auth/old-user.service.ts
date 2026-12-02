import { Injectable } from '@nestjs/common';
import { assignmentsOf, userGrants } from '../../core/authz/access.service';
import { ALL, Principal, scopesFor } from '../../core/authz/authz';
import { NOTIFICATION_READ_ALL } from '../../modules/notifications/notifications.service';
import { Ctx } from '../../db/db.service';
import { RolesService } from '../../modules/users/roles.service';
import { UsersService } from '../../modules/users/users.service';
import { mongoIds } from '../compat-shapes';
import { allCurrentKeys, SIGNED_IN_KEYS, toCurrentKeys } from '../rights-map';

/**
 * A user as the current app's GET /admin/auth/currentUser answers it (auth.controller.js currentUser): the user
 * document with its roles populated (each with its rights), department and designation populated, and `permissions`,
 * the flat list the screens build menus and route guards from (frontend/src/Admin/context/UserContext.jsx), all in
 * the current app's permission keys (rights-map.ts). The all-rights role (Super Admin) holds every key, as the current
 * app lists every permission for it; the screens know it by its isSuperAdmin flag, never by its name
 * (UserContext.isSuperAdmin). Ids are legacy ids (compat-ids.ts).
 */
@Injectable()
export class OldUserService {
  constructor(
    private readonly users: UsersService,
    private readonly roles: RolesService,
  ) {}

  /** The user document of `userId` (who: the signed-in principal when it is that user, for the rights held) */
  async build(ctx: Ctx, userId: string, who?: Principal) {
    const u = await this.users.get(ctx, userId);
    const roleIds = [...new Set(u.roles.map((a) => a.roleId))];
    const roleRows = await Promise.all(roleIds.map((id) => this.roles.get(ctx, id)));
    const roles = roleRows.filter((r) => r.status === 1).map((r) => ({
      id: r.id, roleName: r.name, isSuperAdmin: r.allRights, permissions: r.allRights ? allCurrentKeys() : toCurrentKeys(r.permissions), status: r.status,
      createdAt: r.createdAt, updatedAt: r.updatedAt,
    }));
    // The rights actually held, worked out as the platform's sign-in does (AuthService.principal): active roles at their
    // companies / plants, + extra − revoked; Super Admin only by an active all-rights role for the whole tenant
    const assignments = who ? [] : await assignmentsOf(ctx.tx, userId);
    const superAdmin = who ? who.superAdmin : assignments.some((a) => a.allRights && !a.companyId && !a.plantId);
    const grants = who ? who.grants : await userGrants(ctx.tx, userId);
    // Everyone's notifications are read only with the right for the whole tenant (NotificationsService.readsAll): a
    // company or plant grant of it opens nothing, so the screens are not given its key (no All Users box to get a 403)
    const tenantOnly = (p: string) => p !== NOTIFICATION_READ_ALL || scopesFor({ grants }, NOTIFICATION_READ_ALL) === 'all';
    const held = [...new Set(grants.map((g) => g.permission).filter((p) => p !== ALL))].filter(tenantOnly);
    const person = (p: { id: string; name: string; status: number } | null) => (p ? { id: p.id, name: p.name, status: p.status } : null);
    return mongoIds({
      id: u.id,
      name: u.name,
      email: u.email,
      userName: u.userName,
      number: u.phone ?? null,
      companyId: null,
      status: u.status,
      // The current app's first-login flag: a temporary password still to change
      isFirstLogin: u.mustChangePassword,
      // Whether the platform treats this user as Super Admin (owner 2026-11-21: the screens read this, never a role name)
      isSuperAdmin: superAdmin,
      roles,
      department: person(u.department),
      designation: person(u.designation),
      extraPermissions: toCurrentKeys(u.extraPermissions),
      revokedPermissions: toCurrentKeys(u.revokedPermissions),
      // The screens' keys of what the platform opens to anyone signed in (the notifications) come with every user
      permissions: superAdmin ? allCurrentKeys() : [...new Set([...toCurrentKeys(held), ...SIGNED_IN_KEYS])].sort(),
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    });
  }
}
