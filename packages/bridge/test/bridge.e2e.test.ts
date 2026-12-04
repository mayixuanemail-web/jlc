import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BridgeError,
  createEprj3Project,
  deleteProject,
  detectCli,
  getEnvironmentInfo,
  HeadlessBridgeDaemon,
  listSessions,
  openAndWaitForDocument,
  saveSchDocument,
  validateEprj3File,
  withSession,
} from '../src/index.js';

function findEsch2Files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...findEsch2Files(full));
    } else if (entry.isFile() && entry.name.endsWith('.esch2')) {
      found.push(full);
    }
  }
  return found;
}

describe('@jlc/bridge live headless E2E on mayx', () => {
  it('starts managed Xvfb+owner daemon, creates blank .eprj3 project, runs format validate, and tears down cleanly', async () => {
    const detection = await detectCli({
      queryDoctor: true,
      queryMode: true,
      allowedModes: ['HALF_OFFLINE'],
    });
    expect(detection.version).toMatch(/^4\.1\./);
    expect(detection.mode).toBe('HALF_OFFLINE');

    const daemon = new HeadlessBridgeDaemon({
      cliExecutable: detection.executable,
      ownerExecutable: detection.ownerExecutable,
      preferredDisplay: 98,
    });

    let createdProjectDir = '';
    const projectName = `m2-e2e-${Date.now()}`;

    try {
      const runner = await daemon.start();
      const docReady = await runner.doctor();
      expect(docReady.connected).toBe(true);

      await withSession(runner, { headless: true }, async (session) => {
        const sessions = await listSessions(runner);
        const mine = sessions.find((s) => s.sessionId === session.sessionId);
        expect(mine).toBeDefined();
        expect(mine?.origin).toBe('cli');
        expect(mine?.headless).toBe(true);

        const envInfo = await getEnvironmentInfo(session);
        expect(envInfo.isClient).toBe(true);
        expect(envInfo.isHalfOffline).toBe(true);
        expect(envInfo.projectsPaths.length).toBeGreaterThan(0);

        const created = await createEprj3Project(session, {
          friendlyName: projectName,
          projectName,
          description: 'M2 automated headless E2E verification project',
          ensureInitialBoard: true,
        });
        createdProjectDir = created.projectDir;

        expect(created.schematics.length).toBeGreaterThanOrEqual(1);
        expect(created.pcbs.length).toBeGreaterThanOrEqual(1);
        expect(created.boards.length).toBeGreaterThanOrEqual(1);
        expect(existsSync(created.manifestPath)).toBe(true);

        let eschFiles = findEsch2Files(created.projectDir);
        if (eschFiles.length === 0 && created.pages[0]?.uuid) {
          await openAndWaitForDocument(session, created.pages[0].uuid);
          await saveSchDocument(session);
          eschFiles = findEsch2Files(created.projectDir);
        }

        expect(eschFiles.length).toBeGreaterThanOrEqual(1);
        const firstEsch = eschFiles[0]!;
        const validation = await validateEprj3File(runner, firstEsch);
        expect(validation.ok).toBe(true);

        // In v4.1.123 HALF_OFFLINE mode, deleteProject returns false for local .eprj3 folders
        // (handled deterministically below via rmSync after closing the session).
        await deleteProject(session, created.projectUuid).catch((err) => {
          expect(err).toBeInstanceOf(BridgeError);
          expect((err as BridgeError).code).toBe('API_OPERATION_FAILED');
        });
      });
    } finally {
      if (createdProjectDir && existsSync(createdProjectDir)) {
        rmSync(createdProjectDir, { recursive: true, force: true });
      }
      await daemon.stop();
    }

    if (createdProjectDir) {
      expect(existsSync(createdProjectDir)).toBe(false);
    }

    // Verify daemon cleanly released its state and runner after stop()
    expect(daemon.display).toBeNull();
    expect(daemon.isOwnedBridge).toBe(false);
    expect(() => daemon.runner).toThrowError();
  });
});
