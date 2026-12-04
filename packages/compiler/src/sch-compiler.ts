import { existsSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  batchAddSourceConnections,
  batchAddSourcePass1,
  batchGetSourcePinGeometry,
  createEprj3Project,
  getDeviceByLcscId,
  getSystemLibraryUuid,
  openAndWaitForDocument,
  runSchDrcDetailed,
  saveSchDocument,
  validateEprj3File,
  waitForSchDocsConsistent,
  waitForSchPersistReady,
  exportSchematicPng,
  type FormatValidateValue,
  type ManagedSession,
  type SchPageIdentity,
  type SchDrcViolation,
} from '@jlc/bridge';
import {
  loadEprj3Project,
  runAllOfflineGates,
  type OfflineSuiteResult,
} from '@jlc/eprj3';
import {
  sha256CanonicalJson,
  validateCircuitAgainstBom,
  type BomLock,
  type CircuitIR,
  type GateResult,
  type NetlistAudit,
} from '@jlc/ir';
import { CompilerError } from './errors.js';
import {
  planPinConnections,
  planSchematicPlacement,
  type ComponentLiveGeometry,
} from './sch-layout.js';

export interface CompileSchematicOptions {
  session: ManagedSession;
  circuitIR: CircuitIR;
  bomLock: BomLock;
  projectName?: string;
  friendlyName?: string;
  outputPngPath?: string;
  pngWidthPx?: number;
  drawBlockFrames?: boolean;
  maxRepairRounds?: number;
  initialSpacingScale?: number;
}

export interface CompileSchematicResult {
  projectUuid: string;
  projectName: string;
  projectDir: string;
  manifestPath: string;
  schematicUuid: string;
  schematicName: string;
  pageUuid: string;
  pageName: string;
  esch2Path: string;
  roundsUsed: number;
  formatValidation: FormatValidateValue;
  offlineGates: OfflineSuiteResult;
  gateResults: GateResult[];
  netlistAudit: NetlistAudit;
  clientSchDrc: {
    passed: boolean;
    errorCount: number;
    warningCount: number;
    violations: SchDrcViolation[];
  };
  png: {
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    bytes: Uint8Array;
    outputPath?: string;
  };
}

/** Validate PNG magic header (`89 50 4E 47 0D 0A 1A 0A`). */
export function isValidPngBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 64) return false;
  return (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

/**
 * Check `CircuitIR` against `BomLock` (`bomSha256` + zero hallucinated pins)
 * and verify client `SCH_Drc` fatal/error severity filtering cleanly.
 */
export function assertSchematicPreconditions(
  circuitIR: CircuitIR,
  bomLock: BomLock,
): void {
  const actualBomSha = sha256CanonicalJson(bomLock);
  if (circuitIR.bomSha256 !== actualBomSha) {
    throw new CompilerError(
      'PRECONDITION_INVALID',
      `CircuitIR bomSha256 (${circuitIR.bomSha256}) does not match BomLock SHA-256 (${actualBomSha})`,
      { expected: actualBomSha, actual: circuitIR.bomSha256 },
    );
  }

  const bomKeys = new Set(bomLock.parts.map((p) => p.partKey));
  for (const comp of circuitIR.components) {
    if (!bomKeys.has(comp.partKey)) {
      throw new CompilerError(
        'PART_NOT_IN_BOM',
        `Component "${comp.ref}" references partKey "${comp.partKey}" missing from BomLock`,
        { ref: comp.ref, partKey: comp.partKey },
      );
    }
  }

  const check = validateCircuitAgainstBom(circuitIR, bomLock);
  if (!check.ok) {
    throw new CompilerError(
      'PRECONDITION_INVALID',
      `validateCircuitAgainstBom failed with ${check.issues.length} issue(s): ${check.issues.map((i) => `${i.code}:${i.message}`).join('; ')}`,
      { issues: check.issues },
    );
  }
}

export function classifySchDrcViolations(violations: readonly SchDrcViolation[]): {
  errors: SchDrcViolation[];
  warnings: SchDrcViolation[];
} {
  const errors: SchDrcViolation[] = [];
  const warnings: SchDrcViolation[] = [];
  for (const v of violations) {
    if (v.type === 'warn') {
      warnings.push(v);
    } else {
      errors.push(v);
    }
  }
  return { errors, warnings };
}

/**
 * Compile a declarative `CircuitIR` + `BomLock` into a real `.eprj3` schematic via
 * `SCH_Source*` two-pass hotspot wiring, run all offline & client Gate 2 checks,
 * and export a verified PNG image.
 */
export async function compileSchematic(
  options: CompileSchematicOptions,
): Promise<CompileSchematicResult> {
  const { session, circuitIR, bomLock } = options;
  assertSchematicPreconditions(circuitIR, bomLock);

  const partMap = new Map(bomLock.parts.map((p) => [p.partKey, p]));
  const sysLibUuid = await getSystemLibraryUuid(session);

  // Resolve live LCSC device names required by SCH_SourcePrimitiveComponent.add
  const deviceNamesByPartKey = new Map<
    string,
    { deviceName: string; libraryUuid: string }
  >();
  for (const part of bomLock.parts) {
    const dev = await getDeviceByLcscId(session, part.lcscId, sysLibUuid);
    if (!dev?.name) {
      throw new CompilerError(
        'DEVICE_LOOKUP_FAILED',
        `Failed to resolve live device name for partKey "${part.partKey}" (${part.lcscId})`,
        { partKey: part.partKey, lcscId: part.lcscId },
      );
    }
    deviceNamesByPartKey.set(part.partKey, {
      deviceName: dev.name,
      libraryUuid: dev.libraryUuid || sysLibUuid,
    });
  }

  const maxRounds = Math.max(1, options.maxRepairRounds ?? 3);
  const drawFrames = options.drawBlockFrames ?? true;
  let spacingScale = options.initialSpacingScale ?? 1;

  let lastFailureSummary: Record<string, unknown> | undefined;

  for (let round = 1; round <= maxRounds; round++) {
    const uniqueSuffix = `${Date.now()}-${round}`;
    const baseName = options.projectName ?? `${circuitIR.projectName}-r${uniqueSuffix}`;
    const friendlyName =
      options.friendlyName ?? `${circuitIR.projectName}-${uniqueSuffix}`;

    const placement = planSchematicPlacement(circuitIR, bomLock, {
      spacingScale,
    });

    const created = await createEprj3Project(session, {
      friendlyName,
      projectName: baseName,
      description: `Compiled schematic for ${circuitIR.projectName}`,
      ensureInitialBoard: true,
    });

    const sch = created.schematics[0];
    const page = created.pages[0];
    if (!sch?.uuid || !sch.name || !page?.uuid || !page.name) {
      if (created.projectDir && existsSync(created.projectDir)) {
        rmSync(created.projectDir, { recursive: true, force: true });
      }
      throw new CompilerError(
        'SCH_PLACEMENT_FAILED',
        'Created .eprj3 project has no initial schematic/page',
        { schematics: created.schematics, pages: created.pages },
      );
    }

    try {

    const identity: SchPageIdentity = {
      projectId: created.projectUuid,
      schematicName: sch.name,
      pageName: page.name,
    };

    // Pass 1: place block frames, titles, and components in a single batched IPC call
    const componentPayloads = placement.components.map((compPlan) => {
      const devMeta = deviceNamesByPartKey.get(compPlan.partKey);
      const bomPart = partMap.get(compPlan.partKey);
      if (!devMeta || !bomPart) {
        throw new CompilerError(
          'PART_NOT_IN_BOM',
          `Component "${compPlan.ref}" missing resolved device metadata`,
          { ref: compPlan.ref, partKey: compPlan.partKey },
        );
      }
      // Do NOT set properties.Value to avoid client ATTRMATCHCODE warnings
      return {
        ref: compPlan.ref,
        payload: {
          libraryUuid: devMeta.libraryUuid,
          name: devMeta.deviceName,
          x: compPlan.x,
          y: compPlan.y,
          designator: compPlan.ref,
          rotation: compPlan.rotation,
          mirror: compPlan.mirror,
        },
      };
    });

    let placedIds: Array<{ ref: string; primitiveId: string }> = [];
    try {
      const pass1 = await batchAddSourcePass1(session, identity, {
        rectangles: drawFrames
          ? placement.blockFrames.map((f) => ({
              x: f.rect.x,
              y: f.rect.y,
              width: f.rect.width,
              height: f.rect.height,
            }))
          : [],
        texts: drawFrames
          ? placement.blockFrames.map((f) => ({
              text: f.titleText.text,
              x: f.titleText.x,
              y: f.titleText.y,
            }))
          : [],
        components: componentPayloads.map((c) => c.payload),
      });
      placedIds = componentPayloads.map((c, idx) => ({
        ref: c.ref,
        primitiveId: pass1.components[idx]?.primitiveId ?? '',
      }));
    } catch (err) {
      throw new CompilerError(
        'SCH_PLACEMENT_FAILED',
        `Failed during batched Pass 1 schematic placement in round ${round}: ${err instanceof Error ? err.message : String(err)}`,
        { round },
        err,
      );
    }

    // Pass 2: read live pin hotspots in one batch and route orthogonal stubs
    const pinGeomEntries = await batchGetSourcePinGeometry(
      session,
      identity,
      placedIds.map((p) => p.primitiveId),
    );
    const pinGeomById = new Map(
      pinGeomEntries.map((entry) => [entry.primitiveId, entry.pins]),
    );
    const liveComponents: ComponentLiveGeometry[] = placedIds.map((placed) => ({
      ref: placed.ref,
      primitiveId: placed.primitiveId,
      pins: pinGeomById.get(placed.primitiveId) ?? [],
    }));

    const occupiedTitleBoxes = drawFrames
      ? placement.blockFrames.map((f) => ({
          minX: f.titleText.x,
          minY: f.titleText.y - 5,
          maxX: f.titleText.x + Math.max(8, f.titleText.text.length * 4),
          maxY: f.titleText.y + 5,
        }))
      : [];

    const connections = planPinConnections(
      circuitIR,
      liveComponents,
      occupiedTitleBoxes,
    );

    try {
      await batchAddSourceConnections(session, identity, {
        noConnects: connections.noConnects.map((nc) => ({
          primitiveId: nc.primitiveId,
          pinId: nc.pinId,
          noConnect: true,
        })),
        // Omit `net` here so labels attach directly to stub endpoints (avoids L009)
        wires: connections.wires.map((w) => ({ line: w.line })),
        netFlags: connections.netFlags.map((flag) => ({
          type: flag.type,
          net: flag.net,
          x: flag.x,
          y: flag.y,
        })),
        netLabels: connections.netLabels.map((lbl) => ({
          net: lbl.net,
          x: lbl.x,
          y: lbl.y,
        })),
      });
    } catch (err) {
      if (err instanceof CompilerError) throw err;
      throw new CompilerError(
        'SCH_WIRING_FAILED',
        `Failed while writing batched schematic connections in round ${round}: ${err instanceof Error ? err.message : String(err)}`,
        { round },
        err,
      );
    }

    // Dual-barrier synchronization: disk persist -> canvas open + consistent -> save -> persist
    try {
      await waitForSchPersistReady(session, {
        projectId: created.projectUuid,
        timeoutMs: 30_000,
      });
      await openAndWaitForDocument(session, page.uuid, 30_000);
      await waitForSchDocsConsistent(session, 30_000);
      await saveSchDocument(session);
      await waitForSchPersistReady(session, {
        projectId: created.projectUuid,
        timeoutMs: 30_000,
      });
    } catch (err) {
      throw new CompilerError(
        'SCH_BARRIER_FAILED',
        `Schematic persistence/consistency barrier failed: ${err instanceof Error ? err.message : String(err)}`,
        { projectUuid: created.projectUuid, pageUuid: page.uuid, round },
        err,
      );
    }

    // Verification Gate 2: format validate + offline schematic gates + client SCH_Drc
    const esch2Path = join(
      created.projectDir,
      'sch',
      sch.name,
      `${page.name}.esch2`,
    );

    const formatValidation = await validateEprj3File(
      session.runner,
      esch2Path,
      { throwOnFailure: false },
    );

    const loaded = await loadEprj3Project(created.projectDir);
    const offlineGates = runAllOfflineGates(loaded, {
      circuitIR,
      stage: 'schematic',
    });

    const drcViolations = await runSchDrcDetailed(session, true);
    const { errors: drcErrors, warnings: drcWarnings } =
      classifySchDrcViolations(drcViolations);

    const allOk =
      formatValidation.ok === true &&
      offlineGates.ok === true &&
      drcErrors.length === 0;

    if (allOk) {
      const exported = await exportSchematicPng(session, {
        fileName: circuitIR.projectName,
        width: options.pngWidthPx ?? 1600,
      });

      if (!isValidPngBytes(exported.bytes)) {
        throw new CompilerError(
          'SCH_PNG_EXPORT_FAILED',
          `Exported schematic PNG is invalid or too small (${exported.bytes.byteLength} bytes)`,
          { fileName: exported.fileName, sizeBytes: exported.bytes.byteLength },
        );
      }

      if (options.outputPngPath) {
        await writeFile(options.outputPngPath, exported.bytes);
      }

      // Compute raw SHA-256 of exported PNG bytes via canonical helper-free Node crypto or string? Use webcrypto / subtle or node:crypto:
      const { createHash } = await import('node:crypto');
      const pngSha = createHash('sha256').update(exported.bytes).digest('hex');

      return {
        projectUuid: created.projectUuid,
        projectName: created.projectName,
        projectDir: created.projectDir,
        manifestPath: created.manifestPath,
        schematicUuid: sch.uuid,
        schematicName: sch.name,
        pageUuid: page.uuid,
        pageName: page.name,
        esch2Path,
        roundsUsed: round,
        formatValidation,
        offlineGates,
        gateResults: offlineGates.gates,
        netlistAudit: offlineGates.netlistAudit,
        clientSchDrc: {
          passed: drcErrors.length === 0,
          errorCount: drcErrors.length,
          warningCount: drcWarnings.length,
          violations: drcViolations,
        },
        png: {
          fileName: exported.fileName,
          mimeType: exported.mimeType,
          sizeBytes: exported.bytes.byteLength,
          sha256: pngSha,
          bytes: exported.bytes,
          ...(options.outputPngPath ? { outputPath: options.outputPngPath } : {}),
        },
      };
    }

    lastFailureSummary = {
      round,
      formatOk: formatValidation.ok,
      formatProblems: formatValidation.problems,
      offlineGatesOk: offlineGates.ok,
      offlineGateIssues: offlineGates.gates.flatMap((g) => g.issues),
      netlistDiffs: offlineGates.netlistAudit.diffs,
      drcErrors,
    };

    // Bounded self-repair: remove failed temp project and adjust spacing on next round
    if (created.projectDir && existsSync(created.projectDir)) {
      rmSync(created.projectDir, { recursive: true, force: true });
    }
    spacingScale = Math.max(0.75, Math.min(1.25, spacingScale + 0.1));
    } catch (roundErr) {
      if (created.projectDir && existsSync(created.projectDir)) {
        rmSync(created.projectDir, { recursive: true, force: true });
      }
      throw roundErr;
    }
  }

  throw new CompilerError(
    'SCH_GATE_FAILED',
    `Schematic compilation failed verification after ${maxRounds} round(s)`,
    lastFailureSummary,
  );
}
