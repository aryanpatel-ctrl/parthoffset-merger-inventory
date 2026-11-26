import { Injectable } from '@nestjs/common';
import { Principal } from '../../core/authz/authz';
import { SUPER_ADMIN_ROLE } from '../../core/authz/grants';
import { Ctx } from '../../db/db.service';
import { RolesService } from '../../modules/users/roles.service';
import { UsersService } from '../../modules/users/users.service';
import { mongoIds } from '../compat-shapes';
import { allCurrentKeys, SIGNED_IN_KEYS, toCurrentKeys } from '../rights-map';

/**
 * A user as the current app's GET /admin/auth/currentUser answers it (auth.controller.js currentUser): the user
 * document with its roles populated (each with its rights), department and designation populated, and `permissions`,
 * the flat list the screens build menus and route guards from (frontend/src/Admin/context/UserContext.jsx), all in
 * the current app's permission keys (rights-map.ts). The role named "Super Admin" holds every key, as the current app
 * lists every permission for it; the screens also know it by its name (UserContext.isSuperAdmin). Ids are legacy ids
 * (compat-ids.ts).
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
      id: r.id, roleName: r.name, isSuperAdmin: r.name === SUPER_ADMIN_ROLE, permissions: r.name === SUPER_ADMIN_ROLE ? allCurrentKeys() : toCurrentKeys(r.permissions), status: r.status,
      createdAt: r.createdAt, updatedAt: r.updatedAt,
    }));
    const superAdmin = who ? who.superAdmin : roles.some((r) => r.roleName === SUPER_ADMIN_ROLE);
    // The rights actually held (roles at their companies / plants, + extra − revoked), as the platform checks them
    const held = who ? who.permissions : [...new Set([...roleRows.flatMap((r) => r.permissions), ...u.extraPermissions])].filter((p) => !u.revokedPermissions.includes(p));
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
