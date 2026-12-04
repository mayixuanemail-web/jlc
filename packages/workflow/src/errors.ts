export const WORKFLOW_ERROR_CODES = [
  'WORKSPACE_NOT_INITIALIZED',
  'INVALID_IR_FILE',
  'GUARDRAIL_FAILED',
  'UPSTREAM_HASH_INVALIDATED',
  'GATE_TRANSITION_DENIED',
  'STAGE_EXECUTION_FAILED',
] as const;

export type WorkflowErrorCode = (typeof WORKFLOW_ERROR_CODES)[number];

/** Structured error thrown by `@jlc/workflow` state machine and stage orchestration. */
export class WorkflowError extends Error {
  readonly code: WorkflowErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: WorkflowErrorCode,
    message: string,
    details?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'WorkflowError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
