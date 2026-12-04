import { validateEprj3File, type ValidateEprj3FileOptions } from './api/format.js';
import { CliRunner, type FormatValidateValue } from './runner.js';
import { HeadlessBridgeDaemon, type HeadlessBridgeDaemonOptions } from './daemon.js';
import {
  assertSupportedMode,
  detectCli,
  type CliDetectionInfo,
  type DetectCliOptions,
  type SupportedMode,
} from './detector.js';
import { withSession, type ManagedSession } from './session.js';

export interface LcedaBridgeOptions {
  detect?: DetectCliOptions;
  daemon?: Omit<HeadlessBridgeDaemonOptions, 'cliExecutable' | 'ownerExecutable'>;
  allowedModes?: readonly SupportedMode[];
}

/**
 * High-level facade coordinating CLI detection, managed headless daemon lifecycle,
 * session isolation (`--destroy`), and offline format validation.
 */
export class LcedaBridge {
  readonly detection: CliDetectionInfo;
  readonly daemon: HeadlessBridgeDaemon;

  private constructor(
    detection: CliDetectionInfo,
    daemon: HeadlessBridgeDaemon,
  ) {
    this.detection = detection;
    this.daemon = daemon;
  }

  static async create(options?: LcedaBridgeOptions): Promise<LcedaBridge> {
    const detection = await detectCli({
      ...options?.detect,
      queryMode: true,
      allowedModes: options?.allowedModes ?? ['HALF_OFFLINE', 'OFFLINE'],
    });
    if (detection.mode) {
      assertSupportedMode(
        detection.mode,
        options?.allowedModes ?? ['HALF_OFFLINE', 'OFFLINE'],
      );
    }

    const daemon = new HeadlessBridgeDaemon({
      cliExecutable: detection.executable,
      ownerExecutable: detection.ownerExecutable,
      ...options?.daemon,
    });
    return new LcedaBridge(detection, daemon);
  }

  async ensureStarted(): Promise<CliRunner> {
    return await this.daemon.start();
  }

  async withSession<T>(
    options: { path?: string; headless?: boolean } | undefined,
    fn: (session: ManagedSession) => Promise<T>,
  ): Promise<T> {
    const runner = await this.ensureStarted();
    return await withSession(runner, options, fn);
  }

  async validateEprj3File(
    filePath: string,
    options?: ValidateEprj3FileOptions,
  ): Promise<FormatValidateValue> {
    const runner = this.daemon.isOwnedBridge
      ? this.daemon.runner
      : new CliRunner({ executable: this.detection.executable });
    return await validateEprj3File(runner, filePath, options);
  }

  async dispose(): Promise<void> {
    await this.daemon.dispose();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.dispose();
  }
}
