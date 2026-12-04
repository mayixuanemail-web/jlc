export const COMPILER_ERROR_CODES = [
  'PRECONDITION_INVALID',
  'PART_NOT_IN_BOM',
  'DEVICE_LOOKUP_FAILED',
  'SCH_PLACEMENT_FAILED',
  'SCH_PIN_NOT_FOUND',
  'SCH_WIRING_FAILED',
  'SCH_BARRIER_FAILED',
  'SCH_GATE_FAILED',
  'SCH_PNG_EXPORT_FAILED',
  'ROUTER_NOT_IMPLEMENTED',
  'PCB_IMPORT_FAILED',
  'PCB_PLACEMENT_FAILED',
  'PCB_ROUTING_FAILED',
  'PCB_POUR_FAILED',
  'PCB_DRC_FAILED',
  'PCB_GATE_FAILED',
  'PCB_EXPORT_FAILED',
] as const;

export type CompilerErrorCode = (typeof COMPILER_ERROR_CODES)[number];

/** Structured error thrown by `@jlc/compiler` schematic and PCB compilation stages. */
export class CompilerError extends Error {
  readonly code: CompilerErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: CompilerErrorCode,
    message: string,
    details?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'CompilerError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
