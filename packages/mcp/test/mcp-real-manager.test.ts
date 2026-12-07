import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  HardwareSpecSchema,
  parseYamlFile,
  sha256CanonicalJson,
} from '@jlc/ir';
import {
  WorkflowManager,
  type WorkflowManagerDeps,
} from '@jlc/workflow';
import { afterEach, describe, expect, it } from 'vitest';
import { createJlcWishMcpServer } from '../src/index.js';

/**
 * TC-C-02 补充：MCP 工具经真实 WorkflowManager（非 mock）端到端调用。
 * 覆盖 wish_status / wish_validate_spec 的真实状态机路径（不依赖 lceda-pro），
 * 以及 WP4 交互式 BOM 咨询工具：wish_get_schema（含 includeParts 紧凑部件索引）/
 * wish_init / wish_analyze_bom / wish_search_parts / wish_propose_bom /
 * wish_resolve_bom（真实 Golden Catalog + 注入的 mock 实时库客户端，永不打开 lceda-pro
 * 桥接），以及 WP-F 批量搜索 wish_search_parts_batch 与参考电路块
 * wish_get_reference_blocks（真实 reference-blocks.json）。
 */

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

const VALID_SPEC = `
schemaVersion: "1.0.0"
projectName: "mcp-real-spec"
title: "MCP Real Spec"
summary: "valid spec for real workflow manager"
estimatedComponentCount: 11
maxVoltageV: 5.5
isAcMains: false
featureTags:
  - "power_module"
board:
  layers: 2
  widthMm: 35
  heightMm: 22
  cornerRadiusMm: 1
  mountingHoles:
    - xMm: 18
      yMm: 3
      drillMm: 2.2
    - xMm: 18
      yMm: 19
      drillMm: 2.2
manufacturing:
  fab: "jlc_standard_2layer"
  minTraceMil: 6
  minClearanceMil: 6
  minDrillMil: 12
  minAnnularRingMil: 4
  copperToEdgeMil: 12
powerRails:
  - name: "VBUS"
    nominalVoltageV: 5.0
    maxVoltageV: 5.5
    maxCurrentMa: 1000
    source: "input"
    description: "USB Type-C 5V bus input"
  - name: "GND"
    nominalVoltageV: 0
    maxVoltageV: 0
    maxCurrentMa: 1000
    source: "ground"
    description: "Common ground reference"
interfaces: []
bomRequirements: []
acceptanceNotes: []
`;

const VIOLATING_SPEC = VALID_SPEC.replace('maxVoltageV: 5.5', 'maxVoltageV: 60');

/** BOM-focused spec: 0603 passives + domestic BLE MCU (mirrors customer wishes). */
const BOM_SPEC = `
schemaVersion: "1.0.0"
projectName: "mcp-real-bom"
title: "MCP Real BOM"
summary: "0603 阻容 易焊 国产带蓝牙功能的mcu"
estimatedComponentCount: 3
maxVoltageV: 5
isAcMains: false
featureTags: []
board:
  layers: 2
  widthMm: 50
  heightMm: 30
manufacturing:
  fab: "jlc_standard_2layer"
  minTraceMil: 6
  minClearanceMil: 6
  minDrillMil: 12
  minAnnularRingMil: 4
  copperToEdgeMil: 12
powerRails:
  - name: "VCC"
    nominalVoltageV: 5
    maxCurrentMa: 500
    source: "regulated"
  - name: "GND"
    nominalVoltageV: 0
    maxCurrentMa: 1000
    source: "ground"
interfaces: []
bomRequirements:
  - role: "resistor"
    description: "0603 10k pull-up"
    count: 2
    category: "resistor"
    specs: { ohms: 10000, package: "0603" }
  - role: "mcu"
    description: "国产带蓝牙功能的mcu"
    count: 1
    category: "mcu"
    preferModule: true
bomPreferences:
  goals: ["easy_solder"]
  preferredPassivePackage: "0603"
  origin: "domestic"
acceptanceNotes: []
`;

function wishYaml(projectName: string): string {
  return `schemaVersion: "1.0.0"\nprojectName: "${projectName}"\ntitle: "MCP Real"\nprompt: "wish"\nconstraints: []\ntargetApps: []\n`;
}

const MOCK_DEVICE = {
  uuid: 'mock-device-uuid',
  supplierId: 'C25804',
  name: 'Mock 0603 10k Resistor',
  manufacturer: 'Mock',
  manufacturerId: 'Mock-MF-10K',
  symbol: { uuid: 'mock-symbol-uuid', libraryUuid: 'mock-symbol-library' },
  footprint: {
    uuid: 'mock-footprint-uuid',
    libraryUuid: 'mock-footprint-library',
    name: '0603',
  },
};

const MOCK_SYMBOL_GEOMETRY = {
  pins: [
    { pinNumber: '1', pinName: 'A', x: 0, y: 0 },
    { pinNumber: '2', pinName: 'B', x: 0.4, y: 0 },
  ],
};

const MOCK_FOOTPRINT_GEOMETRY = {
  fullBBox: { minX: 0, minY: 0, maxX: 40, maxY: 20 },
};

/** Mock live library client (no lceda-pro bridge is ever created). */
function createResolvingLibraryClient():
  WorkflowManagerDeps['libraryClient'] {
  return {
    getSystemLibraryUuid: async () => 'mock-system-library-uuid',
    getDeviceByLcscId: async (lcscId: string) => ({
      ...MOCK_DEVICE,
      uuid: `mock-device-${lcscId}`,
      supplierId: lcscId,
    }),
    searchDevices: async () => [],
    getSymbolGeometry: async () => MOCK_SYMBOL_GEOMETRY,
    getFootprintGeometry: async () => MOCK_FOOTPRINT_GEOMETRY,
  } as unknown as WorkflowManagerDeps['libraryClient'];
}

async function connectRealServer(
  libraryClient?: WorkflowManagerDeps['libraryClient'],
) {
  const manager = new WorkflowManager(
    libraryClient !== undefined ? { libraryClient } : {},
  );
  const server = createJlcWishMcpServer({ workflowManager: manager });
  const client = new Client({
    name: 'jlc-mcp-acceptance-client',
    version: '0.1.0',
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return { server, client, manager };
}

type JsonRecord = Record<string, unknown>;

function parseToolText(result: unknown): JsonRecord {
  const res = result as {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  const first = res.content?.[0];
  expect(first?.type).toBe('text');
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

interface CandidateShape {
  lcscId: string;
  partKey?: string;
  package: string;
  features: string[];
  requiresExternalRf: boolean;
  satisfiesHardConstraints: boolean;
  gender?: string;
  unmetConstraints: string[];
  warnings: string[];
  score: number;
}

const workspaces: string[] = [];

async function makeWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'jlc-mcp-real-'));
  workspaces.push(root);
  return root;
}

async function writeWorkspaceFiles(
  dir: string,
  projectName: string,
  specYaml: string,
): Promise<void> {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'wish.yaml'), wishYaml(projectName), 'utf8');
  writeFileSync(join(dir, 'spec.yaml'), specYaml, 'utf8');
}

afterEach(async () => {
  for (const dir of workspaces.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('TC-C-02 MCP × 真实 WorkflowManager', () => {
  it('wish_status 报告真实 INIT 状态；wish_validate_spec 推进到 SPEC_DRAFT；违规 spec 返回 GUARDRAIL_FAILED', async () => {
    const { server, client, manager } = await connectRealServer();
    try {
      const dir = await makeWorkspace();
      await writeWorkspaceFiles(dir, 'mcp-real-spec', VALID_SPEC);
      // 经真实 WorkflowManager 初始化工作区（写 state.json，状态 INIT）
      await manager.initProject(dir);

      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name).sort()).toEqual(
        [...EXPECTED_TOOL_NAMES].sort(),
      );

      // 1) wish_status on a real, initialized workspace
      const statusRes = await client.callTool({
        name: 'wish_status',
        arguments: { projectDir: dir },
      });
      expect(statusRes.isError).toBeFalsy();
      const status = parseToolText(statusRes) as {
        ok: boolean;
        state: { currentState: string };
      };
      expect(status.ok).toBe(true);
      expect(status.state.currentState).toBe('INIT');

      // 2) wish_validate_spec advances real state machine to SPEC_DRAFT
      const okRes = await client.callTool({
        name: 'wish_validate_spec',
        arguments: { projectDir: dir },
      });
      expect(okRes.isError).toBeFalsy();
      const okPayload = parseToolText(okRes) as {
        ok: boolean;
        state: { currentState: string };
      };
      expect(okPayload.ok).toBe(true);
      expect(okPayload.state.currentState).toBe('SPEC_DRAFT');

      // 3) violating spec (60V) is rejected with GUARDRAIL_FAILED
      const badDir = await makeWorkspace();
      await writeWorkspaceFiles(badDir, 'mcp-real-bad', VIOLATING_SPEC);
      await manager.initProject(badDir);
      const badRes = await client.callTool({
        name: 'wish_validate_spec',
        arguments: { projectDir: badDir },
      });
      expect(badRes.isError).toBe(true);
      const badPayload = parseToolText(badRes) as {
        ok: boolean;
        error?: { code?: string; message?: string };
      };
      expect(badPayload.ok).toBe(false);
      expect(badPayload.error?.code).toBe('GUARDRAIL_FAILED');
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_get_schema 返回真实 Golden Catalog 统计（>= 90 parts）与 IR schema 文档', async () => {
    const { server, client } = await connectRealServer();
    try {
      const res = await client.callTool({
        name: 'wish_get_schema',
        arguments: { target: 'all' },
      });
      expect(res.isError).toBeFalsy();
      const payload = parseToolText(res);
      expect(payload.ok).toBe(true);
      expect(payload.target).toBe('all');

      const catalog = payload.bomCatalog as {
        available: boolean;
        source: string;
        partCount: number;
        originCounts: Record<string, number>;
        bleParts: unknown[];
        packages: Record<string, number>;
      };
      expect(catalog.available).toBe(true);
      expect(catalog.source).toBe('resolved');
      expect(catalog.partCount).toBeGreaterThanOrEqual(90);
      expect(catalog.originCounts.domestic).toBeGreaterThanOrEqual(48);
      expect(catalog.originCounts.international).toBeGreaterThanOrEqual(9);
      expect(
        (catalog.originCounts.domestic ?? 0) +
          (catalog.originCounts.international ?? 0),
      ).toBe(catalog.partCount);
      expect(catalog.bleParts.length).toBeGreaterThan(0);
      expect(Object.keys(catalog.packages).length).toBeGreaterThan(0);

      // IR schema documentation mirrors @jlc/ir Zod schemas
      expect(fieldNames(payload.wish)).toEqual(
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
      expect(guardrailCodes(payload.spec)).toContain('G005');
      expect(fieldNames(payload.bomPreferences)).toEqual(
        expect.arrayContaining(['goals', 'preferredPassivePackage', 'origin']),
      );
      expect(asRecord(payload.circuit).exampleValid).toBe(true);
      expect(asRecord(payload.pcb).exampleValid).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_get_schema includeParts=true 返回紧凑 Golden Catalog 部件索引（含 C165948 dfmRisk=high），默认不携带 parts', async () => {
    const { server, client } = await connectRealServer();
    try {
      const res = await client.callTool({
        name: 'wish_get_schema',
        arguments: { target: 'bomCatalog', includeParts: true },
      });
      expect(res.isError).toBeFalsy();
      const payload = parseToolText(res);
      expect(payload.ok).toBe(true);
      const catalog = asRecord(payload.bomCatalog);
      const parts = catalog.parts as Array<Record<string, unknown>>;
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
      expect(usbc?.jlcTierHint).toBe('extended');
      expect(usbc?.origin).toBe('international');
      expect(usbc?.solderability).toBe('medium');

      // 默认（不含 includeParts）保持紧凑载荷
      const defaultRes = await client.callTool({
        name: 'wish_get_schema',
        arguments: { target: 'bomCatalog' },
      });
      expect(defaultRes.isError).toBeFalsy();
      expect(asRecord(parseToolText(defaultRes).bomCatalog).parts).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_get_reference_blocks 返回匹配的参考电路块（RS485 / 24V buck），含必需与伴随 LCSC 槽位', async () => {
    const { server, client } = await connectRealServer();
    try {
      const rs485Res = await client.callTool({
        name: 'wish_get_reference_blocks',
        arguments: { query: 'RS485' },
      });
      expect(rs485Res.isError).toBeFalsy();
      const rs485 = parseToolText(rs485Res);
      expect(rs485.ok).toBe(true);
      const rs485Blocks = rs485.blocks as Array<Record<string, unknown>>;
      expect(rs485Blocks.length).toBeGreaterThan(0);
      const block = asRecord(rs485Blocks[0]);
      expect(block.id).toBe('rs485-transceiver-bus');
      const slots = block.slots as Array<Record<string, unknown>>;
      expect(slots.length).toBeGreaterThanOrEqual(2);
      const mandatory = slots.find((s) => asRecord(s).mandatory === true);
      expect(mandatory).toBeDefined();
      expect(asRecord(mandatory).recommendedLcscId).toMatch(/^C[0-9]+$/);
      expect(Array.isArray(asRecord(mandatory).alternatives)).toBe(true);
      const keyRules = block.keyRules as string[];
      expect(keyRules.length).toBeGreaterThan(0);
      expect(rs485.totalBlocks).toBe(16);

      const buckRes = await client.callTool({
        name: 'wish_get_reference_blocks',
        arguments: { query: '24V buck' },
      });
      expect(buckRes.isError).toBeFalsy();
      const buck = parseToolText(buckRes);
      const buckBlocks = buck.blocks as Array<Record<string, unknown>>;
      expect(asRecord(buckBlocks[0]).id).toBe('industrial-24v-buck-5v');
      expect((buck.blocks as unknown[]).length).toBeGreaterThan(0);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_search_parts_batch 一次执行多个结构化查询并干净转发 Plane A 过滤器', async () => {
    const { server, client } = await connectRealServer();
    try {
      const res = await client.callTool({
        name: 'wish_search_parts_batch',
        arguments: {
          queries: [
            {
              query: '0.1Ω 采样电阻',
              role: 'resistor',
              ohms: 0.1,
              minPowerW: 0.25,
              mounting: 'smd',
            },
            {
              query: '3P 直插 排母',
              gender: 'female',
              pinCount: 3,
            },
          ],
          source: 'catalog',
        },
      });
      expect(res.isError).toBeFalsy();
      const payload = parseToolText(res);
      expect(payload.ok).toBe(true);
      expect(payload.totalQueries).toBe(2);
      expect(typeof payload.batchElapsedMs).toBe('number');
      const results = payload.results as Array<{
        source: string;
        candidates: CandidateShape[];
      }>;
      expect(results).toHaveLength(2);

      // 查询 1：0.1Ω >= 0.25W 采样电阻（Plane A 数值过滤器转发到 Golden 约束）
      const shuntHits = results[0]?.candidates.filter(
        (c) => c.lcscId === 'C25334' || c.lcscId === 'C2929805',
      );
      expect(shuntHits?.length).toBeGreaterThan(0);

      // 查询 2：female 过滤器在满足硬约束的候选中干净生效（male 候选不得满足）
      const query2 = results[1]?.candidates ?? [];
      const satisfying = query2.filter((c) => c.satisfiesHardConstraints);
      expect(satisfying.length).toBeGreaterThan(0);
      expect(satisfying.some((c) => c.gender === 'female')).toBe(true);
      for (const candidate of satisfying) {
        expect(candidate.gender).not.toBe('male');
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_propose_bom / wish_resolve_bom 暴露 lintReport、costSummary、unresolvedSlots 与 1:1 requirementBindings', async () => {
    const { server, client } = await connectRealServer(
      createResolvingLibraryClient(),
    );
    try {
      const root = await makeWorkspace();
      const workspace = join(root, '.jlc', 'lint-project');
      await writeWorkspaceFiles(workspace, 'lint-project', BOM_SPEC);

      const initRes = await client.callTool({
        name: 'wish_init',
        arguments: { projectDir: workspace },
      });
      expect(initRes.isError).toBeFalsy();
      const specRes = await client.callTool({
        name: 'wish_validate_spec',
        arguments: { projectDir: workspace },
      });
      expect(specRes.isError).toBeFalsy();

      // 非变更预览携带 WP-E lint / cost / unresolvedSlots
      const proposeRes = await client.callTool({
        name: 'wish_propose_bom',
        arguments: { projectDir: workspace, source: 'catalog', topK: 2 },
      });
      expect(proposeRes.isError).toBeFalsy();
      const proposal = parseToolText(proposeRes);
      expect(typeof proposal.unresolvedSlots).toBe('number');
      const lintReport = asRecord(proposal.lintReport);
      expect(typeof lintReport.ok).toBe('boolean');
      expect(typeof lintReport.errorCount).toBe('number');
      expect(Array.isArray(lintReport.issues)).toBe(true);
      const costSummary = asRecord(proposal.costSummary);
      expect(typeof costSummary.uniqueParts).toBe('number');
      expect(typeof costSummary.unitPartsCostUsd).toBe('number');

      // 真实锁定携带 1:1 requirementBindings + lintReport + costSummary
      const bomRes = await client.callTool({
        name: 'wish_resolve_bom',
        arguments: { projectDir: workspace },
      });
      expect(bomRes.isError).toBeFalsy();
      const payload = parseToolText(bomRes);
      expect(payload.ok).toBe(true);
      const bindings = payload.requirementBindings as Array<{
        reqId: string;
        role: string;
        count: number;
        partKey: string;
        lcscId: string;
      }>;
      expect(bindings).toHaveLength(2);
      const lockedPartKeys = new Set(
        (asRecord(payload.bomLock).parts as Array<{ partKey: string }>).map(
          (p) => p.partKey,
        ),
      );
      for (const binding of bindings) {
        expect(lockedPartKeys.has(binding.partKey)).toBe(true);
        expect(binding.reqId).toBeTruthy();
        expect(binding.lcscId).toMatch(/^C[0-9]+$/);
      }
      expect(asRecord(payload.lintReport)).toMatchObject({
        ok: expect.any(Boolean),
      });
      expect(asRecord(payload.costSummary)).toMatchObject({
        uniqueParts: expect.any(Number),
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_init 在 .jlc 工作区内创建 state.json 并停留在 INIT', async () => {
    const { server, client } = await connectRealServer();
    try {
      const root = await makeWorkspace();
      const workspace = join(root, '.jlc', 'demo-project');

      const res = await client.callTool({
        name: 'wish_init',
        arguments: {
          projectDir: workspace,
          wish: {
            schemaVersion: '1.0.0',
            projectName: 'demo-project',
            title: 'Demo Project',
            prompt: '0603 封装 易于焊接 国产带蓝牙功能的mcu',
            constraints: [],
            targetApps: [],
          },
        },
      });
      expect(res.isError).toBeFalsy();
      const payload = parseToolText(res) as {
        ok: boolean;
        projectDir: string;
        state: { currentState: string; projectName: string };
      };
      expect(payload.ok).toBe(true);
      expect(payload.state.currentState).toBe('INIT');
      expect(payload.state.projectName).toBe('demo-project');

      // 工作区产物真实落盘
      expect(existsSync(join(workspace, 'state.json'))).toBe(true);
      expect(existsSync(join(workspace, 'wish.yaml'))).toBe(true);

      // wish_status 经 MCP 工具读取同一工作区
      const statusRes = await client.callTool({
        name: 'wish_status',
        arguments: { projectDir: workspace },
      });
      expect(statusRes.isError).toBeFalsy();
      expect(parseToolText(statusRes).state).toMatchObject({
        currentState: 'INIT',
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_analyze_bom 将四类客户短语转化为结构化偏好，并在 0603 + easy_solder 冲突时提问', async () => {
    const { server, client } = await connectRealServer();
    try {
      const scenarios: Array<{
        prompt: string;
        assertions: (analysis: Record<string, unknown>) => void;
      }> = [
        {
          prompt: '我要0603封装',
          assertions: (a) => {
            const prefs = a.effectivePreferences as Record<string, unknown>;
            expect(prefs.preferredPassivePackage).toBe('0603');
          },
        },
        {
          prompt: '我要易于焊接',
          assertions: (a) => {
            const prefs = a.effectivePreferences as { goals?: string[] };
            expect(prefs.goals).toContain('easy_solder');
          },
        },
        {
          prompt: '我要高集成度',
          assertions: (a) => {
            const prefs = a.effectivePreferences as { goals?: string[] };
            expect(prefs.goals).toContain('high_integration');
          },
        },
        {
          prompt: '我要使用国产带蓝牙功能的mcu',
          assertions: (a) => {
            const prefs = a.effectivePreferences as { origin?: string };
            expect(prefs.origin).toBe('domestic');
            expect(a.detectedRoles).toContain('mcu');
            expect(a.detectedFeatures).toContain('ble');
          },
        },
      ];

      for (const scenario of scenarios) {
        const res = await client.callTool({
          name: 'wish_analyze_bom',
          arguments: { prompt: scenario.prompt },
        });
        expect(res.isError).toBeFalsy();
        const analysis = parseToolText(res);
        expect(analysis.hasWish).toBe(false);
        expect(analysis.hasSpec).toBe(false);
        scenario.assertions(analysis);
      }

      // 0603 + easy_solder 冲突：显式封装锁定优先，代理必须向客户提问
      const conflictRes = await client.callTool({
        name: 'wish_analyze_bom',
        arguments: {
          prompt: '我要0603封装，并且要易于焊接',
        },
      });
      expect(conflictRes.isError).toBeFalsy();
      const conflict = parseToolText(conflictRes);
      expect(
        (conflict.conflicts as string[]).some((c) => c.includes('0603')),
      ).toBe(true);
      expect(
        (conflict.clarificationQuestions as unknown[]).length,
      ).toBeGreaterThan(0);
      expect((conflict.strategySummary as string).length).toBeGreaterThan(0);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_search_parts 国产 BLE MCU：板载天线模组排在裸片前，并携带硬约束标志', async () => {
    const { server, client } = await connectRealServer();
    try {
      const res = await client.callTool({
        name: 'wish_search_parts',
        arguments: {
          query: '国产带蓝牙功能的mcu',
          origin: 'domestic',
          preferModule: true,
        },
      });
      expect(res.isError).toBeFalsy();
      const payload = parseToolText(res);
      expect(payload.ok).toBe(true);
      const candidates = payload.candidates as CandidateShape[];
      expect(candidates.length).toBeGreaterThan(0);

      for (const candidate of candidates) {
        expect(typeof candidate.satisfiesHardConstraints).toBe('boolean');
        expect(Array.isArray(candidate.unmetConstraints)).toBe(true);
        expect(typeof candidate.score).toBe('number');
      }

      const moduleIdx = candidates.findIndex(
        (c) =>
          c.requiresExternalRf === false &&
          c.features.includes('onboard_antenna'),
      );
      const bareIdx = candidates.findIndex((c) => c.requiresExternalRf);
      expect(moduleIdx).toBeGreaterThanOrEqual(0);
      if (bareIdx >= 0) {
        expect(moduleIdx).toBeLessThan(bareIdx);
      }

      // 裸片候选必须携带 G005 射频警示
      for (const candidate of candidates.filter((c) => c.requiresExternalRf)) {
        expect(candidate.warnings.join(' ')).toContain('RF guardrail');
      }
      expect(candidates[moduleIdx]?.lcscId).toBeTruthy();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_propose_bom 返回非变更预览：0603 阻容 + 国产 BLE 模组 + 冲突权衡', async () => {
    const { server, client } = await connectRealServer();
    try {
      const root = await makeWorkspace();
      const workspace = join(root, '.jlc', 'proposal-project');
      await writeWorkspaceFiles(workspace, 'proposal-project', BOM_SPEC);

      const res = await client.callTool({
        name: 'wish_propose_bom',
        arguments: { projectDir: workspace, source: 'catalog', topK: 2 },
      });
      expect(res.isError).toBeFalsy();
      const payload = parseToolText(res);
      expect(payload.ok).toBe(true);
      expect(payload.projectName).toBe('mcp-real-bom');
      expect(typeof payload.specSha256).toBe('string');

      const proposals = payload.proposals as Array<{
        role: string;
        count: number;
        candidates: CandidateShape[];
      }>;
      expect(proposals).toHaveLength(2);

      const resistorProposal = proposals.find((p) => p.role === 'resistor');
      expect(resistorProposal).toBeDefined();
      expect(
        resistorProposal?.candidates.some((c) => c.package === '0603'),
      ).toBe(true);

      const mcuProposal = proposals.find((p) => p.role === 'mcu');
      expect(mcuProposal).toBeDefined();
      const firstMcu = mcuProposal?.candidates[0];
      expect(firstMcu?.features).toContain('onboard_antenna');
      expect(firstMcu?.requiresExternalRf).toBe(false);

      expect(
        (payload.conflicts as string[]).some((c) => c.includes('0603')),
      ).toBe(true);
      expect(typeof payload.allHardConstraintsSatisfied).toBe('boolean');

      // 非变更：既不写 bom.lock.json 也不写 state.json
      expect(existsSync(join(workspace, 'bom.lock.json'))).toBe(false);
      expect(existsSync(join(workspace, 'state.json'))).toBe(false);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('wish_validate_spec -> wish_resolve_bom 严格锁定并保留 resolutions/warnings/conflicts', async () => {
    const { server, client } = await connectRealServer(
      createResolvingLibraryClient(),
    );
    try {
      const root = await makeWorkspace();
      const workspace = join(root, '.jlc', 'lock-project');
      await writeWorkspaceFiles(workspace, 'lock-project', BOM_SPEC);

      // 初始化 + spec 校验
      const initRes = await client.callTool({
        name: 'wish_init',
        arguments: { projectDir: workspace },
      });
      expect(initRes.isError).toBeFalsy();
      expect(parseToolText(initRes).state).toMatchObject({ currentState: 'INIT' });

      const specRes = await client.callTool({
        name: 'wish_validate_spec',
        arguments: { projectDir: workspace },
      });
      expect(specRes.isError).toBeFalsy();
      expect(parseToolText(specRes).state).toMatchObject({
        currentState: 'SPEC_DRAFT',
      });

      // BOM 锁定（注入 mock 实时库客户端，无 lceda-pro 桥接）
      const bomRes = await client.callTool({
        name: 'wish_resolve_bom',
        arguments: { projectDir: workspace },
      });
      expect(bomRes.isError).toBeFalsy();
      const payload = parseToolText(bomRes);
      expect(payload.ok).toBe(true);
      expect(payload.state).toMatchObject({ currentState: 'BOM_LOCKED' });

      const bomLock = payload.bomLock as {
        specSha256: string;
        parts: Array<{ partKey: string; lcscId: string }>;
      };
      expect(bomLock.specSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(bomLock.parts.length).toBeGreaterThan(0);

      // 严格锁定：bom.lock.json 的 specSha256 必须等于 spec.yaml 的规范 SHA-256
      const specPath = join(workspace, 'spec.yaml');
      const spec = await parseYamlFile(specPath, HardwareSpecSchema);
      expect(bomLock.specSha256).toBe(sha256CanonicalJson(spec));

      const resolutions = payload.resolutions as Array<{
        role: string;
        source: string;
        part: { lcscId: string };
      }>;
      expect(resolutions).toHaveLength(2);
      expect(resolutions[0]?.role).toBe('resistor');
      expect(resolutions[0]?.source).toBe('golden_catalog');
      expect(resolutions[0]?.part.lcscId).toBe('C25804');

      // warnings / conflicts 透传（conflicts 必然存在：0603 + easy_solder）
      expect(payload.warnings === undefined || Array.isArray(payload.warnings)).toBe(true);
      expect(
        (payload.conflicts as string[]).some((c) => c.includes('0603')),
      ).toBe(true);

      // bom.lock.json 真实落盘且 state.json 推进到 BOM_LOCKED
      expect(existsSync(join(workspace, 'bom.lock.json'))).toBe(true);
      const state = payload.state as { irHashes: Record<string, string> };
      expect(state.irHashes.spec).toBe(bomLock.specSha256);
      expect(state.irHashes.bom).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
