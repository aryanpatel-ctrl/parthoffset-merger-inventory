import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { DomainError } from '../core/domain-error';
import { inputRefusal } from './input-refusal';

/**
 * The answer envelope, the same as the current app's, which the frontend reads:
 *   success { status: true, message, data }      error { status: false, message, errorCode? }
 * errorCode: a refusal the screens act on (DomainError's code: DUPLICATE_PO asks to confirm and send again)
 */
export interface Envelope<T> {
  status: true;
  message: string;
  data?: T;
}

export const ok = <T>(message: string, data?: T): Envelope<T> => (data === undefined ? { status: true, message } : { status: true, message, data });

/** Every error as { status: false, message }: a business refusal or HTTP error with its own code, anything else 500 (logged, details hidden) */
@Catch()
export class EnvelopeExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(thrown: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    // A value the database could not read is the caller's mistake: a 422, not a 500 (input-refusal.ts)
    const error = inputRefusal(thrown) ?? thrown;
    if (error instanceof DomainError) {
      res.status(error.httpStatus).json({ status: false, message: error.message, ...(error.code ? { errorCode: error.code } : {}) });
      return;
    }
    if (error instanceof HttpException) {
      const body = error.getResponse();
      const message = typeof body === 'string' ? body : (body as { message?: string | string[] }).message;
      res.status(error.getStatus()).json({ status: false, message: Array.isArray(message) ? message.join(', ') : (message || error.message) });
      return;
    }
    this.logger.error(error instanceof Error ? error.stack || error.message : String(error));
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ status: false, message: 'Internal Server Error' });
  }
}
