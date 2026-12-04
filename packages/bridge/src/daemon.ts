import { spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BridgeError } from './errors.js';
import { CliRunner, type DoctorStatus } from './runner.js';

export interface HeadlessBridgeDaemonOptions {
  cliExecutable: string;
  ownerExecutable?: string;
  preferredDisplay?: number;
  startTimeoutMs?: number;
  lockTimeoutMs?: number;
  lockFilePath?: string;
  idleTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  spawnFn?: typeof spawn;
  doctorFn?: (runner: CliRunner) => Promise<DoctorStatus>;
  killFn?: (pid: number, signal?: NodeJS.Signals | number) => void;
  fileExistsFn?: (path: string) => boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(
  pid: number,
  killFn: (pid: number, signal?: NodeJS.Signals | number) => void,
): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    killFn(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

/**
 * Manages an isolated headless `Xvfb` + `lceda-pro --owner` bridge on Linux
 * with single-instance advisory lockfile, readiness polling, idle cleanup, and
 * guaranteed zero-residue shutdown.
 */
export class HeadlessBridgeDaemon {
  private readonly cliExecutable: string;
  private readonly ownerExecutable: string;
  private readonly preferredDisplay: number;
  private readonly startTimeoutMs: number;
  private readonly lockTimeoutMs: number;
  private readonly lockFilePath: string;
  private readonly idleTimeoutMs?: number;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly spawnFn: typeof spawn;
  private readonly doctorFn: (runner: CliRunner) => Promise<DoctorStatus>;
  private readonly killFn: (pid: number, signal?: NodeJS.Signals | number) => void;
  private readonly fileExistsFn: (path: string) => boolean;

  private lockAcquired = false;
  private ownedBridge = false;
  private started = false;
  private activeDisplay: number | null = null;
  private xvfbProc: ChildProcess | null = null;
  private ownerProc: ChildProcess | null = null;
  private activeRunner: CliRunner | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stoppingPromise: Promise<void> | null = null;

  constructor(options: HeadlessBridgeDaemonOptions) {
    this.cliExecutable = options.cliExecutable;
    this.ownerExecutable = options.ownerExecutable ?? options.cliExecutable;
    this.preferredDisplay = options.preferredDisplay ?? 99;
    this.startTimeoutMs = options.startTimeoutMs ?? 30_000;
    this.lockTimeoutMs = options.lockTimeoutMs ?? 60_000;
    this.lockFilePath =
      options.lockFilePath ?? join(tmpdir(), 'jlc-bridge-owner.lock');
    this.idleTimeoutMs = options.idleTimeoutMs;
    this.baseEnv = { ...process.env, ...(options.env ?? {}) };
    this.spawnFn = options.spawnFn ?? spawn;
    this.doctorFn = options.doctorFn ?? ((runner) => runner.doctor());
    this.killFn = options.killFn ?? process.kill.bind(process);
    this.fileExistsFn = options.fileExistsFn ?? existsSync;
  }

  get runner(): CliRunner {
    if (!this.activeRunner) {
      throw new BridgeError(
        'DAEMON_START_FAILED',
        'HeadlessBridgeDaemon has not been started',
      );
    }
    return this.activeRunner;
  }

  get display(): number | null {
    return this.activeDisplay;
  }

  get isOwnedBridge(): boolean {
    return this.ownedBridge;
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.idleTimeoutMs && this.idleTimeoutMs > 0 && this.started) {
      this.idleTimer = setTimeout(() => {
        void this.stop();
      }, this.idleTimeoutMs);
      this.idleTimer.unref();
    }
  }

  private createRunner(extraEnv?: NodeJS.ProcessEnv): CliRunner {
    return new CliRunner({
      executable: this.cliExecutable,
      env: { ...this.baseEnv, ...(extraEnv ?? {}) },
      defaultTimeoutMs: 60_000,
      onActivity: () => this.resetIdleTimer(),
    });
  }

  private async acquireLock(): Promise<void> {
    const deadline = Date.now() + this.lockTimeoutMs;
    while (true) {
      try {
        const fd = openSync(this.lockFilePath, 'wx');
        try {
          writeFileSync(
            fd,
            JSON.stringify({
              pid: process.pid,
              createdAt: new Date().toISOString(),
            }),
            'utf8',
          );
        } finally {
          closeSync(fd);
        }
        this.lockAcquired = true;
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new BridgeError(
            'DAEMON_LOCK_TIMEOUT',
            `Failed to create bridge lockfile "${this.lockFilePath}"`,
            { lockFilePath: this.lockFilePath },
            err,
          );
        }

        // Inspect existing lockfile to clean up dead-process stale locks
        let stale = false;
        try {
          const raw = readFileSync(this.lockFilePath, 'utf8');
          const parsed = JSON.parse(raw) as { pid?: unknown };
          if (
            typeof parsed.pid !== 'number' ||
            !isPidAlive(parsed.pid, this.killFn)
          ) {
            stale = true;
          }
        } catch {
          // If unreadable/corrupt after short grace or vanished, treat as stale
          stale = !this.fileExistsFn(this.lockFilePath);
        }

        if (stale) {
          try {
            unlinkSync(this.lockFilePath);
          } catch {
            // another waiter may have unlinked it
          }
          continue;
        }

        if (Date.now() >= deadline) {
          throw new BridgeError(
            'DAEMON_LOCK_TIMEOUT',
            `Timed out after ${this.lockTimeoutMs} ms waiting for bridge lock "${this.lockFilePath}"`,
            { lockFilePath: this.lockFilePath, lockTimeoutMs: this.lockTimeoutMs },
          );
        }
        await sleep(200);
      }
    }
  }

  private releaseLock(): void {
    if (!this.lockAcquired) return;
    this.lockAcquired = false;
    try {
      const raw = readFileSync(this.lockFilePath, 'utf8');
      const parsed = JSON.parse(raw) as { pid?: unknown };
      if (parsed.pid === process.pid) {
        unlinkSync(this.lockFilePath);
      }
    } catch {
      try {
        unlinkSync(this.lockFilePath);
      } catch {
        // ignore missing lock
      }
    }
  }

  private findFreeDisplay(): number {
    for (
      let disp = this.preferredDisplay;
      disp < this.preferredDisplay + 30;
      disp++
    ) {
      const lockFile = `/tmp/.X${disp}-lock`;
      const socketFile = `/tmp/.X11-unix/X${disp}`;
      if (!this.fileExistsFn(lockFile) && !this.fileExistsFn(socketFile)) {
        return disp;
      }
    }
    throw new BridgeError(
      'DAEMON_START_FAILED',
      `No free Xvfb display found in range :${this.preferredDisplay}..:${this.preferredDisplay + 29}`,
    );
  }

  /** Ensure headless bridge is reachable and return a configured `CliRunner`. */
  async start(): Promise<CliRunner> {
    if (this.started && this.activeRunner) {
      return this.activeRunner;
    }

    await this.acquireLock();

    try {
      const probeRunner = this.createRunner();
      try {
        const initialStatus = await this.doctorFn(probeRunner);
        if (initialStatus.connected) {
          this.ownedBridge = false;
          this.started = true;
          this.activeRunner = probeRunner;
          this.resetIdleTimer();
          return probeRunner;
        }
      } catch {
        // Not running yet; proceed to managed startup
      }

      const displayNum =
        process.platform === 'linux' ? this.findFreeDisplay() : null;
      this.activeDisplay = displayNum;
      const displayEnv: NodeJS.ProcessEnv =
        displayNum !== null
          ? {
              DISPLAY: `:${displayNum}`,
              ELECTRON_DISABLE_SANDBOX: '1',
            }
          : {};

      if (displayNum !== null) {
        let xvfbExited = false;
        const xvfb = this.spawnFn(
          'Xvfb',
          [`:${displayNum}`, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'],
          { detached: true, stdio: 'ignore' },
        );
        xvfb.unref();
        xvfb.on('exit', () => {
          xvfbExited = true;
        });
        this.xvfbProc = xvfb;

        const socketPath = `/tmp/.X11-unix/X${displayNum}`;
        const xDeadline = Date.now() + Math.min(5_000, this.startTimeoutMs);
        while (!this.fileExistsFn(socketPath)) {
          if (xvfbExited) {
            throw new BridgeError(
              'DAEMON_START_FAILED',
              `Xvfb :${displayNum} exited prematurely during startup`,
              { display: displayNum },
            );
          }
          if (Date.now() >= xDeadline) {
            throw new BridgeError(
              'DAEMON_START_FAILED',
              `Timed out waiting for Xvfb socket ${socketPath}`,
              { display: displayNum, socketPath },
            );
          }
          await sleep(100);
        }
      }

      let ownerExited = false;
      let ownerExitCode: number | null = null;
      const owner = this.spawnFn(
        this.ownerExecutable,
        ['--owner', '--disable-gpu', '--gtk-version=3'],
        {
          detached: true,
          stdio: 'ignore',
          env: { ...this.baseEnv, ...displayEnv },
        },
      );
      owner.unref();
      owner.on('exit', (code) => {
        ownerExited = true;
        ownerExitCode = code;
      });
      this.ownerProc = owner;

      const runnerWithDisplay = this.createRunner(displayEnv);
      const deadline = Date.now() + this.startTimeoutMs;

      while (Date.now() < deadline) {
        if (ownerExited) {
          throw new BridgeError(
            'DAEMON_START_FAILED',
            `lceda-pro --owner exited unexpectedly (code=${String(ownerExitCode)})`,
            { executable: this.ownerExecutable, exitCode: ownerExitCode },
          );
        }
        try {
          const st = await this.doctorFn(runnerWithDisplay);
          if (st.connected) {
            this.ownedBridge = true;
            this.started = true;
            this.activeRunner = runnerWithDisplay;
            this.resetIdleTimer();
            return runnerWithDisplay;
          }
        } catch {
          // bridge socket not ready yet
        }
        await sleep(300);
      }

      throw new BridgeError(
        'DAEMON_START_FAILED',
        `Timed out after ${this.startTimeoutMs} ms waiting for lceda-pro --owner bridge readiness`,
        {
          executable: this.ownerExecutable,
          display: displayNum,
          startTimeoutMs: this.startTimeoutMs,
        },
      );
    } catch (err) {
      await this.cleanupOwnedProcesses();
      this.releaseLock();
      throw err;
    }
  }

  private async terminateProcessGroup(proc: ChildProcess | null): Promise<void> {
    if (!proc || !proc.pid) return;
    const pid = proc.pid;
    if (!isPidAlive(pid, this.killFn)) return;

    const sendTerm = (sig: NodeJS.Signals) => {
      try {
        this.killFn(-pid, sig);
      } catch {
        try {
          this.killFn(pid, sig);
        } catch {
          // already gone
        }
      }
    };

    sendTerm('SIGTERM');
    const termDeadline = Date.now() + 2_000;
    while (Date.now() < termDeadline && isPidAlive(pid, this.killFn)) {
      await sleep(100);
    }

    if (isPidAlive(pid, this.killFn)) {
      sendTerm('SIGKILL');
      const killDeadline = Date.now() + 1_000;
      while (Date.now() < killDeadline && isPidAlive(pid, this.killFn)) {
        await sleep(50);
      }
    }
  }

  private async cleanupOwnedProcesses(): Promise<void> {
    if (this.ownerProc?.pid) {
      if (this.activeDisplay !== null || this.ownedBridge) {
        const stopRunner = this.createRunner(
          this.activeDisplay !== null
            ? {
                DISPLAY: `:${this.activeDisplay}`,
                ELECTRON_DISABLE_SANDBOX: '1',
              }
            : {},
        );
        try {
          await stopRunner.stop();
          const stopDeadline = Date.now() + 4_000;
          while (
            Date.now() < stopDeadline &&
            this.ownerProc.pid &&
            isPidAlive(this.ownerProc.pid, this.killFn)
          ) {
            await sleep(100);
          }
        } catch {
          // proceed to signal termination
        }
      }
      await this.terminateProcessGroup(this.ownerProc);
      this.ownerProc = null;
    }

    if (this.xvfbProc?.pid) {
      await this.terminateProcessGroup(this.xvfbProc);
      this.xvfbProc = null;
    }
  }

  /** Idempotently stop the owned bridge and Xvfb processes and release the lockfile. */
  async stop(): Promise<void> {
    if (this.stoppingPromise) {
      return await this.stoppingPromise;
    }
    this.stoppingPromise = (async () => {
      if (this.idleTimer) {
        clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }
      try {
        if (this.ownedBridge || this.ownerProc || this.xvfbProc) {
          await this.cleanupOwnedProcesses();
        }
      } finally {
        this.ownedBridge = false;
        this.started = false;
        this.activeDisplay = null;
        this.activeRunner = null;
        this.releaseLock();
        this.stoppingPromise = null;
      }
    })();

    return await this.stoppingPromise;
  }

  async dispose(): Promise<void> {
    await this.stop();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.stop();
  }
}
