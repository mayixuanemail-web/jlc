import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LcedaBridge, listProjectDocuments } from '@jlc/bridge';
import { loadEprj3Project } from '@jlc/eprj3';
import {
  BomLockSchema,
  CircuitIRSchema,
  DeliveryReportSchema,
  HardwareSpecSchema,
  PcbIRSchema,
  parseJsonFile,
  parseYamlFile,
} from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import {
  compilePcb,
  compileSchematic,
  isValidPngBytes,
  isValidZipBytes,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

describe('@jlc/compiler live headless E2E PCB compiler on mayx', () => {
  it(
    'compiles bench-01-usbc-ldo end-to-end (Gate 2 SCH -> Gate 3 PCB), passes 0 ratlines + client/offline DRC + 3-way parity, and exports manufacturing package',
    async () => {
      const spec = await parseYamlFile(
        resolve(BENCH_DIR, 'spec.yaml'),
        HardwareSpecSchema,
      );
      const bomLock = await parseJsonFile(
        resolve(BENCH_DIR, 'bom.lock.json'),
        BomLockSchema,
      );
      const circuitIR = await parseJsonFile(
        resolve(BENCH_DIR, 'circuit.ir.json'),
        CircuitIRSchema,
      );
      const pcbIR = await parseJsonFile(
        resolve(BENCH_DIR, 'pcb.ir.json'),
        PcbIRSchema,
      );

      const outDir = mkdtempSync(join(tmpdir(), 'jlc-m4-mfg-'));
      const schPngPath = join(outDir, `${circuitIR.projectName}-schematic.png`);

      const bridge = await LcedaBridge.create({
        allowedModes: ['HALF_OFFLINE'],
        daemon: { preferredDisplay: 98 },
      });

      let compiledProjectDir = '';

      try {
        const { schResult, pcbResult } = await bridge.withSession(
          { headless: true },
          async (session) => {
            const sch = await compileSchematic({
              session,
              circuitIR,
              bomLock,
              outputPngPath: schPngPath,
              pngWidthPx: 1600,
              drawBlockFrames: true,
              maxRepairRounds: 3,
            });

            const docs = await listProjectDocuments(session);
            const pcbUuid = docs.pcbs[0]?.uuid;
            if (!pcbUuid) {
              throw new Error(
                `No PCB document found in project "${sch.projectUuid}" after compileSchematic`,
              );
            }

            const pcb = await compilePcb({
              session,
              projectDir: sch.projectDir,
              projectUuid: sch.projectUuid,
              schematicUuid: sch.schematicUuid,
              pcbUuid,
              circuitIR,
              bomLock,
              pcbIR,
              manufacturingRules: spec.manufacturing,
              outputDir: outDir,
              maxRepairRounds: 3,
              routingTimeoutMs: 120_000,
            });

            return { schResult: sch, pcbResult: pcb };
          },
        );

        compiledProjectDir = schResult.projectDir;

        expect(pcbResult.unroutedRatlines).toBe(0);
        expect(pcbResult.formatValidation.ok).toBe(true);
        expect(pcbResult.offlineGates.ok).toBe(true);
        for (const g of pcbResult.gateResults) {
          expect(g.ok, `Gate ${g.gateId} failed: ${JSON.stringify(g.issues)}`).toBe(true);
          expect(g.issues.filter((i) => i.severity === 'error')).toHaveLength(0);
        }

        expect(pcbResult.netlistAudit.ok).toBe(true);
        expect(pcbResult.netlistAudit.diffs).toHaveLength(0);
        expect(pcbResult.netlistAudit.irPinCount).toBe(32);
        expect(pcbResult.netlistAudit.schPinCount).toBe(32);
        expect(pcbResult.netlistAudit.pcbPinCount).toBe(32);

        expect(pcbResult.clientPcbDrc.passed).toBe(true);
        expect(pcbResult.clientPcbDrc.errorCount).toBe(0);

        const gerberPath = join(outDir, 'Gerber.zip');
        const bomPath = join(outDir, 'BOM.csv');
        const cplPath = join(outDir, 'CPL.csv');
        const topPngPath = join(outDir, `${circuitIR.projectName}-top.png`);
        const bottomPngPath = join(outDir, `${circuitIR.projectName}-bottom.png`);
        const reportJsonPath = join(outDir, 'delivery-report.json');
        const reportMdPath = join(outDir, 'delivery-report.md');

        expect(existsSync(gerberPath)).toBe(true);
        expect(existsSync(bomPath)).toBe(true);
        expect(existsSync(cplPath)).toBe(true);
        expect(existsSync(topPngPath)).toBe(true);
        expect(existsSync(bottomPngPath)).toBe(true);
        expect(existsSync(reportJsonPath)).toBe(true);
        expect(existsSync(reportMdPath)).toBe(true);

        const gerberBytes = readFileSync(gerberPath);
        const topPngBytes = readFileSync(topPngPath);
        const bottomPngBytes = readFileSync(bottomPngPath);
        const bomCsvText = readFileSync(bomPath, 'utf8');
        const cplCsvText = readFileSync(cplPath, 'utf8');
        const reportMdText = readFileSync(reportMdPath, 'utf8');

        expect(isValidZipBytes(gerberBytes)).toBe(true);
        expect(gerberBytes.byteLength).toBeGreaterThan(500);
        expect(isValidPngBytes(topPngBytes)).toBe(true);
        expect(topPngBytes.byteLength).toBeGreaterThan(5_000);
        expect(isValidPngBytes(bottomPngBytes)).toBe(true);
        expect(bottomPngBytes.byteLength).toBeGreaterThan(5_000);
        expect(bomCsvText.split(/\r?\n/).filter((l) => l.trim()).length).toBeGreaterThanOrEqual(2);
        expect(cplCsvText.split(/\r?\n/).filter((l) => l.trim()).length).toBeGreaterThanOrEqual(2);
        expect(reportMdText).toContain('## Verified Locally');
        expect(reportMdText).toContain('## Verified by Client');
        expect(reportMdText).toContain('## Manual Review Required');
        DeliveryReportSchema.parse(JSON.parse(readFileSync(reportJsonPath, 'utf8')));

        // Empirical Y-axis & footprint parity inspection against saved .epcb2
        const loaded = await loadEprj3Project(compiledProjectDir);
        const epcb = loaded.pcbs[0]!;
        const paritySample = pcbResult.liveComponents.map((live) => {
          const parsedComp = epcb.components.find((c) => c.designator === live.designator);
          return {
            ref: live.designator,
            apiX: Math.round(live.x * 100) / 100,
            apiY: Math.round(live.y * 100) / 100,
            apiRot: live.rotation,
            epcbX: parsedComp ? Math.round(parsedComp.x * 100) / 100 : null,
            epcbY: parsedComp ? Math.round(parsedComp.y * 100) / 100 : null,
            epcbAngle: parsedComp?.angle ?? null,
            padCount: live.pads.length,
          };
        });

        for (const row of paritySample) {
          expect(row.epcbX).not.toBeNull();
          expect(Math.abs(row.apiX - row.epcbX!)).toBeLessThan(0.1);
          expect(Math.abs(row.apiY - row.epcbY!)).toBeLessThan(0.1);
        }

        if (process.env.JLC_M4_EXPORT_DIR) {
          mkdirSync(process.env.JLC_M4_EXPORT_DIR, { recursive: true });
          cpSync(outDir, process.env.JLC_M4_EXPORT_DIR, { recursive: true });
        }

        console.info(
          '[M4 E2E Gate 3 Metrics]',
          JSON.stringify({
            roundsUsed: pcbResult.roundsUsed,
            unroutedRatlines: pcbResult.unroutedRatlines,
            formatValidation: pcbResult.formatValidation,
            gates: pcbResult.gateResults.map((g) => ({
              gateId: g.gateId,
              ok: g.ok,
              errors: g.issues.filter((i) => i.severity === 'error').length,
              warnings: g.issues.filter((i) => i.severity === 'warning').length,
              durationMs: g.durationMs,
            })),
            netlistAudit: pcbResult.netlistAudit,
            clientPcbDrc: {
              passed: pcbResult.clientPcbDrc.passed,
              errorCount: pcbResult.clientPcbDrc.errorCount,
              warningCount: pcbResult.clientPcbDrc.warningCount,
            },
            epcbStats: {
              components: epcb.components.length,
              pads: epcb.pads.length,
              tracks: epcb.tracks.length,
              vias: epcb.vias.length,
              pours: epcb.pours.length,
              filledRegions: epcb.pours.map((p) => ({
                net: p.netName,
                layer: p.layerId,
                regions: p.filledRegions?.length ?? 0,
                polys: p.filledPolygons.length,
              })),
            },
            artifacts: pcbResult.artifacts.map((a) => ({
              kind: a.kind,
              fileName: a.fileName,
              sizeBytes: a.sizeBytes,
            })),
            cplLines: cplCsvText.trim().split(/\r?\n/),
            bomLines: bomCsvText.trim().split(/\r?\n/),
            paritySample,
          }),
        );
      } finally {
        if (compiledProjectDir && existsSync(compiledProjectDir)) {
          rmSync(compiledProjectDir, { recursive: true, force: true });
        }
        rmSync(outDir, { recursive: true, force: true });
        await bridge.dispose();
      }
    },
    300_000,
  );
});
