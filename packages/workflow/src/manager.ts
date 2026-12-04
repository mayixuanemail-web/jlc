import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  LcedaBridge,
  listProjectDocuments,
  type ManagedSession,
  type ProjectDocumentsSnapshot,
} from '@jlc/bridge';
import {
  createBridgeLibraryClient,
  resolveBomFromSpec,
  type LiveLibraryClient,
} from '@jlc/catalog';
import {
  compilePcb,
  compileSchematic,
  type CompilePcbResult,
  type CompileSchematicResult,
} from '@jlc/compiler';
import {
  BomLockSchema,
  CircuitIRSchema,
  HardwareSpecSchema,
  PcbIRSchema,
  WishInputSchema,
  evaluateV1Guardrails,
  parseJsonFile,
  parseYamlFile,
  sha256CanonicalJson,
  validateCircuitAgainstBom,
  validatePcbAgainstCircuit,
  type BomLock,
  type CircuitIR,
  type HardwareSpec,
  type PcbIR,
  type WishInput,
} from '@jlc/ir';
import { stringify as stringifyYaml } from 'yaml';
import { WorkflowError } from './errors.js';
import {
  WORKFLOW_FILES,
  getStateIndex,
  isAtLeastState,
  retainSchematicArtifactsOnly,
  syncAndValidateState,
  writeStateFile,
  type GateName,
  type SyncAndValidateResult,
  type WorkflowStateFile,
} from './state.js';

export interface WorkflowManagerDeps {
  bridgeFactory?: () => Promise<LcedaBridge>;
  bridge?: LcedaBridge;
  libraryClient?: LiveLibraryClient;
  schematicCompiler?: typeof compileSchematic;
  pcbCompiler?: typeof compilePcb;
}

export interface ResolveBomStageOptions {
  bridge?: LcedaBridge;
  libraryClient?: LiveLibraryClient;
  catalogPath?: string;
  allowDiscontinued?: boolean;
}

export interface ApproveGateOptions {
  approvedBy?: string;
  mode?: 'human' | 'auto';
}

export interface CompileSchematicStageOptions {
  bridge?: LcedaBridge;
  maxRepairRounds?: number;
  drawBlockFrames?: boolean;
  pngWidthPx?: number;
}

export interface CompilePcbStageOptions {
  bridge?: LcedaBridge;
  maxRepairRounds?: number;
  routingTimeoutMs?: number;
  pngSettleMs?: number;
}

export interface RunWorkflowOptions {
  auto?: boolean;
  approvedBy?: string;
  bridge?: LcedaBridge;
  libraryClient?: LiveLibraryClient;
  catalogPath?: string;
  allowDiscontinued?: boolean;
  maxRepairRounds?: number;
  routingTimeoutMs?: number;
  pngSettleMs?: number;
}

export interface RunWorkflowResult {
  pausedAtGate: GateName | null;
  state: WorkflowStateFile;
  bomLock?: BomLock;
  schematicResult?: CompileSchematicResult;
  pcbResult?: CompilePcbResult;
}

function createDummySessionForMockedCompiler(): ManagedSession {
  return {
    sessionId: 'mock-session',
    renderId: -1,
    headless: true,
    path: '',
    runner: undefined as unknown as ManagedSession['runner'],
    invoke: async () => {
      throw new WorkflowError(
        'STAGE_EXECUTION_FAILED',
        'Mocked compiler session does not support raw session.invoke()',
      );
    },
  };
}

function resolveManifestInDir(dir: string, preferredFileName?: string): string {
  if (preferredFileName) {
    const candidate = join(dir, preferredFileName);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  const entries = readdirSync(dir, { withFileTypes: true });
  const found = entries.find((e) => e.isFile() && e.name.endsWith('.eprj3'));
  if (!found) {
    throw new WorkflowError(
      'STAGE_EXECUTION_FAILED',
      `No .eprj3 manifest file found inside ${dir}`,
      { dir },
    );
  }
  return join(dir, found.name);
}

function isSameOrSubPath(candidate: string, parent: string): boolean {
  const c = resolve(candidate);
  const p = resolve(parent);
  return c === p || c.startsWith(`${p}/`);
}

async function discoverOpenedProjectDocuments(
  session: ManagedSession,
  manifestPath: string,
): Promise<{
  projectUuid: string;
  schematicUuid: string;
  pcbUuid: string;
  snapshot: ProjectDocumentsSnapshot;
}> {
  let snapshot = await listProjectDocuments(session);
  let projectUuid =
    typeof snapshot.projectInfo?.uuid === 'string'
      ? snapshot.projectInfo.uuid
      : '';
  let schematicUuid = snapshot.schematics[0]?.uuid ?? '';
  let pcbUuid = snapshot.pcbs[0]?.uuid ?? '';

  if (!projectUuid || !schematicUuid || !pcbUuid) {
    // Allow lceda-pro project loader to settle if open --path is still initializing
    for (let attempt = 0; attempt < 10; attempt++) {
      await session.invoke(
        `await new Promise(r => eda.sys_Timer.setTimeoutTimer('wf-wait-' + Math.random(), 500, r));`,
      );
      snapshot = await listProjectDocuments(session);
      projectUuid =
        typeof snapshot.projectInfo?.uuid === 'string'
          ? snapshot.projectInfo.uuid
          : '';
      schematicUuid = snapshot.schematics[0]?.uuid ?? '';
      pcbUuid = snapshot.pcbs[0]?.uuid ?? '';
      if (projectUuid && schematicUuid && pcbUuid) {
        break;
      }
    }
  }

  if (!projectUuid || !schematicUuid || !pcbUuid) {
    throw new WorkflowError(
      'STAGE_EXECUTION_FAILED',
      `Failed to discover opened .eprj3 project documents from "${manifestPath}" (projectUuid=${projectUuid || 'missing'}, schematicUuid=${schematicUuid || 'missing'}, pcbUuid=${pcbUuid || 'missing'})`,
      {
        manifestPath,
        projectInfo: snapshot.projectInfo,
        schematics: snapshot.schematics,
        pcbs: snapshot.pcbs,
      },
    );
  }

  return { projectUuid, schematicUuid, pcbUuid, snapshot };
}

/**
 * Orchestrates the 3-gate hardware wish workflow (`INIT` -> `GATE3_APPROVED`),
 * enforcing V1 guardrails, upstream SHA-256 locks, and persistent `.eprj3` handoff.
 */
export class WorkflowManager {
  private readonly deps: WorkflowManagerDeps;

  constructor(deps: WorkflowManagerDeps = {}) {
    this.deps = deps;
  }

  private async createBridge(): Promise<LcedaBridge> {
    if (this.deps.bridgeFactory) {
      return await this.deps.bridgeFactory();
    }
    return await LcedaBridge.create({ allowedModes: ['HALF_OFFLINE'] });
  }

  private async withManagedBridge<T>(
    overrideBridge: LcedaBridge | undefined,
    fn: (bridge: LcedaBridge) => Promise<T>,
  ): Promise<T> {
    const existing = overrideBridge ?? this.deps.bridge;
    if (existing) {
      return await fn(existing);
    }
    const created = await this.createBridge();
    try {
      return await fn(created);
    } finally {
      await created.dispose();
    }
  }

  /** Initialize `<dir>/state.json` at `'INIT'` after validating `wish.yaml` (or writing `wishOverride`). */
  async initProject(
    dir: string,
    wishOverride?: WishInput,
  ): Promise<WorkflowStateFile> {
    const rootDir = resolve(dir);
    mkdirSync(rootDir, { recursive: true });
    const wishPath = join(rootDir, WORKFLOW_FILES.wish);

    let wish: WishInput;
    if (wishOverride !== undefined) {
      try {
        wish = WishInputSchema.parse(wishOverride);
      } catch (err) {
        throw new WorkflowError(
          'INVALID_IR_FILE',
          `Provided wish input failed schema validation: ${err instanceof Error ? err.message : String(err)}`,
          { projectDir: rootDir },
          err,
        );
      }
      await writeFile(wishPath, stringifyYaml(wish), 'utf8');
    } else {
      if (!existsSync(wishPath)) {
        throw new WorkflowError(
          'INVALID_IR_FILE',
          `Missing ${wishPath} and no wish override was provided`,
          { projectDir: rootDir, wishPath },
        );
      }
      try {
        wish = await parseYamlFile(wishPath, WishInputSchema);
      } catch (err) {
        throw new WorkflowError(
          'INVALID_IR_FILE',
          `Invalid wish.yaml in ${rootDir}: ${err instanceof Error ? err.message : String(err)}`,
          { projectDir: rootDir, wishPath },
          err,
        );
      }
    }

    const now = new Date().toISOString();
    const state: WorkflowStateFile = {
      schemaVersion: '1.0.0',
      projectName: wish.projectName,
      projectDir: rootDir,
      currentState: 'INIT',
      mode: 'interactive',
      updatedAt: now,
      irHashes: {
        wish: sha256CanonicalJson(wish),
      },
      gates: {},
      history: [
        {
          timestamp: now,
          from: 'INIT',
          to: 'INIT',
          reason: 'Initialized workflow workspace from wish.yaml',
        },
      ],
    };

    await writeStateFile(rootDir, state);
    return state;
  }

  /** Synchronize IR SHA-256 digests and return current workflow status & any invalidations. */
  async getStatus(dir: string): Promise<SyncAndValidateResult> {
    return await syncAndValidateState(dir);
  }

  /** Validate `spec.yaml` against `HardwareSpecSchema` and V1 guardrails (`G001–G008`). */
  async validateSpecStage(dir: string): Promise<WorkflowStateFile> {
    const rootDir = resolve(dir);
    const synced = await syncAndValidateState(rootDir);
    const state = synced.state;

    const specPath = join(rootDir, WORKFLOW_FILES.spec);
    if (!existsSync(specPath)) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Missing spec.yaml in ${rootDir}`,
        { projectDir: rootDir, specPath },
      );
    }

    let spec: HardwareSpec;
    try {
      spec = await parseYamlFile(specPath, HardwareSpecSchema);
    } catch (err) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Invalid spec.yaml in ${rootDir}: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, specPath },
        err,
      );
    }

    const guardrails = evaluateV1Guardrails(spec);
    if (!guardrails.ok) {
      throw new WorkflowError(
        'GUARDRAIL_FAILED',
        `V1 guardrail check failed: ${guardrails.errors.map((e) => `${e.code}: ${e.message}`).join('; ')}`,
        {
          projectDir: rootDir,
          errors: guardrails.errors,
          warnings: guardrails.warnings,
        },
      );
    }

    const specHash = sha256CanonicalJson(spec);
    const now = new Date().toISOString();
    const prevState = state.currentState;
    const isLaterState = getStateIndex(prevState) > getStateIndex('SPEC_DRAFT');

    const nextIrHashes: WorkflowStateFile['irHashes'] = {
      ...state.irHashes,
      spec: specHash,
    };
    if (isLaterState) {
      delete nextIrHashes.bom;
      delete nextIrHashes.circuit;
      delete nextIrHashes.pcb;
    }

    const updated: WorkflowStateFile = {
      ...state,
      projectName: spec.projectName,
      currentState: 'SPEC_DRAFT',
      updatedAt: now,
      irHashes: nextIrHashes,
      gates: isLaterState ? {} : state.gates,
      history:
        prevState !== 'SPEC_DRAFT' || state.irHashes.spec !== specHash
          ? [
              ...state.history,
              {
                timestamp: now,
                from: prevState,
                to: 'SPEC_DRAFT',
                reason: 'Validated spec.yaml and V1 guardrails',
              },
            ]
          : state.history,
    };
    if (isLaterState) {
      delete updated.projectArtifacts;
    }

    await writeStateFile(rootDir, updated);
    return updated;
  }

  /** Resolve BOM parts against Golden Catalog + live LCSC and write `bom.lock.json`. */
  async resolveBomStage(
    dir: string,
    options?: ResolveBomStageOptions,
  ): Promise<{ state: WorkflowStateFile; bomLock: BomLock }> {
    const rootDir = resolve(dir);
    const synced = await syncAndValidateState(rootDir);
    const state = synced.state;

    if (!isAtLeastState(state.currentState, 'SPEC_DRAFT')) {
      throw new WorkflowError(
        'GATE_TRANSITION_DENIED',
        `Cannot resolve BOM while in state "${state.currentState}"; run spec validation first`,
        { projectDir: rootDir, currentState: state.currentState },
      );
    }

    const specPath = join(rootDir, WORKFLOW_FILES.spec);
    let spec: HardwareSpec;
    try {
      spec = await parseYamlFile(specPath, HardwareSpecSchema);
    } catch (err) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Invalid spec.yaml in ${rootDir}: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, specPath },
        err,
      );
    }

    const guardrails = evaluateV1Guardrails(spec);
    if (!guardrails.ok) {
      throw new WorkflowError(
        'GUARDRAIL_FAILED',
        `V1 guardrail check failed: ${guardrails.errors.map((e) => `${e.code}: ${e.message}`).join('; ')}`,
        { projectDir: rootDir, errors: guardrails.errors },
      );
    }

    const injectedClient = options?.libraryClient ?? this.deps.libraryClient;
    let resolvedBomLock: BomLock;

    try {
      if (injectedClient) {
        const res = await resolveBomFromSpec(injectedClient, spec, {
          ...(options?.catalogPath ? { catalogPath: options.catalogPath } : {}),
          ...(options?.allowDiscontinued !== undefined
            ? { allowDiscontinued: options.allowDiscontinued }
            : {}),
        });
        resolvedBomLock = res.bomLock;
      } else {
        resolvedBomLock = await this.withManagedBridge(
          options?.bridge,
          async (bridge) =>
            await bridge.withSession({ headless: true }, async (session) => {
              const client = createBridgeLibraryClient(session);
              const res = await resolveBomFromSpec(client, spec, {
                ...(options?.catalogPath
                  ? { catalogPath: options.catalogPath }
                  : {}),
                ...(options?.allowDiscontinued !== undefined
                  ? { allowDiscontinued: options.allowDiscontinued }
                  : {}),
              });
              return res.bomLock;
            }),
        );
      }
    } catch (err) {
      if (err instanceof WorkflowError) throw err;
      throw new WorkflowError(
        'STAGE_EXECUTION_FAILED',
        `BOM resolution failed: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, projectName: spec.projectName },
        err,
      );
    }

    const bomPath = join(rootDir, WORKFLOW_FILES.bom);
    await writeFile(bomPath, `${JSON.stringify(resolvedBomLock, null, 2)}\n`, 'utf8');

    const now = new Date().toISOString();
    const prevState = state.currentState;
    const updated: WorkflowStateFile = {
      ...state,
      projectName: spec.projectName,
      currentState: 'BOM_LOCKED',
      updatedAt: now,
      irHashes: {
        ...state.irHashes,
        spec: sha256CanonicalJson(spec),
        bom: sha256CanonicalJson(resolvedBomLock),
      },
      gates: {},
      history: [
        ...state.history,
        {
          timestamp: now,
          from: prevState,
          to: 'BOM_LOCKED',
          reason: `Resolved and locked ${resolvedBomLock.parts.length} BOM part(s)`,
        },
      ],
    };
    delete updated.irHashes.circuit;
    delete updated.irHashes.pcb;
    delete updated.projectArtifacts;

    await writeStateFile(rootDir, updated);
    return { state: updated, bomLock: resolvedBomLock };
  }

  /** Approve Gate 1, Gate 2, or Gate 3 after verifying upstream SHA-256 chain integrity. */
  async approveGate(
    dir: string,
    gate: GateName,
    options?: ApproveGateOptions,
  ): Promise<WorkflowStateFile> {
    const rootDir = resolve(dir);
    const { state } = await syncAndValidateState(rootDir, { strict: true });

    const approvedBy = options?.approvedBy ?? 'human';
    const mode = options?.mode ?? 'human';
    const now = new Date().toISOString();

    if (gate === 'gate1') {
      if (state.currentState !== 'BOM_LOCKED') {
        throw new WorkflowError(
          'GATE_TRANSITION_DENIED',
          `Cannot approve gate1 from state "${state.currentState}" (expected "BOM_LOCKED")`,
          { projectDir: rootDir, gate, currentState: state.currentState },
        );
      }

      const spec = await this.readValidSpec(rootDir);
      const bom = await this.readValidBom(rootDir);
      const specHash = sha256CanonicalJson(spec);
      const bomHash = sha256CanonicalJson(bom);
      if (bom.specSha256 !== specHash) {
        throw new WorkflowError(
          'UPSTREAM_HASH_INVALIDATED',
          'bom.lock.json specSha256 does not match spec.yaml',
          { projectDir: rootDir, gate },
        );
      }

      const updated: WorkflowStateFile = {
        ...state,
        currentState: 'GATE1_APPROVED',
        updatedAt: now,
        irHashes: { ...state.irHashes, spec: specHash, bom: bomHash },
        gates: {
          ...state.gates,
          gate1: {
            approvedAt: now,
            approvedBy,
            mode,
            upstreamHashes: { spec: specHash, bom: bomHash },
          },
        },
        history: [
          ...state.history,
          {
            timestamp: now,
            from: 'BOM_LOCKED',
            to: 'GATE1_APPROVED',
            reason: `Gate 1 approved by ${approvedBy} (${mode})`,
          },
        ],
      };
      await writeStateFile(rootDir, updated);
      return updated;
    }

    if (gate === 'gate2') {
      if (state.currentState !== 'SCH_VERIFIED') {
        throw new WorkflowError(
          'GATE_TRANSITION_DENIED',
          `Cannot approve gate2 from state "${state.currentState}" (expected "SCH_VERIFIED")`,
          { projectDir: rootDir, gate, currentState: state.currentState },
        );
      }

      const spec = await this.readValidSpec(rootDir);
      const bom = await this.readValidBom(rootDir);
      const circuit = await this.readValidCircuit(rootDir);
      const specHash = sha256CanonicalJson(spec);
      const bomHash = sha256CanonicalJson(bom);
      const circuitHash = sha256CanonicalJson(circuit);
      if (bom.specSha256 !== specHash || circuit.bomSha256 !== bomHash) {
        throw new WorkflowError(
          'UPSTREAM_HASH_INVALIDATED',
          'Upstream spec/bom/circuit SHA-256 chain mismatch during gate2 approval',
          { projectDir: rootDir, gate },
        );
      }

      const updated: WorkflowStateFile = {
        ...state,
        currentState: 'GATE2_APPROVED',
        updatedAt: now,
        irHashes: {
          ...state.irHashes,
          spec: specHash,
          bom: bomHash,
          circuit: circuitHash,
        },
        gates: {
          ...state.gates,
          gate2: {
            approvedAt: now,
            approvedBy,
            mode,
            upstreamHashes: {
              spec: specHash,
              bom: bomHash,
              circuit: circuitHash,
            },
          },
        },
        history: [
          ...state.history,
          {
            timestamp: now,
            from: 'SCH_VERIFIED',
            to: 'GATE2_APPROVED',
            reason: `Gate 2 approved by ${approvedBy} (${mode})`,
          },
        ],
      };
      await writeStateFile(rootDir, updated);
      return updated;
    }

    if (state.currentState !== 'DELIVERED') {
      throw new WorkflowError(
        'GATE_TRANSITION_DENIED',
        `Cannot approve gate3 from state "${state.currentState}" (expected "DELIVERED")`,
        { projectDir: rootDir, gate, currentState: state.currentState },
      );
    }

    const spec = await this.readValidSpec(rootDir);
    const bom = await this.readValidBom(rootDir);
    const circuit = await this.readValidCircuit(rootDir);
    const pcb = await this.readValidPcb(rootDir);
    const specHash = sha256CanonicalJson(spec);
    const bomHash = sha256CanonicalJson(bom);
    const circuitHash = sha256CanonicalJson(circuit);
    const pcbHash = sha256CanonicalJson(pcb);
    if (
      bom.specSha256 !== specHash ||
      circuit.bomSha256 !== bomHash ||
      pcb.circuitSha256 !== circuitHash
    ) {
      throw new WorkflowError(
        'UPSTREAM_HASH_INVALIDATED',
        'Upstream spec/bom/circuit/pcb SHA-256 chain mismatch during gate3 approval',
        { projectDir: rootDir, gate },
      );
    }

    const updated: WorkflowStateFile = {
      ...state,
      currentState: 'GATE3_APPROVED',
      updatedAt: now,
      irHashes: {
        ...state.irHashes,
        spec: specHash,
        bom: bomHash,
        circuit: circuitHash,
        pcb: pcbHash,
      },
      gates: {
        ...state.gates,
        gate3: {
          approvedAt: now,
          approvedBy,
          mode,
          upstreamHashes: {
            spec: specHash,
            bom: bomHash,
            circuit: circuitHash,
            pcb: pcbHash,
          },
        },
      },
      history: [
        ...state.history,
        {
          timestamp: now,
          from: 'DELIVERED',
          to: 'GATE3_APPROVED',
          reason: `Gate 3 approved by ${approvedBy} (${mode})`,
        },
      ],
    };
    await writeStateFile(rootDir, updated);
    return updated;
  }

  /**
   * Compile schematic (`circuit.ir.json` + `bom.lock.json`) into a persistent `.eprj3`
   * directory under `<dir>/out/<projectName>.eprj3/` plus `<projectName>-schematic.png`.
   */
  async compileSchematicStage(
    dir: string,
    options?: CompileSchematicStageOptions,
  ): Promise<{ state: WorkflowStateFile; result: CompileSchematicResult }> {
    const rootDir = resolve(dir);
    const { state } = await syncAndValidateState(rootDir, { strict: true });

    if (!isAtLeastState(state.currentState, 'GATE1_APPROVED')) {
      throw new WorkflowError(
        'GATE_TRANSITION_DENIED',
        `Cannot compile schematic from state "${state.currentState}"; Gate 1 approval required`,
        { projectDir: rootDir, currentState: state.currentState },
      );
    }

    const bomLock = await this.readValidBom(rootDir);
    const circuitIR = await this.readValidCircuit(rootDir);
    const bomHash = sha256CanonicalJson(bomLock);
    if (circuitIR.bomSha256 !== bomHash) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `circuit.ir.json bomSha256 (${circuitIR.bomSha256}) does not match bom.lock.json (${bomHash})`,
        { projectDir: rootDir },
      );
    }
    const circuitCheck = validateCircuitAgainstBom(circuitIR, bomLock);
    if (!circuitCheck.ok) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `circuit.ir.json failed BOM validation: ${circuitCheck.issues.map((i) => `${i.code}:${i.message}`).join('; ')}`,
        { projectDir: rootDir, issues: circuitCheck.issues },
      );
    }

    const outDir = join(rootDir, 'out');
    mkdirSync(outDir, { recursive: true });
    const schPngPath = join(outDir, `${circuitIR.projectName}-schematic.png`);
    const persistedEprj3Dir = join(outDir, `${circuitIR.projectName}.eprj3`);
    const circuitHash = sha256CanonicalJson(circuitIR);

    const compilerFn = this.deps.schematicCompiler ?? compileSchematic;
    const useMockedWithoutBridge =
      this.deps.schematicCompiler !== undefined &&
      options?.bridge === undefined &&
      this.deps.bridge === undefined &&
      this.deps.bridgeFactory === undefined;

    let schResult: CompileSchematicResult;
    try {
      if (useMockedWithoutBridge) {
        schResult = await compilerFn({
          session: createDummySessionForMockedCompiler(),
          circuitIR,
          bomLock,
          outputPngPath: schPngPath,
          ...(options?.pngWidthPx !== undefined
            ? { pngWidthPx: options.pngWidthPx }
            : {}),
          ...(options?.drawBlockFrames !== undefined
            ? { drawBlockFrames: options.drawBlockFrames }
            : {}),
          ...(options?.maxRepairRounds !== undefined
            ? { maxRepairRounds: options.maxRepairRounds }
            : {}),
        });
      } else {
        schResult = await this.withManagedBridge(
          options?.bridge,
          async (bridge) =>
            await bridge.withSession({ headless: true }, async (session) => {
              return await compilerFn({
                session,
                circuitIR,
                bomLock,
                outputPngPath: schPngPath,
                ...(options?.pngWidthPx !== undefined
                  ? { pngWidthPx: options.pngWidthPx }
                  : {}),
                ...(options?.drawBlockFrames !== undefined
                  ? { drawBlockFrames: options.drawBlockFrames }
                  : {}),
                ...(options?.maxRepairRounds !== undefined
                  ? { maxRepairRounds: options.maxRepairRounds }
                  : {}),
              });
            }),
        );
      }
    } catch (err) {
      if (err instanceof WorkflowError) throw err;
      throw new WorkflowError(
        'STAGE_EXECUTION_FAILED',
        `Schematic compilation failed: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, projectName: circuitIR.projectName },
        err,
      );
    }

    // Persist intermediate SCH_COMPILED state before copying & finalizing artifacts
    // Clear downstream gate2, gate3, irHashes.pcb, and PCB/delivery artifacts when re-running
    const compiledAt = new Date().toISOString();
    const nextSchHashes: WorkflowStateFile['irHashes'] = {
      ...state.irHashes,
      bom: bomHash,
      circuit: circuitHash,
    };
    delete nextSchHashes.pcb;
    const retainedSchArtifacts = retainSchematicArtifactsOnly(
      state.projectArtifacts,
    );

    let workingState: WorkflowStateFile = {
      ...state,
      projectName: circuitIR.projectName,
      currentState: 'SCH_COMPILED',
      updatedAt: compiledAt,
      irHashes: nextSchHashes,
      gates: {
        ...(state.gates.gate1 ? { gate1: state.gates.gate1 } : {}),
      },
      ...(retainedSchArtifacts
        ? { projectArtifacts: retainedSchArtifacts }
        : {}),
      history: [
        ...state.history,
        {
          timestamp: compiledAt,
          from: state.currentState,
          to: 'SCH_COMPILED',
          reason: `Compiled schematic for ${circuitIR.projectName}`,
        },
      ],
    };
    if (!retainedSchArtifacts) {
      delete workingState.projectArtifacts;
    }
    await writeStateFile(rootDir, workingState);

    // Copy temp .eprj3 into <dir>/out/<projectName>.eprj3/ and clean temp project dir
    if (
      schResult.projectDir &&
      existsSync(schResult.projectDir) &&
      resolve(schResult.projectDir) !== resolve(persistedEprj3Dir)
    ) {
      if (existsSync(persistedEprj3Dir)) {
        rmSync(persistedEprj3Dir, { recursive: true, force: true });
      }
      cpSync(schResult.projectDir, persistedEprj3Dir, { recursive: true });
      if (!isSameOrSubPath(schResult.projectDir, outDir)) {
        rmSync(schResult.projectDir, { recursive: true, force: true });
      }
    } else if (!existsSync(persistedEprj3Dir)) {
      throw new WorkflowError(
        'STAGE_EXECUTION_FAILED',
        `Schematic compiler did not produce a valid .eprj3 directory at ${schResult.projectDir}`,
        { projectDir: rootDir, compiledDir: schResult.projectDir },
      );
    }

    const preferredManifest = schResult.manifestPath
      ? basename(schResult.manifestPath)
      : `${schResult.projectName}.eprj3`;
    const manifestPath = resolveManifestInDir(
      persistedEprj3Dir,
      preferredManifest,
    );

    if (!existsSync(schPngPath) && schResult.png?.bytes?.byteLength > 0) {
      await writeFile(schPngPath, schResult.png.bytes);
    }

    const verifiedAt = new Date().toISOString();
    workingState = {
      ...workingState,
      currentState: 'SCH_VERIFIED',
      updatedAt: verifiedAt,
      projectArtifacts: {
        eprj3Dir: persistedEprj3Dir,
        manifestPath,
        schematicPng: schPngPath,
      },
      history: [
        ...workingState.history,
        {
          timestamp: verifiedAt,
          from: 'SCH_COMPILED',
          to: 'SCH_VERIFIED',
          reason: `Verified schematic offline gates, client SCH_Drc, and exported ${basename(schPngPath)}`,
        },
      ],
    };
    await writeStateFile(rootDir, workingState);

    return { state: workingState, result: schResult };
  }

  /**
   * Reopen persisted `.eprj3` from `manifestPath`, discover live UUIDs, compile & route PCB,
   * export manufacturing package to `<dir>/out/`, and transition through `PCB_COMPILED` ->
   * `PCB_VERIFIED` -> `DELIVERED`.
   */
  async compilePcbStage(
    dir: string,
    options?: CompilePcbStageOptions,
  ): Promise<{ state: WorkflowStateFile; result: CompilePcbResult }> {
    const rootDir = resolve(dir);
    const { state } = await syncAndValidateState(rootDir, { strict: true });

    if (!isAtLeastState(state.currentState, 'GATE2_APPROVED')) {
      throw new WorkflowError(
        'GATE_TRANSITION_DENIED',
        `Cannot compile PCB from state "${state.currentState}"; Gate 2 approval required`,
        { projectDir: rootDir, currentState: state.currentState },
      );
    }

    const bomLock = await this.readValidBom(rootDir);
    const circuitIR = await this.readValidCircuit(rootDir);
    const pcbIR = await this.readValidPcb(rootDir);
    const circuitHash = sha256CanonicalJson(circuitIR);
    if (pcbIR.circuitSha256 !== circuitHash) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `pcb.ir.json circuitSha256 (${pcbIR.circuitSha256}) does not match circuit.ir.json (${circuitHash})`,
        { projectDir: rootDir },
      );
    }
    const pcbCheck = validatePcbAgainstCircuit(pcbIR, circuitIR);
    if (!pcbCheck.ok) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `pcb.ir.json failed CircuitIR validation: ${pcbCheck.issues.map((i) => `${i.code}:${i.message}`).join('; ')}`,
        { projectDir: rootDir, issues: pcbCheck.issues },
      );
    }

    const spec = existsSync(join(rootDir, WORKFLOW_FILES.spec))
      ? await this.readValidSpec(rootDir)
      : undefined;

    const eprj3Dir = state.projectArtifacts?.eprj3Dir;
    const manifestPath = state.projectArtifacts?.manifestPath;
    if (
      !eprj3Dir ||
      !manifestPath ||
      !existsSync(eprj3Dir) ||
      !existsSync(manifestPath)
    ) {
      throw new WorkflowError(
        'STAGE_EXECUTION_FAILED',
        `Persisted .eprj3 workspace missing for PCB compilation (manifestPath=${manifestPath ?? 'none'})`,
        { projectDir: rootDir, eprj3Dir, manifestPath },
      );
    }

    const outDir = join(rootDir, 'out');
    mkdirSync(outDir, { recursive: true });
    const pcbHash = sha256CanonicalJson(pcbIR);

    const pcbCompilerFn = this.deps.pcbCompiler ?? compilePcb;
    const useMockedWithoutBridge =
      this.deps.pcbCompiler !== undefined &&
      options?.bridge === undefined &&
      this.deps.bridge === undefined &&
      this.deps.bridgeFactory === undefined;

    let pcbResult: CompilePcbResult;
    try {
      if (useMockedWithoutBridge) {
        pcbResult = await pcbCompilerFn({
          session: createDummySessionForMockedCompiler(),
          projectDir: eprj3Dir,
          projectUuid: 'mock-project-uuid',
          schematicUuid: 'mock-schematic-uuid',
          pcbUuid: 'mock-pcb-uuid',
          circuitIR,
          bomLock,
          pcbIR,
          ...(spec ? { manufacturingRules: spec.manufacturing } : {}),
          outputDir: outDir,
          ...(options?.maxRepairRounds !== undefined
            ? { maxRepairRounds: options.maxRepairRounds }
            : {}),
          ...(options?.routingTimeoutMs !== undefined
            ? { routingTimeoutMs: options.routingTimeoutMs }
            : {}),
          ...(options?.pngSettleMs !== undefined
            ? { pngSettleMs: options.pngSettleMs }
            : {}),
        });
      } else {
        pcbResult = await this.withManagedBridge(
          options?.bridge,
          async (bridge) =>
            await bridge.withSession(
              { path: manifestPath, headless: true },
              async (session) => {
                const { projectUuid, schematicUuid, pcbUuid } =
                  await discoverOpenedProjectDocuments(session, manifestPath);

                const result = await pcbCompilerFn({
                  session,
                  projectDir: eprj3Dir,
                  projectUuid,
                  schematicUuid,
                  pcbUuid,
                  circuitIR,
                  bomLock,
                  pcbIR,
                  ...(spec ? { manufacturingRules: spec.manufacturing } : {}),
                  outputDir: outDir,
                  ...(options?.maxRepairRounds !== undefined
                    ? { maxRepairRounds: options.maxRepairRounds }
                    : {}),
                  ...(options?.routingTimeoutMs !== undefined
                    ? { routingTimeoutMs: options.routingTimeoutMs }
                    : {}),
                  ...(options?.pngSettleMs !== undefined
                    ? { pngSettleMs: options.pngSettleMs }
                    : {}),
                });
                return result;
              },
            ),
        );
      }
    } catch (err) {
      if (err instanceof WorkflowError) throw err;
      throw new WorkflowError(
        'STAGE_EXECUTION_FAILED',
        `PCB compilation failed: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, projectName: pcbIR.projectName, manifestPath },
        err,
      );
    }

    // If compiler operated on a separate temp dir, sync back to persisted eprj3Dir
    if (
      pcbResult.projectDir &&
      existsSync(pcbResult.projectDir) &&
      resolve(pcbResult.projectDir) !== resolve(eprj3Dir)
    ) {
      rmSync(eprj3Dir, { recursive: true, force: true });
      cpSync(pcbResult.projectDir, eprj3Dir, { recursive: true });
      if (!isSameOrSubPath(pcbResult.projectDir, outDir)) {
        rmSync(pcbResult.projectDir, { recursive: true, force: true });
      }
    }

    // Clear downstream gate3 and stale PCB/delivery artifacts when re-running PCB compilation
    const compiledAt = new Date().toISOString();
    const retainedBeforePcb = retainSchematicArtifactsOnly(
      state.projectArtifacts,
    );
    let workingState: WorkflowStateFile = {
      ...state,
      projectName: pcbIR.projectName,
      currentState: 'PCB_COMPILED',
      updatedAt: compiledAt,
      irHashes: {
        ...state.irHashes,
        circuit: circuitHash,
        pcb: pcbHash,
      },
      gates: {
        ...(state.gates.gate1 ? { gate1: state.gates.gate1 } : {}),
        ...(state.gates.gate2 ? { gate2: state.gates.gate2 } : {}),
      },
      ...(retainedBeforePcb ? { projectArtifacts: retainedBeforePcb } : {}),
      history: [
        ...state.history,
        {
          timestamp: compiledAt,
          from: state.currentState,
          to: 'PCB_COMPILED',
          reason: `Compiled & routed PCB for ${pcbIR.projectName}`,
        },
      ],
    };
    if (!retainedBeforePcb) {
      delete workingState.projectArtifacts;
    }
    await writeStateFile(rootDir, workingState);

    const verifiedAt = new Date().toISOString();
    workingState = {
      ...workingState,
      currentState: 'PCB_VERIFIED',
      updatedAt: verifiedAt,
      history: [
        ...workingState.history,
        {
          timestamp: verifiedAt,
          from: 'PCB_COMPILED',
          to: 'PCB_VERIFIED',
          reason: `Verified 0 unrouted ratlines, client PCB_Drc, offline G1-G5, and 3-way netlist parity`,
        },
      ],
    };
    await writeStateFile(rootDir, workingState);

    const artifactByKind = new Map(
      pcbResult.artifacts.map((a) => [a.kind, a.path]),
    );
    const deliveredAt = new Date().toISOString();
    workingState = {
      ...workingState,
      currentState: 'DELIVERED',
      updatedAt: deliveredAt,
      projectArtifacts: {
        ...workingState.projectArtifacts,
        eprj3Dir,
        manifestPath: resolveManifestInDir(eprj3Dir, basename(manifestPath)),
        pcbTopPng:
          artifactByKind.get('pcb_top_png') ??
          join(outDir, `${pcbIR.projectName}-top.png`),
        pcbBottomPng:
          artifactByKind.get('pcb_bottom_png') ??
          join(outDir, `${pcbIR.projectName}-bottom.png`),
        gerberZip:
          artifactByKind.get('gerber_zip') ?? join(outDir, 'Gerber.zip'),
        bomCsv: artifactByKind.get('bom_csv') ?? join(outDir, 'BOM.csv'),
        cplCsv: artifactByKind.get('cpl_csv') ?? join(outDir, 'CPL.csv'),
        deliveryReportMd:
          artifactByKind.get('delivery_report_md') ??
          join(outDir, 'delivery-report.md'),
        deliveryReportJson:
          artifactByKind.get('delivery_report_json') ??
          join(outDir, 'delivery-report.json'),
      },
      history: [
        ...workingState.history,
        {
          timestamp: deliveredAt,
          from: 'PCB_VERIFIED',
          to: 'DELIVERED',
          reason: `Exported manufacturing package to ${outDir}`,
        },
      ],
    };
    await writeStateFile(rootDir, workingState);

    return { state: workingState, result: pcbResult };
  }

  /**
   * Run or resume workflow from the current synchronized state, reusing a single
   * `LcedaBridge` instance across stages and disposing any internally created bridge
   * in `finally`.
   */
  async runWorkflow(
    dir: string,
    options?: RunWorkflowOptions,
  ): Promise<RunWorkflowResult> {
    const rootDir = resolve(dir);
    const auto = options?.auto === true;
    const approvedBy = options?.approvedBy ?? (auto ? 'auto' : 'human');

    const synced = await syncAndValidateState(rootDir);
    let state: WorkflowStateFile = {
      ...synced.state,
      mode: auto ? 'auto' : 'interactive',
    };
    if (state.mode !== synced.state.mode) {
      state.updatedAt = new Date().toISOString();
      await writeStateFile(rootDir, state);
    }

    let internalBridge: LcedaBridge | undefined;
    const ensureBridgeForLiveStage = async (): Promise<
      LcedaBridge | undefined
    > => {
      const external = options?.bridge ?? this.deps.bridge;
      if (external) return external;
      if (!internalBridge) {
        internalBridge = await this.createBridge();
      }
      return internalBridge;
    };

    let bomLock: BomLock | undefined;
    let schematicResult: CompileSchematicResult | undefined;
    let pcbResult: CompilePcbResult | undefined;

    try {
      while (state.currentState !== 'GATE3_APPROVED') {
        switch (state.currentState) {
          case 'INIT': {
            state = await this.validateSpecStage(rootDir);
            break;
          }
          case 'SPEC_DRAFT': {
            const hasClient =
              (options?.libraryClient ?? this.deps.libraryClient) !== undefined;
            const bridge = hasClient
              ? undefined
              : await ensureBridgeForLiveStage();
            const res = await this.resolveBomStage(rootDir, {
              bridge,
              libraryClient: options?.libraryClient,
              catalogPath: options?.catalogPath,
              allowDiscontinued: options?.allowDiscontinued,
            });
            state = res.state;
            bomLock = res.bomLock;
            break;
          }
          case 'BOM_LOCKED': {
            if (!auto) {
              return {
                pausedAtGate: 'gate1',
                state,
                ...(bomLock ? { bomLock } : {}),
              };
            }
            state = await this.approveGate(rootDir, 'gate1', {
              approvedBy,
              mode: 'auto',
            });
            break;
          }
          case 'GATE1_APPROVED':
          case 'SCH_COMPILED': {
            const hasMockCompiler =
              this.deps.schematicCompiler !== undefined &&
              options?.bridge === undefined &&
              this.deps.bridge === undefined &&
              this.deps.bridgeFactory === undefined;
            const bridge = hasMockCompiler
              ? undefined
              : await ensureBridgeForLiveStage();
            const res = await this.compileSchematicStage(rootDir, {
              bridge,
              maxRepairRounds: options?.maxRepairRounds,
            });
            state = res.state;
            schematicResult = res.result;
            break;
          }
          case 'SCH_VERIFIED': {
            if (!auto) {
              return {
                pausedAtGate: 'gate2',
                state,
                ...(bomLock ? { bomLock } : {}),
                ...(schematicResult ? { schematicResult } : {}),
              };
            }
            state = await this.approveGate(rootDir, 'gate2', {
              approvedBy,
              mode: 'auto',
            });
            break;
          }
          case 'GATE2_APPROVED':
          case 'PCB_COMPILED':
          case 'PCB_VERIFIED': {
            const hasMockCompiler =
              this.deps.pcbCompiler !== undefined &&
              options?.bridge === undefined &&
              this.deps.bridge === undefined &&
              this.deps.bridgeFactory === undefined;
            const bridge = hasMockCompiler
              ? undefined
              : await ensureBridgeForLiveStage();
            const res = await this.compilePcbStage(rootDir, {
              bridge,
              maxRepairRounds: options?.maxRepairRounds,
              routingTimeoutMs: options?.routingTimeoutMs,
              pngSettleMs: options?.pngSettleMs,
            });
            state = res.state;
            pcbResult = res.result;
            break;
          }
          case 'DELIVERED': {
            if (!auto) {
              return {
                pausedAtGate: 'gate3',
                state,
                ...(bomLock ? { bomLock } : {}),
                ...(schematicResult ? { schematicResult } : {}),
                ...(pcbResult ? { pcbResult } : {}),
              };
            }
            state = await this.approveGate(rootDir, 'gate3', {
              approvedBy,
              mode: 'auto',
            });
            break;
          }
        }
      }

      return {
        pausedAtGate: null,
        state,
        ...(bomLock ? { bomLock } : {}),
        ...(schematicResult ? { schematicResult } : {}),
        ...(pcbResult ? { pcbResult } : {}),
      };
    } finally {
      if (internalBridge) {
        await internalBridge.dispose();
      }
    }
  }

  private async readValidSpec(rootDir: string): Promise<HardwareSpec> {
    const filePath = join(rootDir, WORKFLOW_FILES.spec);
    if (!existsSync(filePath)) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Missing spec.yaml in ${rootDir}`,
        { projectDir: rootDir, filePath },
      );
    }
    try {
      return await parseYamlFile(filePath, HardwareSpecSchema);
    } catch (err) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Invalid spec.yaml in ${rootDir}: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, filePath },
        err,
      );
    }
  }

  private async readValidBom(rootDir: string): Promise<BomLock> {
    const filePath = join(rootDir, WORKFLOW_FILES.bom);
    if (!existsSync(filePath)) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Missing bom.lock.json in ${rootDir}`,
        { projectDir: rootDir, filePath },
      );
    }
    try {
      return await parseJsonFile(filePath, BomLockSchema);
    } catch (err) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Invalid bom.lock.json in ${rootDir}: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, filePath },
        err,
      );
    }
  }

  private async readValidCircuit(rootDir: string): Promise<CircuitIR> {
    const filePath = join(rootDir, WORKFLOW_FILES.circuit);
    if (!existsSync(filePath)) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Missing circuit.ir.json in ${rootDir}`,
        { projectDir: rootDir, filePath },
      );
    }
    try {
      return await parseJsonFile(filePath, CircuitIRSchema);
    } catch (err) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Invalid circuit.ir.json in ${rootDir}: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, filePath },
        err,
      );
    }
  }

  private async readValidPcb(rootDir: string): Promise<PcbIR> {
    const filePath = join(rootDir, WORKFLOW_FILES.pcb);
    if (!existsSync(filePath)) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Missing pcb.ir.json in ${rootDir}`,
        { projectDir: rootDir, filePath },
      );
    }
    try {
      return await parseJsonFile(filePath, PcbIRSchema);
    } catch (err) {
      throw new WorkflowError(
        'INVALID_IR_FILE',
        `Invalid pcb.ir.json in ${rootDir}: ${err instanceof Error ? err.message : String(err)}`,
        { projectDir: rootDir, filePath },
        err,
      );
    }
  }
}
