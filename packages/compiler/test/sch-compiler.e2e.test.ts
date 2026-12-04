import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LcedaBridge } from '@jlc/bridge';
import {
  BomLockSchema,
  CircuitIRSchema,
  parseJsonFile,
} from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import { compileSchematic, isValidPngBytes } from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

describe('@jlc/compiler live headless E2E schematic compiler on mayx', () => {
  it('compiles bench-01-usbc-ldo to .eprj3, passes format validate + offline G1/G2/G3/G5 + IR↔SCH + client SCH_Drc, and exports valid PNG', async () => {
    const bomLock = await parseJsonFile(
      resolve(BENCH_DIR, 'bom.lock.json'),
      BomLockSchema,
    );
    const circuitIR = await parseJsonFile(
      resolve(BENCH_DIR, 'circuit.ir.json'),
      CircuitIRSchema,
    );

    const outDir = mkdtempSync(join(tmpdir(), 'jlc-m3-png-'));
    const outputPngPath = join(outDir, 'bench-01-schematic.png');

    const bridge = await LcedaBridge.create({
      allowedModes: ['HALF_OFFLINE'],
      daemon: { preferredDisplay: 98 },
    });

    let compiledProjectDir = '';

    try {
      const result = await bridge.withSession({ headless: true }, async (session) => {
        return await compileSchematic({
          session,
          circuitIR,
          bomLock,
          outputPngPath,
          pngWidthPx: 1600,
          drawBlockFrames: true,
          maxRepairRounds: 3,
        });
      });

      compiledProjectDir = result.projectDir;

      expect(result.formatValidation.ok).toBe(true);
      expect(result.offlineGates.ok).toBe(true);
      for (const g of result.gateResults) {
        expect(g.ok, `Gate ${g.gateId} failed: ${JSON.stringify(g.issues)}`).toBe(true);
        expect(g.issues.filter((i) => i.severity === 'error')).toHaveLength(0);
      }
      expect(result.netlistAudit.ok).toBe(true);
      expect(result.netlistAudit.diffs).toHaveLength(0);
      expect(result.netlistAudit.irPinCount).toBe(32);
      expect(result.netlistAudit.schPinCount).toBe(32);

      expect(result.clientSchDrc.errorCount).toBe(0);
      expect(result.clientSchDrc.passed).toBe(true);

      expect(result.png.sizeBytes).toBeGreaterThan(10_000);
      expect(isValidPngBytes(result.png.bytes)).toBe(true);
      expect(existsSync(outputPngPath)).toBe(true);
      const diskPng = readFileSync(outputPngPath);
      expect(diskPng.byteLength).toBe(result.png.sizeBytes);
      expect(isValidPngBytes(diskPng)).toBe(true);

      console.info(
        '[M3 E2E Gate 2 Metrics]',
        JSON.stringify({
          roundsUsed: result.roundsUsed,
          formatValidation: {
            ok: result.formatValidation.ok,
            summary: result.formatValidation.summary,
          },
          gates: result.gateResults.map((g) => ({
            gateId: g.gateId,
            ok: g.ok,
            errors: g.issues.filter((i) => i.severity === 'error').length,
            warnings: g.issues.filter((i) => i.severity === 'warning').length,
          })),
          netlistAudit: {
            ok: result.netlistAudit.ok,
            irPinCount: result.netlistAudit.irPinCount,
            schPinCount: result.netlistAudit.schPinCount,
            diffs: result.netlistAudit.diffs.length,
          },
          clientSchDrc: {
            passed: result.clientSchDrc.passed,
            errorCount: result.clientSchDrc.errorCount,
            warningCount: result.clientSchDrc.warningCount,
          },
          png: {
            fileName: result.png.fileName,
            sizeBytes: result.png.sizeBytes,
            sha256: result.png.sha256,
          },
        }),
      );
    } finally {
      if (compiledProjectDir && existsSync(compiledProjectDir)) {
        rmSync(compiledProjectDir, { recursive: true, force: true });
      }
      rmSync(outDir, { recursive: true, force: true });
      await bridge.dispose();
    }
  }, 180_000);
});
