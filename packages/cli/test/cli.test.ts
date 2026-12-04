import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BomLock, CircuitIR } from '@jlc/ir';
import { parseJsonFile, CircuitIRSchema, sha256String } from '@jlc/ir';
import {
  WorkflowError,
  WorkflowManager,
  readStateFile,
  type WorkflowState,
  type WorkflowStateFile,
} from '@jlc/workflow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLI_HELP_TEXT, runCli, type CliIO } from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

const tempDirs: string[] = [];

function createTempDir(prefix = 'jlc-cli-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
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

function createIoCapture(): {
  io: CliIO;
  stdoutLines: string[];
  stderrLines: string[];
  stdoutText: () => string;
  stderrText: () => string;
} {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  return {
    io: {
      stdout: (msg: string) => stdoutLines.push(msg),
      stderr: (msg: string) => stderrLines.push(msg),
    },
    stdoutLines,
    stderrLines,
    stdoutText: () => stdoutLines.join('\n'),
    stderrText: () => stderrLines.join('\n'),
  };
}

function makeState(
  projectDir: string,
  currentState: WorkflowState,
  overrides: Partial<WorkflowStateFile> = {},
): WorkflowStateFile {
  return {
    schemaVersion: '1.0.0',
    projectName: 'sample-proj',
    projectDir,
    currentState,
    mode: 'interactive',
    updatedAt: '2026-01-01T00:00:00.000Z',
    irHashes: {},
    gates: {},
    history: [],
    ...overrides,
  };
}

function createValidMinimalEprj3Dir(projectName = 'audit-ok'): string {
  const dir = createTempDir('jlc-cli-eprj3-');
  const manifest = {
    name: projectName,
    format: 'folder',
    profile: {
      boards: {},
      schematics: {},
      sheets: {},
      pcbs: {},
      panels: {},
    },
  };
  writeFileSync(
    join(dir, `${projectName}.eprj3`),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );
  return dir;
}

function createFailingEprj3Dir(projectName = 'audit-fail'): string {
  const dir = createTempDir('jlc-cli-eprj3-bad-');
  const manifest = {
    name: projectName,
    format: 'folder',
    profile: {
      boards: {},
      schematics: {
        sch1: { name: 'Schematic1', uuid: 'sch-uuid-1' },
      },
      sheets: {
        sheet1: { schematic_uuid: 'sch-uuid-1', title: 'Page1' },
      },
      pcbs: {},
      panels: {},
    },
  };
  writeFileSync(
    join(dir, `${projectName}.eprj3`),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );
  // Referenced sch/Schematic1/Schematic1.ecfg and Page1.esch2 are intentionally missing (FMT002)
  return dir;
}

function createMockWorkflowManager(projectDir: string) {
  const initProject = vi.fn(async () => makeState(projectDir, 'INIT'));
  const validateSpecStage = vi.fn(async () =>
    makeState(projectDir, 'SPEC_DRAFT'),
  );
  const resolveBomStage = vi.fn(async () => ({
    state: makeState(projectDir, 'BOM_LOCKED'),
    bomLock: {
      schemaVersion: '1.0.0',
      projectName: 'sample-proj',
      specSha256: 'a'.repeat(64),
      generatedAt: '2026-01-01T00:00:00.000Z',
      parts: [],
    } as BomLock,
  }));
  const getStatus = vi.fn(async () => ({
    state: makeState(projectDir, 'BOM_LOCKED'),
    invalidatedGates: [],
    reasons: [],
  }));
  const approveGate = vi.fn(
    async (
      _dir: string,
      gate: 'gate1' | 'gate2' | 'gate3',
      _options?: { approvedBy?: string; mode?: 'human' | 'auto' },
    ) => {
      const nextState: WorkflowState =
        gate === 'gate1'
          ? 'GATE1_APPROVED'
          : gate === 'gate2'
            ? 'GATE2_APPROVED'
            : 'GATE3_APPROVED';
      return makeState(projectDir, nextState);
    },
  );
  const compileSchematicStage = vi.fn(async () => ({
    state: makeState(projectDir, 'SCH_VERIFIED', {
      projectArtifacts: {
        eprj3Dir: join(projectDir, 'out', 'sample-proj.eprj3'),
        manifestPath: join(
          projectDir,
          'out',
          'sample-proj.eprj3',
          'sample-proj.eprj3',
        ),
        schematicPng: join(projectDir, 'out', 'sample-proj-schematic.png'),
      },
    }),
    result: { roundsUsed: 1 } as never,
  }));
  const compilePcbStage = vi.fn(async () => ({
    state: makeState(projectDir, 'DELIVERED', {
      projectArtifacts: {
        gerberZip: join(projectDir, 'out', 'Gerber.zip'),
        bomCsv: join(projectDir, 'out', 'BOM.csv'),
        cplCsv: join(projectDir, 'out', 'CPL.csv'),
        pcbTopPng: join(projectDir, 'out', 'sample-proj-top.png'),
        pcbBottomPng: join(projectDir, 'out', 'sample-proj-bottom.png'),
      },
    }),
    result: { roundsUsed: 2, unroutedRatlines: 0 } as never,
  }));
  const runWorkflow = vi.fn(
    async (_dir: string, options?: { auto?: boolean }) => ({
      pausedAtGate: options?.auto ? null : ('gate1' as const),
      state: makeState(
        projectDir,
        options?.auto ? 'GATE3_APPROVED' : 'BOM_LOCKED',
      ),
    }),
  );

  const manager = {
    initProject,
    validateSpecStage,
    resolveBomStage,
    getStatus,
    approveGate,
    compileSchematicStage,
    compilePcbStage,
    runWorkflow,
  } as unknown as WorkflowManager;

  return {
    manager,
    mocks: {
      initProject,
      validateSpecStage,
      resolveBomStage,
      getStatus,
      approveGate,
      compileSchematicStage,
      compilePcbStage,
      runWorkflow,
    },
  };
}

describe('@jlc/cli runCli', () => {
  it('supports --help and -h in both human and --json modes', async () => {
    const plain = createIoCapture();
    const code1 = await runCli(['--help'], plain.io);
    expect(code1).toBe(0);
    expect(plain.stdoutText()).toBe(CLI_HELP_TEXT);
    expect(plain.stderrLines).toHaveLength(0);

    const jsonCap = createIoCapture();
    const code2 = await runCli(['-h', '--json'], jsonCap.io);
    expect(code2).toBe(0);
    const parsed = JSON.parse(jsonCap.stdoutText());
    expect(parsed).toEqual({
      ok: true,
      command: 'help',
      help: CLI_HELP_TEXT,
    });
    expect(jsonCap.stderrLines).toHaveLength(0);
  });

  it('returns exit 1 and JSON error envelope on empty argv, unknown command, or invalid flags', async () => {
    const emptyCap = createIoCapture();
    expect(await runCli(['--json'], emptyCap.io)).toBe(1);
    expect(emptyCap.stdoutLines).toHaveLength(0);
    expect(JSON.parse(emptyCap.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_USAGE' },
    });

    const unknownCmd = createIoCapture();
    expect(await runCli(['bogus', '--json'], unknownCmd.io)).toBe(1);
    expect(unknownCmd.stdoutLines).toHaveLength(0);
    expect(JSON.parse(unknownCmd.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_USAGE' },
    });

    const badFlag = createIoCapture();
    expect(await runCli(['spec', '/tmp/x', '--unknown', '--json'], badFlag.io)).toBe(1);
    expect(JSON.parse(badFlag.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_USAGE' },
    });
  });

  it('init validates existing wish.yaml, creates wish.yaml with --title/--prompt, and fails when missing', async () => {
    // 1. Existing wish.yaml (real WorkflowManager)
    const existingDir = createTempDir('jlc-cli-init-exist-');
    writeFileSync(
      join(existingDir, 'wish.yaml'),
      readFileSync(join(BENCH_DIR, 'wish.yaml'), 'utf8'),
      'utf8',
    );
    const realManager = new WorkflowManager();
    const existCap = createIoCapture();
    const existCode = await runCli(
      ['init', existingDir, '--json'],
      existCap.io,
      { workflowManager: realManager },
    );
    expect(existCode).toBe(0);
    const existJson = JSON.parse(existCap.stdoutText());
    expect(existJson.ok).toBe(true);
    expect(existJson.command).toBe('init');
    expect(existJson.state.currentState).toBe('INIT');
    expect((await readStateFile(existingDir)).projectName).toBe('bench-01-usbc-ldo');

    // 2. Create wish.yaml via --title, --prompt, --name
    const newDir = createTempDir('jlc-cli-init-new-');
    const newCap = createIoCapture();
    const newCode = await runCli(
      [
        'init',
        newDir,
        '--title',
        'Test 5V Regulator',
        '--prompt',
        'Build a simple 5V to 3.3V LDO board',
        '--name',
        'test-5v-reg',
        '--json',
      ],
      newCap.io,
      { workflowManager: realManager },
    );
    expect(newCode).toBe(0);
    expect(existsSync(join(newDir, 'wish.yaml'))).toBe(true);
    const newJson = JSON.parse(newCap.stdoutText());
    expect(newJson.ok).toBe(true);
    expect(newJson.state.projectName).toBe('test-5v-reg');
    expect(newJson.state.currentState).toBe('INIT');

    // 3. Missing wish.yaml without --title/--prompt -> exit 1
    const missingDir = createTempDir('jlc-cli-init-miss-');
    const missCap = createIoCapture();
    const missCode = await runCli(
      ['init', missingDir, '--json'],
      missCap.io,
      { workflowManager: realManager },
    );
    expect(missCode).toBe(1);
    expect(missCap.stdoutLines).toHaveLength(0);
    expect(JSON.parse(missCap.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_IR_FILE' },
    });

    // 4. Partial --title without --prompt -> exit 1 INVALID_USAGE
    const partialCap = createIoCapture();
    expect(
      await runCli(
        ['init', missingDir, '--title', 'Only Title', '--json'],
        partialCap.io,
        { workflowManager: realManager },
      ),
    ).toBe(1);
    expect(JSON.parse(partialCap.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_USAGE' },
    });
  });

  it('spec validates spec stage and surfaces WorkflowError on failure', async () => {
    const dir = createTempDir('jlc-cli-spec-');
    const { manager, mocks } = createMockWorkflowManager(dir);

    const okCap = createIoCapture();
    expect(
      await runCli(['spec', dir, '--json'], okCap.io, {
        workflowManager: manager,
      }),
    ).toBe(0);
    expect(mocks.validateSpecStage).toHaveBeenCalledWith(dir);
    expect(JSON.parse(okCap.stdoutText())).toMatchObject({
      ok: true,
      command: 'spec',
      state: { currentState: 'SPEC_DRAFT' },
    });

    mocks.validateSpecStage.mockRejectedValueOnce(
      new WorkflowError('GUARDRAIL_FAILED', 'G001: 4 layers unsupported', {
        code: 'G001',
      }),
    );
    const errCap = createIoCapture();
    expect(
      await runCli(['spec', dir, '--json'], errCap.io, {
        workflowManager: manager,
      }),
    ).toBe(1);
    expect(errCap.stdoutLines).toHaveLength(0);
    expect(JSON.parse(errCap.stderrText())).toEqual({
      ok: false,
      error: {
        code: 'GUARDRAIL_FAILED',
        message: 'G001: 4 layers unsupported',
        details: { code: 'G001' },
      },
    });
  });

  it('bom resolve invokes resolveBomStage and emits JSON envelope', async () => {
    const dir = createTempDir('jlc-cli-bom-');
    const { manager, mocks } = createMockWorkflowManager(dir);

    const cap = createIoCapture();
    expect(
      await runCli(['bom', 'resolve', dir, '--json'], cap.io, {
        workflowManager: manager,
      }),
    ).toBe(0);
    expect(mocks.resolveBomStage).toHaveBeenCalledWith(dir);
    expect(JSON.parse(cap.stdoutText())).toMatchObject({
      ok: true,
      command: 'bom resolve',
      partCount: 0,
      state: { currentState: 'BOM_LOCKED' },
    });
  });

  it('gate status and gate approve <1|2|3> [--by] handle all gate variants and errors', async () => {
    const dir = createTempDir('jlc-cli-gate-');
    const { manager, mocks } = createMockWorkflowManager(dir);

    const statusCap = createIoCapture();
    expect(
      await runCli(['gate', 'status', dir, '--json'], statusCap.io, {
        workflowManager: manager,
      }),
    ).toBe(0);
    expect(mocks.getStatus).toHaveBeenCalledWith(dir);
    expect(JSON.parse(statusCap.stdoutText())).toMatchObject({
      ok: true,
      command: 'gate status',
      invalidatedGates: [],
      reasons: [],
      state: { currentState: 'BOM_LOCKED' },
    });

    for (const [arg, expectedGate] of [
      ['1', 'gate1'],
      ['gate1', 'gate1'],
      ['2', 'gate2'],
      ['gate2', 'gate2'],
      ['3', 'gate3'],
      ['gate3', 'gate3'],
    ] as const) {
      const approveCap = createIoCapture();
      expect(
        await runCli(
          ['gate', 'approve', arg, dir, '--by', 'reviewer', '--json'],
          approveCap.io,
          { workflowManager: manager },
        ),
      ).toBe(0);
      expect(mocks.approveGate).toHaveBeenLastCalledWith(dir, expectedGate, {
        approvedBy: 'reviewer',
      });
      expect(JSON.parse(approveCap.stdoutText())).toMatchObject({
        ok: true,
        command: 'gate approve',
        gate: expectedGate,
      });
    }

    const badGateCap = createIoCapture();
    expect(
      await runCli(['gate', 'approve', '9', dir, '--json'], badGateCap.io, {
        workflowManager: manager,
      }),
    ).toBe(1);
    expect(JSON.parse(badGateCap.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_USAGE' },
    });

    mocks.approveGate.mockRejectedValueOnce(
      new WorkflowError('GATE_TRANSITION_DENIED', 'Out of order'),
    );
    const deniedCap = createIoCapture();
    expect(
      await runCli(['gate', 'approve', '2', dir, '--json'], deniedCap.io, {
        workflowManager: manager,
      }),
    ).toBe(1);
    expect(JSON.parse(deniedCap.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'GATE_TRANSITION_DENIED', message: 'Out of order' },
    });
  });

  it('sch compile and pcb compile invoke compiler stages and emit artifacts', async () => {
    const dir = createTempDir('jlc-cli-compile-');
    const { manager, mocks } = createMockWorkflowManager(dir);

    const schCap = createIoCapture();
    expect(
      await runCli(['sch', 'compile', dir, '--json'], schCap.io, {
        workflowManager: manager,
      }),
    ).toBe(0);
    expect(mocks.compileSchematicStage).toHaveBeenCalledWith(dir);
    expect(JSON.parse(schCap.stdoutText())).toMatchObject({
      ok: true,
      command: 'sch compile',
      roundsUsed: 1,
      state: { currentState: 'SCH_VERIFIED' },
    });

    const pcbCap = createIoCapture();
    expect(
      await runCli(['pcb', 'compile', dir, '--json'], pcbCap.io, {
        workflowManager: manager,
      }),
    ).toBe(0);
    expect(mocks.compilePcbStage).toHaveBeenCalledWith(dir);
    expect(JSON.parse(pcbCap.stdoutText())).toMatchObject({
      ok: true,
      command: 'pcb compile',
      roundsUsed: 2,
      unroutedRatlines: 0,
      state: { currentState: 'DELIVERED' },
    });
  });

  it('run supports interactive pause and --auto resume', async () => {
    const dir = createTempDir('jlc-cli-run-');
    const { manager, mocks } = createMockWorkflowManager(dir);

    const interactiveCap = createIoCapture();
    expect(
      await runCli(['run', dir, '--json'], interactiveCap.io, {
        workflowManager: manager,
      }),
    ).toBe(0);
    expect(mocks.runWorkflow).toHaveBeenCalledWith(dir, { auto: false });
    expect(JSON.parse(interactiveCap.stdoutText())).toMatchObject({
      ok: true,
      command: 'run',
      pausedAtGate: 'gate1',
      state: { currentState: 'BOM_LOCKED' },
    });

    const autoCap = createIoCapture();
    expect(
      await runCli(['run', dir, '--auto', '--json'], autoCap.io, {
        workflowManager: manager,
      }),
    ).toBe(0);
    expect(mocks.runWorkflow).toHaveBeenCalledWith(dir, { auto: true });
    expect(JSON.parse(autoCap.stdoutText())).toMatchObject({
      ok: true,
      command: 'run',
      pausedAtGate: null,
      state: { currentState: 'GATE3_APPROVED' },
    });
  });

  it('audit runs real loadEprj3Project + runAllOfflineGates and handles pass, gate fail, circuit mismatch, and missing dir', async () => {
    const validEprj3 = createValidMinimalEprj3Dir();
    const passCap = createIoCapture();
    expect(await runCli(['audit', validEprj3, '--json'], passCap.io)).toBe(0);
    expect(passCap.stderrLines).toHaveLength(0);
    const passJson = JSON.parse(passCap.stdoutText());
    expect(passJson.ok).toBe(true);
    expect(passJson.command).toBe('audit');
    expect(Array.isArray(passJson.gates)).toBe(true);
    expect(passJson.netlistAudit.ok).toBe(true);

    // Human-readable pass check
    const humanCap = createIoCapture();
    expect(await runCli(['audit', validEprj3], humanCap.io)).toBe(0);
    expect(humanCap.stdoutText()).toContain('Audit PASSED');

    // Failing .eprj3 fixture (missing referenced schematic files -> FMT002)
    const failingEprj3 = createFailingEprj3Dir();
    const failCap = createIoCapture();
    expect(await runCli(['audit', failingEprj3, '--json'], failCap.io)).toBe(1);
    expect(failCap.stdoutLines).toHaveLength(0);
    const failJson = JSON.parse(failCap.stderrText());
    expect(failJson.ok).toBe(false);
    expect(failJson.error.code).toBe('AUDIT_FAILED');
    expect(failJson.error.details.gates[0].ok).toBe(false);

    // Passing .eprj3 paired with non-matching CircuitIR (--circuit) -> netlistAudit fails -> exit 1
    const benchCircuit = await parseJsonFile(
      join(BENCH_DIR, 'circuit.ir.json'),
      CircuitIRSchema,
    );
    const circuitTmpDir = createTempDir('jlc-cli-circuit-');
    const circuitFile = join(circuitTmpDir, 'circuit.ir.json');
    const minimalCircuit: CircuitIR = {
      ...benchCircuit,
      bomSha256: sha256String('test'),
    };
    writeFileSync(circuitFile, JSON.stringify(minimalCircuit), 'utf8');
    const mismatchCap = createIoCapture();
    expect(
      await runCli(
        ['audit', validEprj3, '--circuit', circuitFile, '--json'],
        mismatchCap.io,
      ),
    ).toBe(1);
    const mismatchJson = JSON.parse(mismatchCap.stderrText());
    expect(mismatchJson.ok).toBe(false);
    expect(mismatchJson.error.code).toBe('AUDIT_FAILED');
    expect(mismatchJson.error.details.netlistAudit.ok).toBe(false);

    // Non-existent .eprj3 dir -> exit 1
    const missingCap = createIoCapture();
    expect(
      await runCli(
        ['audit', join(circuitTmpDir, 'does-not-exist.eprj3'), '--json'],
        missingCap.io,
      ),
    ).toBe(1);
    expect(JSON.parse(missingCap.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_IR_FILE' },
    });

    // Non-directory file path passed as .eprj3 dir -> exit 1 cleanly
    const notDirCap = createIoCapture();
    expect(
      await runCli(['audit', circuitFile, '--json'], notDirCap.io),
    ).toBe(1);
    expect(notDirCap.stdoutLines).toHaveLength(0);
    expect(JSON.parse(notDirCap.stderrText())).toMatchObject({
      ok: false,
      error: { code: 'INVALID_IR_FILE' },
    });
  });

  it('emits clean human-readable output on success and error when --json is omitted', async () => {
    const dir = createTempDir('jlc-cli-human-');
    const { manager, mocks } = createMockWorkflowManager(dir);

    const okCap = createIoCapture();
    expect(
      await runCli(['gate', 'status', dir], okCap.io, {
        workflowManager: manager,
      }),
    ).toBe(0);
    expect(okCap.stdoutText()).toContain('state=BOM_LOCKED');
    expect(okCap.stderrLines).toHaveLength(0);

    mocks.getStatus.mockRejectedValueOnce(
      new WorkflowError('WORKSPACE_NOT_INITIALIZED', 'No state.json'),
    );
    const errCap = createIoCapture();
    expect(
      await runCli(['gate', 'status', dir], errCap.io, {
        workflowManager: manager,
      }),
    ).toBe(1);
    expect(errCap.stdoutLines).toHaveLength(0);
    expect(errCap.stderrText()).toContain('[WORKSPACE_NOT_INITIALIZED] No state.json');
  });
});
