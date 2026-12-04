import { EventEmitter } from 'node:events';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  abortSession,
  batchSearchDevices,
  BridgeError,
  CliRunner,
  closeSession,
  createEprj3Project,
  deleteProject,
  HeadlessBridgeDaemon,
  importChangesFromSchematic,
  openSession,
  parsePcbDrcDetailedResponse,
  runPcbDrcDetailed,
  savePcbDocument,
  waitForSchDocsConsistent,
  withSession,
  type ManagedSession,
} from '../src/index.js';

function createMockRunner(
  handler: (args: readonly string[]) => unknown,
): CliRunner {
  const runner = new CliRunner({ executable: '/mock/lceda-pro' });
  vi.spyOn(runner, 'execJson').mockImplementation(async (args) => ({
    ok: true,
    value: handler(args),
    logs: [],
    durationMs: 1,
  }));
  return runner;
}

describe('@jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers', () => {
  it('protects origin="user" sessions (USER_SESSION_PROTECTED) on closeSession and abortSession', async () => {
    const runner = createMockRunner((args) => {
      if (args[0] === 'session' && args[1] === 'list') {
        return [
          {
            sessionId: 'user-win-1',
            renderId: 1,
            status: 'alive',
            headless: false,
            origin: 'user',
            path: '/tmp/user-proj.eprj3',
            title: 'User Project',
          },
          {
            sessionId: 'cli-win-2',
            renderId: 2,
            status: 'alive',
            headless: true,
            origin: 'cli',
            path: null,
            title: 'Headless',
          },
        ];
      }
      return {};
    });

    await expect(closeSession(runner, 'user-win-1')).rejects.toMatchObject({
      code: 'USER_SESSION_PROTECTED',
    });
    await expect(abortSession(runner, 'user-win-1')).rejects.toMatchObject({
      code: 'USER_SESSION_PROTECTED',
    });

    await closeSession(runner, 'cli-win-2');
    expect(runner.execJson).toHaveBeenCalledWith(
      ['session', 'close', '--session', 'cli-win-2', '--destroy'],
      { timeoutMs: 15_000 },
    );
  });

  it('throws SESSION_OPEN_FAILED on missing sessionId and always destroys session in withSession', async () => {
    const badRunner = createMockRunner(() => ({}));
    await expect(openSession(badRunner)).rejects.toMatchObject({
      code: 'SESSION_OPEN_FAILED',
    });

    const calls: Array<readonly string[]> = [];
    const runner = createMockRunner((args) => {
      calls.push([...args]);
      if (args[0] === 'open') {
        return {
          sessionId: 'cli-s-99',
          renderId: 99,
          path: '',
          headless: true,
        };
      }
      return {};
    });

    await expect(
      withSession(runner, { headless: true }, async () => {
        throw new Error('boom inside callback');
      }),
    ).rejects.toThrow('boom inside callback');

    expect(
      calls.some(
        (c) =>
          c[0] === 'session' &&
          c[1] === 'close' &&
          c.includes('--destroy') &&
          c.includes('cli-s-99'),
      ),
    ).toBe(true);
  });

  it('handles DAEMON_LOCK_TIMEOUT for live PID lock and recovers stale dead PID lock', async () => {
    const lockPath = join(tmpdir(), `jlc-test-lock-${Date.now()}.lock`);
    try {
      // Live lock held by current process PID should time out cleanly
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
        'utf8',
      );
      const lockedDaemon = new HeadlessBridgeDaemon({
        cliExecutable: '/mock/lceda-pro',
        lockFilePath: lockPath,
        lockTimeoutMs: 250,
      });
      await expect(lockedDaemon.start()).rejects.toMatchObject({
        code: 'DAEMON_LOCK_TIMEOUT',
      });

      // Stale lock held by dead PID 999999 should be cleared and allow fast-path reuse
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: 999999, createdAt: new Date().toISOString() }),
        'utf8',
      );
      const staleRecoveryDaemon = new HeadlessBridgeDaemon({
        cliExecutable: '/mock/lceda-pro',
        lockFilePath: lockPath,
        lockTimeoutMs: 500,
        doctorFn: async () => ({
          endpoint: 'mock',
          connected: true,
          bridgeVersion: '4.1.123',
          versionMatch: true,
          resultChannel: null,
        }),
      });
      await staleRecoveryDaemon.start();
      expect(staleRecoveryDaemon.isOwnedBridge).toBe(false);
      await staleRecoveryDaemon.stop();
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      try {
        unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  });

  it('throws DAEMON_START_FAILED when Xvfb or owner process exits prematurely', async () => {
    const lockPath = join(tmpdir(), `jlc-test-fail-${Date.now()}.lock`);
    const daemon = new HeadlessBridgeDaemon({
      cliExecutable: '/mock/lceda-pro',
      lockFilePath: lockPath,
      preferredDisplay: 180,
      startTimeoutMs: 400,
      doctorFn: async () => ({
        endpoint: 'mock',
        connected: false,
        bridgeVersion: null,
        versionMatch: null,
        resultChannel: null,
      }),
      fileExistsFn: (p) => p.includes('/tmp/.X11-unix/X'),
      spawnFn: (() => {
        const proc = new EventEmitter() as EventEmitter & {
          pid: number;
          unref: () => void;
        };
        proc.pid = 888888;
        proc.unref = () => {};
        setTimeout(() => proc.emit('exit', 1), 20);
        return proc;
      }) as never,
      killFn: (() => {
        const err = new Error('ESRCH') as NodeJS.ErrnoException;
        err.code = 'ESRCH';
        throw err;
      }) as never,
    });

    await expect(daemon.start()).rejects.toMatchObject({
      code: 'DAEMON_START_FAILED',
    });
    expect(existsSync(lockPath)).toBe(false);
  });

  it('rejects INCOMPLETE_RESULT with DRC_INCOMPLETE_RESULT and wraps API_OPERATION_FAILED cleanly', async () => {
    expect(() =>
      parsePcbDrcDetailedResponse({
        ok: false,
        errorCode: 'INCOMPLETE_RESULT',
        errorMessage: 'Track rule check failed',
      }),
    ).toThrowError(expect.objectContaining({ code: 'DRC_INCOMPLETE_RESULT' }));

    const mockSession: ManagedSession = {
      sessionId: 's1',
      renderId: 1,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string) => {
        if (code.includes('pcb_Drc.checkDetailed')) {
          return {
            ok: false,
            errorCode: 'INCOMPLETE_RESULT',
            errorMessage: 'Clearance check aborted',
          };
        }
        if (code.includes('dmt_Project.createProject')) {
          return { ok: false, reason: 'disk readonly' };
        }
        if (code.includes('pcb_Document.importChanges')) {
          return false;
        }
        if (code.includes('pcb_Document.save')) {
          return false;
        }
        if (code.includes('dmt_Project.deleteProject')) {
          return false;
        }
        if (code.includes('waitForAllDocsConsistent')) {
          return { ok: false, timeout: false };
        }
        return true;
      }) as unknown as ManagedSession['invoke'],
    };

    await expect(runPcbDrcDetailed(mockSession)).rejects.toMatchObject({
      code: 'DRC_INCOMPLETE_RESULT',
    });
    await expect(
      createEprj3Project(mockSession, { friendlyName: 'fail-proj' }),
    ).rejects.toMatchObject({ code: 'API_OPERATION_FAILED' });
    await expect(
      importChangesFromSchematic(mockSession, 'sch-uuid-1'),
    ).rejects.toMatchObject({ code: 'API_OPERATION_FAILED' });
    await expect(savePcbDocument(mockSession)).rejects.toMatchObject({
      code: 'API_OPERATION_FAILED',
    });
    await expect(
      deleteProject(mockSession, 'proj-uuid-1'),
    ).rejects.toMatchObject({ code: 'API_OPERATION_FAILED' });
    await expect(waitForSchDocsConsistent(mockSession)).rejects.toMatchObject({
      code: 'API_OPERATION_FAILED',
    });
  });

  it('falls back cleanly from batchSearchDevices to searchDevices on known v4.1.123 error', async () => {
    const mockSession: ManagedSession = {
      sessionId: 's2',
      renderId: 2,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
        if (code.includes('batchSearchDevices')) {
          throw new BridgeError(
            'CLI_ENVELOPE_ERROR',
            'CLI command failed: unexpected batch-search response shape: "result.lists" is not an array',
            { cliErrorCode: 'EXECUTION_ERROR' },
          );
        }
        const kw = (opts?.args as { keyword?: string } | undefined)?.keyword;
        return [
          {
            uuid: 'dev-1',
            name: kw,
            supplierId: 'C14663',
          },
        ];
      }) as unknown as ManagedSession['invoke'],
    };

    const groups = await batchSearchDevices(mockSession, [
      { wd: '100nF 0603', limit: 3 },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.usedFallback).toBe(true);
    expect(groups[0]?.devices[0]?.supplierId).toBe('C14663');
  });
});
