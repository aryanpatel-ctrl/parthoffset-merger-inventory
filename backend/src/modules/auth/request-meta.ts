import type { Request } from 'express';
import type { ClientMeta } from './auth.service';

/** Where the request comes from (kept on the session) */
export const metaOf = (req: Request): ClientMeta => ({ ip: req.ip ?? null, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null });
