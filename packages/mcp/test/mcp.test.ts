import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { type WishInput } from '@jlc/ir';
import {
  WorkflowError,
  type ResolveBomStageResult,
  type SearchCatalogPartsOptions,
  type SyncAndValidateResult,
  type WorkflowBomNeedsAnalysis,
  type WorkflowStateFile,
} from '@jlc/workflow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJlcWishMcpServer,
  type McpBomProposalResult,
  type McpSearchPartsResult,
  type McpWorkflowManager,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REAL_SAMPLE_EPRJ3 = resolve(
  __dirname,
  '../../eprj3/test/fixtures/real-lceda-sample',
);
const SRC_DIR = resolve(__dirname, '../src');

const EXPECTED_TOOL_NAMES = [
  'wish_analyze_bom',
  'wish_approve_gate',
  'wish_audit_eprj3',
  'wish_compile_pcb',
  'wish_compile_sch',
  'wish_get_reference_blocks',
  'wish_get_schema',
  'wish_init',
  'wish_propose_bom',
  'wish_resolve_bom',
  'wish_run',
  'wish_search_parts',
  'wish_search_parts_batch',
  'wish_status',
  'wish_validate_spec',
] as const;

type JsonRecord = Record<string, unknown>;

function parseToolText(result: unknown): JsonRecord {
  const res = result as {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  const first = res.content?.[0];
  expect(first?.type).toBe('text');
  expect(typeof first?.text).toBe('string');
  return JSON.parse(first!.text!) as JsonRecord;
}

function asRecord(value: unknown): Record<string, unknown> {
  expect(
    value !== null && typeof value === 'object' && !Array.isArray(value),
  ).toBe(true);
  return value as Record<string, unknown>;
}

function fieldNames(section: unknown): string[] {
  const fields = (section as { fields?: Array<{ name: string }> }).fields;
  return fields === undefined ? [] : fields.map((f) => f.name);
}

function guardrailCodes(section: unknown): string[] {
  const guardrails = (section as { guardrails?: Array<{ code: string }> })
    .guardrails;
  return guardrails === undefined ? [] : guardrails.map((g) => g.code);
}

async function connectClientServer(workflowManager: McpWorkflowManager) {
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

/** Full test double satisfying `McpWorkflowManager` without any casts. */
function createMockManager(): McpWorkflowManager {
  return {
    initProject: vi.fn(
      async (dir: string, wish?: WishInput): Promise<WorkflowStateFile> =>
        makeMockState({
          projectDir: dir,
          ...(wish ? { projectName: wish.projectName } : {}),
          currentState: 'INIT',
        }),
    ),
    getStatus: vi.fn(async (dir: string): Promise<SyncAndValidateResult> => ({
      state: makeMockState({ projectDir: dir, currentState: 'BOM_LOCKED' }),
      invalidatedGates: [],
      reasons: [],
    })),
    validateSpecStage: vi.fn(async (dir: string): Promise<WorkflowStateFile> =>
      makeMockState({ projectDir: dir, currentState: 'SPEC_DRAFT' }),
    ),
    resolveBomStage: vi.fn(
      async (dir: string): Promise<ResolveBomStageResult> => ({
        state: makeMockState({ projectDir: dir, currentState: 'BOM_LOCKED' }),
        bomLock: {
          schemaVersion: '1.0.0',
          projectName: 'mock-hw-project',
          specSha256: 'a'.repeat(64),
          parts: [],
        },
      }),
    ),
    analyzeBomNeeds: vi.fn(
      async (): Promise<WorkflowBomNeedsAnalysis> => ({
        hasWish: false,
        hasSpec: false,
        projectName: 'mock-hw-project',
        effectivePreferences: {
          goals: ['easy_solder'],
          preferredPassivePackage: '0603',
          origin: 'domestic',
        },
        detectedFeatures: ['ble'],
        detectedRoles: ['mcu'],
        conflicts: [
          '阻容按显式封装 0603 锁定（优先级 1 硬约束）；IC/连接器等其他器件优先按 easy_solder 选择易焊封装',
        ],
        clarificationQuestions: [
          {
            id: 'passive_package',
            topic: '阻容封装',
            question: '阻容器件锁定 0603 封装吗？',
          },
        ],
        strategySummary: 'Tier1 0603 lock + Tier3 easy_solder scoring',
      }),
    ),
    searchCatalogParts: vi.fn(
      async (): Promise<McpSearchPartsResult> => ({
        req: {
          role: 'resistor',
          description: '0603 10k pull-up',
          count: 1,
          specs: { ohms: 10000, package: '0603' },
        },
        source: 'golden_catalog',
        candidates: [
          {
            lcscId: 'C25804',
            partKey: 'res-10k-0603',
            name: 'Mock 0603 10k Resistor',
            description: '0603 10k',
            value: '10k',
            package: '0603',
            jlcTier: 'basic',
            origin: 'domestic',
            solderability: 'easy',
            score: 120,
            satisfiesHardConstraints: true,
            unmetConstraints: [],
            matchedReasons: ['role:resistor'],
            tradeoffs: [],
            warnings: [],
            source: 'golden_catalog',
          },
        ],
        appliedPreferences: {
          goals: ['easy_solder'],
          preferredPassivePackage: '0603',
          origin: 'domestic',
        },
        warnings: [],
      }),
    ),
    searchCatalogPartsBatch: vi.fn(
      async (
        queries: readonly SearchCatalogPartsOptions[],
        shared?: { source?: string; catalogPath?: string },
      ): Promise<{
        results: readonly McpSearchPartsResult[];
        totalQueries: number;
        batchElapsedMs: number;
      }> => ({
        results: queries.map(
          (): McpSearchPartsResult => ({
            req: {
              role: 'resistor',
              description: 'mock batch query',
              count: 1,
              specs: { package: '0603' },
            },
            source: 'golden_catalog',
            candidates: [
              {
                lcscId: 'C25804',
                partKey: 'res-10k-0603',
                name: 'Mock 0603 10k Resistor',
                package: '0603',
                jlcTier: 'basic',
                origin: 'domestic',
                gender: 'na',
                score: 120,
                satisfiesHardConstraints: true,
                unmetConstraints: [],
                warnings: [],
                source: 'golden_catalog',
              },
            ],
            appliedPreferences: {
              goals: ['easy_solder'],
              preferredPassivePackage: '0603',
              origin: 'domestic',
            },
            warnings: [],
          }),
        ),
        totalQueries: queries.length,
        batchElapsedMs: 12,
      }),
    ),
    getReferenceBlocks: vi.fn(
      async (options?: {
        query?: string;
        tags?: string[];
        category?: string;
        maxResults?: number;
      }): Promise<{
        blocks: Array<{
          id: string;
          name: string;
          slots: Array<{
            role: string;
            mandatory: boolean;
            recommendedLcscId: string;
            alternatives?: string[];
          }>;
          keyRules: string[];
        }>;
        totalBlocks: number;
        matched: number;
      }> => {
        const isRs485 =
          options?.query?.toLowerCase().includes('rs485') ?? false;
        return {
          blocks: [
            {
              id: isRs485 ? 'rs485-transceiver-bus' : 'industrial-24v-buck-5v',
              name: isRs485 ? 'RS-485 Bus' : '24V Buck',
              slots: [
                {
                  role: isRs485 ? 'rs485-transceiver' : 'buckswitch',
                  mandatory: true,
                  recommendedLcscId: 'C776902',
                  alternatives: ['C776903'],
                },
                {
                  role: isRs485 ? 'bus-termination' : 'input-fuse',
                  mandatory: false,
                  recommendedLcscId: 'C25804',
                },
              ],
              keyRules: isRs485
                ? ['DE/RE pull-ups 10k']
                : ['Input fuse 24V 2A'],
            },
          ],
          totalBlocks: 16,
          matched: 1,
        };
      },
    ),
    proposeBomStage: vi.fn(
      async (): Promise<McpBomProposalResult> => ({
        projectName: 'mock-hw-project',
        specSha256: 'c'.repeat(64),
        effectivePreferences: {
          goals: ['easy_solder'],
          preferredPassivePackage: '0603',
          origin: 'domestic',
        },
        conflicts: [
          '阻容按显式封装 0603 锁定（优先级 1 硬约束）；IC/连接器等其他器件优先按 easy_solder 选择易焊封装',
        ],
        warnings: [],
        clarificationQuestions: [
          {
            id: 'passive_package',
            topic: '阻容封装',
            question: '阻容器件锁定 0603 封装吗？',
          },
        ],
        allHardConstraintsSatisfied: true,
        proposals: [
          {
            role: 'resistor',
            description: '0603 10k pull-up',
            count: 2,
            candidates: [
              {
                lcscId: 'C25804',
                partKey: 'res-10k-0603',
                name: 'Mock 0603 10k Resistor',
                package: '0603',
                jlcTier: 'basic',
                origin: 'domestic',
                score: 120,
                satisfiesHardConstraints: true,
                unmetConstraints: [],
                warnings: [],
              },
            ],
          },
        ],
      }),
    ),
    approveGate: vi.fn(async (dir: string, gate: string): Promise<WorkflowStateFile> =>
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
    compileSchematicStage: vi.fn(
      async (dir: string): Promise<{ state: WorkflowStateFile; result: unknown }> => ({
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
      }),
    ),
    compilePcbStage: vi.fn(
      async (dir: string): Promise<{ state: WorkflowStateFile; result: unknown }> => ({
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
      }),
    ),
    runWorkflow: vi.fn(
      async (
        dir: string,
        opts?: { auto?: boolean },
      ): Promise<{ pausedAtGate: 'gate1' | null; state: WorkflowStateFile }> => ({
        pausedAtGate: opts?.auto ? null : 'gate1',
        state: makeMockState({
          projectDir: dir,
          currentState: opts?.auto ? 'GATE3_APPROVED' : 'BOM_LOCKED',
        }),
      }),
    ),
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

  it('lists all 15 wish_* tools with expected input schemas', async () => {
    const session = await connectClientServer(createMockManager());
    cleanups.push(session.close);

    const { tools } = await session.client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect([...byName.keys()].sort()).toEqual([...EXPECTED_TOOL_NAMES].sort());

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
    expect(byName.get('wish_init')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        projectDir: { type: 'string' },
        wish: { type: 'object' },
      },
      required: ['projectDir'],
    });
    expect(byName.get('wish_get_schema')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: [
            'all',
            'wish',
            'spec',
            'bomPreferences',
            'circuit',
            'pcb',
            'bomCatalog',
          ],
        },
        includeExamples: { type: 'boolean' },
        includeParts: { type: 'boolean' },
      },
    });
    expect(byName.get('wish_analyze_bom')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        projectDir: { type: 'string' },
        prompt: { type: 'string' },
        spec: { type: 'object' },
        wish: {},
        catalogPath: { type: 'string' },
      },
    });
    expect(byName.get('wish_search_parts')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        query: { type: 'string' },
        role: { type: 'string' },
        category: { type: 'string' },
        preferredPackage: { type: 'string' },
        origin: {
          type: 'string',
          enum: ['domestic', 'international', 'any'],
        },
        requiredFeatures: { type: 'array', items: { type: 'string' } },
        goals: { type: 'array' },
        preferModule: { type: 'boolean' },
        allowBareRfChip: { type: 'boolean' },
        limit: { type: 'integer' },
        catalogPath: { type: 'string' },
        source: { type: 'string', enum: ['catalog', 'local', 'auto', 'live'] },
        mounting: {
          type: 'string',
          enum: ['smd', 'through_hole', 'any'],
        },
        gender: { type: 'string', enum: ['male', 'female', 'any'] },
        ohms: { type: 'number' },
        farads: { type: 'number' },
        henrys: { type: 'number' },
        minPowerW: { type: 'number' },
        minVoltageV: { type: 'number' },
        minCurrentA: { type: 'number' },
        pinCount: { type: 'integer' },
        pitchMm: { type: 'number' },
        requiredCapabilities: { type: 'array', items: { type: 'string' } },
        avoidPackages: { type: 'array', items: { type: 'string' } },
        basicOnly: { type: 'boolean' },
        inStockOnly: { type: 'boolean' },
      },
    });
    expect(byName.get('wish_propose_bom')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        projectDir: { type: 'string' },
        source: { type: 'string', enum: ['catalog', 'local', 'auto', 'live'] },
        topK: { type: 'integer' },
        bomPreferencesOverride: { type: 'object' },
        catalogPath: { type: 'string' },
      },
      required: ['projectDir'],
    });
    expect(byName.get('wish_search_parts_batch')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        queries: { type: 'array', minItems: 1, maxItems: 20 },
        source: { type: 'string', enum: ['catalog', 'local', 'auto', 'live'] },
        catalogPath: { type: 'string' },
      },
      required: ['queries'],
    });
    expect(byName.get('wish_get_reference_blocks')?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        query: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        category: { type: 'string' },
        maxResults: { type: 'integer' },
      },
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

  it('invokes the 8 pipeline wish_* tools cleanly and returns structured JSON payloads', async () => {
    const mockManager = createMockManager();
    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const stdoutSpy = vi.spyOn(process.stdout, 'write');
    const logSpy = vi.spyOn(console, 'log');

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

  it('wish_init initializes a workspace from an inline wish', async () => {
    const mockManager = createMockManager();
    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const wish = {
      schemaVersion: '1.0.0',
      projectName: 'inline-wish-project',
      title: 'Inline Wish',
      prompt: '0603 封装 易于焊接 国产带蓝牙功能的mcu',
      constraints: [],
      targetApps: [],
    };

    const res = await session.client.callTool({
      name: 'wish_init',
      arguments: { projectDir: '/tmp/proj-init', wish },
    });
    expect(res.isError).not.toBe(true);
    expect(parseToolText(res)).toMatchObject({
      ok: true,
      projectDir: '/tmp/proj-init',
      state: { currentState: 'INIT', projectName: 'inline-wish-project' },
    });
    expect(mockManager.initProject).toHaveBeenCalledWith('/tmp/proj-init', wish);
  });

  it('wish_get_schema returns full documentation for target=all and filtered sections', async () => {
    const session = await connectClientServer(createMockManager());
    cleanups.push(session.close);

    const allRes = await session.client.callTool({
      name: 'wish_get_schema',
      arguments: { target: 'all' },
    });
    expect(allRes.isError).not.toBe(true);
    const all = parseToolText(allRes);
    expect(all.ok).toBe(true);
    expect(all.target).toBe('all');
    for (const key of [
      'wish',
      'spec',
      'bomPreferences',
      'circuit',
      'pcb',
      'bomCatalog',
    ]) {
      expect(all[key]).toBeDefined();
    }
    expect(fieldNames(all.wish)).toEqual(
      expect.arrayContaining([
        'schemaVersion',
        'projectName',
        'title',
        'prompt',
        'constraints',
        'targetApps',
        'notes',
      ]),
    );
    expect(guardrailCodes(all.spec)).toEqual(
      expect.arrayContaining(['G001', 'G002', 'G003', 'G004', 'G005', 'G006']),
    );
    expect(fieldNames(all.bomPreferences)).toEqual(
      expect.arrayContaining([
        'goals',
        'preferredPassivePackage',
        'origin',
        'preferBasicParts',
        'avoidPackages',
        'allowBareRfChip',
      ]),
    );
    expect(asRecord(all.wish).exampleValid).toBe(true);
    expect(asRecord(all.spec).exampleValid).toBe(true);
    expect(asRecord(all.circuit).exampleValid).toBe(true);
    expect(asRecord(all.pcb).exampleValid).toBe(true);
    const allBomCatalog = asRecord(all.bomCatalog);
    expect(allBomCatalog.available).toBe(true);
    expect(allBomCatalog.partCount).toBeGreaterThan(0);

    const prefsRes = await session.client.callTool({
      name: 'wish_get_schema',
      arguments: { target: 'bomPreferences' },
    });
    expect(prefsRes.isError).not.toBe(true);
    const prefs = parseToolText(prefsRes);
    expect(prefs.bomPreferences).toBeDefined();
    expect(prefs.wish).toBeUndefined();
    expect(prefs.spec).toBeUndefined();
    expect(prefs.circuit).toBeUndefined();
    expect(prefs.pcb).toBeUndefined();

    const catalogRes = await session.client.callTool({
      name: 'wish_get_schema',
      arguments: { target: 'bomCatalog' },
    });
    expect(catalogRes.isError).not.toBe(true);
    const catalog = parseToolText(catalogRes);
    const catalogBom = asRecord(catalog.bomCatalog);
    expect(catalogBom.available).toBe(true);
    expect(typeof catalogBom.partCount).toBe('number');
    expect(
      Array.isArray(catalogBom.bleParts) && catalogBom.bleParts.length > 0,
    ).toBe(true);
    expect(
      Object.keys(asRecord(catalogBom.packages)).length,
    ).toBeGreaterThan(0);
    // Default payload stays compact: no parts index without includeParts.
    expect(catalogBom.parts).toBeUndefined();

    const noExamplesRes = await session.client.callTool({
      name: 'wish_get_schema',
      arguments: { target: 'wish', includeExamples: false },
    });
    expect(noExamplesRes.isError).not.toBe(true);
    const noExamples = parseToolText(noExamplesRes);
    const noExamplesWish = asRecord(noExamples.wish);
    expect(noExamplesWish.example).toBeUndefined();
    expect(noExamplesWish.exampleValid).toBeUndefined();
  });

  it('wish_analyze_bom turns customer phrases into structured BOM preferences and rejects empty calls', async () => {
    const mockManager = createMockManager();
    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const prompt =
      '我要0603封装的电阻，易于焊接，国产带蓝牙功能的mcu';
    const res = await session.client.callTool({
      name: 'wish_analyze_bom',
      arguments: { prompt },
    });
    expect(res.isError).not.toBe(true);
    const payload = parseToolText(res);
    expect(payload.ok).toBe(true);
    expect(payload.hasWish).toBe(false);
    expect(payload.hasSpec).toBe(false);
    const effectivePreferences = payload.effectivePreferences as Record<
      string,
      unknown
    >;
    expect(effectivePreferences.preferredPassivePackage).toBe('0603');
    expect(effectivePreferences.goals).toContain('easy_solder');
    expect(effectivePreferences.origin).toBe('domestic');
    expect(payload.detectedRoles).toContain('mcu');
    expect(payload.detectedFeatures).toContain('ble');
    expect(
      (payload.conflicts as string[]).some((c) => c.includes('0603')),
    ).toBe(true);
    expect((payload.clarificationQuestions as unknown[]).length).toBeGreaterThan(0);
    expect((payload.strategySummary as string).length).toBeGreaterThan(0);
    expect(mockManager.analyzeBomNeeds).toHaveBeenCalledWith({ prompt });

    const emptyRes = await session.client.callTool({
      name: 'wish_analyze_bom',
      arguments: {},
    });
    expect(emptyRes.isError).toBe(true);
    const empty = parseToolText(emptyRes);
    expect(empty).toMatchObject({
      ok: false,
      error: {
        code: 'MISSING_ANALYSIS_INPUT',
        message: expect.stringContaining(
          'at least one of projectDir, prompt, spec, or wish',
        ),
      },
    });
    expect(asRecord(empty.error).details).toMatchObject({
      provided: [],
      required: ['projectDir', 'prompt', 'spec', 'wish'],
    });
  });

  it('wish_search_parts forwards structured constraints and returns scored candidates with hard-constraint flags', async () => {
    const mockManager = createMockManager();
    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const res = await session.client.callTool({
      name: 'wish_search_parts',
      arguments: {
        query: '国产带蓝牙功能的mcu',
        goals: ['domestic_first'],
        preferModule: true,
        limit: 5,
      },
    });
    expect(res.isError).not.toBe(true);
    const payload = parseToolText(res);
    expect(payload.ok).toBe(true);
    expect(payload.candidateCount).toBe(1);
    expect(payload.source).toBe('golden_catalog');
    const candidates = payload.candidates as Array<Record<string, unknown>>;
    const candidate = asRecord(candidates[0]);
    expect(candidate.lcscId).toBe('C25804');
    expect(candidate.satisfiesHardConstraints).toBe(true);
    expect(Array.isArray(candidate.unmetConstraints)).toBe(true);
    expect(typeof candidate.score).toBe('number');
    expect(mockManager.searchCatalogParts).toHaveBeenCalledWith({
      query: '国产带蓝牙功能的mcu',
      goals: ['domestic_first'],
      preferModule: true,
      limit: 5,
    });
  });

  it('wish_propose_bom returns a non-mutating Top-K proposal preview', async () => {
    const mockManager = createMockManager();
    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const res = await session.client.callTool({
      name: 'wish_propose_bom',
      arguments: {
        projectDir: '/tmp/proj-a',
        source: 'catalog',
        topK: 2,
      },
    });
    expect(res.isError).not.toBe(true);
    const payload = parseToolText(res);
    expect(payload.ok).toBe(true);
    expect(payload.projectName).toBe('mock-hw-project');
    expect(typeof payload.specSha256).toBe('string');
    const proposals = payload.proposals as Array<Record<string, unknown>>;
    expect(proposals[0]?.role).toBe('resistor');
    expect((proposals[0]?.candidates as unknown[]).length).toBe(1);
    expect(
      (payload.conflicts as string[]).some((c) => c.includes('0603')),
    ).toBe(true);
    expect(payload.allHardConstraintsSatisfied).toBe(true);
    expect(mockManager.proposeBomStage).toHaveBeenCalledWith('/tmp/proj-a', {
      source: 'catalog',
      topK: 2,
    });
  });

  it('wish_resolve_bom forwards resolutions / warnings / conflicts from the manager', async () => {
    const mockManager = createMockManager();
    mockManager.resolveBomStage = vi.fn(
      async (): Promise<ResolveBomStageResult> => ({
        state: makeMockState({ currentState: 'BOM_LOCKED' }),
        bomLock: {
          schemaVersion: '1.0.0',
          projectName: 'mock-hw-project',
          specSha256: 'a'.repeat(64),
          parts: [],
        },
        resolutions: [
          {
            role: 'resistor',
            count: 2,
            source: 'golden_catalog',
            part: {
              partKey: 'res-10k-0603',
              lcscId: 'C25804',
              deviceUuid: 'd',
              symbolUuid: 's',
              footprintUuid: 'f',
              jlcTier: 'basic',
              value: '10k',
              package: '0603',
              pins: [],
              footprintBboxMil: { minX: 0, minY: 0, maxX: 40, maxY: 20 },
              verifiedAt: '2026-12-04T10:00:00.000Z',
            },
            reasons: ['role:resistor'],
            warnings: [],
          },
        ],
        warnings: ['[resistor] RF guardrail note'],
        conflicts: ['阻容按显式封装 0603 锁定（优先级 1 硬约束）'],
      }),
    ) as McpWorkflowManager['resolveBomStage'];

    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const res = await session.client.callTool({
      name: 'wish_resolve_bom',
      arguments: { projectDir: '/tmp/proj-a' },
    });
    expect(res.isError).not.toBe(true);
    const payload = parseToolText(res);
    expect(payload.ok).toBe(true);
    expect(payload.state).toMatchObject({ currentState: 'BOM_LOCKED' });
    const resolutions = payload.resolutions as Array<Record<string, unknown>>;
    expect(resolutions).toHaveLength(1);
    expect(resolutions[0]?.role).toBe('resistor');
    expect(resolutions[0]?.source).toBe('golden_catalog');
    expect(payload.warnings).toContain('[resistor] RF guardrail note');
    expect(payload.conflicts).toHaveLength(1);
  });

  it('wish_get_schema includeParts=true surfaces the compact Golden Catalog part index; default stays compact', async () => {
    const session = await connectClientServer(createMockManager());
    cleanups.push(session.close);

    const partsRes = await session.client.callTool({
      name: 'wish_get_schema',
      arguments: { target: 'bomCatalog', includeParts: true },
    });
    expect(partsRes.isError).not.toBe(true);
    const withParts = parseToolText(partsRes);
    const catalogBom = asRecord(withParts.bomCatalog);
    const parts = catalogBom.parts as Array<Record<string, unknown>>;
    expect(Array.isArray(parts)).toBe(true);
    expect(parts.length).toBeGreaterThanOrEqual(90);
    const usbc = parts.find((p) => p.lcscId === 'C165948');
    expect(usbc).toBeDefined();
    expect(usbc?.partKey).toBe('usbc-16p-hroparts');
    expect(usbc?.dfmRisk).toBe('high');
    expect(typeof usbc?.dfmNotes).toBe('string');
    expect(usbc?.capabilities).toMatchObject({ usb_c: true });
    expect(usbc?.roles).toBeDefined();
    expect(usbc?.value).toBeDefined();
    expect(usbc?.package).toBeDefined();
    expect(usbc?.jlcTierHint).toBeDefined();
    expect(usbc?.origin).toBeDefined();
    expect(usbc?.solderability).toBeDefined();

    // includeParts also works with target=all
    const allPartsRes = await session.client.callTool({
      name: 'wish_get_schema',
      arguments: { target: 'all', includeParts: true },
    });
    expect(allPartsRes.isError).not.toBe(true);
    expect(
      Array.isArray(asRecord(parseToolText(allPartsRes).bomCatalog).parts),
    ).toBe(true);

    // Default (includeParts omitted) keeps the payload compact.
    const defaultRes = await session.client.callTool({
      name: 'wish_get_schema',
      arguments: { target: 'bomCatalog' },
    });
    expect(defaultRes.isError).not.toBe(true);
    expect(
      asRecord(parseToolText(defaultRes).bomCatalog).parts,
    ).toBeUndefined();
  });

  it('wish_get_reference_blocks returns curated blocks with required & companion slots', async () => {
    const mockManager = createMockManager();
    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const rs485Res = await session.client.callTool({
      name: 'wish_get_reference_blocks',
      arguments: { query: 'RS485' },
    });
    expect(rs485Res.isError).not.toBe(true);
    const rs485 = parseToolText(rs485Res);
    expect(rs485.ok).toBe(true);
    const rs485Blocks = rs485.blocks as Array<Record<string, unknown>>;
    expect(rs485Blocks.length).toBeGreaterThan(0);
    const block = asRecord(rs485Blocks[0]);
    expect(block.id).toBe('rs485-transceiver-bus');
    const slots = block.slots as Array<Record<string, unknown>>;
    expect(slots.length).toBeGreaterThanOrEqual(2);
    expect(asRecord(slots[0]).mandatory).toBe(true);
    expect(asRecord(slots[0]).recommendedLcscId).toBeTruthy();
    expect(asRecord(slots[1]).mandatory).toBe(false);
    expect(Array.isArray(block.keyRules)).toBe(true);
    expect((block.keyRules as unknown[]).length).toBeGreaterThan(0);
    expect(mockManager.getReferenceBlocks).toHaveBeenCalledWith({ query: 'RS485' });

    const buckRes = await session.client.callTool({
      name: 'wish_get_reference_blocks',
      arguments: { query: '24V buck', maxResults: 3 },
    });
    expect(buckRes.isError).not.toBe(true);
    const buck = parseToolText(buckRes);
    const buckBlocks = buck.blocks as Array<Record<string, unknown>>;
    expect(asRecord(buckBlocks[0]).id).toBe('industrial-24v-buck-5v');
    expect(buck.totalBlocks).toBe(16);
  });

  it('wish_search_parts_batch forwards structured queries and shared options in one call', async () => {
    const mockManager = createMockManager();
    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const queries = [
      { query: '0.1Ω 采样电阻', ohms: 0.1, minPowerW: 0.25, mounting: 'smd' },
      { query: '3P 直插 排母', gender: 'female', pinCount: 3 },
    ];

    const res = await session.client.callTool({
      name: 'wish_search_parts_batch',
      arguments: {
        queries,
        source: 'catalog',
        catalogPath: '/tmp/golden-basic-parts.json',
      },
    });
    expect(res.isError).not.toBe(true);
    const payload = parseToolText(res);
    expect(payload.ok).toBe(true);
    expect(payload.totalQueries).toBe(2);
    expect(payload.batchElapsedMs).toBe(12);
    const results = payload.results as Array<Record<string, unknown>>;
    expect(results).toHaveLength(2);
    const first = asRecord(results[0]);
    expect(first.source).toBe('golden_catalog');
    const firstCandidate = asRecord(
      (first.candidates as Array<Record<string, unknown>>)[0],
    );
    expect(firstCandidate.lcscId).toBe('C25804');
    expect(firstCandidate.gender).toBe('na');

    expect(mockManager.searchCatalogPartsBatch).toHaveBeenCalledWith(
      queries,
      { source: 'catalog', catalogPath: '/tmp/golden-basic-parts.json' },
    );
  });

  it('wish_propose_bom and wish_resolve_bom expose lintReport, costSummary, unresolvedSlots and requirementBindings', async () => {
    const mockManager = createMockManager();
    mockManager.proposeBomStage = vi.fn(
      async (): Promise<McpBomProposalResult> => ({
        projectName: 'mock-hw-project',
        specSha256: 'c'.repeat(64),
        effectivePreferences: {
          goals: ['easy_solder'],
          preferredPassivePackage: '0603',
          origin: 'domestic',
        },
        conflicts: [],
        warnings: [],
        clarificationQuestions: [],
        allHardConstraintsSatisfied: true,
        proposals: [
          {
            role: 'resistor',
            description: '0603 10k pull-up',
            count: 2,
            candidates: [
              {
                lcscId: 'C25804',
                partKey: 'res-10k-0603',
                package: '0603',
                jlcTier: 'basic',
                origin: 'domestic',
                score: 120,
                satisfiesHardConstraints: true,
                unmetConstraints: [],
                warnings: [],
              },
            ],
          },
        ],
        unresolvedSlots: 1,
        costSummary: {
          uniqueParts: 1,
          totalInstances: 2,
          basicCount: 1,
          preferredCount: 0,
          extendedCount: 0,
          estimatedExtendedFeeUsd: 0,
          unitPartsCostUsd: 0.02,
          lowStockPartKeys: [],
        },
        lintReport: {
          ok: false,
          errorCount: 1,
          warningCount: 0,
          issues: [
            {
              code: 'B001',
              severity: 'error',
              message: 'unresolved slot',
            },
          ],
          unresolvedSlots: 1,
          costSummary: {
            uniqueParts: 1,
            totalInstances: 2,
            basicCount: 1,
            preferredCount: 0,
            extendedCount: 0,
            estimatedExtendedFeeUsd: 0,
            unitPartsCostUsd: 0.02,
            lowStockPartKeys: [],
          },
          checkedAt: '2026-12-05T00:00:00.000Z',
        },
      }),
    ) as McpWorkflowManager['proposeBomStage'];
    mockManager.resolveBomStage = vi.fn(
      async (): Promise<ResolveBomStageResult> => ({
        state: makeMockState({ currentState: 'BOM_LOCKED' }),
        bomLock: {
          schemaVersion: '1.0.0',
          projectName: 'mock-hw-project',
          specSha256: 'a'.repeat(64),
          parts: [],
        },
        resolutions: [
          {
            role: 'resistor',
            count: 2,
            source: 'golden_catalog',
            part: {
              partKey: 'res-10k-0603',
              lcscId: 'C25804',
              deviceUuid: 'd',
              symbolUuid: 's',
              footprintUuid: 'f',
              jlcTier: 'basic',
              value: '10k',
              package: '0603',
              pins: [],
              footprintBboxMil: { minX: 0, minY: 0, maxX: 40, maxY: 20 },
              verifiedAt: '2026-12-04T10:00:00.000Z',
            },
            reasons: ['role:resistor'],
            warnings: [],
          },
        ],
        warnings: [],
        conflicts: [],
        lintReport: {
          ok: true,
          errorCount: 0,
          warningCount: 1,
          issues: [],
          unresolvedSlots: 0,
          costSummary: {
            uniqueParts: 1,
            totalInstances: 2,
            basicCount: 1,
            preferredCount: 0,
            extendedCount: 0,
            estimatedExtendedFeeUsd: 0,
            unitPartsCostUsd: 0.02,
            lowStockPartKeys: [],
          },
          checkedAt: '2026-12-05T00:00:00.000Z',
        },
        costSummary: {
          uniqueParts: 1,
          totalInstances: 2,
          basicCount: 1,
          preferredCount: 0,
          extendedCount: 0,
          estimatedExtendedFeeUsd: 0,
          unitPartsCostUsd: 0.02,
          lowStockPartKeys: [],
        },
        requirementBindings: [
          {
            reqId: 'req-cc-pulldown',
            role: 'resistor',
            count: 2,
            partKey: 'res-10k-0603',
            lcscId: 'C25804',
          },
        ],
      }),
    ) as McpWorkflowManager['resolveBomStage'];

    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const proposeRes = await session.client.callTool({
      name: 'wish_propose_bom',
      arguments: { projectDir: '/tmp/proj-a' },
    });
    expect(proposeRes.isError).not.toBe(true);
    const proposal = parseToolText(proposeRes);
    expect(proposal.unresolvedSlots).toBe(1);
    expect(asRecord(proposal.lintReport)).toMatchObject({
      ok: false,
      errorCount: 1,
      unresolvedSlots: 1,
    });
    expect(asRecord(proposal.costSummary)).toMatchObject({
      uniqueParts: 1,
      unitPartsCostUsd: 0.02,
    });

    const resolveRes = await session.client.callTool({
      name: 'wish_resolve_bom',
      arguments: { projectDir: '/tmp/proj-a' },
    });
    expect(resolveRes.isError).not.toBe(true);
    const resolution = parseToolText(resolveRes);
    expect(asRecord(resolution.lintReport)).toMatchObject({ ok: true });
    expect(asRecord(resolution.costSummary)).toMatchObject({
      uniqueParts: 1,
    });
    const bindings = resolution.requirementBindings as Array<Record<string, unknown>>;
    expect(bindings).toHaveLength(1);
    expect(bindings[0]?.reqId).toBe('req-cc-pulldown');
    expect(bindings[0]?.partKey).toBe('res-10k-0603');
    expect(bindings[0]?.lcscId).toBe('C25804');
  });

  it('wish_search_parts_batch falls back to sequential searches and wish_get_reference_blocks reports TOOL_NOT_SUPPORTED when the hooks are absent', async () => {
    const mockManager = createMockManager();
    delete mockManager.searchCatalogPartsBatch;
    delete mockManager.getReferenceBlocks;

    const session = await connectClientServer(mockManager);
    cleanups.push(session.close);

    const batchRes = await session.client.callTool({
      name: 'wish_search_parts_batch',
      arguments: {
        queries: [
          { query: '0603 10k', role: 'resistor' },
          { query: '国产带蓝牙功能的mcu', role: 'mcu' },
        ],
      },
    });
    expect(batchRes.isError).not.toBe(true);
    const batch = parseToolText(batchRes);
    expect(batch.totalQueries).toBe(2);
    const results = batch.results as Array<Record<string, unknown>>;
    expect(results).toHaveLength(2);
    expect(mockManager.searchCatalogParts).toHaveBeenCalledTimes(2);

    const blocksRes = await session.client.callTool({
      name: 'wish_get_reference_blocks',
      arguments: { query: 'RS485' },
    });
    expect(blocksRes.isError).toBe(true);
    const blocksError = parseToolText(blocksRes);
    expect(blocksError).toMatchObject({
      ok: false,
      error: { code: 'TOOL_NOT_SUPPORTED' },
    });
  });

  it('returns isError: true with structured error envelopes on WorkflowError and invalid inputs', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'jlc-mcp-test-'));
    cleanups.push(async () => rm(tmpDir, { recursive: true, force: true }));

    const mockManager = createMockManager();
    mockManager.approveGate = vi.fn(async () => {
      throw new WorkflowError(
        'UPSTREAM_HASH_INVALIDATED',
        'Upstream spec.yaml changed after BOM lock',
        { invalidatedGates: ['gate1'] },
      );
    }) as McpWorkflowManager['approveGate'];
    mockManager.getStatus = vi.fn(async () => {
      throw new WorkflowError(
        'WORKSPACE_NOT_INITIALIZED',
        'Missing state.json',
        { projectDir: '/tmp/missing' },
      );
    }) as McpWorkflowManager['getStatus'];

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

    // DEF-06: causeCode / causeDetails / triedQueries / unmetConstraints /
    // closestCandidates / conflicts must survive into error.details verbatim.
    mockManager.resolveBomStage = vi.fn(
      async (): Promise<ResolveBomStageResult> => {
        throw new WorkflowError(
          'STAGE_EXECUTION_FAILED',
          'BOM resolution failed',
          {
            projectDir: '/tmp/proj',
            projectName: 'mock-hw-project',
            causeCode: 'PART_NOT_FOUND',
            causeDetails: {
              role: 'resistor',
              triedQueries: ['0603 10k pull-up', '10k resistor 0603'],
              unmetConstraints: ['origin=domestic'],
              closestCandidates: [],
            },
            conflicts: ['阻容按显式封装 0603 锁定（优先级 1 硬约束）'],
          },
        );
      },
    ) as McpWorkflowManager['resolveBomStage'];

    const errBom = await session.client.callTool({
      name: 'wish_resolve_bom',
      arguments: { projectDir: '/tmp/proj' },
    });
    expect(errBom.isError).toBe(true);
    const bomError = parseToolText(errBom).error as Record<string, unknown>;
    expect(bomError.code).toBe('STAGE_EXECUTION_FAILED');
    expect(bomError.details).toMatchObject({
      causeCode: 'PART_NOT_FOUND',
      causeDetails: {
        role: 'resistor',
        triedQueries: ['0603 10k pull-up', '10k resistor 0603'],
        unmetConstraints: ['origin=domestic'],
        closestCandidates: [],
      },
      conflicts: ['阻容按显式封装 0603 锁定（优先级 1 硬约束）'],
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
