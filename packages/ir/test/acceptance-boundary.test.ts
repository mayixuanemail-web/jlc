import { describe, expect, it } from 'vitest';
import {
  DeliveryReportSchema,
  evaluateV1Guardrails,
  type HardwareSpec,
} from '@jlc/ir';

/**
 * 最终交付验收补充用例（对应 docs/final-delivery-test-plan.md）：
 * - TC-D-04：V1 围栏边界通过值（恰好等于阈值应放行）
 * - TC-F-06 / TC-F-09：交付审核报告 Schema 直接断言（三段划分结构）
 */

function boundarySpec(overrides: Partial<HardwareSpec> = {}): HardwareSpec {
  const base: HardwareSpec = {
    schemaVersion: '1.0.0',
    projectName: 'boundary-spec',
    title: 'Boundary Spec',
    summary: 'Exactly-at-threshold spec',
    estimatedComponentCount: 40,
    maxVoltageV: 48,
    isAcMains: false,
    featureTags: [],
    board: {
      layers: 2,
      widthMm: 10,
      heightMm: 150,
      cornerRadiusMm: 1,
      mountingHoles: [],
    },
    manufacturing: {
      fab: 'jlc_standard_2layer',
      minTraceMil: 5,
      minClearanceMil: 5,
      minDrillMil: 12,
      minAnnularRingMil: 4,
      copperToEdgeMil: 12,
    },
    powerRails: [
      {
        name: 'GND',
        nominalVoltageV: 0,
        maxVoltageV: 0,
        maxCurrentMa: 1000,
        source: 'ground',
        description: 'Common ground reference',
      },
    ],
    interfaces: [],
    bomRequirements: [],
    acceptanceNotes: [],
  };
  return { ...base, ...overrides };
}

describe('TC-D-04 V1 围栏边界通过值（恰好等于阈值应放行）', () => {
  it('放行：2 层 / 40 器件 / 48V / 10×150mm / 工艺 5-5-12-4-12mil / 含地网络 全部恰好等于阈值', () => {
    const result = evaluateV1Guardrails(boundarySpec());
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('对照：越过阈值任一即拦截（41 器件 / 49V / 9mm / 4mil 线宽 / 无地网络）', () => {
    expect(evaluateV1Guardrails(boundarySpec({ estimatedComponentCount: 41 })).ok).toBe(false);
    expect(evaluateV1Guardrails(boundarySpec({ maxVoltageV: 49 })).ok).toBe(false);
    expect(
      evaluateV1Guardrails(
        boundarySpec({ board: { ...boundarySpec().board, widthMm: 9 } }),
      ).ok,
    ).toBe(false);
    expect(
      evaluateV1Guardrails(
        boundarySpec({
          manufacturing: { ...boundarySpec().manufacturing!, minTraceMil: 4 },
        }),
      ).ok,
    ).toBe(false);
    expect(
      evaluateV1Guardrails(
        boundarySpec({
          powerRails: [
            {
              name: 'VBUS',
              nominalVoltageV: 5,
              maxVoltageV: 5,
              maxCurrentMa: 1000,
              source: 'input',
              description: 'No ground rail',
            },
          ],
        }),
      ).ok,
    ).toBe(false);
  });

  it('W001 告警不导致失败：bomRequirements 和为 41 而估算为 40 时仅告警并拦截 G002', () => {
    const result = evaluateV1Guardrails(
      boundarySpec({
        estimatedComponentCount: 40,
        bomRequirements: [{ role: 'r', description: 'x', count: 41, specs: {} }],
      }),
    );
    // G002 拦截（BOM 和 41 > 40），W001 也会出现；关键断言：ok=false 且存在 G002
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'G002')).toBe(true);
    expect(result.warnings.some((w) => w.code === 'W001')).toBe(true);
  });
});

function validDeliveryReport() {
  const sha = 'a'.repeat(64);
  return {
    projectName: 'bench-01-usbc-ldo',
    generatedAt: '2026-12-04T18:00:00.000Z',
    overallOk: true,
    gateResults: ['G1', 'G2', 'G3', 'G4', 'G5'].map((gateId, i) => ({
      gateId,
      gateName: `Gate ${gateId}`,
      ok: true,
      checkedAt: '2026-12-04T18:00:00.000Z',
      durationMs: i,
      issues: [],
    })),
    netlistAudit: {
      ok: true,
      irPinCount: 32,
      schPinCount: 32,
      pcbPinCount: 32,
      diffs: [],
    },
    artifacts: [
      { kind: 'gerber_zip', path: 'out/Gerber.zip', sizeBytes: 44832, sha256: sha },
      { kind: 'bom_csv', path: 'out/BOM.csv', sizeBytes: 770, sha256: sha },
      { kind: 'cpl_csv', path: 'out/CPL.csv', sizeBytes: 2071, sha256: sha },
      { kind: 'pcb_top_png', path: 'out/bench-01-usbc-ldo-top.png', sizeBytes: 87307, sha256: sha },
      { kind: 'pcb_bottom_png', path: 'out/bench-01-usbc-ldo-bottom.png', sizeBytes: 72529, sha256: sha },
      { kind: 'delivery_report_json', path: 'out/delivery-report.json', sizeBytes: 4890, sha256: sha },
      { kind: 'delivery_report_md', path: 'out/delivery-report.md', sizeBytes: 2939, sha256: sha },
    ],
    verifiedLocally: ['G1 Format Integrity', 'G2 Schematic ERC', 'G5 Design Intent', '3-Way Netlist Audit'],
    verifiedByClient: ['PCB_Drc.checkDetailed()', 'rebuildAllCopperRegions()', 'getRatlines()'],
    manualReviewRequired: [
      '3D mechanical interference & enclosure fit',
      'USB-C connector board-edge overhang & clearance',
      'Silkscreen legibility & polarity markings',
      'Thermal dissipation & copper ampacity / voltage-drop review',
      'JLCPCB upload preview',
    ],
  };
}

describe('TC-F-06 / TC-F-09 交付审核报告 Schema 直接断言', () => {
  it('合法报告（含五门结果、三方审计 32=32=32、七件产物、三段划分）整体通过 DeliveryReportSchema', () => {
    const parsed = DeliveryReportSchema.parse(validDeliveryReport());
    expect(parsed.overallOk).toBe(true);
    expect(parsed.gateResults).toHaveLength(5);
    expect(parsed.netlistAudit).toMatchObject({ ok: true, irPinCount: 32, schPinCount: 32, pcbPinCount: 32 });
    expect(parsed.artifacts).toHaveLength(7);
    expect(parsed.verifiedLocally.length).toBeGreaterThan(0);
    expect(parsed.verifiedByClient.length).toBeGreaterThan(0);
    expect(parsed.manualReviewRequired).toHaveLength(5);
  });

  it('非法报告被拒：sha256 格式错误 / sizeBytes 为负 / 缺少 manualReviewRequired 三段之一', () => {
    const good = validDeliveryReport();
    expect(() =>
      DeliveryReportSchema.parse({ ...good, artifacts: [{ ...good.artifacts[0], sha256: 'xyz' }] }),
    ).toThrow();
    expect(() =>
      DeliveryReportSchema.parse({ ...good, artifacts: [{ ...good.artifacts[0], sizeBytes: -1 }] }),
    ).toThrow();
    expect(() =>
      DeliveryReportSchema.parse({ ...good, manualReviewRequired: undefined as unknown as undefined }),
    ).toThrow();
    expect(() =>
      DeliveryReportSchema.parse({ ...good, netlistAudit: { ...good.netlistAudit, pcbPinCount: -1 } }),
    ).toThrow();
  });
});
