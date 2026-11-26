import { inputRefusal } from '../common/input-refusal';
import {
  ArgumentsHost, CallHandler, Catch, Controller, ExceptionFilter, ExecutionContext, HttpException, HttpStatus, Injectable, Logger, NestInterceptor,
  SetMetadata, UseFilters, UseInterceptors, applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { Observable, catchError, throwError } from 'rxjs';
import { DomainError } from '../core/domain-error';

/**
 * The current app's answers and HTTP codes for the compatibility layer (the current screens, unchanged, on the
 * platform under /compat/admin). Every compat controller is marked @CompatController(...) instead of @Controller(...):
 * it gets the prefix, the error filter and the code mapping below.
 *
 * Success: { status: true, message, data } as the platform's ok() (use oldOk / oldCreated from here).
 * Errors:  { status: false, message, errorCode } (main:backend/middlewares/error.middleware.js), with the current app's codes:
 *   - 422 (a platform validation or business refusal) → 400, as the current app answers its refusals
 *     (ApiError.badRequest); a route can map other codes with @OldStatus({ 409: 400 })
 *   - 403 from a missing right (the guard's "You do not have the right to do this (…)", or a service's assertCan) →
 *     403 "You do not have permission for this action" (permission.middleware.js); the platform's own words are kept in
 *     `detail`. Other 403s (own-work rules, "acting as …") keep their message
 *   - everything else keeps its code and message; 500 is "Internal Server Error" (logged, details hidden)
 *   - errorCode: the current app's code for the status (core/config/constants.js ERROR_CODES), unless thrown with
 *     its own (new CompatError(409, '…', { errorCode: 'ERR_3004' }) for a version conflict the screens reload on)
 */

/** The current app's ERROR_CODES by HTTP status (main:backend/core/config/constants.js) */
export const OLD_ERROR_CODES: Readonly<Record<number, string>> = {
  400: 'ERR_2001', 401: 'ERR_1001', 403: 'ERR_1004', 404: 'ERR_3001', 409: 'ERR_3003', 429: 'ERR_1001', 500: 'ERR_5001',
};

/** permission.middleware.js: a route the user's role does not allow */
export const NO_PERMISSION = 'You do not have permission for this action';

/** The platform's wording of a missing right (AuthGuard, assertCan) */
const MISSING_RIGHT = /^You do not have the right to /;

/** The default code changes: a platform refusal 422 is the current app's 400 */
const DEFAULT_STATUS_MAP: Readonly<Record<number, number>> = { 422: 400 };

/** An error answered exactly as given: the status, message and extra body fields (errorCode, errorFields …) */
export class CompatError extends Error {
  constructor(readonly httpStatus: number, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = 'CompatError';
  }
}

const OLD_STATUS = 'compat:oldStatus';
/**
 * A route's own code changes, applied before the defaults: @OldStatus({ 409: 400, 404: 400 }). Use it where the
 * current app answers a refusal with a code other than the platform's (look at its controller / service).
 */
export const OldStatus = (map: Record<number, number>) => SetMetadata(OLD_STATUS, map);

const statusOf = (error: unknown): number | null => {
  if (error instanceof CompatError) return error.httpStatus;
  if (error instanceof DomainError) return error.httpStatus;
  if (error instanceof HttpException) return error.getStatus();
  return null;
};

const messageOf = (error: unknown): string => {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const message = typeof body === 'string' ? body : (body as { message?: string | string[] }).message;
    return Array.isArray(message) ? message.join(', ') : (message || error.message);
  }
  return error instanceof Error ? error.message : String(error);
};

/** Applies a route's @OldStatus map to what its handler throws (guards run before it: the filter's defaults apply there) */
@Injectable()
export class CompatStatusInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const map = this.reflector.getAllAndOverride<Record<number, number> | undefined>(OLD_STATUS, [ctx.getHandler(), ctx.getClass()]);
    if (!map) return next.handle();
    return next.handle().pipe(catchError((error: unknown) => {
      const status = statusOf(error);
      // A version conflict keeps its 409 and code whatever the route maps: the screens open their Reload dialog on it
      if (status !== null && map[status] !== undefined && !(error instanceof CompatError && error.extra?.errorCode === 'ERR_3004')) {
        return throwError(() => new CompatError(map[status], messageOf(error), error instanceof CompatError ? error.extra : {}));
      }
      return throwError(() => error);
    }));
  }
}

/** The body of an error as the current app writes it */
export const oldErrorBody = (thrown: unknown): { httpStatus: number; body: Record<string, unknown> } => {
  // A value the database could not read is the caller's mistake: a 400, not a 500 (common/input-refusal.ts)
  const error = inputRefusal(thrown) ?? thrown;
  const raw = statusOf(error);
  if (raw === null) return { httpStatus: HttpStatus.INTERNAL_SERVER_ERROR, body: { status: false, message: 'Internal Server Error', errorCode: OLD_ERROR_CODES[500] } };
  const httpStatus = error instanceof CompatError ? raw : (DEFAULT_STATUS_MAP[raw] ?? raw);
  let message = messageOf(error);
  const extra: Record<string, unknown> = error instanceof CompatError ? { ...error.extra } : error instanceof DomainError && error.code ? { errorCode: error.code } : {};
  if (httpStatus === 403 && MISSING_RIGHT.test(message)) {
    extra.detail = message;
    message = NO_PERMISSION;
  }
  return { httpStatus, body: { status: false, message, errorCode: OLD_ERROR_CODES[httpStatus] ?? OLD_ERROR_CODES[400], ...extra } };
};

/** Every error of a compat route in the current app's shape (guards' refusals too) */
@Catch()
export class CompatExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Compat');

  catch(error: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const { httpStatus, body } = oldErrorBody(error);
    if (httpStatus >= 500) this.logger.error(error instanceof Error ? error.stack || error.message : String(error));
    res.status(httpStatus).json(body);
  }
}

/** The compat routes' URL prefix (the screens' VITE_SERVER_URL is http://host/compat/admin) */
export const COMPAT_PREFIX = 'compat/admin';

/**
 * A compat controller at the current app's path: @CompatController('auth') answers /compat/admin/auth/…, with the
 * current app's error shape and codes. Each route still needs exactly one of @Public / @RequirePermission / @SignedIn
 * / @RightInService (test/unit/route-rights.test.ts): the same right as the platform route it calls.
 */
export const CompatController = (path = '') => applyDecorators(
  Controller(path ? `${COMPAT_PREFIX}/${path.replace(/^\/+/, '')}` : COMPAT_PREFIX),
  UseFilters(CompatExceptionFilter),
  UseInterceptors(CompatStatusInterceptor),
);

/** A success answer: { status: true, message, data } (data left out when undefined, as the current app) */
export const oldOk = <T>(message: string, data?: T) => (data === undefined ? { status: true as const, message } : { status: true as const, message, data });


/**
 * An approver's decision as a body sends it: approve or reject only (owner 2026-11-22: any other word used to approve,
 * so a mistyped decision approved in silence)
 */
export const decisionOf = (value: unknown): 'approve' | 'reject' => {
  if (value === 'approve' || value === 'reject') return value;
  throw new CompatError(400, 'The decision is approve or reject');
};
