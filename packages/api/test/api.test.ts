import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import type { BomLock } from '@jlc/ir';
import { CircuitIRSchema, PcbIRSchema, sha256CanonicalJson } from '@jlc/ir';
import type { LiveLibraryClient } from '@jlc/catalog';
import type { CompilePcbResult, CompileSchematicResult } from '@jlc/compiler';
import { WorkflowManager } from '@jlc/workflow';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type ApiServer } from '../src/app.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

const tempDirs: string[] = [];

function createTempDir(prefix = 'jlc-api-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function copyBenchFixture(): string {
  const dir = createTempDir('jlc-api-bench-');
  cpSync(BENCH_DIR, dir, { recursive: true });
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

function buildMockLibraryClient(bom: BomLock): LiveLibraryClient {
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
          'JLCPCB Part Class': part.jlcTier === 'basic' ? 'Basic Part' : 'Extended Part',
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
      return { uuid: footprintUuid, pads: [], fullBBox: part.footprintBboxMil };
    },
  };
}

function createMockSchematicCompiler(delayMs = 0): typeof import('@jlc/compiler').compileSchematic {
  return async (options) => {
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    const tempProjDir = mkdtempSync(join(tmpdir(), 'jlc-mock-sch-'));
    tempDirs.push(tempProjDir);
    const manifestPath = join(tempProjDir, `${options.circuitIR.projectName}.eprj3`);
    writeFileSync(manifestPath, JSON.stringify({ name: options.circuitIR.projectName, format: 'folder' }), 'utf8');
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
    const { mkdirSync } = await import('node:fs');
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
    return {
      projectUuid: 'mock-proj-uuid',
      projectName: options.circuitIR.projectName,
      projectDir: options.projectDir,
      roundsUsed: 1,
      unroutedRatlines: 0,
      artifacts: [
        { kind: 'gerber_zip', fileName: 'Gerber.zip', path: gerberPath, sizeBytes: 6, sha256: sha },
        { kind: 'bom_csv', fileName: 'BOM.csv', path: bomPath, sizeBytes: 24, sha256: sha },
        { kind: 'cpl_csv', fileName: 'CPL.csv', path: cplPath, sizeBytes: 28, sha256: sha },
        { kind: 'pcb_top_png', fileName: `${options.circuitIR.projectName}-top.png`, path: topPngPath, sizeBytes: 8, sha256: sha },
        { kind: 'pcb_bottom_png', fileName: `${options.circuitIR.projectName}-bottom.png`, path: bottomPngPath, sizeBytes: 8, sha256: sha },
        { kind: 'delivery_report_json', fileName: 'delivery-report.json', path: reportJsonPath, sizeBytes: 44, sha256: sha },
        { kind: 'delivery_report_md', fileName: 'delivery-report.md', path: reportMdPath, sizeBytes: 19, sha256: sha },
      ],
    } as unknown as CompilePcbResult;
  };
}

function createManager(
  bom: BomLock,
  schematicCompilerDelayMs = 0,
): WorkflowManager {
  return new WorkflowManager({
    libraryClient: buildMockLibraryClient(bom),
    schematicCompiler: createMockSchematicCompiler(schematicCompilerDelayMs),
    pcbCompiler: createMockPcbCompiler(),
  });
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

async function startTestServer(
  manager: WorkflowManager,
  webDistDir?: string,
): Promise<{ api: ApiServer; port: number }> {
  const api = await createServer({ manager, ...(webDistDir ? { webDistDir } : {}) });
  const port = await new Promise<number>((resolvePort) => {
    api.server.listen(0, '127.0.0.1', () => {
      const address = api.server.address();
      resolvePort(typeof address === 'object' && address !== null ? address.port : 0);
    });
  });
  return { api, port };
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
  timeoutMs = 10_000,
): Promise<{ status: string; result?: unknown; error?: { code: string; message: string } }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await request(port, 'GET', `/api/jobs/${jobId}`);
    const job = (res.data as { data?: { job?: { status: string; result?: unknown; error?: { code: string; message: string } } } } | null)?.data?.job;
    if (job !== undefined && job !== null) {
      if (job.status === 'succeeded' || job.status === 'failed') {
        return job;
      }
    }
    if (Date.now() > deadline) {
      const last = await request(port, 'GET', `/api/jobs/${jobId}`);
      throw new Error(
        `Job ${jobId} did not finish within ${timeoutMs} ms; last=${JSON.stringify(last.data)}`,
      );
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

function openSse(
  port: number,
  path: string,
): { events: Array<{ type: string; data?: unknown }>; done: Promise<void> } {
  const events: Array<{ type: string; data?: unknown }> = [];
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolvePromise) => {
    resolveDone = resolvePromise;
  });
  const req = http.request({ host: '127.0.0.1', port, path }, (res) => {
    let buffer = '';
    res.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
        if (dataLine !== undefined) {
          events.push(JSON.parse(dataLine.slice(6)));
        }
      }
    });
    res.on('end', () => resolveDone());
    res.on('error', () => resolveDone());
  });
  req.on('error', () => resolveDone());
  req.end();
  return { events, done };
}

describe('@jlc/api HTTP layer', () => {
  it('serves health and rejects unknown routes', async () => {
    const { api, port } = await startTestServer(new WorkflowManager());
    try {
      const health = await request(port, 'GET', '/api/health');
      expect(health.status).toBe(200);
      expect((health.data as { ok: boolean; data: { status: string } }).data.status).toBe('ok');

      const unknown = await request(port, 'GET', '/api/nope');
      expect(unknown.status).toBe(404);
      expect((unknown.data as { ok: false; error: { code: string } }).error.code).toBe('INVALID_USAGE');
    } finally {
      await api.close();
    }
  });

  it('registers a project, validates spec, resolves BOM, and rejects out-of-order gate approval', async () => {
    const benchBom = JSON.parse(readFileSync(join(BENCH_DIR, 'bom.lock.json'), 'utf8')) as BomLock;
    const projectDir = copyBenchFixture();
    const { api, port } = await startTestServer(createManager(benchBom));
    try {
      const created = await request(port, 'POST', '/api/projects', { dir: projectDir });
      expect(created.status).toBe(200);
      const projectId = (created.data as { data: { projectId: string } }).data.projectId;

      const status = await request(port, 'GET', `/api/projects/${projectId}/status`);
      expect(status.status).toBe(200);
      expect((status.data as { data: { state: { currentState: string } } }).data.state.currentState).toBe('INIT');

      // Registering a directory without wish.yaml and without title/prompt fails cleanly.
      const badDir = createTempDir('jlc-api-empty-');
      const bad = await request(port, 'POST', '/api/projects', { dir: badDir });
      expect(bad.status).toBe(400);
      expect((bad.data as { ok: false; error: { code: string } }).error.code).toBe('INVALID_IR_FILE');

      const spec = await request(port, 'POST', `/api/projects/${projectId}/spec/validate`);
      expect(spec.status).toBe(200);
      expect((spec.data as { data: { state: { currentState: string } } }).data.state.currentState).toBe('SPEC_DRAFT');

      const specRead = await request(port, 'GET', `/api/projects/${projectId}/spec`);
      expect(specRead.status).toBe(200);
      expect((specRead.data as { data: { spec: { projectName: string } } }).data.spec.projectName).toBe('bench-01-usbc-ldo');

      const bom = await request(port, 'POST', `/api/projects/${projectId}/bom/resolve`);
      expect(bom.status).toBe(200);
      expect((bom.data as { data: { partCount: number } }).data.partCount).toBe(8);
      rebaseDownstreamIrHashes(projectDir, (bom.data as { data: { bomLock: BomLock } }).data.bomLock);

      const bomRead = await request(port, 'GET', `/api/projects/${projectId}/bom`);
      expect(bomRead.status).toBe(200);
      expect((bomRead.data as { data: { bomLock: { parts: unknown[] } } }).data.bomLock.parts.length).toBe(8);

      // Out-of-order gate approval is denied with the engine error code + 409.
      const earlyGate2 = await request(port, 'POST', `/api/projects/${projectId}/gates/gate2/approve`, {});
      expect(earlyGate2.status).toBe(409);
      expect((earlyGate2.data as { ok: false; error: { code: string } }).error.code).toBe('GATE_TRANSITION_DENIED');

      const gate1 = await request(port, 'POST', `/api/projects/${projectId}/gates/gate1/approve`, { approvedBy: 'alice' });
      expect(gate1.status).toBe(200);
      expect((gate1.data as { data: { state: { currentState: string } } }).data.state.currentState).toBe('GATE1_APPROVED');
    } finally {
      await api.close();
    }
  });

  it('runs sch/pcb compile jobs to DELIVERED, downloads artifacts, and approves gate 3', async () => {
    const benchBom = JSON.parse(readFileSync(join(BENCH_DIR, 'bom.lock.json'), 'utf8')) as BomLock;
    const projectDir = copyBenchFixture();
    const { api, port } = await startTestServer(createManager(benchBom));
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

      // Artifact not produced yet → 404 with engine-style envelope.
      const missing = await request(port, 'GET', `/api/projects/${projectId}/artifacts/schematic_png`);
      expect(missing.status).toBe(404);

      const schJob = await request(port, 'POST', `/api/projects/${projectId}/jobs`, { kind: 'sch_compile' });
      expect(schJob.status).toBe(202);
      const schJobId = (schJob.data as { data: { jobId: string } }).data.jobId;
      const schResult = await waitForJob(port, schJobId);
      expect(schResult.status).toBe('succeeded');

      const gate2 = await request(port, 'POST', `/api/projects/${projectId}/gates/gate2/approve`, {});
      expect(gate2.status).toBe(200);

      const pcbJob = await request(port, 'POST', `/api/projects/${projectId}/jobs`, { kind: 'pcb_compile' });
      const pcbJobId = (pcbJob.data as { data: { jobId: string } }).data.jobId;
      const pcbResult = await waitForJob(port, pcbJobId);
      expect(pcbResult.status).toBe('succeeded');

      // Download the schematic PNG: bytes + content type.
      const png = await fetch(`http://127.0.0.1:${port}/api/projects/${projectId}/artifacts/schematic_png`);
      expect(png.status).toBe(200);
      expect(png.headers.get('content-type')).toBe('image/png');
      const pngBytes = Buffer.from(await png.arrayBuffer());
      expect(pngBytes.subarray(0, 4).toString('hex')).toBe('89504e47');

      const unknownKind = await request(port, 'GET', `/api/projects/${projectId}/artifacts/not_a_kind`);
      expect(unknownKind.status).toBe(400);

      const gate3 = await request(port, 'POST', `/api/projects/${projectId}/gates/gate3/approve`, { approvedBy: 'bob' });
      expect(gate3.status).toBe(200);
      expect((gate3.data as { data: { state: { currentState: string } } }).data.state.currentState).toBe('GATE3_APPROVED');

      const jobs = await request(port, 'GET', `/api/projects/${projectId}/jobs`);
      expect((jobs.data as { data: { jobs: Array<{ status: string }> } }).data.jobs.length).toBe(2);
    } finally {
      await api.close();
    }
  });

  it('rejects concurrent jobs of the same kind with 409 JOB_CONFLICT', async () => {
    const benchBom = JSON.parse(readFileSync(join(BENCH_DIR, 'bom.lock.json'), 'utf8')) as BomLock;
    const projectDir = copyBenchFixture();
    const { api, port } = await startTestServer(createManager(benchBom, 400));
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

      const firstJobId = (first.data as { data: { jobId: string } }).data.jobId;
      const finished = await waitForJob(port, firstJobId);
      expect(finished.status).toBe('succeeded');
    } finally {
      await api.close();
    }
  });

  it('streams job progress over SSE (queued → started → succeeded)', async () => {
    const benchBom = JSON.parse(readFileSync(join(BENCH_DIR, 'bom.lock.json'), 'utf8')) as BomLock;
    const projectDir = copyBenchFixture();
    const { api, port } = await startTestServer(createManager(benchBom, 300));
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

      const submitted = await request(port, 'POST', `/api/projects/${projectId}/jobs`, { kind: 'sch_compile' });
      const jobId = (submitted.data as { data: { jobId: string } }).data.jobId;

      const stream = openSse(port, `/api/projects/${projectId}/jobs/${jobId}/events`);
      await stream.done;
      const types = stream.events.map((e) => e.type);
      expect(types).toContain('queued');
      expect(types).toContain('started');
      expect(types).toContain('succeeded');
      expect(types.indexOf('queued')).toBeLessThan(types.indexOf('started'));
      expect(types.indexOf('started')).toBeLessThan(types.indexOf('succeeded'));
    } finally {
      await api.close();
    }
  });

  it('drives wish_run auto job from INIT to GATE3_APPROVED', async () => {
    const benchBom = JSON.parse(readFileSync(join(BENCH_DIR, 'bom.lock.json'), 'utf8')) as BomLock;
    const projectDir = copyBenchFixture();
    const { api, port } = await startTestServer(createManager(benchBom));
    try {
      const created = await request(port, 'POST', '/api/projects', { dir: projectDir });
      const projectId = (created.data as { data: { projectId: string } }).data.projectId;
      await request(port, 'POST', `/api/projects/${projectId}/spec/validate`);
      const bomRes = await request(port, 'POST', `/api/projects/${projectId}/bom/resolve`);
      rebaseDownstreamIrHashes(
        projectDir,
        (bomRes.data as { data: { bomLock: BomLock } }).data.bomLock,
      );

      const runJob = await request(port, 'POST', `/api/projects/${projectId}/jobs`, { kind: 'run', auto: true });
      expect(runJob.status).toBe(202);
      const finished = await waitForJob(port, (runJob.data as { data: { jobId: string } }).data.jobId);
      expect(finished.status).toBe('succeeded');
      const state = (finished.result as { state: { currentState: string } }).state;
      expect(state.currentState).toBe('GATE3_APPROVED');
    } finally {
      await api.close();
    }
  });

  it('returns audit reports with ok flag for valid and failing .eprj3 directories', async () => {
    const { api, port } = await startTestServer(new WorkflowManager());
    try {
      const okDir = createTempDir('jlc-api-audit-ok-');
      writeFileSync(
        join(okDir, 'ok-proj.eprj3'),
        JSON.stringify({ name: 'ok-proj', format: 'folder', profile: { boards: {}, schematics: {}, sheets: {}, pcbs: {}, panels: {} } }),
        'utf8',
      );
      const okAudit = await request(port, 'POST', '/api/audit', { eprj3Dir: okDir });
      expect(okAudit.status).toBe(200);
      expect((okAudit.data as { data: { ok: boolean } }).data.ok).toBe(true);

      const failDir = createTempDir('jlc-api-audit-fail-');
      writeFileSync(
        join(failDir, 'fail-proj.eprj3'),
        JSON.stringify({
          name: 'fail-proj',
          format: 'folder',
          profile: {
            boards: {},
            schematics: { sch1: { name: 'Schematic1', uuid: 'sch-uuid-1' } },
            sheets: { sheet1: { schematic_uuid: 'sch-uuid-1', title: 'Page1' } },
            pcbs: {},
            panels: {},
          },
        }),
        'utf8',
      );
      const failAudit = await request(port, 'POST', '/api/audit', { eprj3Dir: failDir });
      expect(failAudit.status).toBe(200);
      expect((failAudit.data as { data: { ok: boolean } }).data.ok).toBe(false);

      const missing = await request(port, 'POST', '/api/audit', {});
      expect(missing.status).toBe(400);
      expect((missing.data as { ok: false; error: { code: string } }).error.code).toBe('INVALID_USAGE');
    } finally {
      await api.close();
    }
  });

  it('rejects malformed JSON bodies and unknown project ids', async () => {
    const benchBom = JSON.parse(readFileSync(join(BENCH_DIR, 'bom.lock.json'), 'utf8')) as BomLock;
    const { api, port } = await startTestServer(createManager(benchBom));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/projects`, {
        method: 'POST',
        body: '{not json',
        headers: { 'content-type': 'application/json' },
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: false; error: { code: string } };
      expect(body.error.code).toBe('INVALID_USAGE');

      const unknown = await request(port, 'GET', '/api/projects/proj-does-not-exist/status');
      expect(unknown.status).toBe(404);
      expect((unknown.data as { ok: false; error: { code: string } }).error.code).toBe('WORKSPACE_NOT_INITIALIZED');    } finally {
      await api.close();
    }
  });
});
