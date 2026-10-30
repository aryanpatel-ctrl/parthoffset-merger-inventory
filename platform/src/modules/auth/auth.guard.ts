import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { can } from '../../core/authz/authz';
import { AuthService, Principal } from './auth.service';

const IS_PUBLIC = 'isPublic';
/** A route anyone may call (login, health). Every other route needs a valid access token */
export const Public = () => SetMetadata(IS_PUBLIC, true);

const PERMISSION = 'permission';
/**
 * The permission a route needs somewhere (for some company / plant). The service then checks it for the document's own
 * company and plant. The role named "Super Admin" holds them all, as in the current app. Several: any one of them is
 * enough (the current app's reports accept any of their rights, e.g. artWork_read or pendingQty_read).
 */
export const RequirePermission = (permission: string | string[]) => SetMetadata(PERMISSION, permission);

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
    const needed = this.reflector.getAllAndOverride<string | string[]>(PERMISSION, [ctx.getHandler(), ctx.getClass()]);
    const anyOf = Array.isArray(needed) ? needed : needed ? [needed] : [];
    if (anyOf.length && !anyOf.some((p) => can(req.auth, p))) throw new ForbiddenException(`You do not have the right to do this (${anyOf.join(' or ')})`);
    return true;
  }
}
