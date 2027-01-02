import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

/**
 * What the database transactions of a request need to know about who is calling, beyond the user id the services
 * pass: the administrator acting as that user (impersonation), so every change document of the request names them
 * too. One store per request, set up before routing; the sign-in check fills it.
 */
export interface RequestScope {
  impersonatorId?: string | null;
  /** The save's own key (request-keys.ts): written with the save, so the same save sent again is not done twice */
  saveKey?: { key: string; hash: string; kept: boolean; done?: boolean };
}

export const requestContext = new AsyncLocalStorage<RequestScope>();

/** Express middleware: a fresh store for each request */
export const requestScope = (_req: Request, _res: Response, next: NextFunction): void => {
  requestContext.run({}, next);
};
