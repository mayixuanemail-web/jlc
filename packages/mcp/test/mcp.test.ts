import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WorkflowError, WorkflowManager, type WorkflowStateFile } from '@jlc/workflow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createJlcWishMcpServer } from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REAL_SAMPLE_EPRJ3 = resolve(
  __dirname,
  '../../eprj3/test/fixtures/real-lceda-sample',
);
const SRC_DIR = resolve(__dirname, '../src');

function makeMockState(
  overrides: Partial<WorkflowStateFile> = {},
): WorkflowStateFile {
  return {
    schemaVersion: '1.0.0',
    projectName: 'mock-hw-project',
    projectDir: '/tmp/mock-hw-project',
    currentState: 'INIT',
    mode: 'interactive',
    updatedAt: '2026-12-04T10:00:00.000Z',
    irHashes: {},
    gates: {},
    history: [],
    ...overrides,
  };
}

function parseToolText(result: unknown): Record<string, unknown> {
  const res = result as {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  const first = res.content?.[0];
  expect(first?.type).toBe('text');
  expect(typeof first?.text).toBe('string');
  return JSON.parse(first!.text!) as Record<string, unknown>;
}

async function connectClientServer(workflowManager: WorkflowManager) {
  const server = createJlcWishMcpServer({ workflowManager });
  const client = new Client({
    name: 'jlc-mcp-test-client',
    version: '0.1.0',
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return {
    server,
    client,
    close: async () => {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

describe('@jlc/mcp server', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
    vi.restoreAllMocks();
  });

  it('lists all 8 wish_* tools with expected input schemas', async () => {
    const mockManager = {} as unknown as WorkflowManager;
    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const { tools } = await session.client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect([...byName.keys()].sort()).toEqual([
      'wish_approve_gate',
      'wish_audit_eprj3',
      'wish_compile_pcb',
      'wish_compile_sch',
      'wish_resolve_bom',
      'wish_run',
      'wish_status',
      'wish_validate_spec',
    ]);

    expect(byName.get('wish_status')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { projectDir: { type: 'string' } },
      required: ['projectDir'],
    });
    expect(byName.get('wish_validate_spec')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { projectDir: { type: 'string' } },
      required: ['projectDir'],
    });
    expect(byName.get('wish_resolve_bom')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { projectDir: { type: 'string' } },
      required: ['projectDir'],
    });
    expect(byName.get('wish_approve_gate')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        projectDir: { type: 'string' },
        gate: { type: 'string', enum: ['gate1', 'gate2', 'gate3'] },
        approvedBy: { type: 'string' },
      },
      required: ['projectDir', 'gate'],
    });
    expect(byName.get('wish_compile_sch')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { projectDir: { type: 'string' } },
      required: ['projectDir'],
    });
    expect(byName.get('wish_compile_pcb')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { projectDir: { type: 'string' } },
      required: ['projectDir'],
    });
    expect(byName.get('wish_run')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        projectDir: { type: 'string' },
        auto: { type: 'boolean' },
      },
      required: ['projectDir'],
    });
    expect(byName.get('wish_audit_eprj3')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        eprj3Dir: { type: 'string' },
        circuitIrPath: { type: 'string' },
      },
      required: ['eprj3Dir'],
    });
  });

  it('invokes all 8 wish_* tools cleanly and returns structured JSON payloads', async () => {
    const mockManager = {
      getStatus: vi.fn(async (dir: string) => ({
        state: makeMockState({ projectDir: dir, currentState: 'BOM_LOCKED' }),
        invalidatedGates: [],
        reasons: [],
      })),
      validateSpecStage: vi.fn(async (dir: string) =>
        makeMockState({ projectDir: dir, currentState: 'SPEC_DRAFT' }),
      ),
      resolveBomStage: vi.fn(async (dir: string) => ({
        state: makeMockState({ projectDir: dir, currentState: 'BOM_LOCKED' }),
        bomLock: {
          schemaVersion: '1.0.0',
          projectName: 'mock-hw-project',
          specSha256: 'a'.repeat(64),
          resolvedAt: '2026-12-04T10:00:00.000Z',
          parts: [],
        },
      })),
      approveGate: vi.fn(async (dir: string, gate: string) =>
        makeMockState({
          projectDir: dir,
          currentState:
            gate === 'gate1'
              ? 'GATE1_APPROVED'
              : gate === 'gate2'
                ? 'GATE2_APPROVED'
                : 'GATE3_APPROVED',
        }),
      ),
      compileSchematicStage: vi.fn(async (dir: string) => ({
        state: makeMockState({ projectDir: dir, currentState: 'SCH_VERIFIED' }),
        result: {
          projectName: 'mock-hw-project',
          roundsUsed: 1,
          png: {
            fileName: 'mock-schematic.png',
            mimeType: 'image/png',
            sizeBytes: 4,
            bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
          },
        },
      })),
      compilePcbStage: vi.fn(async (dir: string) => ({
        state: makeMockState({ projectDir: dir, currentState: 'DELIVERED' }),
        result: {
          projectDir: `${dir}/out/mock-hw-project.eprj3`,
          roundsUsed: 1,
          unroutedRatlines: 0,
          artifacts: [
            {
              kind: 'gerber_zip',
              fileName: 'Gerber.zip',
              path: `${dir}/out/Gerber.zip`,
              sizeBytes: 1024,
              sha256: 'b'.repeat(64),
            },
          ],
        },
      })),
      runWorkflow: vi.fn(async (dir: string, opts?: { auto?: boolean }) => ({
        pausedAtGate: opts?.auto ? null : ('gate1' as const),
        state: makeMockState({
          projectDir: dir,
          currentState: opts?.auto ? 'GATE3_APPROVED' : 'BOM_LOCKED',
        }),
      })),
    } as unknown as WorkflowManager;

    const stdoutSpy = vi.spyOn(process.stdout, 'write');
    const logSpy = vi.spyOn(console, 'log');

    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    // 1. wish_status
    const statusRes = await session.client.callTool({
      name: 'wish_status',
      arguments: { projectDir: '/tmp/proj-a' },
    });
    expect(statusRes.isError).not.toBe(true);
    expect(parseToolText(statusRes)).toMatchObject({
      ok: true,
      state: { currentState: 'BOM_LOCKED', projectDir: '/tmp/proj-a' },
      invalidatedGates: [],
      reasons: [],
    });

    // 2. wish_validate_spec
    const specRes = await session.client.callTool({
      name: 'wish_validate_spec',
      arguments: { projectDir: '/tmp/proj-a' },
    });
    expect(specRes.isError).not.toBe(true);
    expect(parseToolText(specRes)).toMatchObject({
      ok: true,
      state: { currentState: 'SPEC_DRAFT' },
    });

    // 3. wish_resolve_bom
    const bomRes = await session.client.callTool({
      name: 'wish_resolve_bom',
      arguments: { projectDir: '/tmp/proj-a' },
    });
    expect(bomRes.isError).not.toBe(true);
    expect(parseToolText(bomRes)).toMatchObject({
      ok: true,
      state: { currentState: 'BOM_LOCKED' },
      bomLock: { projectName: 'mock-hw-project' },
    });

    // 4. wish_approve_gate
    const gateRes = await session.client.callTool({
      name: 'wish_approve_gate',
      arguments: {
        projectDir: '/tmp/proj-a',
        gate: 'gate1',
        approvedBy: 'alice',
      },
    });
    expect(gateRes.isError).not.toBe(true);
    expect(parseToolText(gateRes)).toMatchObject({
      ok: true,
      gate: 'gate1',
      state: { currentState: 'GATE1_APPROVED' },
    });
    expect(mockManager.approveGate).toHaveBeenCalledWith(
      '/tmp/proj-a',
      'gate1',
      { approvedBy: 'alice' },
    );

    // 5. wish_compile_sch (also checks Uint8Array sanitization)
    const schRes = await session.client.callTool({
      name: 'wish_compile_sch',
      arguments: { projectDir: '/tmp/proj-a' },
    });
    expect(schRes.isError).not.toBe(true);
    expect(parseToolText(schRes)).toMatchObject({
      ok: true,
      state: { currentState: 'SCH_VERIFIED' },
      result: {
        roundsUsed: 1,
        png: {
          fileName: 'mock-schematic.png',
          bytes: { byteLength: 4 },
        },
      },
    });

    // 6. wish_compile_pcb
    const pcbRes = await session.client.callTool({
      name: 'wish_compile_pcb',
      arguments: { projectDir: '/tmp/proj-a' },
    });
    expect(pcbRes.isError).not.toBe(true);
    expect(parseToolText(pcbRes)).toMatchObject({
      ok: true,
      state: { currentState: 'DELIVERED' },
      result: { unroutedRatlines: 0 },
    });

    // 7. wish_run
    const runRes = await session.client.callTool({
      name: 'wish_run',
      arguments: { projectDir: '/tmp/proj-a', auto: true },
    });
    expect(runRes.isError).not.toBe(true);
    expect(parseToolText(runRes)).toMatchObject({
      ok: true,
      pausedAtGate: null,
      state: { currentState: 'GATE3_APPROVED' },
    });
    expect(mockManager.runWorkflow).toHaveBeenCalledWith('/tmp/proj-a', {
      auto: true,
    });

    // 8. wish_audit_eprj3 against real fixture
    const auditRes = await session.client.callTool({
      name: 'wish_audit_eprj3',
      arguments: { eprj3Dir: REAL_SAMPLE_EPRJ3 },
    });
    expect(auditRes.isError).not.toBe(true);
    const parsedAudit = parseToolText(auditRes);
    expect(parsedAudit).toMatchObject({
      ok: true,
      manifestValid: true,
      expectedFilesMissing: [],
      stage: 'full',
    });
    const auditObj = parsedAudit.audit as {
      ok: boolean;
      gates: Array<{ gate: string; ok: boolean }>;
      netlistAudit: { ok: boolean; diffs: unknown[] };
    };
    expect(auditObj.gates).toHaveLength(5);
    expect(auditObj.gates[0]).toMatchObject({ ok: true });
    expect(Array.isArray(auditObj.netlistAudit.diffs)).toBe(true);

    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('returns isError: true with structured error envelopes on WorkflowError and invalid inputs', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'jlc-mcp-test-'));
    cleanups.push(async () => rm(tmpDir, { recursive: true, force: true }));

    const mockManager = {
      approveGate: vi.fn(async () => {
        throw new WorkflowError(
          'UPSTREAM_HASH_INVALIDATED',
          'Upstream spec.yaml changed after BOM lock',
          { invalidatedGates: ['gate1'] },
        );
      }),
      getStatus: vi.fn(async () => {
        throw new WorkflowError(
          'WORKSPACE_NOT_INITIALIZED',
          'Missing state.json',
          { projectDir: '/tmp/missing' },
        );
      }),
    } as unknown as WorkflowManager;

    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const errStatus = await session.client.callTool({
      name: 'wish_status',
      arguments: { projectDir: '/tmp/missing' },
    });
    expect(errStatus.isError).toBe(true);
    expect(parseToolText(errStatus)).toEqual({
      ok: false,
      error: {
        code: 'WORKSPACE_NOT_INITIALIZED',
        message: 'Missing state.json',
        details: { projectDir: '/tmp/missing' },
      },
    });

    const errGate = await session.client.callTool({
      name: 'wish_approve_gate',
      arguments: { projectDir: '/tmp/proj', gate: 'gate1' },
    });
    expect(errGate.isError).toBe(true);
    expect(parseToolText(errGate)).toEqual({
      ok: false,
      error: {
        code: 'UPSTREAM_HASH_INVALIDATED',
        message: 'Upstream spec.yaml changed after BOM lock',
        details: { invalidatedGates: ['gate1'] },
      },
    });

    // Missing eprj3Dir
    const errAuditDir = await session.client.callTool({
      name: 'wish_audit_eprj3',
      arguments: { eprj3Dir: join(tmpDir, 'does-not-exist') },
    });
    expect(errAuditDir.isError).toBe(true);
    expect(parseToolText(errAuditDir)).toMatchObject({
      ok: false,
      error: { code: 'EPRJ3_NOT_FOUND' },
    });

    // Invalid circuitIrPath
    const badCircuitPath = join(tmpDir, 'bad-circuit.ir.json');
    await writeFile(badCircuitPath, '{ "invalid": true }', 'utf8');
    const errAuditCircuit = await session.client.callTool({
      name: 'wish_audit_eprj3',
      arguments: {
        eprj3Dir: REAL_SAMPLE_EPRJ3,
        circuitIrPath: badCircuitPath,
      },
    });
    expect(errAuditCircuit.isError).toBe(true);
    expect(parseToolText(errAuditCircuit)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_IR_FILE' },
    });

    // Invalid gate enum rejected by MCP SDK schema validation
    const errSchema = await session.client.callTool({
      name: 'wish_approve_gate',
      arguments: { projectDir: '/tmp/proj', gate: 'gate99' },
    });
    expect(errSchema.isError).toBe(true);
  });

  it('contains zero console.log or stdout writes inside packages/mcp/src', async () => {
    const entries = await readdir(SRC_DIR, { withFileTypes: true });
    const tsFiles = entries
      .filter((e) => e.isFile() && e.name.endsWith('.ts'))
      .map((e) => join(SRC_DIR, e.name));

    expect(tsFiles.length).toBeGreaterThanOrEqual(3);

    for (const filePath of tsFiles) {
      const content = await readFile(filePath, 'utf8');
      expect(content).not.toMatch(/\bconsole\.(log|info|debug|warn)\b/);
      expect(content).not.toMatch(/\bprocess\.stdout\b/);
    }
  });
});
