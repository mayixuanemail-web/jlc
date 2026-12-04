import { BridgeError } from './errors.js';
import type { CliRunner } from './runner.js';

export interface SessionInfo {
  sessionId: string;
  renderId: number;
  status: string;
  headless: boolean;
  origin: 'cli' | 'user' | string;
  path: string | null;
  title: string;
}

export interface OpenSessionResult {
  sessionId: string;
  renderId: number;
  path: string;
  headless: boolean;
}

export interface ManagedSession {
  readonly sessionId: string;
  readonly renderId: number;
  readonly headless: boolean;
  readonly path: string;
  readonly runner: CliRunner;
  invoke<T = unknown>(
    code: string,
    options?: {
      args?: Record<string, unknown>;
      timeoutMs?: number;
      extUuid?: string;
      fn?: string;
    },
  ): Promise<T>;
}

/** List all open editor sessions with their origin (`cli` vs `user`). */
export async function listSessions(runner: CliRunner): Promise<SessionInfo[]> {
  const res = await runner.execJson<SessionInfo[]>(['session', 'list'], {
    timeoutMs: 15_000,
  });
  return Array.isArray(res.value) ? res.value : [];
}

/** Open an editor window session (headless by default). */
export async function openSession(
  runner: CliRunner,
  options?: { path?: string; headless?: boolean; timeoutMs?: number },
): Promise<OpenSessionResult> {
  const headless = options?.headless ?? true;
  const args = ['open', '--headless', headless ? 'true' : 'false'];
  if (options?.path) {
    args.push('--path', options.path);
  }
  const env = await runner.execJson<Partial<OpenSessionResult>>(args, {
    timeoutMs: options?.timeoutMs ?? 30_000,
  });
  const val = env.value;
  if (!val || typeof val.sessionId !== 'string' || val.sessionId.length === 0) {
    throw new BridgeError(
      'SESSION_OPEN_FAILED',
      'CLI `open` succeeded without returning a valid sessionId',
      { rawValue: val },
    );
  }
  return {
    sessionId: val.sessionId,
    renderId: typeof val.renderId === 'number' ? val.renderId : -1,
    path: typeof val.path === 'string' ? val.path : options?.path ?? '',
    headless: typeof val.headless === 'boolean' ? val.headless : headless,
  };
}

async function assertCliOwnedSession(
  runner: CliRunner,
  sessionId: string,
  knownOrigin?: string,
): Promise<void> {
  let origin = knownOrigin;
  if (!origin) {
    const sessions = await listSessions(runner);
    origin = sessions.find((s) => s.sessionId === sessionId)?.origin;
  }
  if (origin === 'user') {
    throw new BridgeError(
      'USER_SESSION_PROTECTED',
      `Refusing to close or abort user-opened session "${sessionId}"`,
      { sessionId, origin },
    );
  }
}

/**
 * Close a CLI session (defaulting to `--destroy` so headless render windows do not accumulate).
 * Strictly refuses to close sessions whose origin is `"user"`.
 */
export async function closeSession(
  runner: CliRunner,
  sessionId: string,
  options?: { destroy?: boolean; knownOrigin?: string },
): Promise<void> {
  await assertCliOwnedSession(runner, sessionId, options?.knownOrigin);
  const args = ['session', 'close', '--session', sessionId];
  if (options?.destroy ?? true) {
    args.push('--destroy');
  }
  await runner.execJson<unknown>(args, { timeoutMs: 15_000 });
}

/**
 * Abort a stuck CLI session. Strictly refuses to abort sessions whose origin is `"user"`.
 */
export async function abortSession(
  runner: CliRunner,
  sessionId: string,
  options?: { knownOrigin?: string },
): Promise<void> {
  await assertCliOwnedSession(runner, sessionId, options?.knownOrigin);
  await runner.execJson<unknown>(
    ['session', 'abort', '--session', sessionId],
    { timeoutMs: 15_000 },
  );
}

/**
 * Open a headless CLI session, run `fn(session)`, and guarantee `close --destroy` cleanup.
 */
export async function withSession<T>(
  runner: CliRunner,
  options: { path?: string; headless?: boolean } | undefined,
  fn: (session: ManagedSession) => Promise<T>,
): Promise<T> {
  const opened = await openSession(runner, options);
  const managed: ManagedSession = {
    sessionId: opened.sessionId,
    renderId: opened.renderId,
    headless: opened.headless,
    path: opened.path,
    runner,
    invoke: <R = unknown>(
      code: string,
      invokeOpts?: {
        args?: Record<string, unknown>;
        timeoutMs?: number;
        extUuid?: string;
        fn?: string;
      },
    ) => runner.invoke<R>(opened.sessionId, code, invokeOpts),
  };

  let primaryError: unknown;
  let hasPrimaryError = false;
  let result!: T;

  try {
    result = await fn(managed);
  } catch (err) {
    hasPrimaryError = true;
    primaryError = err;
  }

  try {
    await closeSession(runner, opened.sessionId, {
      destroy: true,
      knownOrigin: 'cli',
    });
  } catch (closeErr) {
    if (!hasPrimaryError) {
      throw closeErr;
    }
  }

  if (hasPrimaryError) {
    throw primaryError;
  }
  return result;
}
