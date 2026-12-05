import { WorkflowError } from '@jlc/workflow';

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ApiErrorEnvelope {
  ok: false;
  error: ApiError;
}

export interface ApiSuccessEnvelope<T> {
  ok: true;
  data: T;
}

export type ApiResponse<T> = ApiSuccessEnvelope<T> | ApiErrorEnvelope;

export interface HttpError {
  status: number;
  code: string;
  envelope: ApiErrorEnvelope;
}

const STATUS_BY_CODE: Record<string, number> = {
  INVALID_USAGE: 400,
  WORKSPACE_NOT_INITIALIZED: 404,
  INVALID_IR_FILE: 400,
  GUARDRAIL_FAILED: 422,
  UPSTREAM_HASH_INVALIDATED: 409,
  GATE_TRANSITION_DENIED: 409,
  STAGE_EXECUTION_FAILED: 500,
  JOB_CONFLICT: 409,
};

function envelopeOf(code: string, message: string, details?: unknown): ApiErrorEnvelope {
  const error: ApiError =
    details !== undefined && details !== null
      ? { code, message, details: details as Record<string, unknown> }
      : { code, message };
  return { ok: false, error };
}

/** Map any thrown value onto an HTTP status + engine-style error envelope. */
export function toHttpError(err: unknown): HttpError {
  if (err instanceof WorkflowError) {
    const status = STATUS_BY_CODE[err.code] ?? 500;
    return {
      status,
      code: err.code,
      envelope: envelopeOf(err.code, err.message, err.details),
    };
  }
  if (err !== null && typeof err === 'object' && 'code' in err && 'envelope' in err) {
    const rec = err as { code: string; envelope: ApiErrorEnvelope };
    return {
      status: STATUS_BY_CODE[rec.code] ?? 500,
      code: rec.code,
      envelope: rec.envelope,
    };
  }
  if (err instanceof Error) {
    return {
      status: 500,
      code: 'INTERNAL_ERROR',
      envelope: envelopeOf('INTERNAL_ERROR', err.message),
    };
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    envelope: envelopeOf('INTERNAL_ERROR', String(err)),
  };
}

export function httpError(code: string, message: string, details?: unknown): HttpError {
  return {
    status: STATUS_BY_CODE[code] ?? 400,
    code,
    envelope: envelopeOf(code, message, details),
  };
}
