import { assertFormatValidateResult, type CliRunner, type FormatValidateValue } from '../runner.js';

export interface ValidateEprj3FileOptions {
  lenient?: boolean;
  noSchema?: boolean;
  maxProblems?: number;
  throwOnFailure?: boolean;
  timeoutMs?: number;
}

/**
 * Run `lceda-pro format validate --file <path>` (offline CLI validator).
 * By default throws `BridgeError('FORMAT_VALIDATE_FAILED')` when inner `value.ok` is `false`.
 */
export async function validateEprj3File(
  runner: CliRunner,
  filePath: string,
  options?: ValidateEprj3FileOptions,
): Promise<FormatValidateValue> {
  const args = ['format', 'validate', '--file', filePath];
  if (options?.lenient !== undefined) {
    args.push('--lenient', options.lenient ? 'true' : 'false');
  }
  if (options?.noSchema !== undefined) {
    args.push('--no-schema', options.noSchema ? 'true' : 'false');
  }
  if (options?.maxProblems !== undefined) {
    args.push('--max-problems', String(options.maxProblems));
  }

  const env = await runner.execJson<FormatValidateValue>(args, {
    timeoutMs: options?.timeoutMs ?? 30_000,
  });
  const val = env.value;
  if (options?.throwOnFailure !== false) {
    return assertFormatValidateResult(val, filePath);
  }
  return val;
}
