import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { can } from '../../core/authz/authz';
import { requestContext } from '../../core/request/request-context';
import { AuthService, Principal } from './auth.service';

const IS_PUBLIC = 'isPublic';
/** A route anyone may call (login, health). Every other route needs a valid access token */
export const Public = () => SetMetadata(IS_PUBLIC, true);

const PERMISSION = 'permission';
/**
 * The permission a route needs somewhere (for some company / plant). The service then checks it for the document's own
 * company and plant. The all-rights role (Super Admin) holds them all, as in the current app. Several: any one of them is
 * enough (the current app's reports accept any of their rights, e.g. artWork_read or pendingQty_read).
 */
export const RequirePermission = (permission: string | string[]) => SetMetadata(PERMISSION, permission);

const SIGNED_IN = 'signedIn';
/**
 * Any signed-in user, no right, as the current app's checkPermission('authenticated'): the caller's own account (who
 * am I, log out, my sessions, my password), their own inboxes (notifications, the approvals waiting for them) and the
 * organisation structure every form picks a plant from. Says so on the route, so a route without a right is never
 * one that was forgotten (test/unit/route-rights.test.ts).
 */
export const SignedIn = () => SetMetadata(SIGNED_IN, true);

const RIGHT_IN_SERVICE = 'rightInService';
/**
 * A route whose right depends on what it is about, so no one right can be named on it: a production option's or a
 * tool's kind, a process step's kind, a document's type (its read rights where the type is registered), an approval
 * step's right. The guard asks only for a signed-in user; the service (or the controller's helper) checks the right
 * described here, for the record's company and plant. Says so on the route (test/unit/route-rights.test.ts).
 */
export const RightInService = (checked: string) => SetMetadata(RIGHT_IN_SERVICE, checked);

export type AuthedRequest = Request & { auth: Principal };

/** The signed-in user of the request */
export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => ctx.switchToHttp().getRequest<AuthedRequest>().auth);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    if (!token) throw new UnauthorizedException('Not signed in');
    req.auth = await this.auth.principal(token);
    // The request's transactions name the administrator acting as this user, if any (the change log records them)
    const scope = requestContext.getStore();
    if (scope) scope.impersonatorId = req.auth.impersonatedBy?.userId ?? null;
    const needed = this.reflector.getAllAndOverride<string | string[]>(PERMISSION, [ctx.getHandler(), ctx.getClass()]);
    const anyOf = Array.isArray(needed) ? needed : needed ? [needed] : [];
    if (anyOf.length && !anyOf.some((p) => can(req.auth, p))) throw new ForbiddenException(`You do not have the right to do this (${anyOf.join(' or ')})`);
    return true;
  }
}
