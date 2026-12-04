import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CliRunner,
  type ManagedSession,
  type SourcePinGeometryItem,
} from '@jlc/bridge';
import {
  isOrthogonal,
  segmentLength,
  serializeLineLog,
  type RawEmbeddedDoc,
  type RawLineRecord,
} from '@jlc/eprj3';
import {
  BomLockSchema,
  CircuitIRSchema,
  parseJsonFile,
  sha256CanonicalJson,
  type BomLock,
  type CircuitIR,
} from '@jlc/ir';
import { describe, expect, it, vi } from 'vitest';
import {
  assertSchematicPreconditions,
  classifySchDrcViolations,
  compileSchematic,
  isValidPngBytes,
  LcedaUltraFastRouter,
  planPinConnections,
  planSchematicPlacement,
  SAFE_A4_BOUNDS,
  SpecctraExternalRouter,
  type ComponentLiveGeometry,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

async function loadRealBench(): Promise<{ bom: BomLock; circuit: CircuitIR }> {
  const bom = await parseJsonFile(resolve(BENCH_DIR, 'bom.lock.json'), BomLockSchema);
  const circuit = await parseJsonFile(
    resolve(BENCH_DIR, 'circuit.ir.json'),
    CircuitIRSchema,
  );
  return { bom, circuit };
}

function buildLiveGeomFromBom(
  circuit: CircuitIR,
  bom: BomLock,
  placement: ReturnType<typeof planSchematicPlacement>,
): ComponentLiveGeometry[] {
  const partMap = new Map(bom.parts.map((p) => [p.partKey, p]));
  return placement.components.map((cp, compIdx) => {
    const part = partMap.get(cp.partKey)!;
    const bodyBBox = {
      minX: cp.x - 10,
      minY: cp.y - 10,
      maxX: cp.x + 10,
      maxY: cp.y + 10,
    };
    const pins: SourcePinGeometryItem[] = part.pins.map((p, idx) => {
      const ox = p.offsetSchUnits?.x ?? (idx % 2 === 0 ? -20 : 20);
      const oy = p.offsetSchUnits?.y ?? 0;
      // Symbol pins exit horizontally left/right unless x offset is 0
      const side = ox < 0 ? 'left' : ox > 0 ? 'right' : oy >= 0 ? 'top' : 'bottom';
      return {
        pinId: `c${compIdx}-p${idx}`,
        pinNumber: p.number,
        pinName: p.name,
        x: cp.x + ox,
        y: cp.y + oy,
        side,
        length: 10,
        direction: 'Undefined',
        bodyBBox,
      };
    });
    return { ref: cp.ref, primitiveId: `prim-${cp.ref}`, pins };
  });
}

function createScriptedSession(options: {
  tempProjectDir: string;
  bom?: BomLock;
  nullDevice?: boolean;
  failPersist?: boolean;
  drcViolations?: Array<{ type: string; rule: string; message: string }>;
  badPngBase64?: string;
}): ManagedSession {
  const runner = new CliRunner({ executable: '/mock/lceda-pro' });
  vi.spyOn(runner, 'execJson').mockImplementation(async (args) => {
    if (args[0] === 'format' && args[1] === 'validate') {
      return {
        ok: true,
        value: { ok: true, summary: { error: 0, warning: 0 }, problems: [] },
        logs: [],
        durationMs: 1,
      };
    }
    return { ok: true, value: {}, logs: [], durationMs: 1 };
  });

  let compCounter = 1;
  const placedCoords = new Map<
    string,
    { x: number; y: number; lcscId: string }
  >();
  const invoke = vi.fn(async (code: string, invokeOpts?: { args?: Record<string, unknown> }) => {
    const args = invokeOpts?.args ?? {};
    if (code.includes('getSystemLibraryUuid')) return 'sys-lib-uuid';
    if (code.includes('getByLcscIds')) {
      return options.nullDevice
        ? null
        : { uuid: 'dev-uuid', libraryUuid: 'sys-lib-uuid', name: `DEV-${args.lcscId}` };
    }
    if (code.includes('createProject')) {
      return {
        ok: true,
        projectUuid: 'proj-mock-1',
        resolvedProjectName: 'bench-01-synth',
        resolvedProjectDir: options.tempProjectDir,
        resolvedManifestPath: join(options.tempProjectDir, 'bench-01-synth.eprj3'),
        projectsPaths: [tmpdir()],
        boards: [{ uuid: 'b1', name: 'Board1' }],
        schematics: [{ uuid: 'sch1', name: 'Main' }],
        pages: [{ uuid: 'p1', name: 'P1' }],
        pcbs: [{ uuid: 'pcb1', name: 'PCB1' }],
      };
    }
    if (code.includes('/*batch:pass1*/')) {
      const payload = (args.payload ?? {}) as {
        rectangles?: unknown[];
        texts?: unknown[];
        components?: Array<Record<string, unknown>>;
      };
      const comps = (payload.components ?? []).map((comp) => {
        const primitiveId = `prim-${compCounter++}`;
        placedCoords.set(primitiveId, {
          x: Number(comp.x ?? 200),
          y: Number(comp.y ?? 400),
          lcscId: String(comp.name ?? '').replace(/^DEV-/, ''),
        });
        return {
          primitiveId,
          designator: String(comp.designator ?? 'U?'),
        };
      });
      return {
        ok: true,
        value: {
          rectangleIds: (payload.rectangles ?? []).map((_, i) => `rect-${i}`),
          textIds: (payload.texts ?? []).map((_, i) => `txt-${i}`),
          components: comps,
        },
      };
    }
    if (code.includes('/*batch:pinGeometry*/')) {
      const primitiveIds = (args.primitiveIds ?? []) as string[];
      const buildPins = (primitiveId: string): SourcePinGeometryItem[] => {
        const origin = placedCoords.get(primitiveId) ?? {
          x: 200,
          y: 400,
          lcscId: '',
        };
        const matchedPart = options.bom?.parts.find(
          (p) => p.lcscId === origin.lcscId,
        );
        if (matchedPart) {
          const bodyBBox = {
            minX: origin.x - 10,
            minY: origin.y - 10,
            maxX: origin.x + 10,
            maxY: origin.y + 10,
          };
          return matchedPart.pins.map((p, idx) => {
            const ox = p.offsetSchUnits?.x ?? (idx % 2 === 0 ? -20 : 20);
            const oy = p.offsetSchUnits?.y ?? 0;
            const side =
              ox < 0 ? 'left' : ox > 0 ? 'right' : oy >= 0 ? 'top' : 'bottom';
            return {
              pinId: `${primitiveId}-p${idx}`,
              pinNumber: p.number,
              pinName: p.name,
              x: origin.x + ox,
              y: origin.y + oy,
              side,
              length: 10,
              direction: 'Undefined',
              bodyBBox,
            };
          });
        }
        const leftPinNums = [
          'A1B12', 'A4B9', 'B8', 'A5', 'B7', 'A6', 'A7', 'B6', 'A8', 'B5', 'B4A9', 'B1A12', '1', '3',
        ];
        const rightPinNums = ['13', '14', '2', '4'];
        return [
          ...leftPinNums.map((num, idx) => ({
            pinId: `${primitiveId}-L${idx}`,
            pinNumber: num,
            pinName: num,
            x: origin.x - 35,
            y: origin.y + (6 - idx) * 10,
            side: 'left',
            length: 10,
            direction: 'Undefined',
            bodyBBox: {
              minX: origin.x - 15,
              minY: origin.y - 80,
              maxX: origin.x + 15,
              maxY: origin.y + 70,
            },
          })),
          ...rightPinNums.map((num, idx) => ({
            pinId: `${primitiveId}-R${idx}`,
            pinNumber: num,
            pinName: num,
            x: origin.x + 35,
            y: origin.y + (1 - idx) * 10,
            side: 'right',
            length: 10,
            direction: 'Undefined',
            bodyBBox: {
              minX: origin.x - 15,
              minY: origin.y - 80,
              maxX: origin.x + 15,
              maxY: origin.y + 70,
            },
          })),
        ];
      };
      return {
        ok: true,
        value: primitiveIds.map((pid) => ({
          primitiveId: pid,
          pins: buildPins(pid),
        })),
      };
    }
    if (code.includes('/*batch:connections*/')) {
      const payload = (args.payload ?? {}) as {
        noConnects?: unknown[];
        wires?: unknown[];
        netFlags?: unknown[];
        netLabels?: unknown[];
      };
      return {
        ok: true,
        value: {
          noConnects: (payload.noConnects ?? []).length,
          wires: (payload.wires ?? []).length,
          netFlags: (payload.netFlags ?? []).length,
          netLabels: (payload.netLabels ?? []).length,
        },
      };
    }
    if (code.includes('sch_SourcePrimitiveRectangle.add')) {
      return { ok: true, value: { primitiveId: 'rect-1' } };
    }
    if (code.includes('sch_SourcePrimitiveText.add')) {
      return { ok: true, value: { primitiveId: 'txt-1' } };
    }
    if (code.includes('sch_SourcePrimitiveComponent.add(')) {
      const primitiveId = `prim-${compCounter++}`;
      placedCoords.set(primitiveId, {
        x: Number(args.x ?? 200),
        y: Number(args.y ?? 400),
        lcscId: String(args.name ?? '').replace(/^DEV-/, ''),
      });
      return {
        ok: true,
        value: {
          primitiveId,
          designator: String(args.designator ?? 'U?'),
        },
      };
    }
    if (code.includes('sch_SourcePin.getGeometry')) {
      const origin = placedCoords.get(String(args.primitiveId)) ?? {
        x: 200,
        y: 400,
        lcscId: '',
      };
      const matchedPart = options.bom?.parts.find(
        (p) => p.lcscId === origin.lcscId,
      );
      if (matchedPart) {
        const bodyBBox = {
          minX: origin.x - 10,
          minY: origin.y - 10,
          maxX: origin.x + 10,
          maxY: origin.y + 10,
        };
        const pins: SourcePinGeometryItem[] = matchedPart.pins.map((p, idx) => {
          const ox = p.offsetSchUnits?.x ?? (idx % 2 === 0 ? -20 : 20);
          const oy = p.offsetSchUnits?.y ?? 0;
          const side =
            ox < 0 ? 'left' : ox > 0 ? 'right' : oy >= 0 ? 'top' : 'bottom';
          return {
            pinId: `${String(args.primitiveId)}-p${idx}`,
            pinNumber: p.number,
            pinName: p.name,
            x: origin.x + ox,
            y: origin.y + oy,
            side,
            length: 10,
            direction: 'Undefined',
            bodyBBox,
          };
        });
        return { ok: true, value: pins };
      }
      const leftPinNums = [
        'A1B12', 'A4B9', 'B8', 'A5', 'B7', 'A6', 'A7', 'B6', 'A8', 'B5', 'B4A9', 'B1A12', '1', '3',
      ];
      const rightPinNums = ['13', '14', '2', '4'];
      const pins: SourcePinGeometryItem[] = [
        ...leftPinNums.map((num, idx) => ({
          pinId: `${String(args.primitiveId)}-L${idx}`,
          pinNumber: num,
          pinName: num,
          x: origin.x - 35,
          y: origin.y + (6 - idx) * 10,
          side: 'left',
          length: 10,
          direction: 'Undefined',
          bodyBBox: {
            minX: origin.x - 15,
            minY: origin.y - 80,
            maxX: origin.x + 15,
            maxY: origin.y + 70,
          },
        })),
        ...rightPinNums.map((num, idx) => ({
          pinId: `${String(args.primitiveId)}-R${idx}`,
          pinNumber: num,
          pinName: num,
          x: origin.x + 35,
          y: origin.y + (1 - idx) * 10,
          side: 'right',
          length: 10,
          direction: 'Undefined',
          bodyBBox: {
            minX: origin.x - 15,
            minY: origin.y - 80,
            maxX: origin.x + 15,
            maxY: origin.y + 70,
          },
        })),
      ];
      return { ok: true, value: pins };
    }
    if (
      code.includes('setNoConnect') ||
      code.includes('sch_SourcePrimitiveWire.add') ||
      code.includes('addNetFlag') ||
      code.includes('addNetLabel')
    ) {
      return { ok: true, value: { primitiveId: 'op-1' } };
    }
    if (code.includes('waitForPersistReady')) {
      if (options.failPersist) {
        return {
          ok: false,
          error: { code: 'PERSIST_TIMEOUT', message: 'mock persist timeout' },
        };
      }
      return { ok: true, value: { pendingDocs: [] } };
    }
    if (code.includes('openDocument')) return 'tab-1';
    if (code.includes('waitForAllDocsConsistent')) return { ok: true, timeout: false };
    if (code.includes('sch_Document.save')) return true;
    if (code.includes('sch_Drc.check')) return options.drcViolations ?? [];
    if (code.includes('getPngFile')) {
      return {
        ok: true,
        fileName: 'bench.png',
        mimeType: 'image/png',
        size: 3,
        base64: options.badPngBase64 ?? 'AA==',
      };
    }
    return {};
  }) as unknown as ManagedSession['invoke'];

  return {
    sessionId: 'mock-session-1',
    renderId: 1,
    headless: true,
    path: '',
    runner,
    invoke,
  };
}

describe('@jlc/compiler schematic layout planner & error taxonomy', () => {
  it('plans grid-aligned A4 schematic placement and collision-free orthogonal wiring for real bench-01 fixtures', async () => {
    const { bom, circuit } = await loadRealBench();
    assertSchematicPreconditions(circuit, bom);

    const placement = planSchematicPlacement(circuit, bom);
    expect(placement.components).toHaveLength(11);
    expect(placement.blockFrames).toHaveLength(3);

    for (const c of placement.components) {
      expect(c.x % 10).toBe(0);
      expect(c.y % 10).toBe(0);
      expect(c.x).toBeGreaterThanOrEqual(SAFE_A4_BOUNDS.minX);
      expect(c.x).toBeLessThanOrEqual(SAFE_A4_BOUNDS.maxX);
      expect(c.y).toBeGreaterThanOrEqual(SAFE_A4_BOUNDS.minY);
      expect(c.y).toBeLessThanOrEqual(SAFE_A4_BOUNDS.maxY);
    }

    const liveGeoms = buildLiveGeomFromBom(circuit, bom, placement);
    const conns = planPinConnections(circuit, liveGeoms);

    const expectedWireCount = circuit.nets.reduce(
      (sum, n) => sum + n.connections.length,
      0,
    );
    expect(conns.wires).toHaveLength(expectedWireCount);
    expect(conns.noConnects).toHaveLength(circuit.noConnect.length);

    for (const w of conns.wires) {
      for (let i = 0; i + 3 < w.line.length; i += 2) {
        const a = { x: w.line[i]!, y: w.line[i + 1]! };
        const b = { x: w.line[i + 2]!, y: w.line[i + 3]! };
        expect(segmentLength(a, b)).toBeGreaterThan(0);
        expect(isOrthogonal(a, b)).toBe(true);
        expect(Number.isInteger(a.x)).toBe(true);
        expect(Number.isInteger(a.y)).toBe(true);
      }
    }
  });

  it('covers PRECONDITION_INVALID, PART_NOT_IN_BOM, SCH_PLACEMENT_FAILED, SCH_PIN_NOT_FOUND, SCH_WIRING_FAILED, and ROUTER_NOT_IMPLEMENTED', async () => {
    const { bom, circuit } = await loadRealBench();

    const wrongHash = structuredClone(circuit);
    wrongHash.bomSha256 = '0'.repeat(64);
    expect(() => assertSchematicPreconditions(wrongHash, bom)).toThrowError(
      expect.objectContaining({ code: 'PRECONDITION_INVALID' }),
    );

    const missingPart = structuredClone(circuit);
    missingPart.components[0]!.partKey = 'does-not-exist';
    expect(() => assertSchematicPreconditions(missingPart, bom)).toThrowError(
      expect.objectContaining({ code: 'PART_NOT_IN_BOM' }),
    );

    expect(() =>
      planSchematicPlacement(circuit, bom, { spacingScale: 5 }),
    ).toThrowError(expect.objectContaining({ code: 'SCH_PLACEMENT_FAILED' }));

    const noBlocks = structuredClone(circuit);
    noBlocks.blocks = [];
    expect(() => planSchematicPlacement(noBlocks, bom)).toThrowError(
      expect.objectContaining({ code: 'SCH_PLACEMENT_FAILED' }),
    );

    expect(() => planPinConnections(circuit, [])).toThrowError(
      expect.objectContaining({ code: 'SCH_PIN_NOT_FOUND' }),
    );

    // Pin pinned right on left edge boundary cannot find a valid wire inside SAFE_A4_BOUNDS -> SCH_WIRING_FAILED
    const crampedCircuit = CircuitIRSchema.parse({
      schemaVersion: '1.0.0',
      projectName: 'cramped',
      bomSha256: circuit.bomSha256,
      blocks: [{ id: 'b1', name: 'B1' }],
      components: [
        { ref: 'R1', partKey: 'res-1k-0603', blockId: 'b1', attributes: {} },
      ],
      nets: [{ name: 'N1', kind: 'signal', connections: [{ ref: 'R1', pin: '1' }] }],
      noConnect: [],
      intents: [],
    });
    expect(() =>
      planPinConnections(crampedCircuit, [
        {
          ref: 'R1',
          primitiveId: 'p1',
          pins: [
            {
              pinId: 'pin1',
              pinNumber: '1',
              pinName: '1',
              x: SAFE_A4_BOUNDS.minX,
              y: 400,
              side: 'left',
              length: 10,
              direction: 'IN',
              bodyBBox: { minX: SAFE_A4_BOUNDS.minX + 10, minY: 396, maxX: SAFE_A4_BOUNDS.minX + 30, maxY: 404 },
            },
          ],
        },
      ]),
    ).toThrowError(expect.objectContaining({ code: 'SCH_WIRING_FAILED' }));

    const dummyReq = {
      pcbIR: {
        schemaVersion: '1.0.0' as const,
        projectName: 'x',
        circuitSha256: 'a'.repeat(64),
        board: { layers: 2 as const, widthMm: 35, heightMm: 22, cornerRadiusMm: 1, mountingHoles: [] },
        placements: [],
        netClasses: [],
        pours: [],
      },
      pcbUuid: 'pcb-1',
    };
    await expect(new LcedaUltraFastRouter().route(dummyReq)).rejects.toMatchObject({
      code: 'ROUTER_NOT_IMPLEMENTED',
    });
    await expect(new SpecctraExternalRouter().route(dummyReq)).rejects.toMatchObject({
      code: 'ROUTER_NOT_IMPLEMENTED',
    });
  });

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
    head: { docType, uuid, client: 'aaaaaaaaaaaaaaaa', updateTime: 1796360000000, version: '1', editVersion: '4.1.123', user: {} },
    headTicket: 1,
    headLineNumber: 1,
    records,
    deletedDoc: false,
  };
}

function createMinimalValidSchematicFixture(dir: string): {
  dir: string;
  bom: BomLock;
  circuit: CircuitIR;
} {
  mkdirSync(join(dir, 'sch', 'Main'), { recursive: true });
  mkdirSync(join(dir, 'pcb'), { recursive: true });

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
  const ecfgDoc = makeDoc('SCH', 'sch1', [rec('META', 'META', 1, { title: 'Main' })]);
  const pcbDoc = makeDoc('PCB', 'pcb1', [rec('META', 'META', 1, { title: 'PCB1', board: 'brd1' })]);

  writeFileSync(
    join(dir, 'mini-proj.eprj3'),
    JSON.stringify({
      name: 'mini-proj',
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
  writeFileSync(join(dir, 'pcb', 'PCB1.epcb2'), serializeLineLog([pcbDoc]));

  const bom = BomLockSchema.parse({
    projectName: 'mini-proj',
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
        footprintBboxMil: { minX: -50, minY: -25, maxX: 50, maxY: 25 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
    ],
  });
  const circuit = CircuitIRSchema.parse({
    schemaVersion: '1.0.0',
    projectName: 'mini-proj',
    bomSha256: sha256CanonicalJson(bom),
    blocks: [{ id: 'b1', name: 'Main Block' }],
    components: [
      { ref: 'R1', partKey: 'res-1k-0603', blockId: 'b1', attributes: {} },
      { ref: 'R2', partKey: 'res-1k-0603', blockId: 'b1', attributes: {} },
    ],
    nets: [
      { name: 'VBUS', kind: 'power', connections: [{ ref: 'R1', pin: '1' }, { ref: 'R2', pin: '1' }] },
      { name: 'GND', kind: 'ground', connections: [{ ref: 'R1', pin: '2' }, { ref: 'R2', pin: '2' }] },
    ],
    noConnect: [],
    intents: [],
  });
  return { dir, bom, circuit };
}

  it('covers DEVICE_LOOKUP_FAILED, SCH_BARRIER_FAILED, SCH_GATE_FAILED, and SCH_PNG_EXPORT_FAILED via compileSchematic', async () => {
    const { bom, circuit } = await loadRealBench();
    const tmpRoot = mkdtempSync(join(tmpdir(), 'jlc-comp-unit-'));

    try {
      const noDevDir = join(tmpRoot, 'no-dev');
      await expect(
        compileSchematic({
          session: createScriptedSession({ tempProjectDir: noDevDir, nullDevice: true }),
          circuitIR: circuit,
          bomLock: bom,
        }),
      ).rejects.toMatchObject({ code: 'DEVICE_LOOKUP_FAILED' });

      const barrierDir = join(tmpRoot, 'barrier');
      await expect(
        compileSchematic({
          session: createScriptedSession({
            tempProjectDir: barrierDir,
            bom,
            failPersist: true,
          }),
          circuitIR: circuit,
          bomLock: bom,
        }),
      ).rejects.toMatchObject({ code: 'SCH_BARRIER_FAILED' });

      const miniGate = createMinimalValidSchematicFixture(join(tmpRoot, 'gate'));
      await expect(
        compileSchematic({
          session: createScriptedSession({
            tempProjectDir: miniGate.dir,
            bom: miniGate.bom,
            drcViolations: [{ type: 'error', rule: 'NETCONFLICT', message: 'mock DRC error' }],
          }),
          circuitIR: miniGate.circuit,
          bomLock: miniGate.bom,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'SCH_GATE_FAILED' });

      const miniPng = createMinimalValidSchematicFixture(join(tmpRoot, 'png'));
      expect(isValidPngBytes(new Uint8Array([1, 2, 3, 4]))).toBe(false);
      expect(
        classifySchDrcViolations([
          { type: 'warn', rule: 'W1' },
          { type: 'fatalError', rule: 'E1' },
        ]),
      ).toEqual({
        errors: [{ type: 'fatalError', rule: 'E1' }],
        warnings: [{ type: 'warn', rule: 'W1' }],
      });
      await expect(
        compileSchematic({
          session: createScriptedSession({
            tempProjectDir: miniPng.dir,
            bom: miniPng.bom,
            drcViolations: [],
            badPngBase64: 'not-a-valid-png',
          }),
          circuitIR: miniPng.circuit,
          bomLock: miniPng.bom,
          maxRepairRounds: 1,
        }),
      ).rejects.toMatchObject({ code: 'SCH_PNG_EXPORT_FAILED' });
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
