import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CircuitIRSchema, sha256String, type CircuitIR } from '@jlc/ir';
import {
  LAYER_CODE,
  serializeLineLog,
  type RawEmbeddedDoc,
  type RawLineRecord,
} from '../../src/index.js';

export async function loadBench01Circuit(): Promise<CircuitIR> {
  return CircuitIRSchema.parse({
    schemaVersion: '1.0.0',
    projectName: 'bench-01-usbc-ldo',
    bomSha256: sha256String('synthetic-bench-01-seed'),
    blocks: [
      { id: 'usb_in', name: 'USB-C Input' },
      { id: 'reg_3v3', name: '3.3V LDO Regulator' },
      { id: 'io_ind', name: 'Output Header & Indicator' },
    ],
    components: [
      { ref: 'J1', partKey: 'usbc-16p', blockId: 'usb_in', attributes: {} },
      { ref: 'R1', partKey: 'res-5k1-0603', blockId: 'usb_in', value: '5.1k', attributes: {} },
      { ref: 'R2', partKey: 'res-5k1-0603', blockId: 'usb_in', value: '5.1k', attributes: {} },
      { ref: 'U1', partKey: 'ldo-ams1117-3v3', blockId: 'reg_3v3', attributes: {} },
      { ref: 'C1', partKey: 'cap-10uf-0805', blockId: 'reg_3v3', value: '10uF', attributes: {} },
      { ref: 'C2', partKey: 'cap-100nf-0603', blockId: 'reg_3v3', value: '100nF', attributes: {} },
      { ref: 'C3', partKey: 'cap-10uf-0805', blockId: 'reg_3v3', value: '10uF', attributes: {} },
      { ref: 'C4', partKey: 'cap-100nf-0603', blockId: 'reg_3v3', value: '100nF', attributes: {} },
      { ref: 'D1', partKey: 'led-green-0603', blockId: 'io_ind', attributes: {} },
      { ref: 'R3', partKey: 'res-1k-0603', blockId: 'io_ind', value: '1k', attributes: {} },
      { ref: 'H1', partKey: 'hdr-1x4-254', blockId: 'io_ind', attributes: {} },
    ],
    nets: [
      {
        name: 'VBUS',
        kind: 'power',
        connections: [
          { ref: 'J1', pin: 'A4' },
          { ref: 'U1', pin: '3' },
          { ref: 'C1', pin: '1' },
          { ref: 'C2', pin: '1' },
          { ref: 'H1', pin: '1' },
        ],
      },
      {
        name: '3V3',
        kind: 'power',
        connections: [
          { ref: 'U1', pin: '2' },
          { ref: 'C3', pin: '1' },
          { ref: 'C4', pin: '1' },
          { ref: 'R3', pin: '1' },
          { ref: 'H1', pin: '2' },
        ],
      },
      {
        name: 'GND',
        kind: 'ground',
        connections: [
          { ref: 'J1', pin: 'A1' },
          { ref: 'R1', pin: '2' },
          { ref: 'R2', pin: '2' },
          { ref: 'U1', pin: '1' },
          { ref: 'C1', pin: '2' },
          { ref: 'C2', pin: '2' },
          { ref: 'C3', pin: '2' },
          { ref: 'C4', pin: '2' },
          { ref: 'D1', pin: '1' },
          { ref: 'H1', pin: '3' },
          { ref: 'H1', pin: '4' },
        ],
      },
      {
        name: 'CC1',
        kind: 'signal',
        connections: [
          { ref: 'J1', pin: 'A5' },
          { ref: 'R1', pin: '1' },
        ],
      },
      {
        name: 'CC2',
        kind: 'signal',
        connections: [
          { ref: 'J1', pin: 'B5' },
          { ref: 'R2', pin: '1' },
        ],
      },
      {
        name: 'LED_A',
        kind: 'signal',
        connections: [
          { ref: 'R3', pin: '2' },
          { ref: 'D1', pin: '2' },
        ],
      },
    ],
    noConnect: [
      { ref: 'J1', pin: 'A6' },
      { ref: 'J1', pin: 'A7' },
    ],
    intents: [
      {
        kind: 'usbc_cc_pulldown',
        connectorRef: 'J1',
        ccPins: ['A5', 'B5'],
        resistorRefs: ['R1', 'R2'],
        targetOhms: 5100,
      },
      {
        kind: 'decoupling',
        targetRef: 'U1',
        powerNet: 'VBUS',
        groundNet: 'GND',
        capRefs: ['C1', 'C2'],
      },
      {
        kind: 'decoupling',
        targetRef: 'U1',
        powerNet: '3V3',
        groundNet: 'GND',
        capRefs: ['C3', 'C4'],
      },
      {
        kind: 'polarity',
        ref: 'D1',
        positivePin: '2',
        negativePin: '1',
      },
      {
        kind: 'led_current_limit',
        ledRef: 'D1',
        resistorRef: 'R3',
        supplyNet: '3V3',
      },
    ],
  });
}

export async function withTempDir<T>(
  prefix: string,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function rec(
  type: string,
  id: string | undefined,
  ticket: number,
  payload: Record<string, unknown>,
  extraHeader: Record<string, unknown> = {},
): RawLineRecord {
  const header: RawLineRecord['header'] = {
    type,
    ...(id !== undefined ? { id } : {}),
    ticket,
    ...extraHeader,
  };
  return {
    lineNumber: 0,
    header,
    payload,
    rawPayload: JSON.stringify(payload),
    deleted: false,
    hasTrailingPipe: true,
    rawLine: '',
  };
}

function makeDoc(
  docType: string,
  uuid: string,
  client: string,
  records: RawLineRecord[],
  headExtra: Record<string, unknown> = {},
): RawEmbeddedDoc {
  return {
    docType,
    uuid,
    client,
    head: {
      docType,
      uuid,
      client,
      updateTime: 1796357800000,
      version: '1796357800000',
      editVersion: '4.1.123',
      user: {},
      ...headExtra,
    },
    headTicket: 1,
    headLineNumber: 1,
    records,
    deletedDoc: false,
  };
}

interface PinSpec {
  id: string;
  num: string;
  name: string;
  lx: number;
  ly: number;
  eType: string;
}

function buildSymbolDoc(
  uuid: string,
  title: string,
  docType: number,
  bbox: [number, number, number, number],
  pins: PinSpec[],
): RawEmbeddedDoc {
  let ticket = 1;
  const records: RawLineRecord[] = [
    rec('META', 'META', ticket++, { title, docType, description: '' }),
    rec('CANVAS', 'CANVAS', ticket++, { originX: 0, originY: 0, yAxisDirection: 'up' }),
    rec('PART', 'part1', ticket++, { BBOX: bbox, title }),
    rec('RECT', 'rect1', ticket++, {
      partId: 'part1',
      locked: false,
      zIndex: 1,
      dotX1: bbox[0],
      dotY1: bbox[3],
      dotX2: bbox[2],
      dotY2: bbox[1],
      radiusX: 0,
      radiusY: 0,
      rotation: 0,
      strokeColor: null,
      strokeStyle: null,
      fillColor: null,
      strokeWidth: null,
      fillStyle: null,
    }),
  ];

  for (const p of pins) {
    records.push(
      rec('PIN', p.id, ticket++, {
        partId: 'part1',
        locked: false,
        zIndex: 2,
        display: true,
        x: p.lx,
        y: p.ly,
        length: 10,
        rotation: 0,
        color: null,
        pinShape: 'LINE',
      }),
    );
    records.push(
      rec('ATTR', `${p.id}_num`, ticket++, {
        parentId: p.id,
        key: 'Number',
        value: p.num,
        keyVisible: false,
        valueVisible: true,
        x: p.lx,
        y: p.ly,
        rotation: 0,
        zIndex: 3,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'CENTER_MIDDLE',
      }),
    );
    records.push(
      rec('ATTR', `${p.id}_name`, ticket++, {
        parentId: p.id,
        key: 'Name',
        value: p.name,
        keyVisible: false,
        valueVisible: true,
        x: p.lx,
        y: p.ly,
        rotation: 0,
        zIndex: 3,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'CENTER_MIDDLE',
      }),
    );
    records.push(
      rec('ATTR', `${p.id}_etype`, ticket++, {
        parentId: p.id,
        key: 'Electrical Type',
        value: p.eType,
        keyVisible: false,
        valueVisible: false,
        x: null,
        y: null,
        rotation: 0,
        zIndex: 3,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'CENTER_MIDDLE',
      }),
    );
  }

  return makeDoc('SYMBOL', uuid, 'aaaaaaaaaaaaaaaa', records);
}

function buildDeviceDoc(uuid: string, title: string, value: string): RawEmbeddedDoc {
  return makeDoc('DEVICE', uuid, 'aaaaaaaaaaaaaaaa', [
    rec('META', 'META', 1, {
      title,
      attributes: { Value: value },
    }),
  ]);
}

interface PadSpec {
  localId: string;
  num: string;
  lx: number;
  ly: number;
  w?: number;
  h?: number;
  layerId?: number;
  plated?: boolean;
  hole?: number;
}

function buildFootprintDoc(
  uuid: string,
  title: string,
  localBBox: [number, number, number, number],
  pads: PadSpec[],
): RawEmbeddedDoc {
  let ticket = 1;
  const records: RawLineRecord[] = [
    rec('META', 'META', ticket++, { title }),
    rec('CANVAS', 'CANVAS', ticket++, {
      originX: 0,
      originY: 0,
      unit: 'mil',
      gridXSize: 5,
      gridYSize: 5,
      snapXSize: 5,
      snapYSize: 5,
      gridType: 'OUTLETS',
      multiGridType: 'NONE',
      highlightValue: 0.5,
      layerBrightness: 'NORMAL',
    }),
    rec('POLY', `${uuid}_body`, ticket++, {
      groupId: 0,
      layerId: LAYER_CODE.COMPONENT_SHAPE,
      locked: false,
      zIndex: 1,
      netName: '',
      width: 4,
      polyType: 'LINE',
      path: [
        localBBox[0],
        localBBox[1],
        'L',
        localBBox[2],
        localBBox[1],
        localBBox[2],
        localBBox[3],
        localBBox[0],
        localBBox[3],
        localBBox[0],
        localBBox[1],
      ],
    }),
  ];

  for (const p of pads) {
    records.push(
      rec('PAD', p.localId, ticket++, {
        groupId: 0,
        layerId: p.layerId ?? LAYER_CODE.TOP,
        locked: false,
        zIndex: 2,
        netName: '',
        num: p.num,
        centerX: p.lx,
        centerY: p.ly,
        padAngle: 0,
        hole: { holeType: 'ROUND', width: p.hole ?? 0, height: p.hole ?? 0 },
        defaultPad: { shapeType: 'RECT', width: p.w ?? 20, height: p.h ?? 20 },
        specialPad: [],
        padOffsetX: 0,
        padOffsetY: 0,
        relativeAngle: 0,
        plated: p.plated ?? true,
        padType: 'NORMAL',
        topSolderExpansion: null,
        bottomSolderExpansion: null,
        topPasteExpansion: null,
        bottomPasteExpansion: null,
        connectMode: null,
        spokeSpace: null,
        spokeWidth: null,
        spokeAngle: null,
        padLen: 0,
      }),
    );
  }

  return makeDoc('FOOTPRINT', uuid, 'aaaaaaaaaaaaaaaa', records);
}

export interface SyntheticProjectFiles {
  manifest: Record<string, unknown>;
  schDocs: RawEmbeddedDoc[];
  ecfgDocs: RawEmbeddedDoc[];
  evarDocs: RawEmbeddedDoc[];
  pcbDocs: RawEmbeddedDoc[];
  includeEvar: boolean;
}

/**
 * Create raw embedded documents for a clean, 100%-passing 2-layer `bench-01-usbc-ldo` `.eprj3` project.
 */
export function buildCleanBench01Files(): SyntheticProjectFiles {
  const manifest = {
    name: 'bench-01-synth',
    format: 'folder',
    owner_uuid: '00000000000000000000000000000001',
    pcb_count: 1,
    default_sheet: 'sheet000000000001',
    profile: {
      boards: {
        board00000000001: { uuid: 'board00000000001', title: 'Board1', zIndex: 1 },
      },
      schematics: {
        sch0000000000001: {
          uuid: 'sch0000000000001',
          name: 'Main',
          board: 'board00000000001',
        },
      },
      sheets: {
        sheet000000000001: {
          uuid: 'sheet000000000001',
          title: 'P1',
          schematic_uuid: 'sch0000000000001',
          zIndex: 1,
        },
      },
      pcbs: {
        pcb0000000000001: {
          uuid: 'pcb0000000000001',
          title: 'PCB1',
          board: 'board00000000001',
          parent_uuid: '',
        },
      },
      panels: {},
      owner: { uuid: '00000000000000000000000000000001' },
    },
  };

  // --- Embedded Symbols ---
  const symFrame = buildSymbolDoc('sym_frame', 'Drawing-Symbol_A4', 20, [0, 0, 1170, 825], []);
  const symUsbc = buildSymbolDoc('sym_usbc', 'USB-C-16P', 2, [-20, -60, 20, 60], [
    { id: 'p_a4', num: 'A4', name: 'VBUS', lx: 20, ly: 50, eType: 'power' },
    { id: 'p_a5', num: 'A5', name: 'CC1', lx: 20, ly: 30, eType: 'passive' },
    { id: 'p_b5', num: 'B5', name: 'CC2', lx: 20, ly: 10, eType: 'passive' },
    { id: 'p_a6', num: 'A6', name: 'DP1', lx: 20, ly: -10, eType: 'bidirectional' },
    { id: 'p_a7', num: 'A7', name: 'DN1', lx: 20, ly: -30, eType: 'bidirectional' },
    { id: 'p_a1', num: 'A1', name: 'GND', lx: 20, ly: -50, eType: 'power' },
  ]);
  const sym2Pin = buildSymbolDoc('sym_2pin', '2PIN-PASSIVE', 2, [-10, -10, 10, 10], [
    { id: 'p1', num: '1', name: '1', lx: -20, ly: 0, eType: 'passive' },
    { id: 'p2', num: '2', name: '2', lx: 20, ly: 0, eType: 'passive' },
  ]);
  const symLed = buildSymbolDoc('sym_led', 'LED-0603', 2, [-10, -10, 10, 10], [
    { id: 'pk', num: '1', name: 'K', lx: -20, ly: 0, eType: 'passive' },
    { id: 'pa', num: '2', name: 'A', lx: 20, ly: 0, eType: 'passive' },
  ]);
  const symLdo = buildSymbolDoc('sym_ldo', 'AMS1117-3.3', 2, [-20, -30, 20, 30], [
    { id: 'p_vin', num: '3', name: 'VIN', lx: -20, ly: 20, eType: 'power' },
    { id: 'p_gnd', num: '1', name: 'GND', lx: -20, ly: -20, eType: 'power' },
    { id: 'p_vout', num: '2', name: 'VOUT', lx: 20, ly: 0, eType: 'power' },
  ]);
  const symHdr4 = buildSymbolDoc('sym_hdr4', 'HDR-1x4', 2, [-20, -40, 20, 40], [
    { id: 'ph1', num: '1', name: '1', lx: 20, ly: 30, eType: 'passive' },
    { id: 'ph2', num: '2', name: '2', lx: 20, ly: 10, eType: 'passive' },
    { id: 'ph3', num: '3', name: '3', lx: 20, ly: -10, eType: 'passive' },
    { id: 'ph4', num: '4', name: '4', lx: 20, ly: -30, eType: 'passive' },
  ]);

  const devFrame = buildDeviceDoc('dev_frame', 'Drawing-Symbol_A4', '');
  const devUsbc = buildDeviceDoc('dev_usbc', 'TYPE-C-16P', 'TYPE-C-16P');
  const devR5k1 = buildDeviceDoc('dev_r5k1', 'RES-0603-5.1k', '5.1k');
  const devR1k = buildDeviceDoc('dev_r1k', 'RES-0603-1k', '1k');
  const devLdo = buildDeviceDoc('dev_ldo', 'AMS1117-3.3', 'AMS1117-3.3');
  const devC10u = buildDeviceDoc('dev_c10u', 'CAP-0805-10uF', '10uF');
  const devC100n = buildDeviceDoc('dev_c100n', 'CAP-0603-100nF', '100nF');
  const devLed = buildDeviceDoc('dev_led', 'LED-GREEN-0603', 'GREEN');
  const devHdr4 = buildDeviceDoc('dev_hdr4', 'HDR-1x4-2.54', 'HDR-1x4');

  // --- Schematic Page Records ---
  let st = 1;
  const schRecords: RawLineRecord[] = [
    rec('META', 'META', st++, { title: 'P1', schematic: 'sch0000000000001', zIndex: 1 }),
    rec('CANVAS', 'CANVAS', st++, { originX: 0, originY: 0, yAxisDirection: 'up' }),
    // A4 frame
    rec('COMPONENT', 'comp_frame', st++, {
      partId: 'part1',
      x: 0,
      y: 0,
      rotation: 0,
      isMirror: false,
      zIndex: 0,
      attrs: { DeviceName: '{"name":"Drawing-Symbol_A4","uuid":"dev_frame"}' },
    }),
    rec('ATTR', 'attr_frame_sym', st++, {
      parentId: 'comp_frame',
      key: 'Symbol',
      value: 'sym_frame',
      keyVisible: false,
      valueVisible: false,
      x: null,
      y: null,
      rotation: 0,
      zIndex: 1,
      color: null,
      fillColor: null,
      fontFamily: null,
      fontSize: null,
      underline: null,
      italic: null,
      fontWeight: null,
      align: 'CENTER_MIDDLE',
    }),
    rec('ATTR', 'attr_frame_dev', st++, {
      parentId: 'comp_frame',
      key: 'Device',
      value: 'dev_frame',
      keyVisible: false,
      valueVisible: false,
      x: null,
      y: null,
      rotation: 0,
      zIndex: 1,
      color: null,
      fillColor: null,
      fontFamily: null,
      fontSize: null,
      underline: null,
      italic: null,
      fontWeight: null,
      align: 'CENTER_MIDDLE',
    }),
    rec('ATTR', 'attr_frame_w', st++, {
      parentId: 'comp_frame',
      key: 'Width',
      value: '1170',
      keyVisible: false,
      valueVisible: false,
      x: null,
      y: null,
      rotation: 0,
      zIndex: 1,
      color: null,
      fillColor: null,
      fontFamily: null,
      fontSize: null,
      underline: null,
      italic: null,
      fontWeight: null,
      align: 'CENTER_MIDDLE',
    }),
    rec('ATTR', 'attr_frame_h', st++, {
      parentId: 'comp_frame',
      key: 'Height',
      value: '825',
      keyVisible: false,
      valueVisible: false,
      x: null,
      y: null,
      rotation: 0,
      zIndex: 1,
      color: null,
      fillColor: null,
      fontFamily: null,
      fontSize: null,
      underline: null,
      italic: null,
      fontWeight: null,
      align: 'CENTER_MIDDLE',
    }),
  ];

  const schComponents: Array<{
    id: string;
    ref: string;
    sym: string;
    dev: string;
    val: string;
    x: number;
    y: number;
  }> = [
    { id: 'c_j1', ref: 'J1', sym: 'sym_usbc', dev: 'dev_usbc', val: 'TYPE-C-16P', x: 180, y: 550 },
    { id: 'c_r1', ref: 'R1', sym: 'sym_2pin', dev: 'dev_r5k1', val: '5.1k', x: 400, y: 580 },
    { id: 'c_r2', ref: 'R2', sym: 'sym_2pin', dev: 'dev_r5k1', val: '5.1k', x: 400, y: 480 },
    { id: 'c_c1', ref: 'C1', sym: 'sym_2pin', dev: 'dev_c10u', val: '10uF', x: 200, y: 350 },
    { id: 'c_c2', ref: 'C2', sym: 'sym_2pin', dev: 'dev_c100n', val: '100nF', x: 350, y: 350 },
    { id: 'c_u1', ref: 'U1', sym: 'sym_ldo', dev: 'dev_ldo', val: 'AMS1117-3.3', x: 540, y: 350 },
    { id: 'c_c3', ref: 'C3', sym: 'sym_2pin', dev: 'dev_c10u', val: '10uF', x: 720, y: 350 },
    { id: 'c_c4', ref: 'C4', sym: 'sym_2pin', dev: 'dev_c100n', val: '100nF', x: 870, y: 350 },
    { id: 'c_r3', ref: 'R3', sym: 'sym_2pin', dev: 'dev_r1k', val: '1k', x: 250, y: 180 },
    { id: 'c_d1', ref: 'D1', sym: 'sym_led', dev: 'dev_led', val: 'GREEN', x: 450, y: 180 },
    { id: 'c_h1', ref: 'H1', sym: 'sym_hdr4', dev: 'dev_hdr4', val: 'HDR-1x4', x: 750, y: 180 },
  ];

  for (const sc of schComponents) {
    schRecords.push(
      rec('COMPONENT', sc.id, st++, {
        partId: 'part1',
        x: sc.x,
        y: sc.y,
        rotation: 0,
        isMirror: false,
        zIndex: 1,
        attrs: { DeviceName: sc.val },
      }),
      rec('ATTR', `${sc.id}_sym`, st++, {
        parentId: sc.id,
        key: 'Symbol',
        value: sc.sym,
        keyVisible: false,
        valueVisible: false,
        x: null,
        y: null,
        rotation: 0,
        zIndex: 2,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'CENTER_MIDDLE',
      }),
      rec('ATTR', `${sc.id}_dev`, st++, {
        parentId: sc.id,
        key: 'Device',
        value: sc.dev,
        keyVisible: false,
        valueVisible: false,
        x: null,
        y: null,
        rotation: 0,
        zIndex: 2,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'CENTER_MIDDLE',
      }),
      rec('ATTR', `${sc.id}_des`, st++, {
        parentId: sc.id,
        key: 'Designator',
        value: sc.ref,
        keyVisible: false,
        valueVisible: true,
        x: sc.x,
        y: sc.y + 70,
        rotation: 0,
        zIndex: 2,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'CENTER_MIDDLE',
      }),
      rec('ATTR', `${sc.id}_val`, st++, {
        parentId: sc.id,
        key: 'Value',
        value: sc.val,
        keyVisible: false,
        valueVisible: true,
        x: sc.x,
        y: sc.y - 70,
        rotation: 0,
        zIndex: 2,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'CENTER_MIDDLE',
      }),
    );
  }

  // No-Connect markers for J1.A6 & J1.A7
  schRecords.push(
    rec('ATTR', 'nc_j1_a6', st++, {
      parentId: 'c_j1-p_a6',
      key: 'NO_CONNECT',
      value: '1',
      keyVisible: false,
      valueVisible: false,
      x: null,
      y: null,
      rotation: 0,
      zIndex: 2,
      color: null,
      fillColor: null,
      fontFamily: null,
      fontSize: null,
      underline: null,
      italic: null,
      fontWeight: null,
      align: 'CENTER_MIDDLE',
    }),
    rec('ATTR', 'nc_j1_a7', st++, {
      parentId: 'c_j1-p_a7',
      key: 'NO_CONNECT',
      value: '1',
      keyVisible: false,
      valueVisible: false,
      x: null,
      y: null,
      rotation: 0,
      zIndex: 2,
      color: null,
      fillColor: null,
      fontFamily: null,
      fontSize: null,
      underline: null,
      italic: null,
      fontWeight: null,
      align: 'CENTER_MIDDLE',
    }),
  );

  // Clean non-overlapping orthogonal wire stubs + explicit NET labels
  const addStub = (
    wireId: string,
    sx: number,
    sy: number,
    ex: number,
    ey: number,
    netName: string,
  ): void => {
    schRecords.push(
      rec('WIRE', wireId, st++, { groupId: '', zIndex: 2 }),
      rec('LINE', `${wireId}_seg`, st++, {
        lineGroup: wireId,
        startX: sx,
        startY: sy,
        endX: ex,
        endY: ey,
        strokeColor: null,
        strokeStyle: null,
        fillColor: null,
        strokeWidth: null,
        fillStyle: null,
      }),
      rec('ATTR', `${wireId}_net`, st++, {
        parentId: wireId,
        key: 'NET',
        value: netName,
        keyVisible: false,
        valueVisible: true,
        x: ex,
        y: ey,
        rotation: 0,
        zIndex: 3,
        color: null,
        fillColor: null,
        fontFamily: null,
        fontSize: null,
        underline: null,
        italic: null,
        fontWeight: null,
        align: 'LEFT_MIDDLE',
      }),
    );
  };

  // J1 stubs (x=200 -> 220)
  addStub('w_j1_a4', 200, 600, 220, 600, 'VBUS');
  addStub('w_j1_a5', 200, 580, 220, 580, 'CC1');
  addStub('w_j1_b5', 200, 560, 220, 560, 'CC2');
  addStub('w_j1_a1', 200, 500, 220, 500, 'GND');

  // R1 (400, 580): p1=(380,580) -> (380,605), p2=(420,580) -> (440,580)
  addStub('w_r1_1', 380, 580, 380, 605, 'CC1');
  addStub('w_r1_2', 420, 580, 440, 580, 'GND');

  // R2 (400, 480)
  addStub('w_r2_1', 380, 480, 380, 505, 'CC2');
  addStub('w_r2_2', 420, 480, 440, 480, 'GND');

  // C1 (200, 350)
  addStub('w_c1_1', 180, 350, 180, 375, 'VBUS');
  addStub('w_c1_2', 220, 350, 240, 350, 'GND');

  // C2 (350, 350)
  addStub('w_c2_1', 330, 350, 330, 375, 'VBUS');
  addStub('w_c2_2', 370, 350, 390, 350, 'GND');

  // U1 (540, 350): VIN(3)=(520,370), GND(1)=(520,330), VOUT(2)=(560,350)
  addStub('w_u1_3', 520, 370, 500, 370, 'VBUS'); //Wait: x=500 < 520 (outside U1 minX=520)! Wait: NET label bbox at x=500 extends right to 516 <= 520! Wait: use stub going UP at x=520 or LEFT to 480!
  // Let's fix U1 left stubs so label bbox [lx, lx+20] stays strictly outside [520..560]!
  schRecords.splice(schRecords.length - 3, 3);
  addStub('w_u1_3', 520, 370, 480, 370, 'VBUS'); // [480..496] << 520
  addStub('w_u1_1', 520, 330, 480, 330, 'GND');  // [480..492] << 520
  addStub('w_u1_2', 560, 350, 580, 350, '3V3');  // [580..592] >> 560

  // C3 (720, 350)
  addStub('w_c3_1', 700, 350, 700, 375, '3V3');
  addStub('w_c3_2', 740, 350, 760, 350, 'GND');

  // C4 (870, 350)
  addStub('w_c4_1', 850, 350, 850, 375, '3V3');
  addStub('w_c4_2', 890, 350, 910, 350, 'GND');

  // R3 (250, 180)
  addStub('w_r3_1', 230, 180, 230, 205, '3V3');
  addStub('w_r3_2', 270, 180, 290, 180, 'LED_A');

  // D1 (450, 180): K(1)=(430,180), A(2)=(470,180)
  addStub('w_d1_1', 430, 180, 430, 205, 'GND');
  addStub('w_d1_2', 470, 180, 490, 180, 'LED_A');

  // H1 (750, 180): 1=(770,210), 2=(770,190), 3=(770,170), 4=(770,150)
  addStub('w_h1_1', 770, 210, 795, 210, 'VBUS');
  addStub('w_h1_2', 770, 190, 795, 190, '3V3');
  addStub('w_h1_3', 770, 170, 795, 170, 'GND');
  addStub('w_h1_4', 770, 150, 795, 150, 'GND');

  const schPageDoc = makeDoc('SCH_PAGE', 'sheet000000000001', 'aaaaaaaaaaaaaaaa', schRecords);

  const schDocs: RawEmbeddedDoc[] = [
    symFrame,
    symUsbc,
    sym2Pin,
    symLed,
    symLdo,
    symHdr4,
    devFrame,
    devUsbc,
    devR5k1,
    devR1k,
    devLdo,
    devC10u,
    devC100n,
    devLed,
    devHdr4,
    schPageDoc,
  ];

  const ecfgDocs: RawEmbeddedDoc[] = [
    makeDoc('SCH', 'sch0000000000001', 'aaaaaaaaaaaaaaaa', [
      rec('META', 'META', 1, { title: 'Main', board: 'board00000000001', zIndex: null }),
    ]),
  ];

  const evarDocs: RawEmbeddedDoc[] = [
    makeDoc('VARIANT', 'var0000000000001', 'aaaaaaaaaaaaaaaa', [
      rec('META', 'META', 1, { schematic: 'sch0000000000001', title: 'Basic' }),
    ]),
  ];

  // --- Embedded Footprints ---
  const fpUsbc = buildFootprintDoc('fp_usbc', 'TYPE-C-SMD', [-50, -200, 50, 200], [
    { localId: 'pa4', num: 'A4', lx: 0, ly: 160 },
    { localId: 'pa5', num: 'A5', lx: 0, ly: 80 },
    { localId: 'pb5', num: 'B5', lx: 0, ly: 0 },
    { localId: 'pa6', num: 'A6', lx: 0, ly: -60 },
    { localId: 'pa7', num: 'A7', lx: 0, ly: -120 },
    { localId: 'pa1', num: 'A1', lx: 0, ly: -180 },
  ]);
  const fp2Pin = buildFootprintDoc('fp_0603', 'R0603', [-50, -30, 50, 30], [
    { localId: 'p1', num: '1', lx: -30, ly: 0 },
    { localId: 'p2', num: '2', lx: 30, ly: 0 },
  ]);
  const fpLed = buildFootprintDoc('fp_led', 'LED0603', [-50, -30, 50, 30], [
    { localId: 'pk', num: '1', lx: 30, ly: 0 },
    { localId: 'pa', num: '2', lx: -30, ly: 0 },
  ]);
  const fpLdo = buildFootprintDoc('fp_ldo', 'SOT-223', [-70, -70, 70, 70], [
    { localId: 'p3', num: '3', lx: -50, ly: 40 },
    { localId: 'p1', num: '1', lx: -50, ly: -40 },
    { localId: 'p2', num: '2', lx: 50, ly: 0 },
  ]);
  const fpHdr4 = buildFootprintDoc('fp_hdr4', 'HDR-1x4', [-40, -180, 40, 180], [
    { localId: 'ph1', num: '1', lx: 0, ly: 160, layerId: LAYER_CODE.MULTI, hole: 35, w: 60, h: 60 },
    { localId: 'ph2', num: '2', lx: 0, ly: 60, layerId: LAYER_CODE.MULTI, hole: 35, w: 60, h: 60 },
    { localId: 'ph3', num: '3', lx: 0, ly: -40, layerId: LAYER_CODE.MULTI, hole: 35, w: 60, h: 60 },
    { localId: 'ph4', num: '4', lx: 0, ly: -140, layerId: LAYER_CODE.MULTI, hole: 35, w: 60, h: 60 },
  ]);

  // --- PCB Main Document ---
  let pt = 1;
  const pcbRecords: RawLineRecord[] = [
    rec('META', 'META', pt++, { title: 'PCB1', board: 'board00000000001', parent: '', zIndex: null }),
    rec('CANVAS', 'CANVAS', pt++, {
      originX: 0,
      originY: 0,
      unit: 'mil',
      gridXSize: 5,
      gridYSize: 5,
      snapXSize: 5,
      snapYSize: 5,
      gridType: 'OUTLETS',
      multiGridType: 'NONE',
      highlightValue: 0.5,
      layerBrightness: 'NORMAL',
    }),
    rec('LAYER', '["LAYER",1]', pt++, { layerId: 1, layerType: 'TOP', layerName: 'Top Layer', use: true, show: true, locked: false, activeColor: '#ff0000', activateTransparency: 1, inactiveColor: '#7f0000', inactiveTransparency: 0.5 }),
    rec('LAYER', '["LAYER",2]', pt++, { layerId: 2, layerType: 'BOTTOM', layerName: 'Bottom Layer', use: true, show: true, locked: false, activeColor: '#0000ff', activateTransparency: 1, inactiveColor: '#00007f', inactiveTransparency: 0.5 }),
    rec('LAYER', '["LAYER",3]', pt++, { layerId: 3, layerType: 'TOP_SILK', layerName: 'Top Silkscreen', use: true, show: true, locked: false, activeColor: '#ffcc00', activateTransparency: 1, inactiveColor: '#7f6600', inactiveTransparency: 0.5 }),
    rec('LAYER', '["LAYER",11]', pt++, { layerId: 11, layerType: 'OUTLINE', layerName: 'Board Outline', use: true, show: true, locked: false, activeColor: '#ff00ff', activateTransparency: 1, inactiveColor: '#7f007f', inactiveTransparency: 0.5 }),
    rec('LAYER', '["LAYER",12]', pt++, { layerId: 12, layerType: 'MULTI', layerName: 'Multi-Layer', use: true, show: true, locked: false, activeColor: '#c0c0c0', activateTransparency: 1, inactiveColor: '#606060', inactiveTransparency: 0.5 }),
    // Mandatory empty NET + named NETs BEFORE PAD_NET
    rec('NET', '["NET",""]', pt++, {}),
    rec('NET', '["NET","VBUS"]', pt++, { netType: 'POWER', specialColor: null, retLine: false, differentialName: null, isPositiveNet: true, equalLengthGroupName: null }),
    rec('NET', '["NET","3V3"]', pt++, { netType: 'POWER', specialColor: null, retLine: false, differentialName: null, isPositiveNet: true, equalLengthGroupName: null }),
    rec('NET', '["NET","GND"]', pt++, { netType: 'GROUND', specialColor: null, retLine: false, differentialName: null, isPositiveNet: true, equalLengthGroupName: null }),
    rec('NET', '["NET","CC1"]', pt++, { netType: null, specialColor: null, retLine: false, differentialName: null, isPositiveNet: true, equalLengthGroupName: null }),
    rec('NET', '["NET","CC2"]', pt++, { netType: null, specialColor: null, retLine: false, differentialName: null, isPositiveNet: true, equalLengthGroupName: null }),
    rec('NET', '["NET","LED_A"]', pt++, { netType: null, specialColor: null, retLine: false, differentialName: null, isPositiveNet: true, equalLengthGroupName: null }),
    // Board outline: 35mm x 22mm = 1378 x 866 mil
    rec('BOARD', 'BOARD', pt++, {
      path: [['R', 0, 866, 1378, 866, 0, 0]],
    }),
  ];

  const pcbPlacements: Array<{
    id: string;
    ref: string;
    fp: string;
    x: number;
    y: number;
    pads: Array<[string, string, string]>; // [padNum, padLocalId, net]
  }> = [
    {
      id: 'pc_j1',
      ref: 'J1',
      fp: 'fp_usbc',
      x: 120,
      y: 480,
      pads: [
        ['A4', 'pa4', 'VBUS'],
        ['A5', 'pa5', 'CC1'],
        ['B5', 'pb5', 'CC2'],
        ['A6', 'pa6', ''],
        ['A7', 'pa7', ''],
        ['A1', 'pa1', 'GND'],
      ],
    },
    {
      id: 'pc_c1',
      ref: 'C1',
      fp: 'fp_0603',
      x: 320,
      y: 660,
      pads: [
        ['1', 'p1', 'VBUS'],
        ['2', 'p2', 'GND'],
      ],
    },
    {
      id: 'pc_c2',
      ref: 'C2',
      fp: 'fp_0603',
      x: 480,
      y: 660,
      pads: [
        ['1', 'p1', 'VBUS'],
        ['2', 'p2', 'GND'],
      ],
    },
    {
      id: 'pc_u1',
      ref: 'U1',
      fp: 'fp_ldo',
      x: 720,
      y: 620,
      pads: [
        ['3', 'p3', 'VBUS'],
        ['1', 'p1', 'GND'],
        ['2', 'p2', '3V3'],
      ],
    },
    {
      id: 'pc_c3',
      ref: 'C3',
      fp: 'fp_0603',
      x: 920,
      y: 620,
      pads: [
        ['1', 'p1', '3V3'],
        ['2', 'p2', 'GND'],
      ],
    },
    {
      id: 'pc_c4',
      ref: 'C4',
      fp: 'fp_0603',
      x: 1080,
      y: 620,
      pads: [
        ['1', 'p1', '3V3'],
        ['2', 'p2', 'GND'],
      ],
    },
    {
      id: 'pc_r1',
      ref: 'R1',
      fp: 'fp_0603',
      x: 320,
      y: 520,
      pads: [
        ['1', 'p1', 'CC1'],
        ['2', 'p2', 'GND'],
      ],
    },
    {
      id: 'pc_r2',
      ref: 'R2',
      fp: 'fp_0603',
      x: 320,
      y: 380,
      pads: [
        ['1', 'p1', 'CC2'],
        ['2', 'p2', 'GND'],
      ],
    },
    {
      id: 'pc_r3',
      ref: 'R3',
      fp: 'fp_0603',
      x: 900,
      y: 420,
      pads: [
        ['1', 'p1', '3V3'],
        ['2', 'p2', 'LED_A'],
      ],
    },
    {
      id: 'pc_d1',
      ref: 'D1',
      fp: 'fp_led',
      x: 1060,
      y: 420,
      pads: [
        ['2', 'pa', 'LED_A'],
        ['1', 'pk', 'GND'],
      ],
    },
    {
      id: 'pc_h1',
      ref: 'H1',
      fp: 'fp_hdr4',
      x: 1260,
      y: 500,
      pads: [
        ['1', 'ph1', 'VBUS'],
        ['2', 'ph2', '3V3'],
        ['3', 'ph3', 'GND'],
        ['4', 'ph4', 'GND'],
      ],
    },
  ];

  for (const pc of pcbPlacements) {
    pcbRecords.push(
      rec('COMPONENT', pc.id, pt++, {
        groupId: 0,
        layerId: LAYER_CODE.TOP,
        locked: false,
        zIndex: -1,
        x: pc.x,
        y: pc.y,
        angle: 0,
        footprintPrimitives: true,
        attrs: { DeviceName: pc.ref, Footprints: JSON.stringify([{ uuid: pc.fp }]) },
      }),
      rec('ATTR', `${pc.id}_des`, pt++, {
        locked: false,
        zIndex: 1,
        layerId: LAYER_CODE.TOP_SILK,
        parentId: pc.id,
        x: pc.x,
        y: pc.y + 40,
        key: 'Designator',
        value: pc.ref,
        keyVisible: false,
        valueVisible: true,
        fontFamily: null,
        fontSize: 40,
        strokeWidth: 6,
        bold: false,
        italic: false,
        origin: 'CENTER_MIDDLE',
        angle: 0,
        reverse: false,
        expansion: 0,
        mirror: false,
      }),
      rec('ATTR', `${pc.id}_fp`, pt++, {
        locked: false,
        zIndex: 1,
        layerId: LAYER_CODE.TOP_SILK,
        parentId: pc.id,
        x: null,
        y: null,
        key: 'Footprint',
        value: pc.fp,
        keyVisible: false,
        valueVisible: false,
        fontFamily: null,
        fontSize: null,
        strokeWidth: 6,
        bold: false,
        italic: false,
        origin: 'CENTER_MIDDLE',
        angle: 0,
        reverse: false,
        expansion: 0,
        mirror: false,
      }),
    );

    for (const [padNum, padLocalId, netName] of pc.pads) {
      pcbRecords.push(
        rec('PAD_NET', `["PAD_NET","${pc.id}","${padNum}","${padLocalId}"]`, pt++, {
          padNet: netName,
          padLen: 0,
        }),
      );
    }
  }

  // Tracks (all widths >= 8 mil, clearance >= 40 mil, edge clearance >= 20 mil)
  const addTrack = (
    id: string,
    netName: string,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width = 10,
    layerId = LAYER_CODE.TOP,
  ): void => {
    pcbRecords.push(
      rec('LINE', id, pt++, {
        groupId: 0,
        layerId,
        locked: false,
        zIndex: 1,
        netName,
        startX: x1,
        startY: y1,
        endX: x2,
        endY: y2,
        width,
      }),
    );
  };

  // VBUS (20 mil along y=760)
  addTrack('tr_vbus_1', 'VBUS', 120, 640, 120, 760, 20);
  addTrack('tr_vbus_2', 'VBUS', 120, 760, 290, 760, 20);
  addTrack('tr_vbus_3', 'VBUS', 290, 760, 290, 660, 20);
  addTrack('tr_vbus_4', 'VBUS', 290, 760, 450, 760, 20);
  addTrack('tr_vbus_5', 'VBUS', 450, 760, 450, 660, 20);
  addTrack('tr_vbus_6', 'VBUS', 450, 760, 670, 760, 20);
  addTrack('tr_vbus_7', 'VBUS', 670, 760, 670, 660, 20);
  addTrack('tr_vbus_8', 'VBUS', 670, 760, 1260, 760, 20);
  addTrack('tr_vbus_9', 'VBUS', 1260, 760, 1260, 660, 20);

  // 3V3 (20 mil along y=560)
  addTrack('tr_3v3_1', '3V3', 770, 620, 770, 560, 20);
  addTrack('tr_3v3_2', '3V3', 770, 560, 890, 560, 20);
  addTrack('tr_3v3_3', '3V3', 890, 560, 890, 620, 20);
  addTrack('tr_3v3_4', '3V3', 890, 560, 1050, 560, 20);
  addTrack('tr_3v3_5', '3V3', 1050, 560, 1050, 620, 20);
  addTrack('tr_3v3_6', '3V3', 870, 560, 870, 420, 20);
  addTrack('tr_3v3_7', '3V3', 1050, 560, 1260, 560, 20);

  // CC1 (8 mil)
  addTrack('tr_cc1_1', 'CC1', 120, 560, 290, 560, 8);
  addTrack('tr_cc1_2', 'CC1', 290, 560, 290, 520, 8);

  // CC2 (8 mil)
  addTrack('tr_cc2_1', 'CC2', 120, 480, 240, 480, 8);
  addTrack('tr_cc2_2', 'CC2', 240, 480, 240, 380, 8);
  addTrack('tr_cc2_3', 'CC2', 240, 380, 290, 380, 8);

  // LED_A (8 mil)
  addTrack('tr_leda_1', 'LED_A', 930, 420, 1030, 420, 8);

  // GND connections from Top SMD pads to GND vias (linked by Bottom GND POURED plane)
  const addGndViaDrop = (
    idPrefix: string,
    px: number,
    py: number,
    vx: number,
    vy: number,
  ): void => {
    addTrack(`tr_${idPrefix}`, 'GND', px, py, vx, vy, 20);
    pcbRecords.push(
      rec('VIA', `via_${idPrefix}`, pt++, {
        groupId: '0',
        locked: false,
        netName: 'GND',
        ruleName: 'default',
        centerX: vx,
        centerY: vy,
        holeDiameter: 12,
        viaDiameter: 24,
        viaType: 'THROUGH',
        topSolderExpansion: null,
        bottomSolderExpansion: null,
      }),
    );
  };

  addGndViaDrop('gnd_j1', 120, 300, 120, 220);
  addGndViaDrop('gnd_c1', 350, 660, 350, 600);
  addGndViaDrop('gnd_c2', 510, 660, 510, 600);
  addGndViaDrop('gnd_u1', 670, 580, 620, 580);
  addGndViaDrop('gnd_c3', 950, 620, 950, 680);
  addGndViaDrop('gnd_c4', 1110, 620, 1110, 680);
  addGndViaDrop('gnd_r1', 350, 520, 350, 460);
  addGndViaDrop('gnd_r2', 350, 380, 350, 320);
  addGndViaDrop('gnd_d1', 1090, 420, 1090, 360);
  // H1.3 and H1.4 are multi-layer TH pads at (1260, 460) and (1260, 360) -> inside Bottom POURED plane directly!

  // Bottom GND pour + POURED solid fill (20 mil inside board outline -> >= 12 mil)
  pcbRecords.push(
    rec('POUR', 'pour_gnd_bot', pt++, {
      groupId: 0,
      layerId: LAYER_CODE.BOTTOM,
      locked: false,
      zIndex: 1,
      netName: 'GND',
      width: 6,
      name: 'GND_BOT',
      order: 1,
      path: [['R', 20, 846, 1338, 826, 0, 0]],
      pourType: { type: 'SOLID' },
      keepIsland: false,
    }),
    rec('POURED', '["POURED","pour_gnd_bot"]', pt++, {
      pourFill: [
        {
          id: 'fill1',
          strokeWidth: 6,
          fill: true,
          path: [['R', 20, 846, 1338, 826, 0, 0]],
        },
      ],
    }),
    // Clean non-overlapping top silkscreen string
    rec('STRING', 'str_title', pt++, {
      groupId: 0,
      layerId: LAYER_CODE.TOP_SILK,
      locked: false,
      zIndex: 2,
      x: 500,
      y: 260,
      text: 'USBC-3V3',
      fontFamily: 'default',
      fontSize: 40,
      strokeWidth: 6,
      bold: false,
      italic: false,
      origin: 'CENTER_MIDDLE',
      angle: 0,
      reverse: false,
      expansion: 0,
      mirror: false,
    }),
  );

  const pcbMainDoc = makeDoc('PCB', 'pcb0000000000001', 'aaaaaaaaaaaaaaaa', pcbRecords);

  return {
    manifest,
    schDocs,
    ecfgDocs,
    evarDocs,
    pcbDocs: [fpUsbc, fp2Pin, fpLed, fpLdo, fpHdr4, pcbMainDoc],
    includeEvar: true,
  };
}

/** Write a `SyntheticProjectFiles` structure as a valid `.eprj3` directory tree. */
export async function writeSyntheticProject(
  dir: string,
  files: SyntheticProjectFiles,
): Promise<string> {
  const manifestName = String(files.manifest.name ?? 'bench-01-synth');
  await mkdir(join(dir, 'sch', 'Main'), { recursive: true });
  await mkdir(join(dir, 'pcb'), { recursive: true });

  await writeFile(join(dir, `${manifestName}.eprj3`), JSON.stringify(files.manifest, null, 2), 'utf8');
  await writeFile(join(dir, 'sch', 'Main', 'P1.esch2'), serializeLineLog(files.schDocs), 'utf8');
  await writeFile(join(dir, 'sch', 'Main', 'Main.ecfg'), serializeLineLog(files.ecfgDocs), 'utf8');
  if (files.includeEvar) {
    await writeFile(join(dir, 'sch', 'Main', 'Main.evar'), serializeLineLog(files.evarDocs), 'utf8');
  }
  await writeFile(join(dir, 'pcb', 'PCB1.epcb2'), serializeLineLog(files.pcbDocs), 'utf8');

  return dir;
}

export async function createCleanBench01ProjectOnDisk(dir: string): Promise<string> {
  return writeSyntheticProject(dir, buildCleanBench01Files());
}
