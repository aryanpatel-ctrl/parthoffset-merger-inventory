import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Approval link tokens and device ids (domain: no database). Both are 32 random bytes, sent as 64 hex characters;
 * only their SHA-256 is kept, so the database never holds anything a link could be made from.
 */
const HEX64 = /^[0-9a-f]{64}$/;

export const hashOf = (raw: string): string => createHash('sha256').update(raw, 'utf8').digest('hex');

export const newSecret = (): { raw: string; hash: string } => {
  const raw = randomBytes(32).toString('hex');
  return { raw, hash: hashOf(raw) };
};

/** A token or device id as we issue them (anything else is never looked up) */
export const isSecret = (value: unknown): value is string => typeof value === 'string' && HEX64.test(value);

/** The device presented matches the one bound (compared in constant time) */
export const sameDevice = (boundHash: string, presented: string | null): boolean => {
  if (!presented || !isSecret(presented)) return false;
  const a = Buffer.from(boundHash, 'hex');
  const b = Buffer.from(hashOf(presented), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Where the client's approval page is (the mailer puts the site's address in front) */
export const linkPathOf = (tenantCode: string, rawToken: string): string => `/public/art-work/approval/${encodeURIComponent(tenantCode)}/${rawToken}`;
