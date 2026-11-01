import { HttpCode, Param, Post } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../../modules/auth/auth.guard';
import { Principal } from '../../modules/auth/auth.service';
import { UsersService } from '../../modules/users/users.service';
import { users } from '../../db/schema';
import { CompatController, oldOk } from '../compat-http';
import { platformId } from '../compat-ids';

/**
 * The current app's POST /admin/user/:id/reset-password (main:backend/modules/auth/routes/user.routes.js), on the platform's
 * UsersService.setPassword: an administrator's new temporary password, shown once ({ newPassword }), changed at the
 * next login (the first-login form). The screens do not call it (the user form saves a password with PUT /user/:id);
 * the browser tests give a user a temporary password with it on both backends. The rest of the Users screen (list,
 * create, edit, rights) is not mapped yet: docs/compat-routes.md.
 */
@CompatController('user')
export class CompatUserController {
  constructor(
    private readonly db: DbService,
    private readonly users: UsersService,
  ) {}

  @Post(':id/reset-password')
  @RequirePermission('user_update')
  @HttpCode(200)
  async resetPassword(@Auth() who: Principal, @Param('id') id: string) {
    const { temporaryPassword } = await this.db.inContext({ tenantId: who.tenantId, userId: who.userId },
      async (ctx) => this.users.setPassword(ctx, who, await platformId(ctx.tx, users, id, 'User not found'), {}));
    return oldOk('Password reset successfully', { newPassword: temporaryPassword });
  }
}
