import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  BomLockSchema,
  CircuitIRSchema,
  HardwareSpecSchema,
  PcbIRSchema,
  Sha256Schema,
  WishInputSchema,
  evaluateV1Guardrails,
  parseJsonFile,
  parseYamlFile,
  sha256CanonicalJson,
  type BomLock,
  type CircuitIR,
  type HardwareSpec,
  type PcbIR,
  type WishInput,
} from '@jlc/ir';
import { z } from 'zod';
import { WorkflowError } from './errors.js';

export const WORKFLOW_STATES = [
  'INIT',
  'SPEC_DRAFT',
  'BOM_LOCKED',
  'GATE1_APPROVED',
  'SCH_COMPILED',
  'SCH_VERIFIED',
  'GATE2_APPROVED',
  'PCB_COMPILED',
  'PCB_VERIFIED',
  'DELIVERED',
  'GATE3_APPROVED',
] as const;

export type WorkflowState = (typeof WORKFLOW_STATES)[number];

export const GATE_NAMES = ['gate1', 'gate2', 'gate3'] as const;
export type GateName = (typeof GATE_NAMES)[number];

export const WorkflowStateSchema = z.enum(WORKFLOW_STATES);
export const GateNameSchema = z.enum(GATE_NAMES);

export const GateApprovalRecordSchema = z.object({
  approvedAt: z.string().min(1),
  approvedBy: z.string().min(1),
  mode: z.enum(['human', 'auto']),
  upstreamHashes: z.object({
    spec: Sha256Schema.optional(),
    bom: Sha256Schema.optional(),
    circuit: Sha256Schema.optional(),
    pcb: Sha256Schema.optional(),
  }),
});

export type GateApprovalRecord = z.infer<typeof GateApprovalRecordSchema>;

export const WorkflowHistoryEntrySchema = z.object({
  timestamp: z.string().min(1),
  from: WorkflowStateSchema,
  to: WorkflowStateSchema,
  reason: z.string().min(1),
});

export type WorkflowHistoryEntry = z.infer<typeof WorkflowHistoryEntrySchema>;

export const ProjectArtifactsSchema = z.object({
  eprj3Dir: z.string().optional(),
  manifestPath: z.string().optional(),
  schematicPng: z.string().optional(),
  pcbTopPng: z.string().optional(),
  pcbBottomPng: z.string().optional(),
  gerberZip: z.string().optional(),
  bomCsv: z.string().optional(),
  cplCsv: z.string().optional(),
  deliveryReportMd: z.string().optional(),
  deliveryReportJson: z.string().optional(),
});

export type ProjectArtifacts = z.infer<typeof ProjectArtifactsSchema>;

export const WorkflowStateFileSchema = z.object({
  schemaVersion: z.literal('1.0.0').default('1.0.0'),
  projectName: z.string().min(1),
  projectDir: z.string().min(1),
  currentState: WorkflowStateSchema,
  mode: z.enum(['interactive', 'auto']).default('interactive'),
  updatedAt: z.string().min(1),
  irHashes: z
    .object({
      wish: Sha256Schema.optional(),
      spec: Sha256Schema.optional(),
      bom: Sha256Schema.optional(),
      circuit: Sha256Schema.optional(),
      pcb: Sha256Schema.optional(),
    })
    .default({}),
  gates: z
    .object({
      gate1: GateApprovalRecordSchema.optional(),
      gate2: GateApprovalRecordSchema.optional(),
      gate3: GateApprovalRecordSchema.optional(),
    })
    .default({}),
  projectArtifacts: ProjectArtifactsSchema.optional(),
  history: z.array(WorkflowHistoryEntrySchema).default([]),
});

export type WorkflowStateFile = z.infer<typeof WorkflowStateFileSchema>;

export const WORKFLOW_FILES = {
  wish: 'wish.yaml',
  spec: 'spec.yaml',
  bom: 'bom.lock.json',
  circuit: 'circuit.ir.json',
  pcb: 'pcb.ir.json',
  state: 'state.json',
} as const;

export function getStateIndex(state: WorkflowState): number {
  return WORKFLOW_STATES.indexOf(state);
}

export function isAtLeastState(
  current: WorkflowState,
  required: WorkflowState,
): boolean {
  return getStateIndex(current) >= getStateIndex(required);
}

export interface SyncAndValidateResult {
  state: WorkflowStateFile;
  invalidatedGates: GateName[];
  reasons: string[];
}

type ProbeResult<T> =
  | { status: 'missing' }
  | { status: 'invalid'; error: string }
  | { status: 'valid'; data: T; hash: string };

async function probeYamlFile<TSchema extends z.ZodTypeAny>(
  filePath: string,
  schema: TSchema,
): Promise<ProbeResult<z.output<TSchema>>> {
  if (!existsSync(filePath)) {
    return { status: 'missing' };
  }
  try {
    const data = await parseYamlFile(filePath, schema);
    return { status: 'valid', data, hash: sha256CanonicalJson(data) };
  } catch (err) {
    return {
      status: 'invalid',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function probeJsonFile<TSchema extends z.ZodTypeAny>(
  filePath: string,
  schema: TSchema,
): Promise<ProbeResult<z.output<TSchema>>> {
  if (!existsSync(filePath)) {
    return { status: 'missing' };
  }
  try {
    const data = await parseJsonFile(filePath, schema);
    return { status: 'valid', data, hash: sha256CanonicalJson(data) };
  } catch (err) {
    return {
      status: 'invalid',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Read and schema-validate `<projectDir>/state.json`. */
export async function readStateFile(
  projectDir: string,
): Promise<WorkflowStateFile> {
  const rootDir = resolve(projectDir);
  const statePath = join(rootDir, WORKFLOW_FILES.state);
  if (!existsSync(statePath)) {
    throw new WorkflowError(
      'WORKSPACE_NOT_INITIALIZED',
      `Workflow workspace not initialized: missing ${statePath}`,
      { projectDir: rootDir, statePath },
    );
  }
  try {
    const raw = await readFile(statePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return WorkflowStateFileSchema.parse(parsed);
  } catch (err) {
    throw new WorkflowError(
      'INVALID_IR_FILE',
      `Failed to parse workflow state file ${statePath}: ${err instanceof Error ? err.message : String(err)}`,
      { projectDir: rootDir, statePath },
      err,
    );
  }
}

/** Persist `state.json` cleanly to `<projectDir>/state.json`. */
export async function writeStateFile(
  projectDir: string,
  state: WorkflowStateFile,
): Promise<void> {
  const rootDir = resolve(projectDir);
  await mkdir(rootDir, { recursive: true });
  const validated = WorkflowStateFileSchema.parse(state);
  const statePath = join(rootDir, WORKFLOW_FILES.state);
  await writeFile(statePath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
}

export function retainSchematicArtifactsOnly(
  artifacts: ProjectArtifacts | undefined,
): ProjectArtifacts | undefined {
  if (!artifacts) return undefined;
  const kept: ProjectArtifacts = {};
  if (artifacts.eprj3Dir) kept.eprj3Dir = artifacts.eprj3Dir;
  if (artifacts.manifestPath) kept.manifestPath = artifacts.manifestPath;
  if (artifacts.schematicPng) kept.schematicPng = artifacts.schematicPng;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * Recompute canonical SHA-256 digests of `spec.yaml`, `bom.lock.json`, `circuit.ir.json`,
 * and `pcb.ir.json` on disk, re-verify V1 guardrails and cross-file SHA links, invalidate
 * any affected downstream gate locks, and roll `currentState` back cleanly if needed.
 */
export async function syncAndValidateState(
  projectDir: string,
  options?: { strict?: boolean },
): Promise<SyncAndValidateResult> {
  const rootDir = resolve(projectDir);
  const state = await readStateFile(rootDir);

  const [wishRes, specRes, bomRes, circuitRes, pcbRes] = await Promise.all([
    probeYamlFile(join(rootDir, WORKFLOW_FILES.wish), WishInputSchema) as Promise<
      ProbeResult<WishInput>
    >,
    probeYamlFile(join(rootDir, WORKFLOW_FILES.spec), HardwareSpecSchema) as Promise<
      ProbeResult<HardwareSpec>
    >,
    probeJsonFile(join(rootDir, WORKFLOW_FILES.bom), BomLockSchema) as Promise<
      ProbeResult<BomLock>
    >,
    probeJsonFile(join(rootDir, WORKFLOW_FILES.circuit), CircuitIRSchema) as Promise<
      ProbeResult<CircuitIR>
    >,
    probeJsonFile(join(rootDir, WORKFLOW_FILES.pcb), PcbIRSchema) as Promise<
      ProbeResult<PcbIR>
    >,
  ]);

  const originalState = state.currentState;
  let targetState: WorkflowState = originalState;
  const invalidatedSet = new Set<GateName>();
  const reasons: string[] = [];

  const nextHashes: WorkflowStateFile['irHashes'] = { ...state.irHashes };
  const nextGates: WorkflowStateFile['gates'] = { ...state.gates };
  let nextArtifacts: ProjectArtifacts | undefined = state.projectArtifacts
    ? { ...state.projectArtifacts }
    : undefined;

  if (wishRes.status === 'valid') {
    nextHashes.wish = wishRes.hash;
  }

  const invalidateGates = (gates: readonly GateName[]): void => {
    for (const g of gates) {
      if (nextGates[g] !== undefined) {
        invalidatedSet.add(g);
        delete nextGates[g];
      }
    }
  };

  const hasAnyGate =
    nextGates.gate1 !== undefined ||
    nextGates.gate2 !== undefined ||
    nextGates.gate3 !== undefined;

  // 1. Validate spec.yaml & V1 guardrails
  const specGuardrails =
    specRes.status === 'valid' ? evaluateV1Guardrails(specRes.data) : null;
  const specTracked =
    getStateIndex(targetState) > getStateIndex('INIT') ||
    hasAnyGate ||
    nextHashes.spec !== undefined;

  if (specRes.status === 'invalid') {
    if (specTracked) {
      invalidateGates(['gate1', 'gate2', 'gate3']);
      targetState = 'INIT';
      delete nextHashes.spec;
      delete nextHashes.bom;
      delete nextHashes.circuit;
      delete nextHashes.pcb;
      nextArtifacts = undefined;
      reasons.push(`spec.yaml is invalid: ${specRes.error}`);
    }
  } else if (specRes.status === 'missing') {
    if (specTracked) {
      invalidateGates(['gate1', 'gate2', 'gate3']);
      targetState = 'INIT';
      delete nextHashes.spec;
      delete nextHashes.bom;
      delete nextHashes.circuit;
      delete nextHashes.pcb;
      nextArtifacts = undefined;
      reasons.push('spec.yaml is missing from workspace');
    }
  } else if (specGuardrails && !specGuardrails.ok) {
    if (specTracked) {
      invalidateGates(['gate1', 'gate2', 'gate3']);
      targetState = 'INIT';
      delete nextHashes.spec;
      delete nextHashes.bom;
      delete nextHashes.circuit;
      delete nextHashes.pcb;
      nextArtifacts = undefined;
      reasons.push(
        `spec.yaml failed V1 guardrails (${specGuardrails.errors.map((e) => e.code).join(', ')})`,
      );
    }
  } else if (specRes.status === 'valid' && specTracked) {
    const specMismatch =
      (nextHashes.spec !== undefined && nextHashes.spec !== specRes.hash) ||
      (nextGates.gate1?.upstreamHashes.spec !== undefined &&
        nextGates.gate1.upstreamHashes.spec !== specRes.hash) ||
      (nextGates.gate2?.upstreamHashes.spec !== undefined &&
        nextGates.gate2.upstreamHashes.spec !== specRes.hash) ||
      (nextGates.gate3?.upstreamHashes.spec !== undefined &&
        nextGates.gate3.upstreamHashes.spec !== specRes.hash);

    if (specMismatch) {
      invalidateGates(['gate1', 'gate2', 'gate3']);
      if (getStateIndex(targetState) > getStateIndex('SPEC_DRAFT')) {
        targetState = 'SPEC_DRAFT';
      }
      nextHashes.spec = specRes.hash;
      delete nextHashes.bom;
      delete nextHashes.circuit;
      delete nextHashes.pcb;
      nextArtifacts = undefined;
      reasons.push('spec.yaml canonical SHA-256 changed');
    }
  }

  // 2. Validate bom.lock.json (when past SPEC_DRAFT or BOM/gate1 tracked)
  const bomTracked =
    getStateIndex(targetState) > getStateIndex('SPEC_DRAFT') ||
    nextGates.gate1 !== undefined ||
    nextGates.gate2 !== undefined ||
    nextGates.gate3 !== undefined ||
    nextHashes.bom !== undefined;

  if (bomTracked) {
    if (bomRes.status !== 'valid') {
      invalidateGates(['gate1', 'gate2', 'gate3']);
      if (getStateIndex(targetState) > getStateIndex('SPEC_DRAFT')) {
        targetState = 'SPEC_DRAFT';
      }
      delete nextHashes.bom;
      delete nextHashes.circuit;
      delete nextHashes.pcb;
      nextArtifacts = undefined;
      reasons.push(
        bomRes.status === 'missing'
          ? 'bom.lock.json is missing from workspace'
          : `bom.lock.json is invalid: ${bomRes.error}`,
      );
    } else if (specRes.status === 'valid' && bomRes.data.specSha256 !== specRes.hash) {
      invalidateGates(['gate1', 'gate2', 'gate3']);
      if (getStateIndex(targetState) > getStateIndex('SPEC_DRAFT')) {
        targetState = 'SPEC_DRAFT';
      }
      delete nextHashes.bom;
      delete nextHashes.circuit;
      delete nextHashes.pcb;
      nextArtifacts = undefined;
      reasons.push('bom.lock.json specSha256 does not match current spec.yaml');
    } else {
      const bomMismatch =
        (nextHashes.bom !== undefined && nextHashes.bom !== bomRes.hash) ||
        (nextGates.gate1?.upstreamHashes.bom !== undefined &&
          nextGates.gate1.upstreamHashes.bom !== bomRes.hash) ||
        (nextGates.gate2?.upstreamHashes.bom !== undefined &&
          nextGates.gate2.upstreamHashes.bom !== bomRes.hash) ||
        (nextGates.gate3?.upstreamHashes.bom !== undefined &&
          nextGates.gate3.upstreamHashes.bom !== bomRes.hash);

      if (bomMismatch) {
        invalidateGates(['gate1', 'gate2', 'gate3']);
        if (getStateIndex(targetState) > getStateIndex('BOM_LOCKED')) {
          targetState = 'BOM_LOCKED';
        }
        nextHashes.bom = bomRes.hash;
        delete nextHashes.circuit;
        delete nextHashes.pcb;
        nextArtifacts = undefined;
        reasons.push('bom.lock.json canonical SHA-256 changed');
      }
    }
  }

  // 3. Validate circuit.ir.json (when past GATE1_APPROVED or circuit/gate2 tracked)
  const circuitTracked =
    getStateIndex(targetState) > getStateIndex('GATE1_APPROVED') ||
    nextGates.gate2 !== undefined ||
    nextGates.gate3 !== undefined ||
    nextHashes.circuit !== undefined;

  if (circuitTracked) {
    if (circuitRes.status !== 'valid') {
      invalidateGates(['gate2', 'gate3']);
      if (getStateIndex(targetState) > getStateIndex('GATE1_APPROVED')) {
        targetState = 'GATE1_APPROVED';
      }
      delete nextHashes.circuit;
      delete nextHashes.pcb;
      nextArtifacts = undefined;
      reasons.push(
        circuitRes.status === 'missing'
          ? 'circuit.ir.json is missing from workspace'
          : `circuit.ir.json is invalid: ${circuitRes.error}`,
      );
    } else if (bomRes.status === 'valid' && circuitRes.data.bomSha256 !== bomRes.hash) {
      invalidateGates(['gate2', 'gate3']);
      if (getStateIndex(targetState) > getStateIndex('GATE1_APPROVED')) {
        targetState = 'GATE1_APPROVED';
      }
      delete nextHashes.circuit;
      delete nextHashes.pcb;
      nextArtifacts = undefined;
      reasons.push('circuit.ir.json bomSha256 does not match current bom.lock.json');
    } else {
      const circuitMismatch =
        (nextHashes.circuit !== undefined &&
          nextHashes.circuit !== circuitRes.hash) ||
        (nextGates.gate2?.upstreamHashes.circuit !== undefined &&
          nextGates.gate2.upstreamHashes.circuit !== circuitRes.hash) ||
        (nextGates.gate3?.upstreamHashes.circuit !== undefined &&
          nextGates.gate3.upstreamHashes.circuit !== circuitRes.hash);

      if (circuitMismatch) {
        invalidateGates(['gate2', 'gate3']);
        if (getStateIndex(targetState) > getStateIndex('GATE1_APPROVED')) {
          targetState = 'GATE1_APPROVED';
        }
        delete nextHashes.circuit;
        delete nextHashes.pcb;
        nextArtifacts = undefined;
        reasons.push('circuit.ir.json canonical SHA-256 changed');
      }
    }
  }

  // 4. Validate pcb.ir.json (when past GATE2_APPROVED or pcb/gate3 tracked)
  const pcbTracked =
    getStateIndex(targetState) > getStateIndex('GATE2_APPROVED') ||
    nextGates.gate3 !== undefined ||
    nextHashes.pcb !== undefined;

  if (pcbTracked) {
    if (pcbRes.status !== 'valid') {
      invalidateGates(['gate3']);
      if (getStateIndex(targetState) > getStateIndex('GATE2_APPROVED')) {
        targetState = 'GATE2_APPROVED';
      }
      delete nextHashes.pcb;
      nextArtifacts = retainSchematicArtifactsOnly(nextArtifacts);
      reasons.push(
        pcbRes.status === 'missing'
          ? 'pcb.ir.json is missing from workspace'
          : `pcb.ir.json is invalid: ${pcbRes.error}`,
      );
    } else if (
      circuitRes.status === 'valid' &&
      pcbRes.data.circuitSha256 !== circuitRes.hash
    ) {
      invalidateGates(['gate3']);
      if (getStateIndex(targetState) > getStateIndex('GATE2_APPROVED')) {
        targetState = 'GATE2_APPROVED';
      }
      delete nextHashes.pcb;
      nextArtifacts = retainSchematicArtifactsOnly(nextArtifacts);
      reasons.push('pcb.ir.json circuitSha256 does not match current circuit.ir.json');
    } else {
      const pcbMismatch =
        (nextHashes.pcb !== undefined && nextHashes.pcb !== pcbRes.hash) ||
        (nextGates.gate3?.upstreamHashes.pcb !== undefined &&
          nextGates.gate3.upstreamHashes.pcb !== pcbRes.hash);

      if (pcbMismatch) {
        invalidateGates(['gate3']);
        if (getStateIndex(targetState) > getStateIndex('GATE2_APPROVED')) {
          targetState = 'GATE2_APPROVED';
        }
        delete nextHashes.pcb;
        nextArtifacts = retainSchematicArtifactsOnly(nextArtifacts);
        reasons.push('pcb.ir.json canonical SHA-256 changed');
      }
    }
  }

  const invalidatedGates = GATE_NAMES.filter((g) => invalidatedSet.has(g));
  const changed =
    reasons.length > 0 ||
    targetState !== originalState ||
    invalidatedGates.length > 0;

  let updatedState: WorkflowStateFile = {
    ...state,
    currentState: targetState,
    irHashes: nextHashes,
    gates: nextGates,
    ...(nextArtifacts ? { projectArtifacts: nextArtifacts } : {}),
  };
  if (!nextArtifacts) {
    delete updatedState.projectArtifacts;
  }

  if (changed) {
    const now = new Date().toISOString();
    updatedState = {
      ...updatedState,
      updatedAt: now,
      history: [
        ...state.history,
        {
          timestamp: now,
          from: originalState,
          to: targetState,
          reason:
            reasons.join('; ') ||
            `Upstream invalidation rolled back ${originalState} -> ${targetState}`,
        },
      ],
    };
    await writeStateFile(rootDir, updatedState);

    if (options?.strict) {
      throw new WorkflowError(
        'UPSTREAM_HASH_INVALIDATED',
        `Upstream IR invalidated [${invalidatedGates.join(', ') || 'stage'}] (${originalState} -> ${targetState}): ${reasons.join('; ')}`,
        {
          projectDir: rootDir,
          fromState: originalState,
          toState: targetState,
          invalidatedGates,
          reasons,
        },
      );
    }
  } else if (nextHashes.wish !== state.irHashes.wish) {
    updatedState = {
      ...updatedState,
      updatedAt: new Date().toISOString(),
    };
    await writeStateFile(rootDir, updatedState);
  }

  return {
    state: updatedState,
    invalidatedGates,
    reasons,
  };
}
