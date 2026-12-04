import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BridgeError } from './errors.js';

export interface CliSuccessEnvelope<T = unknown> {
  ok: true;
  value: T;
  logs: string[];
  durationMs: number;
}

export interface CliFailureErrorPayload {
  code: string;
  message: string;
  cause?: unknown;
}

export interface CliFailureEnvelope {
  ok: false;
  error: CliFailureErrorPayload;
  logs?: string[];
  durationMs?: number;
}

export type CliEnvelope<T = unknown> =
  | CliSuccessEnvelope<T>
  | CliFailureEnvelope;

export interface DoctorStatus {
  endpoint: string;
  connected: boolean;
  bridgeVersion: string | null;
  versionMatch: boolean | null;
  resultChannel: string | null;
}

export interface ModeQueryValue {
  mode: string;
}

export interface FormatProblem {
  severity: 'ERROR' | 'WARNING' | 'INFO' | string;
  code?: string;
  message: string;
  line?: number;
  field?: string;
  hint?: string;
  recordType?: string;
}

export interface FormatValidateValue {
  ok: boolean;
  file?: string;
  summary?: Record<string, unknown>;
  problems?: FormatProblem[];
}

export interface ExecRawResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface CliRunnerOptions {
  executable: string;
  env?: NodeJS.ProcessEnv;
  defaultTimeoutMs?: number;
  onActivity?: () => void;
}

/**
 * Parse the JSON response envelope strictly from CLI `stdout`.
 * Headless Electron writes GPU initialization noise to `stderr` on every call;
 * `stderr` is kept strictly separate and attached only to error diagnostics.
 */
export function parseCliEnvelope<T = unknown>(
  stdout: string,
  stderr: string,
  commandDesc: string,
): CliSuccessEnvelope<T> {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    throw new BridgeError(
      'RUNNER_INVALID_JSON',
      `CLI command "${commandDesc}" produced empty stdout`,
      {
        commandDesc,
        stdoutPreview: '',
        stderrPreview: stderr.slice(0, 500),
      },
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new BridgeError(
      'RUNNER_INVALID_JSON',
      `Failed to parse CLI JSON envelope from stdout for "${commandDesc}"`,
      {
        commandDesc,
        stdoutPreview: trimmed.slice(0, 500),
        stderrPreview: stderr.slice(0, 500),
      },
      err,
    );
  }

  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    typeof (parsed as { ok?: unknown }).ok !== 'boolean'
  ) {
    throw new BridgeError(
      'RUNNER_INVALID_JSON',
      `CLI output for "${commandDesc}" is not a valid envelope object`,
      {
        commandDesc,
        stdoutPreview: trimmed.slice(0, 500),
        stderrPreview: stderr.slice(0, 500),
      },
    );
  }

  const envelope = parsed as CliEnvelope<T>;
  if (!envelope.ok) {
    const errPayload = envelope.error ?? {
      code: 'UNKNOWN_CLI_ERROR',
      message: 'CLI returned ok:false without error payload',
    };
    throw new BridgeError(
      'CLI_ENVELOPE_ERROR',
      `CLI command "${commandDesc}" failed [${errPayload.code}]: ${errPayload.message}`,
      {
        commandDesc,
        cliErrorCode: errPayload.code,
        cliErrorMessage: errPayload.message,
        cause: errPayload.cause,
        logs: envelope.logs ?? [],
        stderrPreview: stderr.slice(0, 500),
      },
    );
  }

  return envelope;
}

/**
 * Unwrap inner `{ ok: true, value }` / `{ ok: false, error }` envelopes returned by `SCH_Source*` APIs.
 * Top-level `invoke` returning `ok: true` does not guarantee inner Source API success.
 */
export function assertInnerSourceResult<T>(res: unknown, operation: string): T {
  if (
    res === null ||
    typeof res !== 'object' ||
    typeof (res as { ok?: unknown }).ok !== 'boolean'
  ) {
    throw new BridgeError(
      'INNER_SOURCE_ERROR',
      `Source operation "${operation}" returned malformed inner result`,
      { operation, rawResult: res },
    );
  }

  const record = res as
    | { ok: true; value: T }
    | { ok: false; error?: { code?: string; message?: string; details?: unknown } };

  if (!record.ok) {
    const code = record.error?.code ?? 'UNKNOWN_SOURCE_ERROR';
    const message = record.error?.message ?? 'Source API returned ok:false';
    throw new BridgeError(
      'INNER_SOURCE_ERROR',
      `Source operation "${operation}" failed [${code}]: ${message}`,
      {
        operation,
        sourceErrorCode: code,
        sourceErrorMessage: message,
        error: record.error,
      },
    );
  }

  return record.value;
}

/**
 * Assert `lceda-pro format validate` passed inner `value.ok === true`.
 * `format validate` returns outer `{ ok: true }` even when schema/format errors are detected.
 */
export function assertFormatValidateResult(
  val: FormatValidateValue,
  filePath: string,
): FormatValidateValue {
  if (!val || val.ok !== true) {
    throw new BridgeError(
      'FORMAT_VALIDATE_FAILED',
      `Format validation failed for "${filePath}"`,
      {
        filePath,
        summary: val?.summary,
        problems: val?.problems ?? [],
      },
    );
  }
  return val;
}

/** Spawns `lceda-pro` CLI subcommands without shell interpolation and separates stdout from stderr. */
export class CliRunner {
  readonly executable: string;
  readonly env: NodeJS.ProcessEnv;
  readonly defaultTimeoutMs: number;
  private readonly onActivity?: () => void;

  constructor(options: CliRunnerOptions) {
    this.executable = options.executable;
    this.env = options.env ?? { ...process.env };
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000;
    this.onActivity = options.onActivity;
  }

  /** Create a derived runner overriding specific environment variables (e.g. `DISPLAY`). */
  withEnv(extraEnv: NodeJS.ProcessEnv): CliRunner {
    return new CliRunner({
      executable: this.executable,
      env: { ...this.env, ...extraEnv },
      defaultTimeoutMs: this.defaultTimeoutMs,
      onActivity: this.onActivity,
    });
  }

  async execRaw(
    args: readonly string[],
    options?: { timeoutMs?: number },
  ): Promise<ExecRawResult> {
    this.onActivity?.();
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const commandDesc = `${this.executable} ${args[0] ?? ''}`.trim();

    return await new Promise<ExecRawResult>((resolve, reject) => {
      const child = spawn(this.executable, [...args], {
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;
      let timedOut = false;

      const timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        child.kill('SIGTERM');
        const forceTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore already exited
          }
        }, 1500);
        forceTimer.unref();

        settled = true;
        reject(
          new BridgeError(
            'RUNNER_SPAWN_ERROR',
            `CLI command "${commandDesc}" timed out after ${timeoutMs} ms`,
            {
              commandDesc,
              args: [...args],
              timeoutMs,
              stderrPreview: Buffer.concat(stderrChunks)
                .toString('utf8')
                .slice(0, 500),
            },
          ),
        );
      }, timeoutMs);
      timer.unref();

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });

      child.on('error', (err) => {
        if (settled) return;
        clearTimeout(timer);
        settled = true;
        reject(
          new BridgeError(
            'RUNNER_SPAWN_ERROR',
            `Failed to spawn CLI executable "${this.executable}" for "${commandDesc}": ${err.message}`,
            { commandDesc, executable: this.executable, args: [...args] },
            err,
          ),
        );
      });

      child.on('close', (code) => {
        if (settled || timedOut) return;
        clearTimeout(timer);
        settled = true;
        resolve({
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          exitCode: code ?? -1,
        });
      });
    });
  }

  async execJson<T = unknown>(
    args: readonly string[],
    options?: { timeoutMs?: number },
  ): Promise<CliSuccessEnvelope<T>> {
    const commandDesc = args.slice(0, 2).join(' ');
    const res = await this.execRaw(args, options);
    return parseCliEnvelope<T>(res.stdout, res.stderr, commandDesc);
  }

  async doctor(): Promise<DoctorStatus> {
    const env = await this.execJson<DoctorStatus>(['doctor'], {
      timeoutMs: 15_000,
    });
    return env.value;
  }

  async queryMode(): Promise<ModeQueryValue> {
    const env = await this.execJson<ModeQueryValue>(['mode', 'query'], {
      timeoutMs: 15_000,
    });
    return env.value;
  }

  async stop(): Promise<void> {
    await this.execJson<unknown>(['stop'], { timeoutMs: 15_000 });
  }

  /**
   * Execute an async JS function body inside an active editor session using `--code-file`.
   * Always writes source to a temporary file (never `--code`) and cleans up in `finally`.
   */
  async invoke<T = unknown>(
    sessionId: string,
    code: string,
    options?: {
      args?: Record<string, unknown>;
      timeoutMs?: number;
      extUuid?: string;
      fn?: string;
    },
  ): Promise<T> {
    const invokeTimeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    const codeFile = join(tmpdir(), `jlc-invoke-${randomUUID()}.js`);
    await writeFile(codeFile, code, 'utf8');

    try {
      const cliArgs = [
        'invoke',
        '--session',
        sessionId,
        '--code-file',
        codeFile,
        '--timeout',
        String(invokeTimeoutMs),
      ];
      if (options?.fn) {
        cliArgs.push('--fn', options.fn);
      }
      if (options?.extUuid) {
        cliArgs.push('--ext-uuid', options.extUuid);
      }
      if (options?.args !== undefined) {
        cliArgs.push('--args', JSON.stringify(options.args));
      }

      const envelope = await this.execJson<T>(cliArgs, {
        timeoutMs: invokeTimeoutMs + 5_000,
      });
      return envelope.value;
    } finally {
      try {
        await unlink(codeFile);
      } catch {
        // ignore cleanup failure on temp file
      }
    }
  }
}
