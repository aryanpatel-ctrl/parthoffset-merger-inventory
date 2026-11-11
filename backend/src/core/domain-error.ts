/**
 * A business rule refused the request ("can't cancel: MR-2026-0012 is still open"). Thrown by the domain and
 * application layers, which know nothing of HTTP; the API answers it as { status: false, message } with its status.
 */
export class DomainError extends Error {
  // 429: too many attempts (the login lock-out)
  // code: a refusal the screens act on (DUPLICATE_PO: they ask to confirm and send again)
  constructor(message: string, readonly httpStatus: 400 | 403 | 404 | 409 | 422 | 429 = 400, readonly code?: string) {
    super(message);
    this.name = 'DomainError';
  }
}
