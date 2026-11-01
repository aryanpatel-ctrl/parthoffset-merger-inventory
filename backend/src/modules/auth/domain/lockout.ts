/**
 * The lock-out (domain: no database), as the current app's rate limiters (main:backend/middlewares/rateLimiter.middleware.js):
 *   login     failed logins per IP + user name (a successful one is not counted): 10 in 15 minutes
 *   password  wrong current passwords per user (password change, first-login change): the same limits
 *   reset     password-link requests and uses per IP, every one counted: 5 in an hour
 * Each limit is the tenant's setting. Counting per IP + name keeps one person's typos from locking the whole office
 * (one public IP) out.
 */
export type AttemptKind = 'login' | 'password' | 'reset';

export const LOCKOUT_SETTINGS: Record<AttemptKind, { max: string; minutes: string }> = {
  login: { max: 'auth.login_max_failures', minutes: 'auth.login_window_minutes' },
  password: { max: 'auth.login_max_failures', minutes: 'auth.login_window_minutes' },
  reset: { max: 'auth.reset_max_attempts', minutes: 'auth.reset_window_minutes' },
};

/** The key attempts are counted under: the IP, and the user name as typed (case and spaces aside) */
export const attemptKey = (ip: string | null | undefined, identifier = ''): string => `${(ip || 'unknown').trim()}|${identifier.trim().toLowerCase()}`;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The refusal once the limit is reached (the current app's words) */
export const lockoutMessage = (kind: AttemptKind, minutes: number): string => {
  const wait = minutes % 60 === 0 ? plural(minutes / 60, 'hour') : plural(minutes, 'minute');
  if (kind === 'login') return `Too many login attempts, please try again after ${wait}.`;
  if (kind === 'password') return `Too many password checks, please try again after ${wait}.`;
  return `Too many password reset attempts, please try again after ${wait}.`;
};
