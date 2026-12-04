import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CliRunner,
  type ManagedSession,
  type PcbComponentSnapshot,
} from '@jlc/bridge';
import {
  bboxesOverlap,
  serializeLineLog,
  type RawEmbeddedDoc,
  type RawLineRecord,
} from '@jlc/eprj3';
import {
  BomLockSchema,
  CircuitIRSchema,
  DeliveryReportSchema,
  PcbIRSchema,
  mmToMil,
  parseJsonFile,
  sha256CanonicalJson,
  type BomLock,
  type CircuitIR,
  type PcbIR,
} from '@jlc/ir';
import { describe, expect, it, vi } from 'vitest';
import {
  COMPILER_ERROR_CODES,
  LcedaUltraFastRouter,
  SpecctraExternalRouter,
  assertPcbPreconditions,
  classifyPcbDrcViolations,
  compilePcb,
  computeBoardOutlinePath,
  isValidPngBytes,
  isValidZipBytes,
  solveConstrainedPlacement,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

async function loadRealBench(): Promise<{
  bom: BomLock;
  circuit: CircuitIR;
  pcb: PcbIR;
}> {
  const bom = await parseJsonFile(resolve(BENCH_DIR, 'bom.lock.json'), BomLockSchema);
  const circuit = await parseJsonFile(
    resolve(BENCH_DIR, 'circuit.ir.json'),
    CircuitIRSchema,
  );
  const pcb = await parseJsonFile(resolve(BENCH_DIR, 'pcb.ir.json'), PcbIRSchema);
  return { bom, circuit, pcb };
}

function rec(
  type: string,
  id: string | undefined,
  ticket: number,
  payload: Record<string, unknown>,
): RawLineRecord {
  return {
    lineNumber: 0,
    header: { type, ...(id !== undefined ? { id } : {}), ticket },
    payload,
    rawPayload: JSON.stringify(payload),
    deleted: false,
    hasTrailingPipe: true,
    rawLine: '',
  };
}

function makeDoc(docType: string, uuid: string, records: RawLineRecord[]): RawEmbeddedDoc {
  return {
    docType,
    uuid,
    client: 'aaaaaaaaaaaaaaaa',
    head: {
      docType,
      uuid,
      client: 'aaaaaaaaaaaaaaaa',
      updateTime: 1796360000000,
      version: '1',
      editVersion: '4.1.123',
      user: {},
    },
    headTicket: 1,
    headLineNumber: 1,
    records,
    deletedDoc: false,
  };
}

function createMinimalValidFullProjectFixture(
  dir: string,
  options: { includeTrackOnSave?: boolean; breakPcbParity?: boolean } = {},
): {
  dir: string;
  bom: BomLock;
  circuit: CircuitIR;
  pcb: PcbIR;
  epcb2Path: string;
} {
  mkdirSync(join(dir, 'sch', 'Main'), { recursive: true });
  mkdirSync(join(dir, 'pcb'), { recursive: true });

  const bom = BomLockSchema.parse({
    projectName: 'mini-pcb',
    specSha256: 'a'.repeat(64),
    parts: [
      {
        partKey: 'res-1k-0603',
        lcscId: 'C21190',
        deviceUuid: 'dev_r',
        symbolUuid: 'sym_r',
        footprintUuid: 'fp_r',
        jlcTier: 'basic',
        value: '1k',
        package: '0603',
        pins: [
          { number: '1', name: '1', electricalType: 'passive', offsetSchUnits: { x: -20, y: 0 } },
          { number: '2', name: '2', electricalType: 'passive', offsetSchUnits: { x: 20, y: 0 } },
        ],
        footprintBboxMil: { minX: -55, minY: -25, maxX: 55, maxY: 25 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
    ],
  });

  const circuit = CircuitIRSchema.parse({
    schemaVersion: '1.0.0',
    projectName: 'mini-pcb',
    bomSha256: sha256CanonicalJson(bom),
    blocks: [{ id: 'b1', name: 'Main Block' }],
    components: [
      { ref: 'R1', partKey: 'res-1k-0603', blockId: 'b1', attributes: {} },
      { ref: 'R2', partKey: 'res-1k-0603', blockId: 'b1', attributes: {} },
    ],
    nets: [
      {
        name: 'VBUS',
        kind: 'power',
        connections: [
          { ref: 'R1', pin: '1' },
          { ref: 'R2', pin: '1' },
        ],
      },
      {
        name: 'GND',
        kind: 'ground',
        connections: [
          { ref: 'R1', pin: '2' },
          { ref: 'R2', pin: '2' },
        ],
      },
    ],
    noConnect: [],
    intents: [],
  });

  const pcb = PcbIRSchema.parse({
    schemaVersion: '1.0.0',
    projectName: 'mini-pcb',
    circuitSha256: sha256CanonicalJson(circuit),
    board: {
      layers: 2,
      widthMm: 20,
      heightMm: 15,
      cornerRadiusMm: 1,
      mountingHoles: [],
    },
    placements: [
      { strategy: 'absolute', ref: 'R1', xMm: 6, yMm: 7.5, rotationDeg: 0, layer: 'top' },
      { strategy: 'near_component', ref: 'R2', anchorRef: 'R1', dxMm: 6, dyMm: 0, rotationDeg: 0, layer: 'top' },
    ],
    netClasses: [{ name: 'PWR', nets: ['VBUS', 'GND'], traceWidthMil: 12, priority: 10 }],
    pours: [{ net: 'GND', layer: 'bottom', clearanceFromEdgeMil: 12, thermalRelief: true }],
  });

  const symR = makeDoc('SYMBOL', 'sym_r', [
    rec('META', 'META', 1, { title: 'RES-0603', docType: 2 }),
    rec('CANVAS', 'CANVAS', 2, { originX: 0, originY: 0, yAxisDirection: 'up' }),
    rec('PART', 'p0', 3, { BBOX: [-10, -5, 10, 5], title: 'RES-0603' }),
    rec('PIN', 'p1', 4, { partId: 'p0', x: -20, y: 0, length: 10, rotation: 180 }),
    rec('ATTR', 'p1n', 5, { parentId: 'p1', key: 'Number', value: '1' }),
    rec('ATTR', 'p1nm', 6, { parentId: 'p1', key: 'Name', value: '1' }),
    rec('PIN', 'p2', 7, { partId: 'p0', x: 20, y: 0, length: 10, rotation: 0 }),
    rec('ATTR', 'p2n', 8, { parentId: 'p2', key: 'Number', value: '2' }),
    rec('ATTR', 'p2nm', 9, { parentId: 'p2', key: 'Name', value: '2' }),
  ]);
  const symPwr = makeDoc('SYMBOL', 'sym_pwr', [
    rec('META', 'META', 1, { title: 'Power', docType: 18 }),
    rec('CANVAS', 'CANVAS', 2, { originX: 0, originY: 0, yAxisDirection: 'up' }),
    rec('PIN', 'pn', 3, { x: 0, y: 0, length: 0, rotation: 0 }),
  ]);
  const devR = makeDoc('DEVICE', 'dev_r', [
    rec('META', 'META', 1, { title: 'RES-1K', attributes: { Value: '1k' } }),
  ]);
  const schPage = makeDoc('SCH_PAGE', 'page1', [
    rec('META', 'META', 1, { title: 'P1', schematic: 'sch1' }),
    rec('CANVAS', 'CANVAS', 2, { originX: 0, originY: 0, yAxisDirection: 'up' }),
    rec('COMPONENT', 'c_r1', 3, { x: 200, y: 400, rotation: 0, isMirror: false }),
    rec('ATTR', 'c_r1_s', 4, { parentId: 'c_r1', key: 'Symbol', value: 'sym_r' }),
    rec('ATTR', 'c_r1_d', 5, { parentId: 'c_r1', key: 'Device', value: 'dev_r' }),
    rec('ATTR', 'c_r1_ref', 6, { parentId: 'c_r1', key: 'Designator', value: 'R1' }),
    rec('ATTR', 'c_r1_v', 7, { parentId: 'c_r1', key: 'Value', value: '1k' }),
    rec('COMPONENT', 'c_r2', 8, { x: 200, y: 300, rotation: 0, isMirror: false }),
    rec('ATTR', 'c_r2_s', 9, { parentId: 'c_r2', key: 'Symbol', value: 'sym_r' }),
    rec('ATTR', 'c_r2_d', 10, { parentId: 'c_r2', key: 'Device', value: 'dev_r' }),
    rec('ATTR', 'c_r2_ref', 11, { parentId: 'c_r2', key: 'Designator', value: 'R2' }),
    rec('ATTR', 'c_r2_v', 12, { parentId: 'c_r2', key: 'Value', value: '1k' }),
    rec('COMPONENT', 'f1', 13, { x: 180, y: 400, rotation: 0, isMirror: false }),
    rec('ATTR', 'f1s', 14, { parentId: 'f1', key: 'Symbol', value: 'sym_pwr' }),
    rec('ATTR', 'f1n', 15, { parentId: 'f1', key: 'Global Net Name', value: 'VBUS' }),
    rec('COMPONENT', 'f2', 16, { x: 180, y: 300, rotation: 0, isMirror: false }),
    rec('ATTR', 'f2s', 17, { parentId: 'f2', key: 'Symbol', value: 'sym_pwr' }),
    rec('ATTR', 'f2n', 18, { parentId: 'f2', key: 'Global Net Name', value: 'VBUS' }),
    rec('COMPONENT', 'f3', 19, { x: 220, y: 400, rotation: 0, isMirror: false }),
    rec('ATTR', 'f3s', 20, { parentId: 'f3', key: 'Symbol', value: 'sym_pwr' }),
    rec('ATTR', 'f3n', 21, { parentId: 'f3', key: 'Global Net Name', value: 'GND' }),
    rec('COMPONENT', 'f4', 22, { x: 220, y: 300, rotation: 0, isMirror: false }),
    rec('ATTR', 'f4s', 23, { parentId: 'f4', key: 'Symbol', value: 'sym_pwr' }),
    rec('ATTR', 'f4n', 24, { parentId: 'f4', key: 'Global Net Name', value: 'GND' }),
  ]);

  const widthMil = mmToMil(20);
  const heightMil = mmToMil(15);
  const r1x = mmToMil(6);
  const r1y = mmToMil(7.5);
  const r2x = mmToMil(12);
  const r2y = mmToMil(7.5);

  const fpR = makeDoc('FOOTPRINT', 'fp_r', [
    rec('META', 'META', 1, { title: 'RES-0603' }),
    rec('PAD', 'pad1', 2, {
      num: '1',
      centerX: -30,
      centerY: 0,
      layerId: 1,
      defaultPad: JSON.stringify({ shapeType: 'RECT', width: 30, height: 30 }),
      plated: 1,
    }),
    rec('PAD', 'pad2', 3, {
      num: '2',
      centerX: 30,
      centerY: 0,
      layerId: 1,
      defaultPad: JSON.stringify({ shapeType: 'RECT', width: 30, height: 30 }),
      plated: 1,
    }),
  ]);

  const pcbRecords: RawLineRecord[] = [
    rec('META', 'META', 1, { title: 'PCB1', board: 'brd1' }),
    rec('CANVAS', 'CANVAS', 2, { originX: 0, originY: 0, yAxisDirection: 'up' }),
    rec('NET', '["", ""]', 3, {}),
    rec('NET', '["", "VBUS"]', 4, {}),
    rec('NET', '["", "GND"]', 5, {}),
    rec('BOARD', 'brd_outline', 6, { path: ['R', 0, heightMil, widthMil, heightMil, 0, 0] }),
    rec('COMPONENT', 'pc_r1', 7, { x: r1x, y: r1y, angle: 0, layerId: 1 }),
    rec('ATTR', 'pc_r1_d', 8, { parentId: 'pc_r1', key: 'Designator', value: 'R1' }),
    rec('ATTR', 'pc_r1_f', 9, { parentId: 'pc_r1', key: 'Footprint', value: 'fp_r' }),
    rec('COMPONENT', 'pc_r2', 10, { x: r2x, y: r2y, angle: 0, layerId: 1 }),
    rec('ATTR', 'pc_r2_d', 11, { parentId: 'pc_r2', key: 'Designator', value: 'R2' }),
    rec('ATTR', 'pc_r2_f', 12, { parentId: 'pc_r2', key: 'Footprint', value: 'fp_r' }),
    rec('PAD_NET', '["", "pc_r1", "1", "pad1"]', 13, { padNet: 'VBUS' }),
    rec('PAD_NET', '["", "pc_r1", "2", "pad2"]', 14, { padNet: options.breakPcbParity ? 'VBUS' : 'GND' }),
    rec('PAD_NET', '["", "pc_r2", "1", "pad1"]', 15, { padNet: 'VBUS' }),
    rec('PAD_NET', '["", "pc_r2", "2", "pad2"]', 16, { padNet: 'GND' }),
    rec('POUR', 'pour1', 17, {
      netName: 'GND',
      layerId: 2,
      path: ['R', 12, heightMil - 12, widthMil - 24, heightMil - 24, 0, 0],
    }),
  ];

  if (options.includeTrackOnSave !== false) {
    // Route VBUS above (y + 45) and GND below (y - 45) so traces clear opposite-net pads cleanly
    pcbRecords.push(
      rec('LINE', 'trk_vbus_1', 18, {
        netName: 'VBUS',
        layerId: 1,
        startX: r1x - 30,
        startY: r1y,
        endX: r1x - 30,
        endY: r1y + 45,
        width: 12,
      }),
      rec('LINE', 'trk_vbus_2', 19, {
        netName: 'VBUS',
        layerId: 1,
        startX: r1x - 30,
        startY: r1y + 45,
        endX: r2x - 30,
        endY: r1y + 45,
        width: 12,
      }),
      rec('LINE', 'trk_vbus_3', 20, {
        netName: 'VBUS',
        layerId: 1,
        startX: r2x - 30,
        startY: r1y + 45,
        endX: r2x - 30,
        endY: r2y,
        width: 12,
      }),
      rec('LINE', 'trk_gnd_1', 21, {
        netName: 'GND',
        layerId: 1,
        startX: r1x + 30,
        startY: r1y,
        endX: r1x + 30,
        endY: r1y - 45,
        width: 12,
      }),
      rec('LINE', 'trk_gnd_2', 22, {
        netName: 'GND',
        layerId: 1,
        startX: r1x + 30,
        startY: r1y - 45,
        endX: r2x + 30,
        endY: r1y - 45,
        width: 12,
      }),
      rec('LINE', 'trk_gnd_3', 23, {
        netName: 'GND',
        layerId: 1,
        startX: r2x + 30,
        startY: r1y - 45,
        endX: r2x + 30,
        endY: r2y,
        width: 12,
      }),
    );
  }

  const ecfgDoc = makeDoc('SCH', 'sch1', [rec('META', 'META', 1, { title: 'Main' })]);
  const pcbDoc = makeDoc('PCB', 'pcb1', pcbRecords);
  const epcb2Path = join(dir, 'pcb', 'PCB1.epcb2');

  writeFileSync(
    join(dir, 'mini-pcb.eprj3'),
    JSON.stringify({
      name: 'mini-pcb',
      format: 'folder',
      owner_uuid: '00000000000000000000000000000001',
      pcb_count: 1,
      profile: {
        boards: { brd1: { uuid: 'brd1', title: 'Board1' } },
        schematics: { sch1: { uuid: 'sch1', name: 'Main', board: 'brd1' } },
        sheets: { page1: { uuid: 'page1', title: 'P1', schematic_uuid: 'sch1' } },
        pcbs: { pcb1: { uuid: 'pcb1', title: 'PCB1', board: 'brd1' } },
        panels: {},
        owner: { uuid: '00000000000000000000000000000001' },
      },
    }),
  );
  writeFileSync(join(dir, 'sch', 'Main', 'P1.esch2'), serializeLineLog([symR, symPwr, devR, schPage]));
  writeFileSync(join(dir, 'sch', 'Main', 'Main.ecfg'), serializeLineLog([ecfgDoc]));
  writeFileSync(epcb2Path, serializeLineLog([fpR, pcbDoc]));

  return { dir, bom, circuit, pcb, epcb2Path };
}

function createScriptedPcbSession(opts: {
  failImport?: boolean;
  failPlacementModify?: boolean;
  failAutoRoute?: boolean;
  failPourRebuild?: boolean;
  drcIncomplete?: boolean;
  drcViolations?: Array<{ type: string; rule: string; message: string }>;
  formatOk?: boolean;
  throwOnFormatValidate?: boolean;
  throwOnGetRatlines?: boolean;
  ratlinesPerRound?: number[];
  badGerber?: boolean;
  badPng?: boolean;
  emptyBom?: boolean;
}): {
  session: ManagedSession;
  counters: {
    outlines: number;
    mountingHoles: number;
    poursCreated: number;
    poursRebuilt: number;
    clearRoutingCalls: number;
    autoRouteCalls: number;
  };
} {
  const counters = {
    outlines: 0,
    mountingHoles: 0,
    poursCreated: 0,
    poursRebuilt: 0,
    clearRoutingCalls: 0,
    autoRouteCalls: 0,
  };

  let routeRound = 0;
  let jobPolls = 0;
  let activeJobId = '';

  const zipBytes = opts.badGerber
    ? new Uint8Array([0x00, 0x01, 0x02])
    : new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(30).fill(0x41)]);
  const pngBytes = opts.badPng
    ? new Uint8Array([0x41, 0x42, 0x43, 0x44])
    : new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(120).fill(0x42)]);

  const makeUtf16Bom = (txt: string): Uint8Array =>
    new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(txt, 'utf16le')]));
  const makeFakeFile = (name: string, type: string, bytes: Uint8Array) => ({
    name,
    type,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });

  const bomBytes = makeUtf16Bom(
    opts.emptyBom
      ? 'Designator\tValue\r\n'
      : 'Designator\tValue\tFootprint\r\nR1\t1k\t0603\r\nR2\t1k\t0603\r\n',
  );
  const cplBytes = makeUtf16Bom(
    'Designator\tMid X\tMid Y\tLayer\tRotation\r\nR1\t6mm\t7.5mm\tTop\t0\r\nR2\t12mm\t7.5mm\tTop\t0\r\n',
  );

  const runner = new CliRunner({ executable: '/mock/lceda-pro' });
  vi.spyOn(runner, 'execJson').mockImplementation(async (args) => {
    if (args[0] === 'format' && args[1] === 'validate') {
      if (opts.throwOnFormatValidate) {
        throw new Error('mock format validate crash');
      }
      const ok = opts.formatOk ?? true;
      return {
        ok: true,
        value: {
          ok,
          problems: ok ? [] : [{ severity: 'error', message: 'mock format error' }],
          summary: { errors: ok ? 0 : 1, warnings: 0 },
        },
        logs: [],
        durationMs: 1,
      };
    }
    return { ok: true, value: {}, logs: [], durationMs: 1 };
  });

  const fakeEda = {
    dmt_EditorControl: {
      openDocument: vi.fn(async () => 'tab-pcb-1'),
      waitForDocumentReady: vi.fn(async () => true),
      activateDocument: vi.fn(async () => true),
      getCurrentRenderedAreaImage: vi.fn(async () =>
        makeFakeFile('pcb.png', 'image/png', pngBytes),
      ),
    },
    pcb_Document: {
      setCanvasOrigin: vi.fn(async () => true),
      importChanges: vi.fn(async () => !opts.failImport),
      beginCommandGroup: vi.fn(async () => ({ groupId: 'grp-1' })),
      commitCommandGroup: vi.fn(async () => true),
      rollbackCommandGroup: vi.fn(async () => true),
      clearRouting: vi.fn(async () => {
        counters.clearRoutingCalls += 1;
        return true;
      }),
      startAutoRouting: vi.fn(async () => {
        counters.autoRouteCalls += 1;
        routeRound += 1;
        jobPolls = 0;
        activeJobId = `job-${routeRound}`;
        return { jobId: activeJobId };
      }),
      getAutoJobStatus: vi.fn(async (jobId: string) => {
        jobPolls += 1;
        if (opts.failAutoRoute) {
          return { jobId, status: 'failed', message: 'autoroute solver failed' };
        }
        return {
          jobId,
          status: jobPolls >= 2 ? 'completed' : 'running',
        };
      }),
      save: vi.fn(async () => true),
      startCalculatingRatline: vi.fn(async () => true),
      getRatlines: vi.fn(async () => {
        if (opts.throwOnGetRatlines) {
          throw new Error('mock getRatlines IPC timeout');
        }
        const count = opts.ratlinesPerRound?.[Math.max(0, routeRound - 1)] ?? 0;
        return {
          items: Array.from({ length: count }, (_, idx) => ({ net: `N${idx}` })),
          hasMore: false,
        };
      }),
      zoomToBoardOutline: vi.fn(async () => true),
    },
    pcb_MathPolygon: {
      createPolygon: vi.fn((path: unknown[]) => ({ path })),
    },
    pcb_PrimitivePolyline: {
      create: vi.fn(async () => {
        counters.outlines += 1;
        return { getState_PrimitiveId: () => `poly-${counters.outlines}` };
      }),
    },
    pcb_PrimitivePad: {
      create: vi.fn(async () => {
        counters.mountingHoles += 1;
        return { getState_PrimitiveId: () => `mh-${counters.mountingHoles}` };
      }),
    },
    pcb_PrimitivePour: {
      create: vi.fn(async () => {
        counters.poursCreated += 1;
        return {
          getState_PrimitiveId: () => `pour-${counters.poursCreated}`,
          getState_PourName: () => 'POUR_GND_bottom',
          getState_PourPriority: () => 0,
        };
      }),
      rebuildAllCopperRegions: vi.fn(async () => {
        if (opts.failPourRebuild) {
          throw new Error('pour polygon self-intersection');
        }
        counters.poursRebuilt += 1;
        return ['pour-1'];
      }),
    },
    pcb_Drc: {
      getAllNetClasses: vi.fn(async () => []),
      createNetClass: vi.fn(async () => true),
      getCurrentRuleConfiguration: vi.fn(async () => ({ config: null })),
      getNetRules: vi.fn(async () => []),
      checkDetailed: vi.fn(async () => {
        if (opts.drcIncomplete) {
          throw { code: 'INCOMPLETE_RESULT', message: 'DRC engine incomplete' };
        }
        return {
          passed: (opts.drcViolations ?? []).filter((v) => v.type !== 'warn').length === 0,
          violations: opts.drcViolations ?? [],
        };
      }),
    },
    pcb_PrimitiveComponent: {
      getAll: vi.fn(async () => [
        {
          getState_PrimitiveId: () => 'comp-r1',
          getState_Designator: () => 'R1',
          getState_Name: () => '1k',
          getState_Layer: () => 1,
          getState_X: () => 100,
          getState_Y: () => 100,
          getState_Rotation: () => 0,
          getAllPins: async () => [
            {
              getState_PrimitiveId: () => 'r1-p1',
              getState_PadNumber: () => '1',
              getState_X: () => 70,
              getState_Y: () => 100,
              getState_Rotation: () => 0,
              getState_Layer: () => 1,
              getState_Net: () => 'VBUS',
              getState_Pad: () => ['RECT', 30, 30],
              getState_Hole: () => null,
            },
            {
              getState_PrimitiveId: () => 'r1-p2',
              getState_PadNumber: () => '2',
              getState_X: () => 130,
              getState_Y: () => 100,
              getState_Rotation: () => 0,
              getState_Layer: () => 1,
              getState_Net: () => 'GND',
              getState_Pad: () => ['RECT', 30, 30],
              getState_Hole: () => null,
            },
          ],
        },
        {
          getState_PrimitiveId: () => 'comp-r2',
          getState_Designator: () => 'R2',
          getState_Name: () => '1k',
          getState_Layer: () => 1,
          getState_X: () => 200,
          getState_Y: () => 100,
          getState_Rotation: () => 0,
          getAllPins: async () => [
            {
              getState_PrimitiveId: () => 'r2-p1',
              getState_PadNumber: () => '1',
              getState_X: () => 170,
              getState_Y: () => 100,
              getState_Rotation: () => 0,
              getState_Layer: () => 1,
              getState_Net: () => 'VBUS',
              getState_Pad: () => ['RECT', 30, 30],
              getState_Hole: () => null,
            },
            {
              getState_PrimitiveId: () => 'r2-p2',
              getState_PadNumber: () => '2',
              getState_X: () => 230,
              getState_Y: () => 100,
              getState_Rotation: () => 0,
              getState_Layer: () => 1,
              getState_Net: () => 'GND',
              getState_Pad: () => ['RECT', 30, 30],
              getState_Hole: () => null,
            },
          ],
        },
      ]),
      modify: vi.fn(async () => !opts.failPlacementModify),
    },
    pcb_ManufactureData: {
      getGerberFile: vi.fn(async () => makeFakeFile('Gerber.zip', 'application/zip', zipBytes)),
      getBomFile: vi.fn(async () => makeFakeFile('BOM.csv', 'text/csv', bomBytes)),
      getPickAndPlaceFile: vi.fn(async () => makeFakeFile('CPL.csv', 'text/csv', cplBytes)),
    },
    pcb_Layer: {
      setLayerVisible: vi.fn(async () => true),
      selectLayer: vi.fn(async () => true),
    },
    sys_Timer: {
      setTimeoutTimer: (_id: string, _ms: number, cb: () => void) => cb(),
    },
  };

  const session: ManagedSession = {
    sessionId: 'pcb-unit-s1',
    renderId: 1,
    headless: true,
    path: '',
    runner,
    invoke: vi.fn(async (code: string, invokeOpts?: { args?: Record<string, unknown> }) => {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
        ...args: string[]
      ) => (eda: unknown, __CLI__: { args: Record<string, unknown> }) => Promise<unknown>;
      const fn = new AsyncFunction('eda', '__CLI__', code);
      return await fn(fakeEda, { args: invokeOpts?.args ?? {} });
    }) as unknown as ManagedSession['invoke'],
  };

  return { session, counters };
}

describe('@jlc/compiler M4 PCB layout, routers, compiler & error codes', () => {
  it('solves bench-01-usbc-ldo constrained placement (11 parts, 35x22mm, D003/D013/D014/holes)', async () => {
    const { bom, circuit, pcb } = await loadRealBench();

    const outline = computeBoardOutlinePath(pcb.board);
    expect(outline[0]).toBe('R');
    expect(outline[1]).toBe(0);
    expect(outline[2]).toBeCloseTo(mmToMil(22), 2);
    expect(outline[3]).toBeCloseTo(mmToMil(35), 2);
    expect(outline[4]).toBeCloseTo(mmToMil(22), 2);
    expect(outline[5]).toBe(0);
    expect(outline[6]).toBeCloseTo(mmToMil(1), 2);

    const plan = solveConstrainedPlacement(pcb, circuit, bom);
    expect(plan.placements).toHaveLength(11);

    const widthMil = mmToMil(pcb.board.widthMm);
    const heightMil = mmToMil(pcb.board.heightMm);

    // Edge anchors J1 (west) and H1 (east) stay pinned to their edges and preserve rotationDeg
    const j1 = plan.byRef['J1']!;
    const h1 = plan.byRef['H1']!;
    expect(j1.edgeLocked).toBe(true);
    expect(h1.edgeLocked).toBe(true);
    expect(j1.worldPadBBox.minX).toBeGreaterThanOrEqual(12 - 1e-3);
    expect(h1.worldPadBBox.maxX).toBeLessThanOrEqual(widthMil - 12 + 1e-3);

    const ruleByRef = new Map(pcb.placements.map((r) => [r.ref, r]));
    for (const p of plan.placements) {
      expect(p.rotationDeg).toBe(ruleByRef.get(p.ref)!.rotationDeg);
      // D003 pad clearance >= 12 mil
      expect(p.worldPadBBox.minX).toBeGreaterThanOrEqual(12 - 1e-3);
      expect(p.worldPadBBox.maxX).toBeLessThanOrEqual(widthMil - 12 + 1e-3);
      expect(p.worldPadBBox.minY).toBeGreaterThanOrEqual(12 - 1e-3);
      expect(p.worldPadBBox.maxY).toBeLessThanOrEqual(heightMil - 12 + 1e-3);
      // D014 body containment within 20 mil tolerance
      expect(p.worldBBox.minX).toBeGreaterThanOrEqual(-20 - 1e-3);
      expect(p.worldBBox.maxX).toBeLessThanOrEqual(widthMil + 20 + 1e-3);
      expect(p.worldBBox.minY).toBeGreaterThanOrEqual(-20 - 1e-3);
      expect(p.worldBBox.maxY).toBeLessThanOrEqual(heightMil + 20 + 1e-3);
    }

    // D013 zero same-layer body overlaps
    for (let i = 0; i < plan.placements.length; i++) {
      for (let j = i + 1; j < plan.placements.length; j++) {
        const a = plan.placements[i]!;
        const b = plan.placements[j]!;
        if (a.layerId === b.layerId) {
          expect(
            bboxesOverlap(a.worldBBox, b.worldBBox),
            `${a.ref} overlaps ${b.ref}`,
          ).toBe(false);
        }
      }
    }

    // Mounting hole keepout clearance verified at (18,3) and (18,19)
    for (const mh of pcb.board.mountingHoles) {
      const mhx = mmToMil(mh.xMm);
      const mhy = mmToMil(mh.yMm);
      const minClearance = (mmToMil(mh.drillMm) + mmToMil(0.8)) / 2 + 12;
      for (const p of plan.placements) {
        const dx = Math.max(0, p.worldBBox.minX - mhx, mhx - p.worldBBox.maxX);
        const dy = Math.max(0, p.worldBBox.minY - mhy, mhy - p.worldBBox.maxY);
        expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(minClearance - 1e-2);
      }
    }
  });

  it('resolves tight collisions, mounting-hole keepouts, and live footprint geometries cleanly', async () => {
    const { bom, circuit } = await loadRealBench();
    // Subset 5 components onto a tighter 24x18mm board with deliberate collisions & rotations
    const subBom = BomLockSchema.parse({
      ...bom,
      projectName: 'tight-test',
    });
    const subCircuit = CircuitIRSchema.parse({
      schemaVersion: '1.0.0',
      projectName: 'tight-test',
      bomSha256: sha256CanonicalJson(subBom),
      blocks: [{ id: 'b1', name: 'B1' }],
      components: [
        { ref: 'J1', partKey: 'usbc-16p', blockId: 'b1', attributes: {} },
        { ref: 'U1', partKey: 'ldo-ams1117-3v3', blockId: 'b1', attributes: {} },
        { ref: 'C1', partKey: 'cap-10uf-0805', blockId: 'b1', attributes: {} },
        { ref: 'R1', partKey: 'res-5k1-0603', blockId: 'b1', attributes: {} },
        { ref: 'R2', partKey: 'res-5k1-0603', blockId: 'b1', attributes: {} },
      ],
      nets: [{ name: 'GND', kind: 'ground', connections: [{ ref: 'U1', pin: '1' }, { ref: 'C1', pin: '2' }] }],
      noConnect: [],
      intents: [],
    });

    const tightPcb = PcbIRSchema.parse({
      schemaVersion: '1.0.0',
      projectName: 'tight-test',
      circuitSha256: sha256CanonicalJson(subCircuit),
      board: {
        layers: 2,
        widthMm: 24,
        heightMm: 18,
        cornerRadiusMm: 1,
        mountingHoles: [{ xMm: 14, yMm: 9, drillMm: 2.2 }],
      },
      placements: [
        { strategy: 'edge_anchor', ref: 'J1', edge: 'west', offsetMm: 9, insetMm: 0, rotationDeg: 0, layer: 'top' },
        { strategy: 'absolute', ref: 'U1', xMm: 14, yMm: 9, rotationDeg: 90, layer: 'top' },
        { strategy: 'near_component', ref: 'C1', anchorRef: 'U1', dxMm: 0.5, dyMm: 0, rotationDeg: 180, layer: 'top' },
        { strategy: 'near_component', ref: 'R1', anchorRef: 'U1', dxMm: 0.5, dyMm: 0.5, rotationDeg: 270, layer: 'top' },
        { strategy: 'near_component', ref: 'R2', anchorRef: 'J1', dxMm: 1, dyMm: 0, rotationDeg: 0, layer: 'top' },
      ],
      netClasses: [],
      pours: [],
    });

    const liveSnaps: PcbComponentSnapshot[] = [
      {
        primitiveId: 'live-j1',
        designator: 'J1',
        name: 'TYPE-C',
        layer: 1,
        x: 500,
        y: 500,
        rotation: 0,
        pads: [
          {
            primitiveId: 'p1',
            padNumber: '1',
            x: 350,
            y: 500,
            rotation: 0,
            width: 40,
            height: 60,
            layer: 1,
            net: 'GND',
            shape: ['RECT', 40, 60],
            hole: null,
            bbox: { minX: 330, minY: 470, maxX: 370, maxY: 530 },
          },
        ],
      },
    ];

    const solved = solveConstrainedPlacement(tightPcb, subCircuit, subBom, liveSnaps);
    expect(solved.byRef['U1']!.rotationDeg).toBe(90);
    expect(solved.byRef['C1']!.rotationDeg).toBe(180);
    expect(solved.byRef['R1']!.rotationDeg).toBe(270);

    const wMil = mmToMil(24);
    const hMil = mmToMil(18);
    for (const p of solved.placements) {
      expect(p.worldPadBBox.minX).toBeGreaterThanOrEqual(12 - 1e-3);
      expect(p.worldPadBBox.maxX).toBeLessThanOrEqual(wMil - 12 + 1e-3);
      expect(p.worldBBox.minY).toBeGreaterThanOrEqual(-20 - 1e-3);
      expect(p.worldBBox.maxY).toBeLessThanOrEqual(hMil + 20 + 1e-3);
    }
    for (let i = 0; i < solved.placements.length; i++) {
      for (let j = i + 1; j < solved.placements.length; j++) {
        expect(
          bboxesOverlap(solved.placements[i]!.worldBBox, solved.placements[j]!.worldBBox),
        ).toBe(false);
      }
    }
  });

  it('covers LcedaUltraFastRouter, SpecctraExternalRouter, and classifyPcbDrcViolations', async () => {
    const { pcb } = await loadRealBench();

    // Missing session -> PCB_ROUTING_FAILED
    await expect(
      new LcedaUltraFastRouter().route({ pcbIR: pcb, pcbUuid: 'pcb-1' }),
    ).rejects.toMatchObject({ code: 'PCB_ROUTING_FAILED' });

    // Specctra default -> ROUTER_NOT_IMPLEMENTED
    await expect(
      new SpecctraExternalRouter().route({ pcbIR: pcb, pcbUuid: 'pcb-1' }),
    ).rejects.toMatchObject({ code: 'ROUTER_NOT_IMPLEMENTED' });

    // Mocked LcedaUltraFastRouter success + engineConfig shape assertion
    let capturedEngineConfig: Record<string, unknown> | undefined;
    let pollCount = 0;
    const mockRouterSession: ManagedSession = {
      sessionId: 'rt-1',
      renderId: 1,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
        if (code.includes('openDocument')) {
          return { ok: true, tabId: 'tab-rt-1' };
        }
        if (code.includes('startAutoRouting')) {
          const props = opts?.args?.props as { engineConfig?: Record<string, unknown> };
          capturedEngineConfig = props?.engineConfig;
          return { jobId: 'job-rt-99' };
        }
        if (code.includes('getAutoJobStatus')) {
          pollCount += 1;
          return { jobId: 'job-rt-99', status: pollCount >= 2 ? 'completed' : 'running' };
        }
        if (code.includes('getRatlines')) {
          return { items: [], total: 0 };
        }
        if (code.includes('getDsnFile')) {
          return {
            ok: true,
            fileName: 'bench.dsn',
            mimeType: 'text/plain',
            size: 12,
            base64: Buffer.from('(PCB "bench")').toString('base64'),
          };
        }
        if (code.includes('importAutoRouteSesFile')) {
          return true;
        }
        return true;
      }) as unknown as ManagedSession['invoke'],
    };

    const ufRes = await new LcedaUltraFastRouter().route({
      pcbIR: pcb,
      pcbUuid: 'pcb-1',
      session: mockRouterSession,
      pollInitialMs: 5,
      pollMaxMs: 10,
    });
    expect(ufRes.backendName).toBe('lceda-ultra-fast');
    expect(ufRes.unroutedRatlines).toBe(0);
    expect(ufRes.routedNets).toBe(6);
    expect(capturedEngineConfig).toEqual({
      layers: [
        { id: 1, dir: 'V' },
        { id: 2, dir: 'H' },
      ],
      classes: [
        { name: 'PWR', nets: ['VBUS', '3V3', 'GND'], width: 20, priority: 20 },
        { name: 'SIG', nets: ['CC1', 'CC2', 'LED_A'], width: 8, priority: 10 },
      ],
    });

    // SpecctraExternalRouter with injected dsnExecutor
    const specctra = new SpecctraExternalRouter({
      dsnExecutor: async (dsn) => {
        expect(dsn).toContain('(PCB "bench")');
        return '(session "bench.ses")';
      },
    });
    const spRes = await specctra.route({
      pcbIR: pcb,
      pcbUuid: 'pcb-1',
      session: mockRouterSession,
    });
    expect(spRes.backendName).toBe('specctra-external');
    expect(spRes.unroutedRatlines).toBe(0);
    expect(spRes.sesContent).toContain('(session');

    // classifyPcbDrcViolations: warn vs error/fatalError + grouped violations + passed=false
    const classified = classifyPcbDrcViolations({
      passed: false,
      groups: [
        { rule: 'SILK', violations: [{ type: 'warn', message: 'silkscreen clipped' }] },
        { rule: 'CLEARANCE', violations: [{ type: 'fatalError', message: 'pad short' }] },
      ],
    });
    expect(classified.warnings).toHaveLength(1);
    expect(classified.errors).toHaveLength(1);
    expect(classified.errors[0]?.rule).toBe('CLEARANCE');

    const emptyFail = classifyPcbDrcViolations({ passed: false, violations: [] });
    expect(emptyFail.errors).toHaveLength(1);
  });

  it('compiles PCB with self-healing round 2 and exports validated manufacturing package', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'jlc-pcb-comp-ok-'));
    try {
      const fixture = createMinimalValidFullProjectFixture(join(tmpRoot, 'proj'));
      const outDir = join(tmpRoot, 'mfg');
      const { session, counters } = createScriptedPcbSession({
        ratlinesPerRound: [2, 0], // Round 1 leaves 2 ratlines -> heals in round 2 with 0 ratlines
      });

      const res = await compilePcb({
        session,
        projectDir: fixture.dir,
        projectUuid: 'proj-1',
        schematicUuid: 'sch-1',
        pcbUuid: 'pcb-1',
        circuitIR: fixture.circuit,
        bomLock: fixture.bom,
        pcbIR: fixture.pcb,
        outputDir: outDir,
        routerBackend: new LcedaUltraFastRouter(),
        maxRepairRounds: 3,
        pngSettleMs: 0,
      });

      expect(res.roundsUsed).toBe(2);
      expect(counters.outlines).toBe(1); // Never duplicated across rounds
      expect(counters.poursCreated).toBe(1); // Never duplicated across rounds
      expect(counters.clearRoutingCalls).toBe(1); // Cleared on round 2
      expect(counters.poursRebuilt).toBe(2); // Rebuilt on every round
      expect(res.unroutedRatlines).toBe(0);
      expect(res.clientPcbDrc.passed).toBe(true);
      expect(res.offlineGates.ok).toBe(true);
      expect(res.netlistAudit.ok).toBe(true);

      const gerberBytes = readFileSync(join(outDir, 'Gerber.zip'));
      expect(isValidZipBytes(gerberBytes)).toBe(true);
      expect(readFileSync(join(outDir, 'BOM.csv'), 'utf8')).toContain('R1,1k,0603');
      expect(readFileSync(join(outDir, 'CPL.csv'), 'utf8')).toContain('R1,6mm,7.5mm,Top,0');
      expect(isValidPngBytes(readFileSync(join(outDir, 'mini-pcb-top.png')))).toBe(true);
      expect(isValidPngBytes(readFileSync(join(outDir, 'mini-pcb-bottom.png')))).toBe(true);

      const parsedReport = DeliveryReportSchema.parse(
        JSON.parse(readFileSync(join(outDir, 'delivery-report.json'), 'utf8')),
      );
      expect(parsedReport.overallOk).toBe(true);
      const md = readFileSync(join(outDir, 'delivery-report.md'), 'utf8');
      expect(md).toContain('## Verified Locally');
      expect(md).toContain('## Verified by Client');
      expect(md).toContain('## Manual Review Required');
      expect(existsSync(res.epcb2Path)).toBe(true);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('covers 100% of M4 PCB error codes and preconditions (17/17 total COMPILER_ERROR_CODES)', async () => {
    expect(COMPILER_ERROR_CODES).toHaveLength(17);
    const tmpRoot = mkdtempSync(join(tmpdir(), 'jlc-pcb-errs-'));

    try {
      const fixture = createMinimalValidFullProjectFixture(join(tmpRoot, 'base'));

      // 1. PRECONDITION_INVALID
      expect(() =>
        assertPcbPreconditions(
          { ...fixture.pcb, circuitSha256: '0'.repeat(64) },
          fixture.circuit,
          fixture.bom,
        ),
      ).toThrowError(expect.objectContaining({ code: 'PRECONDITION_INVALID' }));

      // 2. PART_NOT_IN_BOM
      expect(() =>
        assertPcbPreconditions(
          fixture.pcb,
          fixture.circuit,
          { ...fixture.bom, parts: [] },
        ),
      ).toThrowError(expect.objectContaining({ code: 'PART_NOT_IN_BOM' }));

      // 3. PCB_PLACEMENT_FAILED (impossible board + transactional rollback)
      expect(() =>
        solveConstrainedPlacement(
          {
            ...fixture.pcb,
            board: { layers: 2, widthMm: 2, heightMm: 2, cornerRadiusMm: 0, mountingHoles: [] },
          },
          fixture.circuit,
          fixture.bom,
        ),
      ).toThrowError(expect.objectContaining({ code: 'PCB_PLACEMENT_FAILED' }));

      await expect(
        compilePcb({
          session: createScriptedPcbSession({ failPlacementModify: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
        }),
      ).rejects.toMatchObject({ code: 'PCB_PLACEMENT_FAILED' });

      // 4. PCB_IMPORT_FAILED
      await expect(
        compilePcb({
          session: createScriptedPcbSession({ failImport: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
        }),
      ).rejects.toMatchObject({ code: 'PCB_IMPORT_FAILED' });

      // 5. PCB_ROUTING_FAILED (job failed)
      await expect(
        compilePcb({
          session: createScriptedPcbSession({ failAutoRoute: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_ROUTING_FAILED' });

      // 6. PCB_POUR_FAILED
      await expect(
        compilePcb({
          session: createScriptedPcbSession({ failPourRebuild: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_POUR_FAILED' });

      // 7. PCB_DRC_FAILED (INCOMPLETE_RESULT + error violation)
      await expect(
        compilePcb({
          session: createScriptedPcbSession({ drcIncomplete: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_DRC_FAILED' });

      await expect(
        compilePcb({
          session: createScriptedPcbSession({
            drcViolations: [{ type: 'error', rule: 'CLR', message: 'clearance < 6mil' }],
          }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_DRC_FAILED' });

      // 8. PCB_GATE_FAILED (format validate fail + offline 3-way parity fail)
      await expect(
        compilePcb({
          session: createScriptedPcbSession({ formatOk: false }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_GATE_FAILED' });

      const brokenParity = createMinimalValidFullProjectFixture(join(tmpRoot, 'parity'), {
        breakPcbParity: true,
      });
      await expect(
        compilePcb({
          session: createScriptedPcbSession({}).session,
          projectDir: brokenParity.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: brokenParity.circuit,
          bomLock: brokenParity.bom,
          pcbIR: brokenParity.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_GATE_FAILED' });

      await expect(
        compilePcb({
          session: createScriptedPcbSession({ throwOnGetRatlines: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_ROUTING_FAILED' });

      await expect(
        compilePcb({
          session: createScriptedPcbSession({ throwOnFormatValidate: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_GATE_FAILED' });

      await expect(
        compilePcb({
          session: createScriptedPcbSession({}).session,
          projectDir: join(tmpRoot, 'does-not-exist'),
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'PCB_GATE_FAILED' });

      // 9. PCB_EXPORT_FAILED (bad Gerber ZIP, empty BOM, bad PNG)
      await expect(
        compilePcb({
          session: createScriptedPcbSession({ badGerber: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          outputDir: join(tmpRoot, 'out-bad-gerber'),
          pngSettleMs: 0,
        }),
      ).rejects.toMatchObject({ code: 'PCB_EXPORT_FAILED' });

      await expect(
        compilePcb({
          session: createScriptedPcbSession({ emptyBom: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          outputDir: join(tmpRoot, 'out-empty-bom'),
          pngSettleMs: 0,
        }),
      ).rejects.toMatchObject({ code: 'PCB_EXPORT_FAILED' });

      await expect(
        compilePcb({
          session: createScriptedPcbSession({ badPng: true }).session,
          projectDir: fixture.dir,
          projectUuid: 'p1',
          schematicUuid: 's1',
          pcbUuid: 'pcb1',
          circuitIR: fixture.circuit,
          bomLock: fixture.bom,
          pcbIR: fixture.pcb,
          outputDir: join(tmpRoot, 'out-bad-png'),
          pngSettleMs: 0,
        }),
      ).rejects.toMatchObject({ code: 'PCB_EXPORT_FAILED' });
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
