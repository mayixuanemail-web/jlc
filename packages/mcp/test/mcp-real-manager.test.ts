import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WorkflowManager } from '@jlc/workflow';
import { afterEach, describe, expect, it } from 'vitest';
import { createJlcWishMcpServer } from '../src/index.js';

/**
 * TC-C-02 补充：MCP 工具经真实 WorkflowManager（非 mock）端到端调用。
 * 覆盖 wish_status / wish_validate_spec 的真实状态机路径（不依赖 lceda-pro）。
 */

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

async function connectRealServer() {
  const manager = new WorkflowManager();
  const server = createJlcWishMcpServer({ workflowManager: manager });
  const client = new Client({ name: 'jlc-mcp-acceptance-client', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { server, client, manager };
}

function parseToolText(result: unknown): Record<string, unknown> {
  const res = result as {
    content?: Array< { type: string; text?: string } >;
    isError?: boolean;
  };
  const first = res.content?.[0];
  expect(first?.type).toBe('text');
  return JSON.parse(first!.text!) as Record<string, unknown>;
}

const workspaces: string[] = [];

afterEach(async () => {
  for (const dir of workspaces.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('TC-C-02 MCP × 真实 WorkflowManager', () => {
  it('wish_status 报告真实 INIT 状态；wish_validate_spec 推进到 SPEC_DRAFT；违规 spec 返回 GUARDRAIL_FAILED', async () => {
    const { server, client, manager } = await connectRealServer();
    try {
      const dir = await mkdtemp(join(tmpdir(), 'jlc-mcp-real-'));
      workspaces.push(dir);
      await writeFile(
        join(dir, 'wish.yaml'),
        'schemaVersion: "1.0.0"\nprojectName: "mcp-real-spec"\ntitle: "MCP Real"\nprompt: "wish"\nconstraints: []\ntargetApps: []\n',
        'utf8',
      );
      await writeFile(join(dir, 'spec.yaml'), VALID_SPEC, 'utf8');
      // 经真实 WorkflowManager 初始化工作区（写 state.json，状态 INIT）
      await manager.initProject(dir);

      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name).sort()).toEqual(
        [
          'wish_audit_eprj3',
          'wish_approve_gate',
          'wish_compile_pcb',
          'wish_compile_sch',
          'wish_resolve_bom',
          'wish_run',
          'wish_status',
          'wish_validate_spec',
        ].sort(),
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
      const badDir = await mkdtemp(join(tmpdir(), 'jlc-mcp-real-bad-'));
      workspaces.push(badDir);
      await writeFile(
        join(badDir, 'wish.yaml'),
        'schemaVersion: "1.0.0"\nprojectName: "mcp-real-bad"\ntitle: "Bad"\nprompt: "wish"\nconstraints: []\ntargetApps: []\n',
        'utf8',
      );
      await writeFile(join(badDir, 'spec.yaml'), VIOLATING_SPEC, 'utf8');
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
});
