import { HttpException } from '@nestjs/common';
import { DomainError } from '../../../core/domain-error';
import { CompatError } from '../../compat-http';

/**
 * A platform refusal in the current app's words: `words(message, status)` gives the current app's message (answered
 * 400, as its ApiError.badRequest) or null to keep the platform's refusal as it is. Only the words change: the
 * platform decided the refusal.
 */
export const inOldWords = async <T>(work: () => Promise<T>, words: (message: string, status: number) => string | null): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    const status = error instanceof DomainError ? error.httpStatus : error instanceof CompatError ? error.httpStatus : error instanceof HttpException ? error.getStatus() : null;
    if (status === null || status >= 500 || !(error instanceof Error)) throw error;
    const said = words(error.message, status);
    if (said) throw new CompatError(400, said);
    throw error;
  }
};

/** A current-app feature the platform does not have: 400 with what to do instead */
export const notOnPlatform = (what: string, instead = ''): never => {
  throw new CompatError(400, `${what} is not on the platform yet${instead ? `: ${instead}` : ''}`);
};

/** A number the screens send (a string or a number); undefined when none */
export const num = (v: unknown): number | undefined => (v === null || v === undefined || v === '' ? undefined : Number(v));

/** Text the screens send; undefined when none */
export const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
