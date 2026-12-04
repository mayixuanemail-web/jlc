export const BRIDGE_ERROR_CODES = [
  'CLI_NOT_FOUND',
  'CLI_AMBIGUOUS_EDITION',
  'CLI_VERSION_TOO_OLD',
  'CLI_MODE_UNSUPPORTED',
  'DAEMON_START_FAILED',
  'DAEMON_LOCK_TIMEOUT',
  'RUNNER_SPAWN_ERROR',
  'RUNNER_INVALID_JSON',
  'CLI_ENVELOPE_ERROR',
  'INNER_SOURCE_ERROR',
  'FORMAT_VALIDATE_FAILED',
  'SESSION_OPEN_FAILED',
  'USER_SESSION_PROTECTED',
  'DRC_INCOMPLETE_RESULT',
  'API_OPERATION_FAILED',
] as const;

export type BridgeErrorCode = (typeof BRIDGE_ERROR_CODES)[number];

/** Structured error thrown by `@jlc/bridge` CLI, daemon, session, and API helpers. */
export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: BridgeErrorCode,
    message: string,
    details?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'BridgeError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
