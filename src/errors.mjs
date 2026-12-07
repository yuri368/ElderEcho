export class ElderEchoError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'ElderEchoError';
    this.code = code;
    this.details = details;
  }
}

export function fail(code, message, details) {
  throw new ElderEchoError(code, message, details);
}

export function errorResult(error) {
  return { ok: false, code: error.code || 'IO_ERROR', message: error.message, details: error.details };
}
