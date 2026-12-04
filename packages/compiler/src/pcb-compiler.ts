import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  batchModifyPcbComponents,
  BridgeError,
  clearPcbRouting,
  configurePcbDesignRules,
  createPcbBoardOutline,
  createPcbMountingHole,
  createPcbPour,
  exportPcbBomCsv,
  exportPcbCplCsv,
  exportPcbGerber,
  exportPcbSidePng,
  getAllPcbComponents,
  getAllRatlines,
  importChangesFromSchematic,
  openAndActivatePcbDocument,
  rebuildAllCopperRegions,
  runPcbDrcDetailed,
  savePcbDocument,
  setPcbCanvasOrigin,
  startCalculatingRatlines,
  validateEprj3File,
  type FormatValidateValue,
  type ManagedSession,
  type PcbComponentSnapshot,
  type PcbComponentUpdate,
  type PcbDrcResult,
} from '@jlc/bridge';
import {
  DEFAULT_PCB_DRC_RULES,
  loadEprj3Project,
  runAllOfflineGates,
  type OfflineSuiteResult,
  type PcbDrcRules,
} from '@jlc/eprj3';
import {
  DeliveryReportSchema,
  mmToMil,
  type BomLock,
  type CircuitIR,
  type DeliveryReport,
  type GateResult,
  type ManufacturingRules,
  type NetlistAudit,
  type PcbIR,
} from '@jlc/ir';
import { CompilerError, type CompilerErrorCode } from './errors.js';
import {
  assertPcbPreconditions,
  computeBoardOutlinePath,
  solveConstrainedPlacement,
  type SolvedPcbPlacementPlan,
} from './pcb-layout.js';
import { LcedaUltraFastRouter, type IRouterBackend } from './router-backend.js';
import { isValidPngBytes } from './sch-compiler.js';

export interface PcbDrcViolationItem {
  type?: string;
  severity?: string;
  rule?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ClassifiedPcbDrcViolations {
  errors: PcbDrcViolationItem[];
  warnings: PcbDrcViolationItem[];
  allViolations: PcbDrcViolationItem[];
}

export interface CompilePcbOptions {
  session: ManagedSession;
  projectDir: string;
  projectUuid: string;
  schematicUuid: string;
  pcbUuid: string;
  circuitIR: CircuitIR;
  bomLock: BomLock;
  pcbIR: PcbIR;
  manufacturingRules?: ManufacturingRules;
  outputDir?: string;
  routerBackend?: IRouterBackend;
  maxRepairRounds?: number;
  routingTimeoutMs?: number;
  pngSettleMs?: number;
}

export interface ExportedArtifactRecord {
  kind: string;
  fileName: string;
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface CompilePcbResult {
  projectDir: string;
  projectUuid: string;
  schematicUuid: string;
  pcbUuid: string;
  tabId: string;
  epcb2Path: string;
  outputDir: string;
  roundsUsed: number;
  placementPlan: SolvedPcbPlacementPlan;
  liveComponents: PcbComponentSnapshot[];
  unroutedRatlines: number;
  formatValidation: FormatValidateValue;
  offlineGates: OfflineSuiteResult;
  gateResults: GateResult[];
  netlistAudit: NetlistAudit;
  clientPcbDrc: {
    passed: boolean;
    errorCount: number;
    warningCount: number;
    violations: PcbDrcViolationItem[];
  };
  artifacts: ExportedArtifactRecord[];
  deliveryReport: DeliveryReport;
  deliveryReportMd: string;
}

/** Validate ZIP magic header (`50 4B 03 04`) and minimum central-directory length. */
export function isValidZipBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 22) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

function isValidNonEmptyCsv(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  return lines.length >= 2 && lines[0]!.includes(',');
}

function sha256Bytes(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function collectRawDrcViolations(result: PcbDrcResult): PcbDrcViolationItem[] {
  const out: PcbDrcViolationItem[] = [];
  if (Array.isArray(result.violations)) {
    for (const v of result.violations) {
      if (v && typeof v === 'object') {
        out.push(v as PcbDrcViolationItem);
      }
    }
  }
  if (out.length === 0 && Array.isArray(result.groups)) {
    for (const grp of result.groups) {
      if (!grp || typeof grp !== 'object') continue;
      const g = grp as Record<string, unknown>;
      const nested =
        (Array.isArray(g.violations) && g.violations) ||
        (Array.isArray(g.items) && g.items) ||
        (Array.isArray(g.list) && g.list) ||
        (Array.isArray(g.children) && g.children);
      if (nested) {
        for (const item of nested) {
          if (item && typeof item === 'object') {
            out.push({
              ...(typeof g.rule === 'string' ? { rule: g.rule } : {}),
              ...(typeof g.type === 'string' ? { type: g.type } : {}),
              ...(item as PcbDrcViolationItem),
            });
          }
        }
      } else if (g.type !== undefined || g.severity !== undefined) {
        out.push(g as PcbDrcViolationItem);
      }
    }
  }
  return out;
}

/**
 * Classify `PCB_Drc.checkDetailed()` violations into blocking errors (`error` / `fatalError`)
 * vs non-blocking warnings (`warn`).
 */
export function classifyPcbDrcViolations(
  result: PcbDrcResult,
): ClassifiedPcbDrcViolations {
  const raw = collectRawDrcViolations(result);
  const errors: PcbDrcViolationItem[] = [];
  const warnings: PcbDrcViolationItem[] = [];

  for (const v of raw) {
    const sev = String(v.type ?? v.severity ?? v.level ?? 'error').toLowerCase();
    if (sev === 'warn' || sev === 'warning') {
      warnings.push(v);
    } else {
      errors.push(v);
    }
  }

  if (errors.length === 0 && (result.passed === false || result.ok === false)) {
    errors.push({
      type: 'error',
      rule: 'PCB_DRC_FAILED',
      message: 'PCB_Drc.checkDetailed reported passed=false',
    });
  }

  return {
    errors,
    warnings,
    allViolations: raw,
  };
}

function renderDeliveryReportMarkdown(
  report: DeliveryReport,
  unroutedRatlines: number,
  clientDrcErrorCount: number,
  clientDrcWarningCount: number,
): string {
  const lines: string[] = [];
  lines.push(`# Manufacturing Delivery Report: ${report.projectName}`);
  lines.push('');
  lines.push(`- **Generated**: ${report.generatedAt}`);
  lines.push(`- **Overall Status**: ${report.overallOk ? 'PASS' : 'FAIL'}`);
  lines.push(
    `- **3-Way Netlist Audit (IR ↔ SCH ↔ PCB)**: ${report.netlistAudit.ok ? 'PASS' : 'FAIL'} (IR=${report.netlistAudit.irPinCount}, SCH=${report.netlistAudit.schPinCount}, PCB=${report.netlistAudit.pcbPinCount}, diffs=${report.netlistAudit.diffs.length})`,
  );
  lines.push(`- **Unrouted Ratlines**: ${unroutedRatlines}`);
  lines.push(
    `- **Client PCB DRC**: ${clientDrcErrorCount} error(s), ${clientDrcWarningCount} warning(s)`,
  );
  lines.push('');

  lines.push('## Gate Summary');
  lines.push('');
  lines.push('| Gate | Name | Status | Errors | Warnings |');
  lines.push('| --- | --- | --- | ---: | ---: |');
  for (const g of report.gateResults) {
    const errs = g.issues.filter((i) => i.severity === 'error').length;
    const warns = g.issues.filter((i) => i.severity === 'warning').length;
    lines.push(
      `| ${g.gateId} | ${g.gateName} | ${g.ok ? 'PASS' : 'FAIL'} | ${errs} | ${warns} |`,
    );
  }
  lines.push('');

  lines.push('## Exported Manufacturing Artifacts');
  lines.push('');
  lines.push('| Kind | File | Size (bytes) | SHA-256 |');
  lines.push('| --- | --- | ---: | --- |');
  for (const a of report.artifacts) {
    lines.push(`| ${a.kind} | \`${a.path}\` | ${a.sizeBytes} | \`${a.sha256}\` |`);
  }
  lines.push('');

  lines.push('## Verified Locally');
  lines.push('');
  for (const item of report.verifiedLocally) {
    lines.push(`- ${item}`);
  }
  lines.push('');

  lines.push('## Verified by Client');
  lines.push('');
  for (const item of report.verifiedByClient) {
    lines.push(`- ${item}`);
  }
  lines.push('');

  lines.push('## Manual Review Required');
  lines.push('');
  for (const item of report.manualReviewRequired) {
    lines.push(`- ${item}`);
  }
  lines.push('');

  return lines.join('\n');
}

/**
 * Compile a `PcbIR` onto an existing schematic-compiled `.eprj3` project:
 * 1. Import schematic netlist (`PCB_Document.importChanges(schematicUuid, true)`)
 * 2. Create board outline (`layerId: 11`), mounting holes, copper pours, and design rules
 * 3. Execute bounded self-healing loop: constrained placement -> autoroute -> copper rebuild ->
 *    save -> ratlines=0 + client `PCB_Drc.checkDetailed()` + `format validate` + offline G1-G5 + 3-way parity
 * 4. Export `Gerber.zip`, `BOM.csv`, `CPL.csv`, `<project>-top.png`, `<project>-bottom.png`,
 *    `delivery-report.json`, and `delivery-report.md`.
 */
export async function compilePcb(
  options: CompilePcbOptions,
): Promise<CompilePcbResult> {
  const {
    session,
    projectDir,
    projectUuid,
    schematicUuid,
    pcbUuid,
    circuitIR,
    bomLock,
    pcbIR,
  } = options;

  assertPcbPreconditions(pcbIR, circuitIR, bomLock);

  const routerBackend = options.routerBackend ?? new LcedaUltraFastRouter();
  const maxRounds = Math.max(1, options.maxRepairRounds ?? 3);
  const copperToEdgeMil =
    options.manufacturingRules?.copperToEdgeMil ?? DEFAULT_PCB_DRC_RULES.copperToEdgeMil;
  const pcbDrcRules: PcbDrcRules = {
    minClearanceMil:
      options.manufacturingRules?.minClearanceMil ?? DEFAULT_PCB_DRC_RULES.minClearanceMil,
    minTraceWidthMil:
      options.manufacturingRules?.minTraceMil ?? DEFAULT_PCB_DRC_RULES.minTraceWidthMil,
    copperToEdgeMil,
    minDrillMil:
      options.manufacturingRules?.minDrillMil ?? DEFAULT_PCB_DRC_RULES.minDrillMil,
    minAnnularRingMil:
      options.manufacturingRules?.minAnnularRingMil ?? DEFAULT_PCB_DRC_RULES.minAnnularRingMil,
    maxSignalLayers: pcbIR.board.layers,
    componentEdgeToleranceMil: DEFAULT_PCB_DRC_RULES.componentEdgeToleranceMil,
  };

  let tabId = '';
  try {
    tabId = await openAndActivatePcbDocument(session, pcbUuid, 30_000);
    await setPcbCanvasOrigin(session, 0, 0);
    await importChangesFromSchematic(session, schematicUuid, true);
  } catch (err) {
    if (err instanceof CompilerError) throw err;
    throw new CompilerError(
      'PCB_IMPORT_FAILED',
      `Failed to open PCB document or import schematic changes: ${err instanceof Error ? err.message : String(err)}`,
      { projectUuid, schematicUuid, pcbUuid },
      err,
    );
  }

  // Round 1 static board geometry (never duplicated across self-healing retry rounds)
  try {
    const outlinePath = computeBoardOutlinePath(pcbIR.board);
    await createPcbBoardOutline(session, outlinePath, 10);

    for (let i = 0; i < pcbIR.board.mountingHoles.length; i++) {
      const mh = pcbIR.board.mountingHoles[i]!;
      await createPcbMountingHole(session, {
        padNumber: `MH${i + 1}`,
        x: round3(mmToMil(mh.xMm)),
        y: round3(mmToMil(mh.yMm)),
        drillMil: round3(mmToMil(mh.drillMm)),
        net: '',
        metallization: false,
      });
    }
  } catch (err) {
    if (err instanceof CompilerError) throw err;
    throw new CompilerError(
      'PCB_PLACEMENT_FAILED',
      `Failed to create PCB board outline or mounting holes: ${err instanceof Error ? err.message : String(err)}`,
      { pcbUuid },
      err,
    );
  }

  try {
    const boardWidthMil = round3(mmToMil(pcbIR.board.widthMm));
    const boardHeightMil = round3(mmToMil(pcbIR.board.heightMm));
    const cornerRadiusMil = round3(mmToMil(pcbIR.board.cornerRadiusMm));

    for (let idx = 0; idx < pcbIR.pours.length; idx++) {
      const pour = pcbIR.pours[idx]!;
      const inset = round3(Math.max(pour.clearanceFromEdgeMil, copperToEdgeMil));
      const pourW = round3(boardWidthMil - 2 * inset);
      const pourH = round3(boardHeightMil - 2 * inset);
      if (pourW <= 0 || pourH <= 0) {
        throw new CompilerError(
          'PCB_POUR_FAILED',
          `Copper pour "${pour.net}" (${pour.layer}) inset ${inset} mil leaves non-positive area`,
          { pour, boardWidthMil, boardHeightMil, inset },
        );
      }
      const pourRadius = round3(Math.max(0, cornerRadiusMil - inset));
      await createPcbPour(session, {
        net: pour.net,
        layer: pour.layer,
        path: ['R', inset, round3(boardHeightMil - inset), pourW, pourH, 0, pourRadius],
        fillMethod: 'solid',
        preserveSilos: false,
        pourName: `POUR_${pour.net}_${pour.layer}`,
        priority: idx,
        lineWidthMil: 8,
        primitiveLock: false,
      });
    }
  } catch (err) {
    if (err instanceof CompilerError) throw err;
    throw new CompilerError(
      'PCB_POUR_FAILED',
      `Failed to create PCB copper pours: ${err instanceof Error ? err.message : String(err)}`,
      { pcbUuid },
      err,
    );
  }

  try {
    await configurePcbDesignRules(session, {
      netClasses: pcbIR.netClasses.map((nc) => ({
        name: nc.name,
        nets: [...nc.nets],
        traceWidthMil: nc.traceWidthMil,
        ...(nc.clearanceMil !== undefined ? { clearanceMil: nc.clearanceMil } : {}),
        ...(nc.viaDiameterMil !== undefined ? { viaDiameterMil: nc.viaDiameterMil } : {}),
        ...(nc.viaHoleMil !== undefined ? { viaHoleMil: nc.viaHoleMil } : {}),
      })),
      manufacturingRules: {
        minTraceWidthMil: pcbDrcRules.minTraceWidthMil,
        minClearanceMil: pcbDrcRules.minClearanceMil,
        minDrillMil: pcbDrcRules.minDrillMil,
        minAnnularRingMil: pcbDrcRules.minAnnularRingMil,
        copperToEdgeMil: pcbDrcRules.copperToEdgeMil,
      },
    });
  } catch (err) {
    if (err instanceof CompilerError) throw err;
    throw new CompilerError(
      'PCB_DRC_FAILED',
      `Failed to configure PCB design rules & net classes: ${err instanceof Error ? err.message : String(err)}`,
      { pcbUuid },
      err,
    );
  }

  let initialLiveComponents: PcbComponentSnapshot[];
  try {
    initialLiveComponents = await getAllPcbComponents(session);
  } catch (err) {
    throw new CompilerError(
      'PCB_IMPORT_FAILED',
      `Failed to read live PCB components after importChanges: ${err instanceof Error ? err.message : String(err)}`,
      { pcbUuid },
      err,
    );
  }

  const liveByDesignator = new Map<string, PcbComponentSnapshot>();
  for (const snap of initialLiveComponents) {
    liveByDesignator.set(snap.designator, snap);
  }
  for (const rule of pcbIR.placements) {
    if (!liveByDesignator.has(rule.ref)) {
      throw new CompilerError(
        'PCB_IMPORT_FAILED',
        `Imported PCB is missing component "${rule.ref}" after importChangesFromSchematic`,
        {
          ref: rule.ref,
          availableDesignators: [...liveByDesignator.keys()],
        },
      );
    }
  }

  let roundsUsed = 0;
  let finalPlacementPlan: SolvedPcbPlacementPlan | null = null;
  let finalLiveComponents: PcbComponentSnapshot[] = initialLiveComponents;
  let finalRatlinesTotal = -1;
  let finalFormatValidation: FormatValidateValue | null = null;
  let finalOfflineGates: OfflineSuiteResult | null = null;
  let finalEpcb2Path = '';
  let finalDrcClassified: ClassifiedPcbDrcViolations | null = null;

  let lastFailure: {
    code: CompilerErrorCode;
    message: string;
    details?: Record<string, unknown>;
    cause?: unknown;
  } | null = null;

  for (let round = 1; round <= maxRounds; round++) {
    roundsUsed = round;

    const placementPlan = solveConstrainedPlacement(
      pcbIR,
      circuitIR,
      bomLock,
      initialLiveComponents,
      {
        copperToEdgeMil: pcbDrcRules.copperToEdgeMil,
        componentEdgeToleranceMil: pcbDrcRules.componentEdgeToleranceMil,
        attemptIndex: round - 1,
        extraSpacingMil: (round - 1) * 8,
      },
    );

    if (round > 1) {
      try {
        await clearPcbRouting(session, 'all');
      } catch (err) {
        throw new CompilerError(
          'PCB_ROUTING_FAILED',
          `Failed to clear PCB routing before round ${round}: ${err instanceof Error ? err.message : String(err)}`,
          { round },
          err,
        );
      }
    }

    const updates: PcbComponentUpdate[] = placementPlan.placements.map((item) => {
      const snap = liveByDesignator.get(item.ref);
      if (!snap) {
        throw new CompilerError(
          'PCB_PLACEMENT_FAILED',
          `Component "${item.ref}" missing primitiveId during placement update`,
          { ref: item.ref, round },
        );
      }
      return {
        primitiveId: snap.primitiveId,
        x: item.xMil,
        y: item.yMil,
        rotation: item.rotationDeg,
        layer: item.layerId,
      };
    });

    try {
      await batchModifyPcbComponents(session, updates, `pcbPlacement_r${round}`);
    } catch (err) {
      if (err instanceof CompilerError) throw err;
      throw new CompilerError(
        'PCB_PLACEMENT_FAILED',
        `Transactional PCB placement failed on round ${round}: ${err instanceof Error ? err.message : String(err)}`,
        { round },
        err,
      );
    }

    try {
      await routerBackend.route({
        pcbIR,
        pcbUuid,
        session,
        ...(options.routingTimeoutMs !== undefined
          ? { timeoutMs: options.routingTimeoutMs }
          : {}),
      });
    } catch (err) {
      if (err instanceof CompilerError && err.code === 'ROUTER_NOT_IMPLEMENTED') {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      lastFailure = {
        code: 'PCB_ROUTING_FAILED',
        message: `Autorouting failed on round ${round}: ${msg}`,
        details: { round, ...(err instanceof CompilerError && err.details ? err.details : {}) },
        cause: err,
      };
      if (round < maxRounds) continue;
      throw new CompilerError(
        lastFailure.code,
        lastFailure.message,
        lastFailure.details,
        lastFailure.cause,
      );
    }

    try {
      await rebuildAllCopperRegions(session);
    } catch (err) {
      if (err instanceof CompilerError) throw err;
      throw new CompilerError(
        'PCB_POUR_FAILED',
        `Copper pour rebuild failed on round ${round}: ${err instanceof Error ? err.message : String(err)}`,
        { round },
        err,
      );
    }

    try {
      await savePcbDocument(session);
    } catch (err) {
      if (err instanceof CompilerError) throw err;
      lastFailure = {
        code: 'PCB_GATE_FAILED',
        message: `Failed to save PCB document on round ${round}: ${err instanceof Error ? err.message : String(err)}`,
        details: { round },
        cause: err,
      };
      if (round < maxRounds) continue;
      throw new CompilerError(
        lastFailure.code,
        lastFailure.message,
        lastFailure.details,
        lastFailure.cause,
      );
    }

    let ratlines: { items: unknown[]; total: number };
    try {
      await startCalculatingRatlines(session);
      ratlines = await getAllRatlines(session);
    } catch (err) {
      if (err instanceof CompilerError) throw err;
      const wrapped = new CompilerError(
        'PCB_ROUTING_FAILED',
        `Failed to calculate or query ratlines on round ${round}: ${err instanceof Error ? err.message : String(err)}`,
        { round },
        err,
      );
      lastFailure = {
        code: wrapped.code,
        message: wrapped.message,
        details: wrapped.details,
        cause: err,
      };
      if (round < maxRounds) continue;
      throw wrapped;
    }

    let drcClassified: ClassifiedPcbDrcViolations | null = null;
    let drcIncompleteErr: unknown = null;
    try {
      const rawDrc = await runPcbDrcDetailed(session);
      drcClassified = classifyPcbDrcViolations(rawDrc);
    } catch (err) {
      drcIncompleteErr = err;
    }

    let epcb2Path = '';
    let formatValidation: FormatValidateValue;
    let offlineGates: OfflineSuiteResult;
    try {
      const loaded = await loadEprj3Project(projectDir);
      epcb2Path = loaded.pcbs[0]?.filePath ?? '';
      formatValidation = epcb2Path
        ? await validateEprj3File(session.runner, epcb2Path, {
            lenient: true,
            throwOnFailure: false,
          })
        : {
            ok: false,
            problems: [{ severity: 'ERROR', message: 'No .epcb2 file found in loaded .eprj3 project' }],
          };

      offlineGates = runAllOfflineGates(loaded, {
        circuitIR,
        pcbDrcRules,
        stage: 'full',
      });
    } catch (err) {
      if (err instanceof CompilerError) throw err;
      const wrapped = new CompilerError(
        'PCB_GATE_FAILED',
        `Offline PCB gate verification failed on round ${round}: ${err instanceof Error ? err.message : String(err)}`,
        { round, projectDir },
        err,
      );
      lastFailure = {
        code: wrapped.code,
        message: wrapped.message,
        details: wrapped.details,
        cause: err,
      };
      if (round < maxRounds) continue;
      throw wrapped;
    }

    const drcOk =
      drcIncompleteErr === null &&
      drcClassified !== null &&
      drcClassified.errors.length === 0;
    const ratlinesOk = ratlines.total === 0;
    const offlineOk =
      formatValidation.ok === true &&
      offlineGates.ok === true &&
      offlineGates.netlistAudit.ok === true;

    if (drcOk && ratlinesOk && offlineOk) {
      finalPlacementPlan = placementPlan;
      finalRatlinesTotal = ratlines.total;
      finalFormatValidation = formatValidation;
      finalOfflineGates = offlineGates;
      finalEpcb2Path = epcb2Path;
      finalDrcClassified = drcClassified;
      try {
        finalLiveComponents = await getAllPcbComponents(session);
      } catch {
        // retain initialLiveComponents if post-route snapshot fails
      }
      break;
    }

    const failureCode: CompilerErrorCode = !drcOk
      ? 'PCB_DRC_FAILED'
      : !ratlinesOk
        ? 'PCB_ROUTING_FAILED'
        : 'PCB_GATE_FAILED';

    const reasonParts: string[] = [];
    if (drcIncompleteErr) {
      reasonParts.push(
        `client DRC incomplete (${drcIncompleteErr instanceof Error ? drcIncompleteErr.message : String(drcIncompleteErr)})`,
      );
    } else if (drcClassified && drcClassified.errors.length > 0) {
      reasonParts.push(
        `client DRC ${drcClassified.errors.length} error(s): ${JSON.stringify(drcClassified.errors.slice(0, 3))}`,
      );
    }
    if (!ratlinesOk) {
      reasonParts.push(`${ratlines.total} unrouted ratline(s) remain`);
    }
    if (!formatValidation.ok) {
      reasonParts.push(`format validate failed`);
    }
    if (!offlineGates.ok) {
      const failedGates = offlineGates.gates
        .filter((g) => !g.ok)
        .map((g) => `${g.gateId}(${g.issues.map((i) => i.code).join(',')})`);
      reasonParts.push(`offline gates failed: ${failedGates.join('; ')}`);
    }
    if (!offlineGates.netlistAudit.ok) {
      reasonParts.push(`3-way netlist audit diffs=${offlineGates.netlistAudit.diffs.length}`);
    }

    lastFailure = {
      code: failureCode,
      message: `PCB verification failed on round ${round}: ${reasonParts.join('; ')}`,
      details: {
        round,
        ratlinesTotal: ratlines.total,
        drcIncomplete:
          drcIncompleteErr instanceof BridgeError
            ? drcIncompleteErr.code
            : drcIncompleteErr
              ? String(drcIncompleteErr)
              : null,
        drcErrors: drcClassified?.errors ?? [],
        formatValidationOk: formatValidation.ok,
        formatProblems: formatValidation.problems,
        offlineGatesOk: offlineGates.ok,
        offlineGateIssues: offlineGates.gates.flatMap((g) => g.issues),
        netlistAuditDiffs: offlineGates.netlistAudit.diffs,
      },
      cause: drcIncompleteErr ?? undefined,
    };

    if (round === maxRounds) {
      throw new CompilerError(
        lastFailure.code,
        lastFailure.message,
        lastFailure.details,
        lastFailure.cause,
      );
    }
  }

  if (
    !finalPlacementPlan ||
    !finalFormatValidation ||
    !finalOfflineGates ||
    !finalDrcClassified
  ) {
    throw new CompilerError(
      lastFailure?.code ?? 'PCB_GATE_FAILED',
      lastFailure?.message ??
        `PCB compilation failed verification after ${maxRounds} round(s)`,
      lastFailure?.details,
      lastFailure?.cause,
    );
  }

  // Export manufacturing package
  const outputDir = options.outputDir ?? join(projectDir, 'out');
  try {
    mkdirSync(outputDir, { recursive: true });

    const gerber = await exportPcbGerber(session, 'Gerber');
    if (!isValidZipBytes(gerber.bytes)) {
      throw new CompilerError(
        'PCB_EXPORT_FAILED',
        `Exported Gerber.zip is invalid or empty (${gerber.bytes.byteLength} bytes)`,
        { sizeBytes: gerber.bytes.byteLength },
      );
    }

    const bomCsv = await exportPcbBomCsv(session, 'BOM');
    if (!isValidNonEmptyCsv(bomCsv.text)) {
      throw new CompilerError(
        'PCB_EXPORT_FAILED',
        'Exported BOM.csv is empty or invalid CSV',
        { textLength: bomCsv.text.length },
      );
    }

    const cplCsv = await exportPcbCplCsv(session, 'CPL');
    if (!isValidNonEmptyCsv(cplCsv.text)) {
      throw new CompilerError(
        'PCB_EXPORT_FAILED',
        'Exported CPL.csv is empty or invalid CSV',
        { textLength: cplCsv.text.length },
      );
    }

    const topPng = await exportPcbSidePng(session, {
      tabId,
      side: 'top',
      settleMs: options.pngSettleMs ?? 400,
      fileName: `${circuitIR.projectName}-top.png`,
    });
    if (!isValidPngBytes(topPng.bytes)) {
      throw new CompilerError(
        'PCB_EXPORT_FAILED',
        `Exported top PCB PNG is invalid or empty (${topPng.bytes.byteLength} bytes)`,
        { sizeBytes: topPng.bytes.byteLength },
      );
    }

    const bottomPng = await exportPcbSidePng(session, {
      tabId,
      side: 'bottom',
      settleMs: options.pngSettleMs ?? 400,
      fileName: `${circuitIR.projectName}-bottom.png`,
    });
    if (!isValidPngBytes(bottomPng.bytes)) {
      throw new CompilerError(
        'PCB_EXPORT_FAILED',
        `Exported bottom PCB PNG is invalid or empty (${bottomPng.bytes.byteLength} bytes)`,
        { sizeBytes: bottomPng.bytes.byteLength },
      );
    }

    const gerberPath = join(outputDir, 'Gerber.zip');
    const bomPath = join(outputDir, 'BOM.csv');
    const cplPath = join(outputDir, 'CPL.csv');
    const topPngPath = join(outputDir, `${circuitIR.projectName}-top.png`);
    const bottomPngPath = join(outputDir, `${circuitIR.projectName}-bottom.png`);
    const reportJsonPath = join(outputDir, 'delivery-report.json');
    const reportMdPath = join(outputDir, 'delivery-report.md');

    await writeFile(gerberPath, gerber.bytes);
    await writeFile(bomPath, bomCsv.text, 'utf8');
    await writeFile(cplPath, cplCsv.text, 'utf8');
    await writeFile(topPngPath, topPng.bytes);
    await writeFile(bottomPngPath, bottomPng.bytes);

    const bomBytes = Buffer.from(bomCsv.text, 'utf8');
    const cplBytes = Buffer.from(cplCsv.text, 'utf8');

    const baseArtifacts: ExportedArtifactRecord[] = [
      {
        kind: 'gerber_zip',
        fileName: 'Gerber.zip',
        path: gerberPath,
        sizeBytes: gerber.bytes.byteLength,
        sha256: sha256Bytes(gerber.bytes),
      },
      {
        kind: 'bom_csv',
        fileName: 'BOM.csv',
        path: bomPath,
        sizeBytes: bomBytes.byteLength,
        sha256: sha256Bytes(bomBytes),
      },
      {
        kind: 'cpl_csv',
        fileName: 'CPL.csv',
        path: cplPath,
        sizeBytes: cplBytes.byteLength,
        sha256: sha256Bytes(cplBytes),
      },
      {
        kind: 'pcb_top_png',
        fileName: `${circuitIR.projectName}-top.png`,
        path: topPngPath,
        sizeBytes: topPng.bytes.byteLength,
        sha256: sha256Bytes(topPng.bytes),
      },
      {
        kind: 'pcb_bottom_png',
        fileName: `${circuitIR.projectName}-bottom.png`,
        path: bottomPngPath,
        sizeBytes: bottomPng.bytes.byteLength,
        sha256: sha256Bytes(bottomPng.bytes),
      },
    ];

    const deliveryReport = DeliveryReportSchema.parse({
      projectName: circuitIR.projectName,
      generatedAt: new Date().toISOString(),
      overallOk: true,
      gateResults: finalOfflineGates.gates,
      netlistAudit: finalOfflineGates.netlistAudit,
      artifacts: baseArtifacts.map((a) => ({
        kind: a.kind,
        path: a.path,
        sizeBytes: a.sizeBytes,
        sha256: a.sha256,
      })),
      verifiedLocally: [
        'G1 Format Integrity: manifest, embedded documents, and line-log structure validated via @jlc/eprj3 and `lceda-pro format validate`',
        'G2 Schematic ERC: pin connectivity, power/ground nets, and net parity validated offline',
        'G3 Schematic Layout Lint: orthogonal wires, non-overlapping labels, and component clearances validated offline',
        'G4 Offline PCB DRC (D001-D014): clearance, trace width, copper-to-edge (>=12 mil), mounting holes, pour thermal-relief connectivity, and courtyard bounds validated offline',
        'G5 Design Intent (I001-I006): polarity, decoupling, USB-C CC1/CC2 5.1k pulldown, LED current limit, and passive values validated offline',
        `3-Way IR <-> SCH <-> PCB Netlist Audit: ${finalOfflineGates.netlistAudit.irPinCount} IR pins = ${finalOfflineGates.netlistAudit.schPinCount} SCH pins = ${finalOfflineGates.netlistAudit.pcbPinCount} PCB pins (0 diffs)`,
      ],
      verifiedByClient: [
        `lceda-pro PCB_Drc.checkDetailed(): complete pass (${finalDrcClassified.errors.length} error(s), ${finalDrcClassified.warnings.length} warning(s))`,
        `lceda-pro PCB_PrimitivePour.rebuildAllCopperRegions(): solid pours rebuilt`,
        `lceda-pro PCB_Document.getRatlines(): ${finalRatlinesTotal} unrouted ratlines`,
        'lceda-pro PCB_ManufactureData: Gerber.zip, BOM.csv, CPL.csv, and top/bottom PCB PNGs generated',
      ],
      manualReviewRequired: [
        '3D mechanical interference & enclosure fit verification',
        'USB-C receptacle board-edge overhang, solder tab support, and mechanical clearance',
        'Silkscreen reference designator legibility, orientation, and polarity markings (+/-)',
        'Thermal dissipation, regulator copper area, and trace ampacity/voltage drop review',
        'Final upload & visual DFM inspection in JLCPCB Gerber/PCBA viewer prior to ordering',
      ],
    });

    const deliveryReportMd = renderDeliveryReportMarkdown(
      deliveryReport,
      finalRatlinesTotal,
      finalDrcClassified.errors.length,
      finalDrcClassified.warnings.length,
    );

    const reportJsonText = `${JSON.stringify(deliveryReport, null, 2)}\n`;
    await writeFile(reportJsonPath, reportJsonText, 'utf8');
    await writeFile(reportMdPath, deliveryReportMd, 'utf8');

    const reportJsonBytes = Buffer.from(reportJsonText, 'utf8');
    const reportMdBytes = Buffer.from(deliveryReportMd, 'utf8');

    const artifacts: ExportedArtifactRecord[] = [
      ...baseArtifacts,
      {
        kind: 'delivery_report_json',
        fileName: 'delivery-report.json',
        path: reportJsonPath,
        sizeBytes: reportJsonBytes.byteLength,
        sha256: sha256Bytes(reportJsonBytes),
      },
      {
        kind: 'delivery_report_md',
        fileName: 'delivery-report.md',
        path: reportMdPath,
        sizeBytes: reportMdBytes.byteLength,
        sha256: sha256Bytes(reportMdBytes),
      },
    ];

    return {
      projectDir,
      projectUuid,
      schematicUuid,
      pcbUuid,
      tabId,
      epcb2Path: finalEpcb2Path,
      outputDir,
      roundsUsed,
      placementPlan: finalPlacementPlan,
      liveComponents: finalLiveComponents,
      unroutedRatlines: finalRatlinesTotal,
      formatValidation: finalFormatValidation,
      offlineGates: finalOfflineGates,
      gateResults: finalOfflineGates.gates,
      netlistAudit: finalOfflineGates.netlistAudit,
      clientPcbDrc: {
        passed: finalDrcClassified.errors.length === 0,
        errorCount: finalDrcClassified.errors.length,
        warningCount: finalDrcClassified.warnings.length,
        violations: finalDrcClassified.allViolations,
      },
      artifacts,
      deliveryReport,
      deliveryReportMd,
    };
  } catch (err) {
    if (err instanceof CompilerError) throw err;
    throw new CompilerError(
      'PCB_EXPORT_FAILED',
      `Failed to export PCB manufacturing package: ${err instanceof Error ? err.message : String(err)}`,
      { outputDir, pcbUuid },
      err,
    );
  }
}
