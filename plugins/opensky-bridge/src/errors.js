export class HttpError extends Error {
  constructor(status, message, code = 'invalid_request_error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const RATE_LIMITED = new Set(['RATE_LIMIT', 'QUOTA', 'ACCOUNT_QUOTA']);
const REJECTED = new Set(['INVALID_REQUEST', 'UNSUPPORTED_CONTENT', 'UNSUPPORTED_OPTION', 'CONTEXT_WINDOW_EXCEEDED']);
const UNKNOWN_MODEL = new Set(['NO_ADAPTER', 'UNKNOWN_MODEL', 'MODEL_UNSUPPORTED']);

/** Turn an LlmFailure or a thrown LlmError into the HTTP error a client sees. */
export function fromFailure(failure) {
  const { code = 'UNKNOWN', status, message = 'The model request failed.' } = failure ?? {};
  // An upstream 401 or 403 passed through would read as a bad bridge key.
  let mapped = 502;
  if (status === 429 || RATE_LIMITED.has(code)) mapped = 429;
  else if (UNKNOWN_MODEL.has(code)) mapped = 404;
  else if (status === 400 || REJECTED.has(code)) mapped = 400;
  return new HttpError(mapped, message, code);
}
