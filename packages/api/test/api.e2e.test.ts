import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BomLock } from '@jlc/ir';
import { CircuitIRSchema, PcbIRSchema, sha256CanonicalJson } from '@jlc/ir';
import { LcedaBridge } from '@jlc/bridge';
import { WorkflowManager } from '@jlc/workflow';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type ApiServer } from '../src/app.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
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

function copyBenchFixture(): string {
  const dir = createTempDir('jlc-api-e2e-');
  cpSync(BENCH_DIR, dir, { recursive: true });
  return dir;
}

/** Re-bake downstream IR SHA links after a fresh BOM lock (mirrors Agent IR writes). */
function rebaseDownstreamIrHashes(dir: string, bom: BomLock): void {
  const bomSha = sha256CanonicalJson(bom);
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

async function request(
  port: number,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
      : {}),
  });
  const text = await res.text();
  let data: unknown = null;
  if (text.trim().length > 0) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, data };
}

async function waitForJob(
  port: number,
  jobId: string,
  timeoutMs = 300_000,
): Promise<{ status: string; result?: unknown; error?: { code: string; message: string } }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await request(port, 'GET', `/api/jobs/${jobId}`);
    const job = (res.data as { data?: { job?: { status: string; result?: unknown; error?: { code: string; message: string } } } } | null)?.data?.job;
    if (job !== undefined && job !== null && (job.status === 'succeeded' || job.status === 'failed')) {
      return job;
    }
    if (Date.now() > deadline) {
      throw new Error(`Job ${jobId} did not finish within ${timeoutMs} ms`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function isValidPngBytes(bytes: Buffer): boolean {
  return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

function isValidZipBytes(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.subarray(0, 4).toString('hex') === '504b0304';
}

describe('@jlc/api live headless E2E on mayx (bench-01 via HTTP API)', () => {
  it(
    'drives bench-01 through the HTTP API: three human gates → GATE3_APPROVED with full manufacturing package',
    async () => {
      const projectDir = copyBenchFixture();
      const bridge = await LcedaBridge.create({
        allowedModes: ['HALF_OFFLINE'],
        daemon: { preferredDisplay: 97 },
      });
      const manager = new WorkflowManager({ bridgeFactory: async () => bridge });
      const api: ApiServer = await createServer({ manager });
      const port = await new Promise<number>((resolvePort) => {
        api.server.listen(0, '127.0.0.1', () => {
          const address = api.server.address();
          resolvePort(typeof address === 'object' && address !== null ? address.port : 0);
        });
      });

      try {
        // 1) Register + spec validation
        const created = await request(port, 'POST', '/api/projects', { dir: projectDir });
        expect(created.status).toBe(200);
        const projectId = (created.data as { data: { projectId: string } }).data.projectId;

        const specRes = await request(port, 'POST', `/api/projects/${projectId}/spec/validate`);
        expect(specRes.status).toBe(200);
        expect((specRes.data as { data: { state: { currentState: string } } }).data.state.currentState).toBe('SPEC_DRAFT');

        // 2) BOM resolve against the live LCSC library, then rebase downstream IR hashes
        const bomRes = await request(port, 'POST', `/api/projects/${projectId}/bom/resolve`);
        expect(bomRes.status).toBe(200);
        const bomData = (bomRes.data as { data: { partCount: number; bomLock: BomLock } }).data;
        expect(bomData.partCount).toBeGreaterThan(0);
        rebaseDownstreamIrHashes(projectDir, bomData.bomLock);

        // 3) Human Gate 1 sign-off via the API
        const gate1 = await request(port, 'POST', `/api/projects/${projectId}/gates/gate1/approve`, { approvedBy: 'e2e-human' });
        expect(gate1.status).toBe(200);
        expect((gate1.data as { data: { state: { currentState: string } } }).data.state.currentState).toBe('GATE1_APPROVED');

        // 4) Schematic compile job (minutes-scale) → SCH_VERIFIED
        const schJob = await request(port, 'POST', `/api/projects/${projectId}/jobs`, { kind: 'sch_compile' });
        expect(schJob.status).toBe(202);
        const schFinished = await waitForJob(
          port,
          (schJob.data as { data: { jobId: string } }).data.jobId,
        );
        expect(schFinished.status).toBe('succeeded');

        const statusAfterSch = await request(port, 'GET', `/api/projects/${projectId}/status`);
        expect((statusAfterSch.data as { data: { state: { currentState: string } } }).data.state.currentState).toBe('SCH_VERIFIED');

        // 5) Human Gate 2 sign-off
        const gate2 = await request(port, 'POST', `/api/projects/${projectId}/gates/gate2/approve`, { approvedBy: 'e2e-human' });
        expect(gate2.status).toBe(200);

        // 6) PCB compile job → DELIVERED
        const pcbJob = await request(port, 'POST', `/api/projects/${projectId}/jobs`, { kind: 'pcb_compile' });
        expect(pcbJob.status).toBe(202);
        const pcbFinished = await waitForJob(
          port,
          (pcbJob.data as { data: { jobId: string } }).data.jobId,
        );
        expect(pcbFinished.status).toBe('succeeded');

        const statusAfterPcb = await request(port, 'GET', `/api/projects/${projectId}/status`);
        const pcbState = (statusAfterPcb.data as { data: { state: { currentState: string; projectArtifacts: Record<string, string | undefined> } } }).data;
        expect(pcbState.state.currentState).toBe('DELIVERED');

        // 7) Human Gate 3 sign-off → GATE3_APPROVED
        const gate3 = await request(port, 'POST', `/api/projects/${projectId}/gates/gate3/approve`, { approvedBy: 'e2e-human' });
        expect(gate3.status).toBe(200);
        expect((gate3.data as { data: { state: { currentState: string } } }).data.state.currentState).toBe('GATE3_APPROVED');

        // 8) Every artifact downloads non-empty and valid through the API
        const artifacts: Array<{ kind: string; expectPng: boolean; expectZip: boolean }> = [
          { kind: 'schematic_png', expectPng: true, expectZip: false },
          { kind: 'pcb_top_png', expectPng: true, expectZip: false },
          { kind: 'pcb_bottom_png', expectPng: true, expectZip: false },
          { kind: 'gerber_zip', expectPng: false, expectZip: true },
          { kind: 'bom_csv', expectPng: false, expectZip: false },
          { kind: 'cpl_csv', expectPng: false, expectZip: false },
          { kind: 'delivery_report_md', expectPng: false, expectZip: false },
          { kind: 'delivery_report_json', expectPng: false, expectZip: false },
        ];
        for (const artifact of artifacts) {
          const res = await fetch(`http://127.0.0.1:${port}/api/projects/${projectId}/artifacts/${artifact.kind}`);
          expect(res.status).toBe(200);
          const bytes = Buffer.from(await res.arrayBuffer());
          expect(bytes.byteLength).toBeGreaterThan(0);
          if (artifact.expectPng) {
            expect(isValidPngBytes(bytes)).toBe(true);
          }
          if (artifact.expectZip) {
            expect(isValidZipBytes(bytes)).toBe(true);
          }
        }

        // 9) Offline audit of the delivered .eprj3 through the API
        const auditRes = await request(port, 'POST', '/api/audit', {
          eprj3Dir: pcbState.state.projectArtifacts?.eprj3Dir ?? '',
        });
        expect(auditRes.status).toBe(200);
        const auditData = (auditRes.data as { data: { ok: boolean; gates: Array<{ ok: boolean }> } }).data;
        expect(auditData.ok).toBe(true);
        expect(auditData.gates.every((g) => g.ok)).toBe(true);
      } finally {
        await api.close();
        await bridge.dispose();
      }
    },
    600_000,
  );

  it('rejects a second job of the same kind while one is running (409 JOB_CONFLICT)', async () => {
    const projectDir = copyBenchFixture();
    const bridge = await LcedaBridge.create({
      allowedModes: ['HALF_OFFLINE'],
      daemon: { preferredDisplay: 96 },
    });
    const manager = new WorkflowManager({ bridgeFactory: async () => bridge });
    const api: ApiServer = await createServer({ manager });
    const port = await new Promise<number>((resolvePort) => {
      api.server.listen(0, '127.0.0.1', () => {
        const address = api.server.address();
        resolvePort(typeof address === 'object' && address !== null ? address.port : 0);
      });
    });

    try {
      const created = await request(port, 'POST', '/api/projects', { dir: projectDir });
      const projectId = (created.data as { data: { projectId: string } }).data.projectId;
      await request(port, 'POST', `/api/projects/${projectId}/spec/validate`);
      const bomRes = await request(port, 'POST', `/api/projects/${projectId}/bom/resolve`);
      rebaseDownstreamIrHashes(
        projectDir,
        (bomRes.data as { data: { bomLock: BomLock } }).data.bomLock,
      );
      await request(port, 'POST', `/api/projects/${projectId}/gates/gate1/approve`, {});

      const first = await request(port, 'POST', `/api/projects/${projectId}/jobs`, { kind: 'sch_compile' });
      expect(first.status).toBe(202);
      const second = await request(port, 'POST', `/api/projects/${projectId}/jobs`, { kind: 'sch_compile' });
      expect(second.status).toBe(409);
      expect((second.data as { ok: false; error: { code: string } }).error.code).toBe('JOB_CONFLICT');

      const finished = await waitForJob(
        port,
        (first.data as { data: { jobId: string } }).data.jobId,
      );
      expect(finished.status).toBe('succeeded');
    } finally {
      await api.close();
      await bridge.dispose();
    }
  });
});
