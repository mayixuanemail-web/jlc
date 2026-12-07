import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LcedaBridge } from '@jlc/bridge';
import { isValidPngBytes, isValidZipBytes } from '@jlc/compiler';
import {
  BomLockSchema,
  CircuitIRSchema,
  DeliveryReportSchema,
  PcbIRSchema,
  parseJsonFile,
  sha256CanonicalJson,
  type BomLock,
} from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import {
  WorkflowError,
  WorkflowManager,
  syncAndValidateState,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

function createWorkspaceFromBench(includeBom = false): string {
  const dir = mkdtempSync(join(tmpdir(), 'jlc-wf-e2e-'));
  for (const name of ['wish.yaml', 'spec.yaml', 'circuit.ir.json', 'pcb.ir.json']) {
    copyFileSync(join(BENCH_DIR, name), join(dir, name));
  }
  if (includeBom) {
    copyFileSync(join(BENCH_DIR, 'bom.lock.json'), join(dir, 'bom.lock.json'));
  }
  return dir;
}

function syncDownstreamShaLinks(dir: string, bomLock: BomLock): void {
  const bomSha = sha256CanonicalJson(bomLock);
  const circuitPath = join(dir, 'circuit.ir.json');
  const circuit = CircuitIRSchema.parse(JSON.parse(readFileSync(circuitPath, 'utf8')));
  const updatedCircuit = { ...circuit, bomSha256: bomSha };
  writeFileSync(circuitPath, `${JSON.stringify(updatedCircuit, null, 2)}\n`, 'utf8');

  const circuitSha = sha256CanonicalJson(updatedCircuit);
  const pcbPath = join(dir, 'pcb.ir.json');
  const pcb = PcbIRSchema.parse(JSON.parse(readFileSync(pcbPath, 'utf8')));
  const updatedPcb = { ...pcb, circuitSha256: circuitSha };
  writeFileSync(pcbPath, `${JSON.stringify(updatedPcb, null, 2)}\n`, 'utf8');
}

function assertAllManufacturingArtifacts(
  artifacts: NonNullable<Awaited<ReturnType<WorkflowManager['getStatus']>>['state']['projectArtifacts']>,
): void {
  expect(artifacts.eprj3Dir && existsSync(artifacts.eprj3Dir)).toBe(true);
  expect(artifacts.manifestPath && existsSync(artifacts.manifestPath)).toBe(true);
  expect(artifacts.schematicPng && existsSync(artifacts.schematicPng)).toBe(true);
  expect(artifacts.pcbTopPng && existsSync(artifacts.pcbTopPng)).toBe(true);
  expect(artifacts.pcbBottomPng && existsSync(artifacts.pcbBottomPng)).toBe(true);
  expect(artifacts.gerberZip && existsSync(artifacts.gerberZip)).toBe(true);
  expect(artifacts.bomCsv && existsSync(artifacts.bomCsv)).toBe(true);
  expect(artifacts.cplCsv && existsSync(artifacts.cplCsv)).toBe(true);
  expect(artifacts.deliveryReportMd && existsSync(artifacts.deliveryReportMd)).toBe(true);
  expect(artifacts.deliveryReportJson && existsSync(artifacts.deliveryReportJson)).toBe(true);

  expect(isValidPngBytes(readFileSync(artifacts.schematicPng!))).toBe(true);
  expect(isValidPngBytes(readFileSync(artifacts.pcbTopPng!))).toBe(true);
  expect(isValidPngBytes(readFileSync(artifacts.pcbBottomPng!))).toBe(true);
  expect(isValidZipBytes(readFileSync(artifacts.gerberZip!))).toBe(true);
  expect(readFileSync(artifacts.bomCsv!, 'utf8').split(/\r?\n/).filter((l) => l.trim()).length).toBeGreaterThanOrEqual(2);
  expect(readFileSync(artifacts.cplCsv!, 'utf8').split(/\r?\n/).filter((l) => l.trim()).length).toBeGreaterThanOrEqual(2);
  DeliveryReportSchema.parse(JSON.parse(readFileSync(artifacts.deliveryReportJson!, 'utf8')));
}

describe('@jlc/workflow live headless E2E on mayx', () => {
  it(
    '(a) executes --auto workflow end-to-end (INIT -> GATE3_APPROVED) and produces all verified artifacts',
    async () => {
      const dir = createWorkspaceFromBench(false);
      const mgr = new WorkflowManager({
        bridgeFactory: () =>
          LcedaBridge.create({
            allowedModes: ['HALF_OFFLINE'],
            daemon: { preferredDisplay: 98 },
          }),
      });

      try {
        await mgr.initProject(dir);
        await mgr.validateSpecStage(dir);
        const bomRes = await mgr.resolveBomStage(dir);
        syncDownstreamShaLinks(dir, bomRes.bomLock);

        const res = await mgr.runWorkflow(dir, {
          auto: true,
          approvedBy: 'e2e-auto',
          routingTimeoutMs: 120_000,
        });

        expect(res.pausedAtGate).toBeNull();
        expect(res.state.currentState).toBe('GATE3_APPROVED');
        expect(res.state.gates.gate1?.mode).toBe('auto');
        expect(res.state.gates.gate2?.mode).toBe('auto');
        expect(res.state.gates.gate3?.mode).toBe('auto');
        expect(res.state.projectArtifacts).toBeDefined();
        assertAllManufacturingArtifacts(res.state.projectArtifacts!);
      } finally {
        await mgr.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );

  it(
    '(b) runs simulated 3-gate human approval mode, blocks out-of-order transitions, and rolls back on upstream circuit edit',
    async () => {
      const dir = createWorkspaceFromBench(false);
      const mgr = new WorkflowManager({
        bridgeFactory: () =>
          LcedaBridge.create({
            allowedModes: ['HALF_OFFLINE'],
            daemon: { preferredDisplay: 98 },
          }),
      });

      try {
        await mgr.initProject(dir);

        // Gate 1 pause (runs INIT -> SPEC_DRAFT -> BOM_LOCKED live)
        const pause1 = await mgr.runWorkflow(dir, { auto: false });
        expect(pause1.pausedAtGate).toBe('gate1');
        expect(pause1.state.currentState).toBe('BOM_LOCKED');

        // Refuse out-of-order gate/stage calls
        await expect(mgr.approveGate(dir, 'gate2')).rejects.toThrow(WorkflowError);
        await expect(mgr.compileSchematicStage(dir)).rejects.toThrow(WorkflowError);

        const freshBom = await parseJsonFile(join(dir, 'bom.lock.json'), BomLockSchema);
        syncDownstreamShaLinks(dir, freshBom);

        await mgr.approveGate(dir, 'gate1', { approvedBy: 'reviewer', mode: 'human' });

        // Gate 2 pause (runs GATE1_APPROVED -> SCH_COMPILED -> SCH_VERIFIED)
        const pause2 = await mgr.runWorkflow(dir, { auto: false });
        expect(pause2.pausedAtGate).toBe('gate2');
        expect(pause2.state.currentState).toBe('SCH_VERIFIED');

        await expect(mgr.approveGate(dir, 'gate3')).rejects.toThrow(WorkflowError);
        await expect(mgr.compilePcbStage(dir)).rejects.toThrow(WorkflowError);

        await mgr.approveGate(dir, 'gate2', { approvedBy: 'reviewer', mode: 'human' });

        // Gate 3 pause (reopens persisted .eprj3 -> PCB_COMPILED -> PCB_VERIFIED -> DELIVERED)
        const pause3 = await mgr.runWorkflow(dir, {
          auto: false,
          routingTimeoutMs: 120_000,
        });
        expect(pause3.pausedAtGate).toBe('gate3');
        expect(pause3.state.currentState).toBe('DELIVERED');

        const finalState = await mgr.approveGate(dir, 'gate3', {
          approvedBy: 'reviewer',
          mode: 'human',
        });
        expect(finalState.currentState).toBe('GATE3_APPROVED');
        expect(finalState.projectArtifacts).toBeDefined();
        assertAllManufacturingArtifacts(finalState.projectArtifacts!);

        // Upstream edit invalidation test: modify circuit.ir.json after GATE3_APPROVED
        const circuitPath = join(dir, 'circuit.ir.json');
        const circuit = CircuitIRSchema.parse(JSON.parse(readFileSync(circuitPath, 'utf8')));
        circuit.blocks[0]!.description = 'Modified after Gate 3 to test upstream invalidation';
        writeFileSync(circuitPath, `${JSON.stringify(circuit, null, 2)}\n`, 'utf8');

        const synced = await syncAndValidateState(dir);
        expect(synced.invalidatedGates).toEqual(['gate2', 'gate3']);
        expect(synced.state.currentState).toBe('GATE1_APPROVED');
        expect(synced.state.gates.gate1).toBeDefined();
        expect(synced.state.gates.gate2).toBeUndefined();
        expect(synced.state.gates.gate3).toBeUndefined();
      } finally {
        await mgr.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
