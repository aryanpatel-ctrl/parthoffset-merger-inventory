import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { AccessService } from '../../core/authz/access.service';
import { ALL, Principal } from '../../core/authz/authz';
import { shortList, uncoveredGrants } from '../../core/authz/grants';
import { DomainError } from '../../core/domain-error';
import { optionalText } from '../masters/domain/fields';
import { SettingsService } from '../../core/settings/settings.service';
import { DbService } from '../../db/db.service';
import { users } from '../../db/schema';
import { AuthService, ClientMeta } from './auth.service';

const ACTIVE = 1;

/**
 * Impersonation (the current app's "login as"): an administrator acts as a user to see what they see. Only with the
 * right user_impersonate, never for a user who holds a right the administrator does not hold as far (so never a
 * Super Admin), never from an impersonation; for the tenant's minutes (setting auth.impersonation_minutes), with no
 * refresh. Recorded on the user's change log; every change made meanwhile names the administrator too.
 */
@Injectable()
export class ImpersonationService {
  constructor(
    private readonly db: DbService,
    private readonly auth: AuthService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  async start(who: Principal, targetId: string, input: { reason?: unknown }, meta: ClientMeta = {}) {
    if (who.impersonatedBy) throw new DomainError(`You are acting as ${who.name}: end that first (log out), then start another`, 403);
    if (targetId === who.userId) throw new DomainError('You are already signed in as yourself', 422);
    const reason = optionalText(input.reason, 'Reason');
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
      const [target] = await ctx.tx.select({ id: users.id, userName: users.userName, name: users.name, email: users.email, status: users.status, tokenVersion: users.tokenVersion })
        .from(users).where(eq(users.id, targetId)).limit(1);
      if (!target) throw new DomainError('User not found', 404);
      if (target.status !== ACTIVE) throw new DomainError('Cannot impersonate an inactive user. Make the user active first.', 422);
      const grants = await this.access.grantsOf(ctx, target.id);
      if (grants.some((g) => g.permission === ALL)) throw new DomainError('Cannot impersonate a Super Admin', 403);
      const missing = uncoveredGrants(who, grants);
      if (missing.length) throw new DomainError(`You can't act as ${target.name}: they hold rights you do not have yourself (${shortList(missing.map((m) => m.permission))})`, 403);
      const minutes = (await this.settings.get<number>(ctx, 'auth.impersonation_minutes')).value;
      const session = await this.auth.openSession(ctx.tx, ctx.tenantId, target, meta, { impersonatorId: who.userId, minutes });
      await this.audit.record(ctx, {
        docType: 'USER', docId: target.id, action: 'impersonate', reason,
        changes: [{ field: 'impersonation', from: null, to: { by: who.userName, until: session.expiresAt.toISOString() } }],
      });
      return {
        token: session.accessToken,
        expiresAt: session.expiresAt,
        user: { id: target.id, name: target.name, userName: target.userName, email: target.email, status: target.status },
        impersonatedBy: { id: who.userId, name: who.name, userName: who.userName },
      };
    });
  }
}
