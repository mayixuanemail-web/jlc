import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LcedaBridge } from '@jlc/bridge';
import type { LiveLibraryClient } from '@jlc/catalog';
import type { CompilePcbResult, CompileSchematicResult } from '@jlc/compiler';
import {
  BomLockSchema,
  CircuitIRSchema,
  HardwareSpecSchema,
  PcbIRSchema,
  parseJsonFile,
  parseYamlFile,
  sha256CanonicalJson,
  type BomLock,
  type CircuitIR,
  type PcbIR,
} from '@jlc/ir';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  WORKFLOW_ERROR_CODES,
  WORKFLOW_STATES,
  WorkflowError,
  WorkflowManager,
  readStateFile,
  syncAndValidateState,
  type WorkflowErrorCode,
  type WorkflowState,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

const tempDirs: string[] = [];

function createTempWorkspaceFromBench(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jlc-wf-unit-'));
  tempDirs.push(dir);
  cpSync(BENCH_DIR, dir, { recursive: true });
  return dir;
}

function createEmptyTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jlc-wf-empty-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function buildMockLibraryClientFromBom(bom: BomLock): LiveLibraryClient {
  const byLcsc = new Map(bom.parts.map((p) => [p.lcscId.toUpperCase(), p]));
  const bySym = new Map(bom.parts.map((p) => [p.symbolUuid, p]));
  const byFp = new Map(bom.parts.map((p) => [p.footprintUuid, p]));

  return {
    getSystemLibraryUuid: async () => 'sys-lib-uuid',
    getDeviceByLcscId: async (lcscId) => {
      const part = byLcsc.get(lcscId.toUpperCase());
      if (!part) return null;
      return {
        uuid: part.deviceUuid,
        name: part.mpn ?? part.value,
        supplierId: part.lcscId,
        symbolUuid: part.symbolUuid,
        footprintUuid: part.footprintUuid,
        footprintName: part.package,
        manufacturer: part.manufacturer,
        manufacturerId: part.mpn ?? part.value,
        libraryUuid: 'sys-lib-uuid',
        otherProperty: {
          'Supplier Part': part.lcscId,
          'JLCPCB Part Class':
            part.jlcTier === 'basic' ? 'Basic Part' : 'Extended Part',
          'Supplier Footprint': part.package,
          Manufacturer: part.manufacturer ?? 'TestMfg',
          'Manufacturer Part': part.mpn ?? part.value,
        },
      };
    },
    searchDevices: async () => [],
    getSymbolGeometry: async (symbolUuid) => {
      const part = bySym.get(symbolUuid);
      if (!part) return null;
      return {
        uuid: symbolUuid,
        pins: part.pins.map((pin) => ({
          pinNumber: pin.number,
          pinName: pin.name,
          direction: pin.electricalType,
          x: pin.offsetSchUnits?.x ?? 0,
          y: pin.offsetSchUnits?.y ?? 0,
        })),
      };
    },
    getFootprintGeometry: async (footprintUuid) => {
      const part = byFp.get(footprintUuid);
      if (!part) return null;
      return {
        uuid: footprintUuid,
        pads: [],
        fullBBox: part.footprintBboxMil,
      };
    },
  };
}

function createMockSchematicCompiler(): typeof import('@jlc/compiler').compileSchematic {
  return async (options) => {
    const tempProjDir = mkdtempSync(join(tmpdir(), 'jlc-mock-sch-'));
    tempDirs.push(tempProjDir);
    const manifestPath = join(tempProjDir, `${options.circuitIR.projectName}.eprj3`);
    writeFileSync(
      manifestPath,
      JSON.stringify({ name: options.circuitIR.projectName, format: 'folder' }),
      'utf8',
    );
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(80, 1),
    ]);
    if (options.outputPngPath) {
      writeFileSync(options.outputPngPath, pngBytes);
    }

    return {
      projectUuid: 'mock-proj-uuid',
      projectName: options.circuitIR.projectName,
      projectDir: tempProjDir,
      manifestPath,
      schematicUuid: 'mock-sch-uuid',
      schematicName: 'Schematic1',
      pageUuid: 'mock-page-uuid',
      pageName: 'Page1',
      esch2Path: join(tempProjDir, 'Page1.esch2'),
      roundsUsed: 1,
      formatValidation: { ok: true, problems: [] },
      offlineGates: { ok: true, gates: [], netlistAudit: { ok: true, irPinCount: 32, schPinCount: 32, pcbPinCount: 0, diffs: [] }, totalDurationMs: 1 },
      gateResults: [],
      netlistAudit: { ok: true, irPinCount: 32, schPinCount: 32, pcbPinCount: 0, diffs: [] },
      clientSchDrc: { passed: true, errorCount: 0, warningCount: 0, violations: [] },
      png: {
        fileName: `${options.circuitIR.projectName}-schematic.png`,
        mimeType: 'image/png',
        sizeBytes: pngBytes.byteLength,
        sha256: 'a'.repeat(64),
        bytes: pngBytes,
        ...(options.outputPngPath ? { outputPath: options.outputPngPath } : {}),
      },
    } as CompileSchematicResult;
  };
}

function createMockPcbCompiler(): typeof import('@jlc/compiler').compilePcb {
  return async (options) => {
    const outDir = options.outputDir ?? join(options.projectDir, 'out');
    mkdirSync(outDir, { recursive: true });
    const gerberPath = join(outDir, 'Gerber.zip');
    const bomPath = join(outDir, 'BOM.csv');
    const cplPath = join(outDir, 'CPL.csv');
    const topPngPath = join(outDir, `${options.circuitIR.projectName}-top.png`);
    const bottomPngPath = join(outDir, `${options.circuitIR.projectName}-bottom.png`);
    const reportJsonPath = join(outDir, 'delivery-report.json');
    const reportMdPath = join(outDir, 'delivery-report.md');

    writeFileSync(gerberPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
    writeFileSync(bomPath, 'Designator,Value\nR1,5.1k\n', 'utf8');
    writeFileSync(cplPath, 'Designator,Mid X,Mid Y\nR1,10,10\n', 'utf8');
    writeFileSync(topPngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(bottomPngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(reportJsonPath, '{"projectName":"bench-01-usbc-ldo","overallOk":true}\n', 'utf8');
    writeFileSync(reportMdPath, '# Delivery Report\n', 'utf8');

    const sha = 'b'.repeat(64);
    const artifacts = [
      { kind: 'gerber_zip', fileName: 'Gerber.zip', path: gerberPath, sizeBytes: 6, sha256: sha },
      { kind: 'bom_csv', fileName: 'BOM.csv', path: bomPath, sizeBytes: 24, sha256: sha },
      { kind: 'cpl_csv', fileName: 'CPL.csv', path: cplPath, sizeBytes: 28, sha256: sha },
      { kind: 'pcb_top_png', fileName: `${options.circuitIR.projectName}-top.png`, path: topPngPath, sizeBytes: 8, sha256: sha },
      { kind: 'pcb_bottom_png', fileName: `${options.circuitIR.projectName}-bottom.png`, path: bottomPngPath, sizeBytes: 8, sha256: sha },
      { kind: 'delivery_report_json', fileName: 'delivery-report.json', path: reportJsonPath, sizeBytes: 48, sha256: sha },
      { kind: 'delivery_report_md', fileName: 'delivery-report.md', path: reportMdPath, sizeBytes: 18, sha256: sha },
    ];

    return {
      projectDir: options.projectDir,
      projectUuid: options.projectUuid,
      schematicUuid: options.schematicUuid,
      pcbUuid: options.pcbUuid,
      tabId: 'tab-1',
      epcb2Path: join(options.projectDir, 'pcb.epcb2'),
      outputDir: outDir,
      roundsUsed: 1,
      placementPlan: {
        placements: [],
        boardWidthMil: 1377.95,
        boardHeightMil: 866.14,
        cornerRadiusMil: 39.37,
        byRef: {},
      },
      liveComponents: [],
      unroutedRatlines: 0,
      formatValidation: { ok: true, problems: [] },
      offlineGates: {
        ok: true,
        gates: [],
        netlistAudit: { ok: true, irPinCount: 32, schPinCount: 32, pcbPinCount: 32, diffs: [] },
        totalDurationMs: 1,
      },
      gateResults: [],
      netlistAudit: { ok: true, irPinCount: 32, schPinCount: 32, pcbPinCount: 32, diffs: [] },
      clientPcbDrc: { passed: true, errorCount: 0, warningCount: 0, violations: [] },
      artifacts,
      deliveryReport: {
        projectName: options.circuitIR.projectName,
        generatedAt: new Date().toISOString(),
        overallOk: true,
        gateResults: [],
        netlistAudit: { ok: true, irPinCount: 32, schPinCount: 32, pcbPinCount: 32, diffs: [] },
        artifacts: artifacts.map((a) => ({ kind: a.kind, path: a.path, sizeBytes: a.sizeBytes, sha256: a.sha256 })),
        verifiedLocally: [],
        verifiedByClient: [],
        manualReviewRequired: [],
      },
      deliveryReportMd: '# Delivery Report\n',
    } as CompilePcbResult;
  };
}

function updateDownstreamHashes(dir: string, bom: BomLock): void {
  const bomSha = sha256CanonicalJson(bom);
  const circuitPath = join(dir, 'circuit.ir.json');
  const circuit = CircuitIRSchema.parse(JSON.parse(readFileSync(circuitPath, 'utf8')));
  const updatedCircuit: CircuitIR = { ...circuit, bomSha256: bomSha };
  writeFileSync(circuitPath, `${JSON.stringify(updatedCircuit, null, 2)}\n`, 'utf8');

  const circuitSha = sha256CanonicalJson(updatedCircuit);
  const pcbPath = join(dir, 'pcb.ir.json');
  const pcb = PcbIRSchema.parse(JSON.parse(readFileSync(pcbPath, 'utf8')));
  const updatedPcb: PcbIR = { ...pcb, circuitSha256: circuitSha };
  writeFileSync(pcbPath, `${JSON.stringify(updatedPcb, null, 2)}\n`, 'utf8');
}

async function expectWorkflowError(
  fn: () => Promise<unknown>,
  expectedCode: WorkflowErrorCode,
): Promise<WorkflowError> {
  try {
    await fn();
    throw new Error(`Expected WorkflowError(${expectedCode}) but succeeded`);
  } catch (err) {
    expect(err).toBeInstanceOf(WorkflowError);
    const wfErr = err as WorkflowError;
    expect(wfErr.code).toBe(expectedCode);
    return wfErr;
  }
}

describe('@jlc/workflow unit suite', () => {
  it('covers all 6 WORKFLOW_ERROR_CODES and V1 guardrail enforcement', async () => {
    const observedCodes = new Set<WorkflowErrorCode>();

    // 1. WORKSPACE_NOT_INITIALIZED
    const emptyDir = createEmptyTempDir();
    const mgr = new WorkflowManager();
    const err1 = await expectWorkflowError(
      () => mgr.getStatus(emptyDir),
      'WORKSPACE_NOT_INITIALIZED',
    );
    observedCodes.add(err1.code);

    // 2. INVALID_IR_FILE (missing wish.yaml)
    const err2 = await expectWorkflowError(
      () => mgr.initProject(emptyDir),
      'INVALID_IR_FILE',
    );
    observedCodes.add(err2.code);

    // 3. GUARDRAIL_FAILED (V1 guardrails G001-G008)
    const dir = createTempWorkspaceFromBench();
    await mgr.initProject(dir);
    const specRaw = parseYaml(readFileSync(join(dir, 'spec.yaml'), 'utf8')) as Record<string, unknown>;
    const badSpec = {
      ...specRaw,
      board: { ...(specRaw.board as Record<string, unknown>), layers: 4 },
      maxVoltageV: 120,
      isAcMains: true,
      featureTags: ['rf_antenna'],
    };
    writeFileSync(join(dir, 'spec.yaml'), stringifyYaml(badSpec), 'utf8');
    const err3 = await expectWorkflowError(
      () => mgr.validateSpecStage(dir),
      'GUARDRAIL_FAILED',
    );
    observedCodes.add(err3.code);

    // 4. GATE_TRANSITION_DENIED (cannot resolve BOM or approve gate1 from INIT)
    const err4 = await expectWorkflowError(
      () => mgr.approveGate(dir, 'gate1'),
      'GATE_TRANSITION_DENIED',
    );
    observedCodes.add(err4.code);

    // 5. STAGE_EXECUTION_FAILED (failing mocked BOM client)
    const dirFail = createTempWorkspaceFromBench();
    const failingMgr = new WorkflowManager({
      libraryClient: {
        getSystemLibraryUuid: async () => {
          throw new Error('simulated bridge outage');
        },
        getDeviceByLcscId: async () => null,
        searchDevices: async () => [],
        getSymbolGeometry: async () => null,
        getFootprintGeometry: async () => null,
      },
    });
    await failingMgr.initProject(dirFail);
    await failingMgr.validateSpecStage(dirFail);
    const err5 = await expectWorkflowError(
      () => failingMgr.resolveBomStage(dirFail),
      'STAGE_EXECUTION_FAILED',
    );
    observedCodes.add(err5.code);

    // 6. UPSTREAM_HASH_INVALIDATED (strict sync or approveGate after upstream edit)
    const benchBom = await parseJsonFile(join(dirFail, 'bom.lock.json'), BomLockSchema);
    const okMgr = new WorkflowManager({
      libraryClient: buildMockLibraryClientFromBom(benchBom),
    });
    await okMgr.resolveBomStage(dirFail);
    await okMgr.approveGate(dirFail, 'gate1');
    // Tamper spec.yaml while at GATE1_APPROVED
    const validSpec = parseYaml(readFileSync(join(dirFail, 'spec.yaml'), 'utf8')) as Record<string, unknown>;
    writeFileSync(
      join(dirFail, 'spec.yaml'),
      stringifyYaml({ ...validSpec, title: 'Modified Spec Title' }),
      'utf8',
    );
    const err6 = await expectWorkflowError(
      () => syncAndValidateState(dirFail, { strict: true }),
      'UPSTREAM_HASH_INVALIDATED',
    );
    observedCodes.add(err6.code);

    expect([...observedCodes].sort()).toEqual([...WORKFLOW_ERROR_CODES].sort());
  });

  it('traverses all 11 WORKFLOW_STATES in --auto mode and cleans up internally created bridge', async () => {
    const dir = createTempWorkspaceFromBench();
    const benchBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);

    let disposedCount = 0;
    const mockBridge = {
      withSession: async (_opts: unknown, fn: (s: unknown) => Promise<unknown>) =>
        await fn({
          sessionId: 'mock-ses',
          renderId: 1,
          headless: true,
          path: '',
          runner: undefined,
          invoke: async () => ({
            projectInfo: { uuid: 'proj-1' },
            boards: [{ uuid: 'board-1' }],
            schematics: [{ uuid: 'sch-1' }],
            pages: [{ uuid: 'page-1' }],
            pcbs: [{ uuid: 'pcb-1' }],
          }),
        }),
      dispose: async () => {
        disposedCount += 1;
      },
    } as unknown as LcedaBridge;

    const mgr = new WorkflowManager({
      bridgeFactory: async () => mockBridge,
      libraryClient: buildMockLibraryClientFromBom(benchBom),
      schematicCompiler: createMockSchematicCompiler(),
      pcbCompiler: createMockPcbCompiler(),
    });

    await mgr.initProject(dir);
    await mgr.validateSpecStage(dir);
    const bomRes = await mgr.resolveBomStage(dir);
    updateDownstreamHashes(dir, bomRes.bomLock);

    const runRes = await mgr.runWorkflow(dir, { auto: true, approvedBy: 'ci-auto' });
    expect(runRes.pausedAtGate).toBeNull();
    expect(runRes.state.currentState).toBe('GATE3_APPROVED');
    expect(runRes.state.mode).toBe('auto');
    expect(disposedCount).toBe(1);

    // Check every single one of the 11 states was traversed and recorded
    const visitedStates = new Set<WorkflowState>([runRes.state.currentState]);
    for (const h of runRes.state.history) {
      visitedStates.add(h.from);
      visitedStates.add(h.to);
    }
    expect([...visitedStates].sort()).toEqual([...WORKFLOW_STATES].sort());

    // Verify persisted artifacts
    expect(runRes.state.projectArtifacts?.eprj3Dir).toBeTruthy();
    expect(existsSync(runRes.state.projectArtifacts!.manifestPath!)).toBe(true);
    expect(existsSync(runRes.state.projectArtifacts!.schematicPng!)).toBe(true);
    expect(existsSync(runRes.state.projectArtifacts!.gerberZip!)).toBe(true);
    expect(existsSync(runRes.state.projectArtifacts!.bomCsv!)).toBe(true);
    expect(existsSync(runRes.state.projectArtifacts!.cplCsv!)).toBe(true);
    expect(existsSync(runRes.state.projectArtifacts!.pcbTopPng!)).toBe(true);
    expect(existsSync(runRes.state.projectArtifacts!.pcbBottomPng!)).toBe(true);
    expect(existsSync(runRes.state.projectArtifacts!.deliveryReportMd!)).toBe(true);
    expect(existsSync(runRes.state.projectArtifacts!.deliveryReportJson!)).toBe(true);
  });

  it('pauses at Gate 1, Gate 2, and Gate 3 in interactive mode and resumes cleanly', async () => {
    const dir = createTempWorkspaceFromBench();
    const benchBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
    const mgr = new WorkflowManager({
      libraryClient: buildMockLibraryClientFromBom(benchBom),
      schematicCompiler: createMockSchematicCompiler(),
      pcbCompiler: createMockPcbCompiler(),
    });

    await mgr.initProject(dir);

    // Pause at Gate 1 (BOM_LOCKED)
    const p1 = await mgr.runWorkflow(dir, { auto: false });
    expect(p1.pausedAtGate).toBe('gate1');
    expect(p1.state.currentState).toBe('BOM_LOCKED');

    const freshBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
    updateDownstreamHashes(dir, freshBom);

    // Out-of-order Gate 2 must fail
    await expectWorkflowError(
      () => mgr.approveGate(dir, 'gate2'),
      'GATE_TRANSITION_DENIED',
    );
    await mgr.approveGate(dir, 'gate1', { approvedBy: 'alice' });

    // Pause at Gate 2 (SCH_VERIFIED)
    const p2 = await mgr.runWorkflow(dir, { auto: false });
    expect(p2.pausedAtGate).toBe('gate2');
    expect(p2.state.currentState).toBe('SCH_VERIFIED');

    await expectWorkflowError(
      () => mgr.approveGate(dir, 'gate3'),
      'GATE_TRANSITION_DENIED',
    );
    await mgr.approveGate(dir, 'gate2', { approvedBy: 'alice' });

    // Pause at Gate 3 (DELIVERED)
    const p3 = await mgr.runWorkflow(dir, { auto: false });
    expect(p3.pausedAtGate).toBe('gate3');
    expect(p3.state.currentState).toBe('DELIVERED');

    await mgr.approveGate(dir, 'gate3', { approvedBy: 'alice' });
    const done = await mgr.runWorkflow(dir, { auto: false });
    expect(done.pausedAtGate).toBeNull();
    expect(done.state.currentState).toBe('GATE3_APPROVED');
  });

  it('detects upstream SHA-256 edits across all 4 IR files both before and after gate approvals', async () => {
    const setupToGate3 = async (): Promise<{ dir: string; mgr: WorkflowManager }> => {
      const dir = createTempWorkspaceFromBench();
      const benchBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
      const mgr = new WorkflowManager({
        libraryClient: buildMockLibraryClientFromBom(benchBom),
        schematicCompiler: createMockSchematicCompiler(),
        pcbCompiler: createMockPcbCompiler(),
      });
      await mgr.initProject(dir);
      await mgr.validateSpecStage(dir);
      const bomRes = await mgr.resolveBomStage(dir);
      updateDownstreamHashes(dir, bomRes.bomLock);
      await mgr.runWorkflow(dir, { auto: true });
      return { dir, mgr };
    };

    // A1: Edit pcb.ir.json at DELIVERED (BEFORE gate3 approved)
    {
      const dir = createTempWorkspaceFromBench();
      const benchBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
      const mgr = new WorkflowManager({
        libraryClient: buildMockLibraryClientFromBom(benchBom),
        schematicCompiler: createMockSchematicCompiler(),
        pcbCompiler: createMockPcbCompiler(),
      });
      await mgr.initProject(dir);
      await mgr.validateSpecStage(dir);
      const bomRes = await mgr.resolveBomStage(dir);
      updateDownstreamHashes(dir, bomRes.bomLock);
      await mgr.approveGate(dir, 'gate1');
      await mgr.compileSchematicStage(dir);
      await mgr.approveGate(dir, 'gate2');
      await mgr.compilePcbStage(dir);

      const pcb = await parseJsonFile(join(dir, 'pcb.ir.json'), PcbIRSchema);
      pcb.board.cornerRadiusMm = 2;
      writeFileSync(join(dir, 'pcb.ir.json'), `${JSON.stringify(pcb, null, 2)}\n`, 'utf8');

      await expectWorkflowError(
        () => mgr.approveGate(dir, 'gate3'),
        'UPSTREAM_HASH_INVALIDATED',
      );
      const st = await readStateFile(dir);
      expect(st.currentState).toBe('GATE2_APPROVED');
      expect(st.gates.gate1).toBeDefined();
      expect(st.gates.gate2).toBeDefined();
    }

    // A2: Edit pcb.ir.json at GATE3_APPROVED (AFTER gate3 approved)
    {
      const { dir } = await setupToGate3();
      const pcb = await parseJsonFile(join(dir, 'pcb.ir.json'), PcbIRSchema);
      pcb.pours[0]!.clearanceFromEdgeMil = 14;
      writeFileSync(join(dir, 'pcb.ir.json'), `${JSON.stringify(pcb, null, 2)}\n`, 'utf8');

      const res = await syncAndValidateState(dir);
      expect(res.invalidatedGates).toEqual(['gate3']);
      expect(res.state.currentState).toBe('GATE2_APPROVED');
      expect(res.state.gates.gate1).toBeDefined();
      expect(res.state.gates.gate2).toBeDefined();
      expect(res.state.gates.gate3).toBeUndefined();
      // Idempotent on second sync
      const res2 = await syncAndValidateState(dir);
      expect(res2.reasons).toHaveLength(0);
    }

    // B1: Edit circuit.ir.json at SCH_VERIFIED (BEFORE gate2 approved)
    {
      const dir = createTempWorkspaceFromBench();
      const benchBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
      const mgr = new WorkflowManager({
        libraryClient: buildMockLibraryClientFromBom(benchBom),
        schematicCompiler: createMockSchematicCompiler(),
        pcbCompiler: createMockPcbCompiler(),
      });
      await mgr.initProject(dir);
      await mgr.validateSpecStage(dir);
      const bomRes = await mgr.resolveBomStage(dir);
      updateDownstreamHashes(dir, bomRes.bomLock);
      await mgr.approveGate(dir, 'gate1');
      await mgr.compileSchematicStage(dir);

      const circuit = await parseJsonFile(join(dir, 'circuit.ir.json'), CircuitIRSchema);
      circuit.blocks[0]!.name = 'USB-C Input Updated';
      writeFileSync(join(dir, 'circuit.ir.json'), `${JSON.stringify(circuit, null, 2)}\n`, 'utf8');

      await expectWorkflowError(
        () => mgr.approveGate(dir, 'gate2'),
        'UPSTREAM_HASH_INVALIDATED',
      );
      const st = await readStateFile(dir);
      expect(st.currentState).toBe('GATE1_APPROVED');
      expect(st.gates.gate1).toBeDefined();
    }

    // B2: Edit circuit.ir.json at GATE3_APPROVED (AFTER all gates approved)
    {
      const { dir } = await setupToGate3();
      const circuit = await parseJsonFile(join(dir, 'circuit.ir.json'), CircuitIRSchema);
      circuit.blocks[0]!.name = 'Modified Block';
      writeFileSync(join(dir, 'circuit.ir.json'), `${JSON.stringify(circuit, null, 2)}\n`, 'utf8');

      const res = await syncAndValidateState(dir);
      expect(res.invalidatedGates).toEqual(['gate2', 'gate3']);
      expect(res.state.currentState).toBe('GATE1_APPROVED');
      expect(res.state.gates.gate1).toBeDefined();
      expect(res.state.gates.gate2).toBeUndefined();
      expect(res.state.gates.gate3).toBeUndefined();
    }

    // C1: Edit bom.lock.json at BOM_LOCKED (BEFORE gate1 approved)
    {
      const dir = createTempWorkspaceFromBench();
      const benchBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
      const mgr = new WorkflowManager({
        libraryClient: buildMockLibraryClientFromBom(benchBom),
      });
      await mgr.initProject(dir);
      await mgr.validateSpecStage(dir);
      await mgr.resolveBomStage(dir);

      const bom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
      bom.parts[0]!.value = 'MODIFIED-TYPE-C';
      writeFileSync(join(dir, 'bom.lock.json'), `${JSON.stringify(bom, null, 2)}\n`, 'utf8');

      await expectWorkflowError(
        () => mgr.approveGate(dir, 'gate1'),
        'UPSTREAM_HASH_INVALIDATED',
      );
      const st = await readStateFile(dir);
      expect(st.currentState).toBe('BOM_LOCKED');
    }

    // C2: Edit bom.lock.json at GATE3_APPROVED (AFTER all gates approved)
    {
      const { dir } = await setupToGate3();
      const bom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
      bom.parts[0]!.value = 'MODIFIED-TYPE-C';
      writeFileSync(join(dir, 'bom.lock.json'), `${JSON.stringify(bom, null, 2)}\n`, 'utf8');

      const res = await syncAndValidateState(dir);
      expect(res.invalidatedGates).toEqual(['gate1', 'gate2', 'gate3']);
      expect(res.state.currentState).toBe('BOM_LOCKED');
    }

    // D1: Edit spec.yaml at BOM_LOCKED (BEFORE gate1 approved)
    {
      const dir = createTempWorkspaceFromBench();
      const benchBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
      const mgr = new WorkflowManager({
        libraryClient: buildMockLibraryClientFromBom(benchBom),
      });
      await mgr.initProject(dir);
      await mgr.validateSpecStage(dir);
      await mgr.resolveBomStage(dir);

      const spec = await parseYamlFile(join(dir, 'spec.yaml'), HardwareSpecSchema);
      writeFileSync(
        join(dir, 'spec.yaml'),
        stringifyYaml({ ...spec, title: 'Updated Before Gate 1' }),
        'utf8',
      );

      await expectWorkflowError(
        () => mgr.approveGate(dir, 'gate1'),
        'UPSTREAM_HASH_INVALIDATED',
      );
      const st = await readStateFile(dir);
      expect(st.currentState).toBe('SPEC_DRAFT');
    }

    // D2: Edit spec.yaml to fail guardrails at GATE3_APPROVED -> rolls back to INIT
    {
      const { dir } = await setupToGate3();
      const spec = await parseYamlFile(join(dir, 'spec.yaml'), HardwareSpecSchema);
      writeFileSync(
        join(dir, 'spec.yaml'),
        stringifyYaml({ ...spec, maxVoltageV: 60 }),
        'utf8',
      );

      const res = await syncAndValidateState(dir);
      expect(res.invalidatedGates).toEqual(['gate1', 'gate2', 'gate3']);
      expect(res.state.currentState).toBe('INIT');
    }
  });

  it('disposes internally created LcedaBridge even when a stage throws', async () => {
    const dir = createTempWorkspaceFromBench();
    let disposed = 0;
    const mockBridge = {
      withSession: async () => {
        throw new Error('session failure');
      },
      dispose: async () => {
        disposed += 1;
      },
    } as unknown as LcedaBridge;

    const mgr = new WorkflowManager({
      bridgeFactory: async () => mockBridge,
    });
    await mgr.initProject(dir);
    await mgr.validateSpecStage(dir);
    await expectWorkflowError(
      () => mgr.resolveBomStage(dir),
      'STAGE_EXECUTION_FAILED',
    );
    expect(disposed).toBe(1);
  });

  it('clears downstream gates, hashes, and artifacts when re-running stages from GATE3_APPROVED', async () => {
    const setupToGate3 = async (): Promise<{ dir: string; mgr: WorkflowManager }> => {
      const dir = createTempWorkspaceFromBench();
      const benchBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
      const mgr = new WorkflowManager({
        libraryClient: buildMockLibraryClientFromBom(benchBom),
        schematicCompiler: createMockSchematicCompiler(),
        pcbCompiler: createMockPcbCompiler(),
      });
      await mgr.initProject(dir);
      await mgr.validateSpecStage(dir);
      const bomRes = await mgr.resolveBomStage(dir);
      updateDownstreamHashes(dir, bomRes.bomLock);
      await mgr.runWorkflow(dir, { auto: true });
      return { dir, mgr };
    };

    // 1. Re-running compileSchematicStage from GATE3_APPROVED clears gate2/gate3/irHashes.pcb/PCB artifacts
    {
      const { dir, mgr } = await setupToGate3();
      const res = await mgr.compileSchematicStage(dir);
      expect(res.state.currentState).toBe('SCH_VERIFIED');
      expect(res.state.gates.gate1).toBeDefined();
      expect(res.state.gates.gate2).toBeUndefined();
      expect(res.state.gates.gate3).toBeUndefined();
      expect(res.state.irHashes.pcb).toBeUndefined();
      expect(res.state.irHashes.circuit).toBeDefined();
      expect(res.state.projectArtifacts?.eprj3Dir).toBeDefined();
      expect(res.state.projectArtifacts?.manifestPath).toBeDefined();
      expect(res.state.projectArtifacts?.schematicPng).toBeDefined();
      expect(res.state.projectArtifacts?.gerberZip).toBeUndefined();
      expect(res.state.projectArtifacts?.pcbTopPng).toBeUndefined();
      expect(res.state.projectArtifacts?.pcbBottomPng).toBeUndefined();
      expect(res.state.projectArtifacts?.deliveryReportJson).toBeUndefined();
    }

    // 2. Re-running compilePcbStage from GATE3_APPROVED clears gate3 while preserving gate1/gate2
    {
      const { dir, mgr } = await setupToGate3();
      const res = await mgr.compilePcbStage(dir);
      expect(res.state.currentState).toBe('DELIVERED');
      expect(res.state.gates.gate1).toBeDefined();
      expect(res.state.gates.gate2).toBeDefined();
      expect(res.state.gates.gate3).toBeUndefined();
      expect(res.state.projectArtifacts?.gerberZip).toBeDefined();
      expect(res.state.projectArtifacts?.pcbTopPng).toBeDefined();
    }

    // 3. Re-running validateSpecStage from GATE3_APPROVED clears gates, downstream hashes, and artifacts
    {
      const { dir, mgr } = await setupToGate3();
      const res = await mgr.validateSpecStage(dir);
      expect(res.currentState).toBe('SPEC_DRAFT');
      expect(res.gates).toEqual({});
      expect(res.irHashes.spec).toBeDefined();
      expect(res.irHashes.bom).toBeUndefined();
      expect(res.irHashes.circuit).toBeUndefined();
      expect(res.irHashes.pcb).toBeUndefined();
      expect(res.projectArtifacts).toBeUndefined();
    }
  });
});
