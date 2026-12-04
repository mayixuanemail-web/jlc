import type { PinElectricalType } from '@jlc/ir';
import type { BBox2D, Point2D } from './geometry.js';
import type { ParsedContainer, ResolvedDoc } from './line-log.js';

export interface Eprj3Manifest {
  name: string;
  format: string;
  owner_uuid?: string;
  pcb_count?: number;
  default_sheet?: string;
  profile: {
    boards: Record<string, { uuid: string; title: string; zIndex?: number | null }>;
    schematics: Record<
      string,
      { uuid: string; name: string; board: string; [k: string]: unknown }
    >;
    sheets: Record<
      string,
      { uuid: string; title: string; schematic_uuid: string; [k: string]: unknown }
    >;
    pcbs: Record<
      string,
      { uuid: string; title: string; board: string; [k: string]: unknown }
    >;
    panels: Record<string, { uuid: string; title: string; [k: string]: unknown }>;
    owner?: { uuid?: string };
    [k: string]: unknown;
  };
  [k: string]: unknown;
}

export interface SymbolPinDef {
  id: string;
  number: string;
  name: string;
  localX: number;
  localY: number;
  length: number;
  rotation: number;
  electricalType: PinElectricalType;
}

export interface SymbolDoc {
  uuid: string;
  title: string;
  docType: number; // 2=normal, 18=NetFlag, 19=NetPort, 20=SheetFrame
  pins: SymbolPinDef[];
  localBBox: BBox2D;
}

export interface DeviceDoc {
  uuid: string;
  title: string;
  attributes: Record<string, string>;
}

export interface FootprintPadDef {
  localId: string;
  padNumber: string;
  localX: number;
  localY: number;
  layerId: number;
  widthMil: number;
  heightMil: number;
  rotation?: number;
  shapeType: string;
  plated: boolean;
  holeDiameterMil: number;
  holeType?: string;
  holeWidthMil?: number;
  holeHeightMil?: number;
  holeRotation?: number;
  topSolderExpansion: number | null;
  bottomSolderExpansion: number | null;
}

export interface FootprintDoc {
  uuid: string;
  title: string;
  pads: FootprintPadDef[];
  localBBox: BBox2D;
}

export interface SchResolvedPin {
  ref: string;
  componentId: string;
  pinNumber: string;
  pinName: string;
  electricalType: PinElectricalType;
  x: number;
  y: number;
  noConnect: boolean;
  netName?: string;
}

export interface SchComponentModel {
  id: string;
  designator: string;
  value: string;
  deviceName: string;
  symbolUuid: string;
  deviceUuid: string;
  footprintUuid: string;
  kind: 'normal' | 'net_flag' | 'net_port' | 'frame';
  globalNetName?: string;
  x: number;
  y: number;
  rotation: number;
  isMirror: boolean;
  worldBBox: BBox2D;
  pins: SchResolvedPin[];
  attrs: Record<string, string>;
  hasExplicitValueAttr: boolean;
}

export interface SchWireSegment {
  id: string;
  wireGroupId: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export interface SchNetLabel {
  id: string;
  wireId: string;
  netName: string;
  x: number;
  y: number;
  bbox: BBox2D;
}

export interface SchTextModel {
  id: string;
  value: string;
  x: number;
  y: number;
  bbox: BBox2D;
}

export interface SchRectModel {
  id: string;
  bbox: BBox2D;
}

export interface SchNetNode {
  name: string;
  autoNamed: boolean;
  pins: Array<{
    ref: string;
    pin: string;
    electricalType: PinElectricalType;
  }>;
  wireGroupIds: string[];
  conflictingLabels: string[];
}

export interface SchSheetModel {
  filePath: string;
  schematicName: string;
  sheetTitle: string;
  uuid: string;
  schematicUuid: string;
  parsed: ParsedContainer;
  docs: ResolvedDoc[];
  symbols: Map<string, SymbolDoc>;
  devices: Map<string, DeviceDoc>;
  components: SchComponentModel[];
  wireGroups: Map<string, { id: string; netLabel?: SchNetLabel }>;
  wireSegments: SchWireSegment[];
  netLabels: SchNetLabel[];
  texts: SchTextModel[];
  rects: SchRectModel[];
  nets: Map<string, SchNetNode>;
  sheetFrameBBox?: BBox2D;
}

export interface PcbLayerDef {
  layerId: number;
  layerType: string;
  layerName: string;
  use: boolean;
}

export interface PcbResolvedPad {
  id: string;
  componentId: string;
  designator: string;
  padNumber: string;
  localId: string;
  netName: string;
  layerId: number;
  x: number;
  y: number;
  widthMil: number;
  heightMil: number;
  localWidthMil?: number;
  localHeightMil?: number;
  rotation?: number;
  plated: boolean;
  holeDiameterMil: number;
  holeType?: string;
  holeWidthMil?: number;
  holeHeightMil?: number;
  holeRotation?: number;
  topSolderExpansion: number | null;
  bottomSolderExpansion: number | null;
}

export interface PcbComponentModel {
  id: string;
  designator: string;
  deviceName: string;
  footprintUuid: string;
  layerId: number;
  x: number;
  y: number;
  angle: number;
  worldBBox: BBox2D;
  pads: PcbResolvedPad[];
  attrs: Record<string, string>;
}

export interface PcbTrackModel {
  id: string;
  netName: string;
  layerId: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  widthMil: number;
}

export interface PcbViaModel {
  id: string;
  netName: string;
  x: number;
  y: number;
  holeDiameterMil: number;
  viaDiameterMil: number;
  topSolderExpansion: number | null;
  bottomSolderExpansion: number | null;
}

export interface PcbPourRegion {
  outer: Point2D[];
  holes: Point2D[][];
}

export interface PcbPourModel {
  id: string;
  netName: string;
  layerId: number;
  outline: Point2D[][];
  filledPolygons: Point2D[][];
  filledRegions?: Array<{ outer: Point2D[]; holes: Point2D[][] }>;
}

export interface PcbStringModel {
  id: string;
  layerId: number;
  text: string;
  x: number;
  y: number;
  mirror: boolean;
  bbox: BBox2D;
}

export interface PcbDocModel {
  filePath: string;
  title: string;
  uuid: string;
  boardUuid: string;
  parsed: ParsedContainer;
  docs: ResolvedDoc[];
  footprints: Map<string, FootprintDoc>;
  layers: Map<number, PcbLayerDef>;
  hasEmptyNet: boolean;
  declaredNets: string[];
  declaredNetsOrderViolations: string[];
  padNetsRaw: Array<{ id: string; componentId: string; padNum: string; padId: string; netName: string }>;
  boardOutline: Point2D[][];
  boardBBox?: BBox2D;
  components: PcbComponentModel[];
  pads: PcbResolvedPad[];
  tracks: PcbTrackModel[];
  vias: PcbViaModel[];
  pours: PcbPourModel[];
  strings: PcbStringModel[];
  nets: Map<string, Array<{ ref: string; pin: string }>>;
}

export interface SchematicAuxiliaryFile {
  filePath: string;
  kind: 'ecfg' | 'evar';
  parsed: ParsedContainer;
  docs: ResolvedDoc[];
}

export interface PanelDocModel {
  filePath: string;
  title: string;
  parsed: ParsedContainer;
  docs: ResolvedDoc[];
}

export interface Eprj3Project {
  rootDir: string;
  manifestPath: string;
  manifest: Eprj3Manifest;
  manifestValid: boolean;
  manifestError?: string;
  expectedFilesMissing: string[];
  sheets: SchSheetModel[];
  auxFiles: SchematicAuxiliaryFile[];
  pcbs: PcbDocModel[];
  panels: PanelDocModel[];
}

export interface PcbDrcRules {
  minClearanceMil: number;
  minTraceWidthMil: number;
  copperToEdgeMil: number;
  minDrillMil: number;
  minAnnularRingMil: number;
  maxSignalLayers: number;
  componentEdgeToleranceMil: number;
}

export const DEFAULT_PCB_DRC_RULES: PcbDrcRules = {
  minClearanceMil: 6,
  minTraceWidthMil: 6,
  copperToEdgeMil: 12,
  minDrillMil: 12,
  minAnnularRingMil: 4,
  maxSignalLayers: 2,
  componentEdgeToleranceMil: 20,
};
