/**
 * Errors whose message is safe and useful to show the agent and the parent.
 * `code` is stable so the skill and tests can branch on it.
 */
export class UserFacingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = 'UserFacingError';
  }
}

export class NotSignedInError extends UserFacingError {
  constructor(message = 'Not signed in to Yoto.') {
    super('not_signed_in', message, 'Call sign_in and ask the parent to approve access in their browser.');
  }
}

export class YotoApiError extends UserFacingError {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(`yoto_http_${status}`, message, hintForStatus(status));
    this.name = 'YotoApiError';
  }
}

function hintForStatus(status: number): string | undefined {
  if (status === 401) return 'The Yoto session expired or was revoked. Call sign_in again.';
  if (status === 403) return 'The Yoto account did not grant this permission. Sign in again and approve all requested access.';
  if (status === 404) return 'The card does not exist, was deleted, or belongs to another account.';
  if (status === 429) return 'Yoto is rate limiting requests. Wait a minute and try again.';
  if (status >= 500) return 'Yoto had a temporary problem. Try again shortly.';
  return undefined;
}

export function describeError(error: unknown): { code: string; message: string; hint?: string } {
  if (error instanceof UserFacingError) {
    return { code: error.code, message: error.message, ...(error.hint ? { hint: error.hint } : {}) };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'internal_error', message };
}
