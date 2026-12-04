import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { PinElectricalType } from '@jlc/ir';
import {
  LAYER_CODE,
  bboxContainsBBox,
  coerceBool,
  decodeComplexPolygon,
  pointInPolygon,
  pointsBBox,
  rotateBBox,
  transformPoint,
  type BBox2D,
  type Point2D,
} from './geometry.js';
import { parseLineLog, resolveEmbeddedDoc, type ResolvedDoc } from './line-log.js';
import type {
  DeviceDoc,
  Eprj3Manifest,
  Eprj3Project,
  FootprintDoc,
  FootprintPadDef,
  PanelDocModel,
  PcbComponentModel,
  PcbDocModel,
  PcbLayerDef,
  PcbPourModel,
  PcbPourRegion,
  PcbResolvedPad,
  PcbStringModel,
  PcbTrackModel,
  PcbViaModel,
  SchComponentModel,
  SchNetLabel,
  SchNetNode,
  SchRectModel,
  SchResolvedPin,
  SchSheetModel,
  SchTextModel,
  SchWireSegment,
  SchematicAuxiliaryFile,
  SymbolDoc,
  SymbolPinDef,
} from './model.js';

function mapElectricalType(raw: unknown): PinElectricalType {
  if (typeof raw !== 'string') return 'unspecified';
  const norm = raw.trim().toLowerCase();
  if (norm === 'input' || norm === 'in') return 'input';
  if (norm === 'output' || norm === 'out') return 'output';
  if (norm === 'bidirectional' || norm === 'io' || norm === 'bidir') return 'bidirectional';
  if (norm === 'power' || norm === 'pwr') return 'power';
  if (norm === 'passive') return 'passive';
  if (norm === 'nc' || norm === 'dnc' || norm === 'not_connected') return 'nc';
  return 'unspecified';
}

function parseJsonObjectSafe(raw: unknown): Record<string, unknown> | null {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function extractFirstUuid(raw: unknown): string {
  const obj = parseJsonObjectSafe(raw);
  if (obj && typeof obj.uuid === 'string') return obj.uuid;
  if (Array.isArray(raw) && raw.length > 0) {
    const first = parseJsonObjectSafe(raw[0]);
    if (first && typeof first.uuid === 'string') return first.uuid;
  }
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const first = parseJsonObjectSafe(parsed[0]);
        if (first && typeof first.uuid === 'string') return first.uuid;
      }
    } catch {
      return '';
    }
  }
  return '';
}

function extractSymbolDoc(doc: ResolvedDoc): SymbolDoc {
  const meta = doc.byType.get('META')?.[0]?.payload ?? {};
  const title = typeof meta.title === 'string' ? meta.title : '';
  const docType = typeof meta.docType === 'number' ? meta.docType : 2;

  const attrsByParent = new Map<string, Record<string, string>>();
  for (const attr of doc.byType.get('ATTR') ?? []) {
    const parentId = typeof attr.payload.parentId === 'string' ? attr.payload.parentId : '';
    const key = typeof attr.payload.key === 'string' ? attr.payload.key : '';
    const value = typeof attr.payload.value === 'string' ? attr.payload.value : '';
    if (parentId && key) {
      let map = attrsByParent.get(parentId);
      if (!map) {
        map = {};
        attrsByParent.set(parentId, map);
      }
      map[key] = value;
    }
  }

  const pins: SymbolPinDef[] = [];
  const bboxPts: Point2D[] = [];

  for (const pinRec of doc.byType.get('PIN') ?? []) {
    const p = pinRec.payload;
    const x = Number(p.x ?? 0);
    const y = Number(p.y ?? 0);
    const length = Number(p.length ?? 10);
    const rotation = Number(p.rotation ?? 0);
    const pinAttrs = attrsByParent.get(pinRec.id) ?? {};
    const pinNum = pinAttrs.Number ?? pinAttrs['Pin Number'] ?? (typeof p.num === 'string' ? p.num : pinRec.id);
    const pinName = pinAttrs.Name ?? pinAttrs['Pin Name'] ?? pinNum;
    const electricalType = mapElectricalType(
      pinAttrs['Electrical Type'] ?? pinAttrs['Pin Type'] ?? p.electricalType,
    );
    pins.push({
      id: pinRec.id,
      number: pinNum,
      name: pinName,
      localX: x,
      localY: y,
      length,
      rotation,
      electricalType,
    });
  }

  // Derive local symbol body bounding box from PART.BBOX, RECT, POLY, CIRCLE
  const partRec = doc.byType.get('PART')?.[0];
  const partBbox = Array.isArray(partRec?.payload.BBOX) ? partRec.payload.BBOX : null;
  for (const rect of doc.byType.get('RECT') ?? []) {
    const x1 = Number(rect.payload.dotX1);
    const y1 = Number(rect.payload.dotY1);
    const x2 = Number(rect.payload.dotX2);
    const y2 = Number(rect.payload.dotY2);
    if ([x1, y1, x2, y2].every(Number.isFinite)) {
      bboxPts.push({ x: x1, y: y1 }, { x: x2, y: y2 });
    }
  }
  for (const poly of doc.byType.get('POLY') ?? []) {
    for (const ring of decodeComplexPolygon(poly.payload.path)) {
      bboxPts.push(...ring);
    }
  }
  for (const circ of doc.byType.get('CIRCLE') ?? []) {
    const cx = Number(circ.payload.cx ?? circ.payload.centerX);
    const cy = Number(circ.payload.cy ?? circ.payload.centerY);
    const r = Number(circ.payload.r ?? circ.payload.radius);
    if ([cx, cy, r].every(Number.isFinite)) {
      bboxPts.push({ x: cx - r, y: cy - r }, { x: cx + r, y: cy + r });
    }
  }

  let localBBox: BBox2D;
  if (bboxPts.length >= 2) {
    localBBox = pointsBBox(bboxPts);
  } else if (partBbox && partBbox.length === 4 && partBbox.every((v) => typeof v === 'number')) {
    const [x1, y1, x2, y2] = partBbox as [number, number, number, number];
    localBBox = {
      minX: Math.min(x1, x2),
      minY: Math.min(y1, y2),
      maxX: Math.max(x1, x2),
      maxY: Math.max(y1, y2),
    };
  } else {
    localBBox = { minX: -20, minY: -20, maxX: 20, maxY: 20 };
  }

  return { uuid: doc.uuid, title, docType, pins, localBBox };
}

function extractDeviceDoc(doc: ResolvedDoc): DeviceDoc {
  const meta = doc.byType.get('META')?.[0]?.payload ?? {};
  const title = typeof meta.title === 'string' ? meta.title : '';
  const rawAttrs =
    meta.attributes !== null && typeof meta.attributes === 'object'
      ? (meta.attributes as Record<string, unknown>)
      : {};
  const attributes: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawAttrs)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      attributes[k] = String(v);
    }
  }
  return { uuid: doc.uuid, title, attributes };
}

function rotatedExtent(
  widthMil: number,
  heightMil: number,
  angleDeg: number,
): { widthMil: number; heightMil: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const rawCos = Math.cos(rad);
  const rawSin = Math.sin(rad);
  const cos = Math.abs(rawCos) < 1e-12 ? 0 : Math.abs(rawCos);
  const sin = Math.abs(rawSin) < 1e-12 ? 0 : Math.abs(rawSin);
  return {
    widthMil: widthMil * cos + heightMil * sin,
    heightMil: widthMil * sin + heightMil * cos,
  };
}

function parsePadHole(p: Record<string, unknown>): {
  holeType: string;
  holeWidthMil: number;
  holeHeightMil: number;
  holeRotation: number;
  holeDiameterMil: number;
} {
  const hole = parseJsonObjectSafe(p.hole) ?? {};
  const holeType = typeof hole.holeType === 'string' ? hole.holeType.toUpperCase() : 'ROUND';
  const rawW = Number(hole.width ?? hole.diameter ?? 0);
  const rawH = Number(hole.height ?? hole.diameter ?? rawW);
  const holeWidthMil = Number.isFinite(rawW) && rawW > 0 ? rawW : 0;
  const holeHeightMil = Number.isFinite(rawH) && rawH > 0 ? rawH : 0;
  const rawRot = Number(hole.rotation ?? p.relativeAngle ?? 0);
  const holeRotation = Number.isFinite(rawRot) ? rawRot : 0;
  const holeDiameterMil =
    holeWidthMil > 0 && holeHeightMil > 0
      ? Math.min(holeWidthMil, holeHeightMil)
      : Math.max(holeWidthMil, holeHeightMil);
  return {
    holeType,
    holeWidthMil,
    holeHeightMil,
    holeRotation,
    holeDiameterMil,
  };
}

function extractFootprintDoc(doc: ResolvedDoc): FootprintDoc {
  const meta = doc.byType.get('META')?.[0]?.payload ?? {};
  const title = typeof meta.title === 'string' ? meta.title : '';
  const pads: FootprintPadDef[] = [];
  const pts: Point2D[] = [];

  for (const padRec of doc.byType.get('PAD') ?? []) {
    const p = padRec.payload;
    const localX = Number(p.centerX ?? 0);
    const localY = Number(p.centerY ?? 0);
    const layerId = Number(p.layerId ?? LAYER_CODE.TOP);
    const defaultPad = parseJsonObjectSafe(p.defaultPad) ?? {};
    const widthMil = Number(defaultPad.width ?? p.width ?? 20);
    const heightMil = Number(defaultPad.height ?? p.height ?? 20);
    const rawPadRot = Number(p.padAngle ?? p.rotation ?? 0);
    const rotation = Number.isFinite(rawPadRot) ? rawPadRot : 0;
    const shapeType =
      typeof defaultPad.padType === 'string'
        ? defaultPad.padType
        : typeof defaultPad.shapeType === 'string'
          ? defaultPad.shapeType
          : 'RECT';
    const holeInfo = parsePadHole(p);
    const plated = coerceBool(p.plated, true);
    const padNumber = typeof p.num === 'string' ? p.num : padRec.id;

    const topSolderExpansion =
      p.topSolderExpansion === null || p.topSolderExpansion === undefined
        ? null
        : Number(p.topSolderExpansion);
    const bottomSolderExpansion =
      p.bottomSolderExpansion === null || p.bottomSolderExpansion === undefined
        ? null
        : Number(p.bottomSolderExpansion);

    pads.push({
      localId: padRec.id,
      padNumber,
      localX,
      localY,
      layerId,
      widthMil,
      heightMil,
      rotation,
      shapeType,
      plated,
      holeDiameterMil: holeInfo.holeDiameterMil,
      holeType: holeInfo.holeType,
      holeWidthMil: holeInfo.holeWidthMil,
      holeHeightMil: holeInfo.holeHeightMil,
      holeRotation: holeInfo.holeRotation,
      topSolderExpansion,
      bottomSolderExpansion,
    });

    const fpExtent = rotatedExtent(widthMil, heightMil, rotation);
    pts.push(
      { x: localX - fpExtent.widthMil / 2, y: localY - fpExtent.heightMil / 2 },
      { x: localX + fpExtent.widthMil / 2, y: localY + fpExtent.heightMil / 2 },
    );
  }

  for (const poly of doc.byType.get('POLY') ?? []) {
    for (const ring of decodeComplexPolygon(poly.payload.path)) {
      pts.push(...ring);
    }
  }

  const localBBox = pts.length >= 2 ? pointsBBox(pts) : { minX: -40, minY: -40, maxX: 40, maxY: 40 };
  return { uuid: doc.uuid, title, pads, localBBox };
}

function resolveSchConnectivity(
  components: SchComponentModel[],
  wireSegments: SchWireSegment[],
  wireGroups: Map<string, { id: string; netLabel?: SchNetLabel }>,
): Map<string, SchNetNode> {
  // Union-find over endpoints, pins, and wire segments
  interface EndpointRef {
    x: number;
    y: number;
    pin?: SchResolvedPin;
    comp?: SchComponentModel;
    wireGroupId?: string;
    label?: string;
  }

  const nodes: EndpointRef[] = [];
  const parent: number[] = [];

  const find = (idx: number): number => {
    let curr = idx;
    while (parent[curr] !== curr) {
      parent[curr] = parent[parent[curr]!]!;
      curr = parent[curr]!;
    }
    return curr;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const addNode = (node: EndpointRef): number => {
    const idx = nodes.length;
    nodes.push(node);
    parent.push(idx);
    return idx;
  };

  const coordKey = (x: number, y: number): string =>
    `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
  const coordBuckets = new Map<string, number[]>();

  const registerCoord = (idx: number, x: number, y: number): void => {
    const key = coordKey(x, y);
    const bucket = coordBuckets.get(key);
    if (bucket) {
      for (const otherIdx of bucket) {
        union(idx, otherIdx);
      }
      bucket.push(idx);
    } else {
      coordBuckets.set(key, [idx]);
    }
  };

  // Register component pins and NetFlag/NetPort pins
  for (const comp of components) {
    if (comp.kind === 'frame') continue;
    for (const pin of comp.pins) {
      const idx = addNode({
        x: pin.x,
        y: pin.y,
        pin,
        comp,
        label: comp.globalNetName,
      });
      registerCoord(idx, pin.x, pin.y);
    }
    // If NetFlag/NetPort symbol has no explicit PIN record, treat component origin as its hotspot
    if ((comp.kind === 'net_flag' || comp.kind === 'net_port') && comp.pins.length === 0) {
      const idx = addNode({
        x: comp.x,
        y: comp.y,
        comp,
        label: comp.globalNetName,
      });
      registerCoord(idx, comp.x, comp.y);
    }
  }

  // Register wire segment endpoints
  for (const seg of wireSegments) {
    const grp = wireGroups.get(seg.wireGroupId);
    const label = grp?.netLabel?.netName;
    const sIdx = addNode({
      x: seg.startX,
      y: seg.startY,
      wireGroupId: seg.wireGroupId,
      label,
    });
    const eIdx = addNode({
      x: seg.endX,
      y: seg.endY,
      wireGroupId: seg.wireGroupId,
      label,
    });
    union(sIdx, eIdx);
    registerCoord(sIdx, seg.startX, seg.startY);
    registerCoord(eIdx, seg.endX, seg.endY);
  }

  // Union all segments belonging to the same WIRE group
  const groupFirstNode = new Map<string, number>();
  for (let i = 0; i < nodes.length; i++) {
    const gid = nodes[i]!.wireGroupId;
    if (!gid) continue;
    const first = groupFirstNode.get(gid);
    if (first === undefined) {
      groupFirstNode.set(gid, i);
    } else {
      union(first, i);
    }
  }

  // Group nodes by connected component root
  const componentsMap = new Map<number, EndpointRef[]>();
  for (let i = 0; i < nodes.length; i++) {
    const root = find(i);
    const list = componentsMap.get(root);
    if (list) list.push(nodes[i]!);
    else componentsMap.set(root, [nodes[i]!]);
  }

  // Also link separated wire/pin clusters sharing any explicit global net label or net flag!
  const labelRoots = new Map<string, number[]>();
  for (const [root, groupNodes] of componentsMap.entries()) {
    const labels = new Set<string>();
    for (const n of groupNodes) {
      if (n.label) labels.add(n.label);
    }
    for (const lbl of labels) {
      const list = labelRoots.get(lbl);
      if (list) list.push(root);
      else labelRoots.set(lbl, [root]);
    }
  }
  for (const roots of labelRoots.values()) {
    for (let i = 1; i < roots.length; i++) {
      union(roots[0]!, roots[i]!);
    }
  }

  // Re-bucket after merging named nets across sheets/labels
  const mergedClusters = new Map<number, EndpointRef[]>();
  for (let i = 0; i < nodes.length; i++) {
    const root = find(i);
    const list = mergedClusters.get(root);
    if (list) list.push(nodes[i]!);
    else mergedClusters.set(root, [nodes[i]!]);
  }

  const nets = new Map<string, SchNetNode>();
  let autoIdx = 1;

  for (const cluster of mergedClusters.values()) {
    const explicitLabels = new Set<string>();
    const wireIds = new Set<string>();
    const normalPins: SchResolvedPin[] = [];

    for (const item of cluster) {
      if (item.label) explicitLabels.add(item.label);
      if (item.wireGroupId) wireIds.add(item.wireGroupId);
      if (item.pin && item.comp?.kind === 'normal') {
        normalPins.push(item.pin);
      }
    }

    // Ignore completely isolated single-component pins with no wires and no net labels
    if (normalPins.length <= 1 && wireIds.size === 0 && explicitLabels.size === 0) {
      continue;
    }

    const sortedLabels = [...explicitLabels].sort();
    const autoNamed = sortedLabels.length === 0;
    const netName = autoNamed ? `N$${autoIdx++}` : sortedLabels[0]!;

    const dedupPins = new Map<string, { ref: string; pin: string; electricalType: PinElectricalType }>();
    for (const p of normalPins) {
      p.netName = netName;
      dedupPins.set(`${p.ref}.${p.pinNumber}`, {
        ref: p.ref,
        pin: p.pinNumber,
        electricalType: p.electricalType,
      });
    }

    nets.set(netName, {
      name: netName,
      autoNamed,
      pins: [...dedupPins.values()],
      wireGroupIds: [...wireIds],
      conflictingLabels: sortedLabels.length > 1 ? sortedLabels : [],
    });
  }

  return nets;
}

function loadSchematicSheet(
  filePath: string,
  schematicName: string,
  sheetTitle: string,
  text: string,
): SchSheetModel {
  const parsed = parseLineLog(text, filePath);
  const docs = parsed.docs.map(resolveEmbeddedDoc);

  const symbols = new Map<string, SymbolDoc>();
  const devices = new Map<string, DeviceDoc>();

  for (const doc of docs) {
    if (doc.deletedDoc) continue;
    if (doc.docType === 'SYMBOL') {
      symbols.set(doc.uuid, extractSymbolDoc(doc));
    } else if (doc.docType === 'DEVICE') {
      devices.set(doc.uuid, extractDeviceDoc(doc));
    }
  }

  const mainDoc = [...docs].reverse().find((d) => !d.deletedDoc && d.docType === 'SCH_PAGE');
  const mainMeta = mainDoc?.byType.get('META')?.[0]?.payload ?? {};
  const uuid = mainDoc?.uuid ?? '';
  const schematicUuid =
    typeof mainMeta.schematic === 'string' ? mainMeta.schematic : '';

  const attrsByParent = new Map<string, Record<string, string>>();
  const netLabels: SchNetLabel[] = [];
  const noConnectTargets = new Set<string>();

  if (mainDoc) {
    for (const attr of mainDoc.byType.get('ATTR') ?? []) {
      const parentId = typeof attr.payload.parentId === 'string' ? attr.payload.parentId : '';
      const key = typeof attr.payload.key === 'string' ? attr.payload.key : '';
      // In .esch2 incremental logs, `null` indicates an un-overridden attribute inheriting from DEVICE defaults
      const hasAttrVal =
        attr.payload.value !== null && attr.payload.value !== undefined;
      const val = hasAttrVal ? String(attr.payload.value) : '';

      if (key === 'NO_CONNECT' || key === 'No Connect') {
        if (parentId) noConnectTargets.add(parentId);
      }

      if (parentId && key) {
        if (hasAttrVal) {
          let map = attrsByParent.get(parentId);
          if (!map) {
            map = {};
            attrsByParent.set(parentId, map);
          }
          map[key] = val;
        } else {
          const map = attrsByParent.get(parentId);
          if (map && key in map) {
            delete map[key];
          }
        }
      }

      if (key === 'NET' && parentId && val !== '') {
        const lx = Number(attr.payload.x ?? 0);
        const ly = Number(attr.payload.y ?? 0);
        const estWidth = Math.max(8, val.length * 4);
        netLabels.push({
          id: attr.id,
          wireId: parentId,
          netName: val,
          x: lx,
          y: ly,
          bbox: { minX: lx, minY: ly - 4, maxX: lx + estWidth, maxY: ly + 4 },
        });
      }
    }

    // Explicit NO_CONNECT primitive records if emitted
    for (const nc of mainDoc.byType.get('NO_CONNECT') ?? []) {
      const target =
        typeof nc.payload.pinId === 'string'
          ? nc.payload.pinId
          : typeof nc.payload.parentId === 'string'
            ? nc.payload.parentId
            : '';
      if (target) noConnectTargets.add(target);
    }
  }

  const components: SchComponentModel[] = [];
  let sheetFrameBBox: BBox2D | undefined;

  for (const compRec of mainDoc?.byType.get('COMPONENT') ?? []) {
    const p = compRec.payload;
    const rawAttrs =
      p.attrs !== null && typeof p.attrs === 'object'
        ? (p.attrs as Record<string, unknown>)
        : {};
    const parentAttrs = attrsByParent.get(compRec.id) ?? {};

    const symObj = parseJsonObjectSafe(rawAttrs.SymbolName);
    const devObj = parseJsonObjectSafe(rawAttrs.DeviceName);
    const fpObj = parseJsonObjectSafe(rawAttrs.FootprintName);

    const symbolUuid =
      parentAttrs.Symbol ??
      (typeof symObj?.uuid === 'string' ? symObj.uuid : '');
    const deviceUuid =
      parentAttrs.Device ??
      (typeof devObj?.uuid === 'string' ? devObj.uuid : '');
    const footprintUuid =
      parentAttrs.Footprint ??
      (typeof fpObj?.uuid === 'string' ? fpObj.uuid : '');

    const symDoc = symbols.get(symbolUuid);
    const devDoc = devices.get(deviceUuid);

    const deviceNameTitle =
      typeof devObj?.name === 'string'
        ? devObj.name
        : devDoc?.title ?? '';

    let kind: SchComponentModel['kind'] = 'normal';
    if (symDoc?.docType === 20 || deviceNameTitle.startsWith('Drawing-Symbol_')) {
      kind = 'frame';
    } else if (symDoc?.docType === 18) {
      kind = 'net_flag';
    } else if (symDoc?.docType === 19) {
      kind = 'net_port';
    }

    const x = Number(p.x ?? 0);
    const y = Number(p.y ?? 0);
    const rotation = Number(p.rotation ?? 0);
    const isMirror = coerceBool(p.isMirror, false);
    const designator = parentAttrs.Designator ?? '';
    const hasExplicitValueAttr =
      typeof parentAttrs.Value === 'string' && parentAttrs.Value.trim() !== '';
    const explicitNameVal =
      typeof parentAttrs.Name === 'string' && !/^=\{/.test(parentAttrs.Name.trim())
        ? parentAttrs.Name
        : undefined;
    const value =
      parentAttrs.Value ??
      parentAttrs.Resistance ??
      parentAttrs.Capacitance ??
      devDoc?.attributes.Value ??
      devDoc?.attributes.Resistance ??
      devDoc?.attributes.Capacitance ??
      explicitNameVal ??
      '';

    const localBBox = symDoc?.localBBox ?? { minX: -15, minY: -15, maxX: 15, maxY: 15 };
    const worldBBox = rotateBBox(localBBox, x, y, rotation, isMirror);

    if (kind === 'frame') {
      const wAttr = Number(parentAttrs.Width ?? 1170);
      const hAttr = Number(parentAttrs.Height ?? 825);
      sheetFrameBBox = { minX: 0, minY: 0, maxX: wAttr, maxY: hAttr };
    }

    const resolvedPins: SchResolvedPin[] = [];
    for (const pinDef of symDoc?.pins ?? []) {
      const pos = transformPoint(pinDef.localX, pinDef.localY, x, y, rotation, isMirror);
      const instanceKey = `${compRec.id}-${pinDef.id}`;
      const isNc =
        pinDef.electricalType === 'nc' ||
        noConnectTargets.has(instanceKey) ||
        noConnectTargets.has(pinDef.id) ||
        parentAttrs[`NC_${pinDef.number}`] === '1';

      resolvedPins.push({
        ref: designator || compRec.id,
        componentId: compRec.id,
        pinNumber: pinDef.number,
        pinName: pinDef.name,
        electricalType: pinDef.electricalType,
        x: pos.x,
        y: pos.y,
        noConnect: isNc,
      });
    }

    const globalNetName =
      kind === 'net_flag' || kind === 'net_port'
        ? parentAttrs['Global Net Name'] || parentAttrs.Name || undefined
        : undefined;

    components.push({
      id: compRec.id,
      designator,
      value,
      deviceName: deviceNameTitle,
      symbolUuid,
      deviceUuid,
      footprintUuid,
      kind,
      globalNetName,
      x,
      y,
      rotation,
      isMirror,
      worldBBox,
      pins: resolvedPins,
      attrs: parentAttrs,
      hasExplicitValueAttr,
    });
  }

  const wireGroups = new Map<string, { id: string; netLabel?: SchNetLabel }>();
  for (const w of mainDoc?.byType.get('WIRE') ?? []) {
    wireGroups.set(w.id, { id: w.id });
  }
  for (const lbl of netLabels) {
    const grp = wireGroups.get(lbl.wireId);
    if (grp) {
      grp.netLabel = lbl;
    }
  }

  const wireSegments: SchWireSegment[] = [];
  for (const line of mainDoc?.byType.get('LINE') ?? []) {
    wireSegments.push({
      id: line.id,
      wireGroupId: typeof line.payload.lineGroup === 'string' ? line.payload.lineGroup : '',
      startX: Number(line.payload.startX ?? 0),
      startY: Number(line.payload.startY ?? 0),
      endX: Number(line.payload.endX ?? 0),
      endY: Number(line.payload.endY ?? 0),
    });
  }

  const texts: SchTextModel[] = [];
  for (const t of mainDoc?.byType.get('TEXT') ?? []) {
    const tx = Number(t.payload.x ?? 0);
    const ty = Number(t.payload.y ?? 0);
    const val = typeof t.payload.value === 'string' ? t.payload.value : '';
    const w = Math.max(8, val.length * 4);
    texts.push({
      id: t.id,
      value: val,
      x: tx,
      y: ty,
      bbox: { minX: tx, minY: ty - 4, maxX: tx + w, maxY: ty + 4 },
    });
  }

  const rects: SchRectModel[] = [];
  for (const r of mainDoc?.byType.get('RECT') ?? []) {
    const x1 = Number(r.payload.dotX1);
    const y1 = Number(r.payload.dotY1);
    const x2 = Number(r.payload.dotX2);
    const y2 = Number(r.payload.dotY2);
    if ([x1, y1, x2, y2].every(Number.isFinite)) {
      rects.push({
        id: r.id,
        bbox: {
          minX: Math.min(x1, x2),
          minY: Math.min(y1, y2),
          maxX: Math.max(x1, x2),
          maxY: Math.max(y1, y2),
        },
      });
    }
  }

  const nets = resolveSchConnectivity(components, wireSegments, wireGroups);

  return {
    filePath,
    schematicName,
    sheetTitle,
    uuid,
    schematicUuid,
    parsed,
    docs,
    symbols,
    devices,
    components,
    wireGroups,
    wireSegments,
    netLabels,
    texts,
    rects,
    nets,
    sheetFrameBBox,
  };
}

function parseKeyedId(id: string): string[] | null {
  if (!id.startsWith('[')) return null;
  try {
    const arr: unknown = JSON.parse(id);
    if (Array.isArray(arr)) return arr.map((v) => String(v));
  } catch {
    return null;
  }
  return null;
}

function polygonAbsArea(ring: Point2D[]): number {
  if (ring.length < 3) return 0;
  let area2 = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p1 = ring[j]!;
    const p2 = ring[i]!;
    area2 += p1.x * p2.y - p2.x * p1.y;
  }
  return Math.abs(area2) / 2;
}

/**
 * Classify decoded rings from a single `POURED.pourFill` entry into outer islands and nested holes.
 * Preserves `[outer, ...holes]` for standard single-island complex polygons while also handling
 * multiple outer islands or out-of-order rings via area + containment parity.
 */
function classifyPourRegions(rings: Point2D[][]): PcbPourRegion[] {
  if (rings.length === 0) return [];
  if (rings.length === 1) {
    return [{ outer: rings[0]!, holes: [] }];
  }

  interface RingNode {
    ring: Point2D[];
    absArea: number;
    bbox: BBox2D;
    parentIdx: number | null;
    depth: number;
  }

  const nodes: RingNode[] = rings
    .map((ring) => ({
      ring,
      absArea: polygonAbsArea(ring),
      bbox: pointsBBox(ring),
      parentIdx: null,
      depth: 0,
    }))
    .filter((n) => n.absArea > 1e-6)
    .sort((a, b) => b.absArea - a.absArea);

  if (nodes.length === 0) return [];

  for (let i = 0; i < nodes.length; i++) {
    const child = nodes[i]!;
    for (let j = i - 1; j >= 0; j--) {
      const candidate = nodes[j]!;
      if (candidate.absArea <= child.absArea + 1e-6) continue;
      if (!bboxContainsBBox(candidate.bbox, child.bbox, 1e-3)) continue;
      if (child.ring.every((pt) => pointInPolygon(pt, candidate.ring))) {
        child.parentIdx = j;
        child.depth = candidate.depth + 1;
        break;
      }
    }
  }

  const regions: PcbPourRegion[] = [];
  const regionByNodeIdx = new Map<number, PcbPourRegion>();

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.depth % 2 === 0) {
      const region: PcbPourRegion = { outer: node.ring, holes: [] };
      regions.push(region);
      regionByNodeIdx.set(i, region);
    }
  }

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.depth % 2 === 1 && node.parentIdx !== null) {
      const parentRegion = regionByNodeIdx.get(node.parentIdx);
      if (parentRegion) {
        parentRegion.holes.push(node.ring);
      }
    }
  }

  return regions;
}

function loadPcbFile(filePath: string, title: string, text: string): PcbDocModel {
  const parsed = parseLineLog(text, filePath);
  const docs = parsed.docs.map(resolveEmbeddedDoc);

  const footprints = new Map<string, FootprintDoc>();
  for (const doc of docs) {
    if (!doc.deletedDoc && doc.docType === 'FOOTPRINT') {
      footprints.set(doc.uuid, extractFootprintDoc(doc));
    }
  }

  const mainDoc = [...docs].reverse().find((d) => !d.deletedDoc && d.docType === 'PCB');
  const mainMeta = mainDoc?.byType.get('META')?.[0]?.payload ?? {};
  const uuid = mainDoc?.uuid ?? '';
  const boardUuid = typeof mainMeta.board === 'string' ? mainMeta.board : '';

  const layers = new Map<number, PcbLayerDef>();
  for (const layerRec of mainDoc?.byType.get('LAYER') ?? []) {
    const idParts = parseKeyedId(layerRec.id);
    const layerId = Number(layerRec.payload.layerId ?? idParts?.[1] ?? 0);
    if (Number.isFinite(layerId) && layerId > 0) {
      layers.set(layerId, {
        layerId,
        layerType: String(layerRec.payload.layerType ?? ''),
        layerName: String(layerRec.payload.layerName ?? ''),
        use: coerceBool(layerRec.payload.use, true),
      });
    }
  }

  let hasEmptyNet = false;
  const declaredNets: string[] = [];
  const declaredNetsSet = new Set<string>();
  const declaredNetsOrderViolations: string[] = [];
  let firstPadNetLine = Infinity;

  for (const pn of mainDoc?.byType.get('PAD_NET') ?? []) {
    if (pn.lineNumber < firstPadNetLine) firstPadNetLine = pn.lineNumber;
  }

  for (const netRec of mainDoc?.byType.get('NET') ?? []) {
    const idParts = parseKeyedId(netRec.id);
    const netName = idParts?.[1] ?? '';
    if (netName === '') {
      hasEmptyNet = true;
    } else {
      declaredNets.push(netName);
      declaredNetsSet.add(netName);
      if (netRec.lineNumber > firstPadNetLine) {
        declaredNetsOrderViolations.push(netName);
      }
    }
  }

  const attrsByParent = new Map<string, Record<string, string>>();
  for (const attr of mainDoc?.byType.get('ATTR') ?? []) {
    const parentId = typeof attr.payload.parentId === 'string' ? attr.payload.parentId : '';
    const key = typeof attr.payload.key === 'string' ? attr.payload.key : '';
    const value =
      attr.payload.value === null || attr.payload.value === undefined
        ? ''
        : String(attr.payload.value);
    if (parentId && key) {
      let map = attrsByParent.get(parentId);
      if (!map) {
        map = {};
        attrsByParent.set(parentId, map);
      }
      map[key] = value;
    }
  }

  const padNetLookup = new Map<string, string>();
  const padNetsRaw: PcbDocModel['padNetsRaw'] = [];
  for (const pn of mainDoc?.byType.get('PAD_NET') ?? []) {
    const parts = parseKeyedId(pn.id);
    const componentId = parts?.[1] ?? '';
    const padNum = parts?.[2] ?? '';
    const padId = parts?.[3] ?? '';
    const netName = typeof pn.payload.padNet === 'string' ? pn.payload.padNet : '';
    padNetsRaw.push({ id: pn.id, componentId, padNum, padId, netName });
    if (componentId && padNum) {
      padNetLookup.set(`${componentId}\0num:${padNum}`, netName);
    }
    if (componentId && padId) {
      padNetLookup.set(`${componentId}\0id:${padId}`, netName);
    }
  }

  let boardOutline: Point2D[][] = [];
  const boardRec = mainDoc?.byType.get('BOARD')?.[0];
  if (boardRec) {
    boardOutline = decodeComplexPolygon(boardRec.payload.path);
  }
  if (boardOutline.length === 0) {
    for (const poly of mainDoc?.byType.get('POLY') ?? []) {
      if (Number(poly.payload.layerId) === LAYER_CODE.BOARD_OUTLINE) {
        const rings = decodeComplexPolygon(poly.payload.path);
        if (rings.length > 0) {
          boardOutline = rings;
          break;
        }
      }
    }
  }
  const boardBBox =
    boardOutline.length > 0 && boardOutline[0]!.length > 0
      ? pointsBBox(boardOutline[0]!)
      : undefined;

  const components: PcbComponentModel[] = [];
  const pads: PcbResolvedPad[] = [];
  const nets = new Map<string, Array<{ ref: string; pin: string }>>();

  for (const netName of declaredNets) {
    nets.set(netName, []);
  }

  for (const compRec of mainDoc?.byType.get('COMPONENT') ?? []) {
    const p = compRec.payload;
    const rawAttrs =
      p.attrs !== null && typeof p.attrs === 'object'
        ? (p.attrs as Record<string, unknown>)
        : {};
    const parentAttrs = attrsByParent.get(compRec.id) ?? {};
    const footprintUuid =
      parentAttrs.Footprint ||
      extractFirstUuid(rawAttrs.FootprintName) ||
      extractFirstUuid(rawAttrs.Footprints);

    const fpDoc = footprints.get(footprintUuid);
    const designator = parentAttrs.Designator ?? parentAttrs.Name ?? '';
    const deviceName =
      typeof rawAttrs.DeviceName === 'string' ? rawAttrs.DeviceName : '';
    const layerId = Number(p.layerId ?? LAYER_CODE.TOP);
    const x = Number(p.x ?? 0);
    const y = Number(p.y ?? 0);
    const angle = Number(p.angle ?? p.rotation ?? 0);
    const mirror = layerId === LAYER_CODE.BOTTOM;

    const localBBox = fpDoc?.localBBox ?? { minX: -40, minY: -40, maxX: 40, maxY: 40 };
    const worldBBox = rotateBBox(localBBox, x, y, angle, mirror);

    const compPads: PcbResolvedPad[] = [];
    for (const padDef of fpDoc?.pads ?? []) {
      const worldPos = transformPoint(padDef.localX, padDef.localY, x, y, angle, mirror);
      const netName =
        padNetLookup.get(`${compRec.id}\0id:${padDef.localId}`) ??
        padNetLookup.get(`${compRec.id}\0num:${padDef.padNumber}`) ??
        '';
      let worldPadLayer = padDef.layerId;
      if (mirror && padDef.layerId === LAYER_CODE.TOP) {
        worldPadLayer = LAYER_CODE.BOTTOM;
      } else if (mirror && padDef.layerId === LAYER_CODE.BOTTOM) {
        worldPadLayer = LAYER_CODE.TOP;
      }
      const padRotation = padDef.rotation ?? 0;
      const totalAngle = (mirror ? -padRotation : padRotation) + angle;
      const worldExtent = rotatedExtent(padDef.widthMil, padDef.heightMil, totalAngle);
      const resolvedPad: PcbResolvedPad = {
        id: `${compRec.id}${padDef.localId}`,
        componentId: compRec.id,
        designator: designator || compRec.id,
        padNumber: padDef.padNumber,
        localId: padDef.localId,
        netName,
        layerId: worldPadLayer,
        x: worldPos.x,
        y: worldPos.y,
        widthMil: worldExtent.widthMil,
        heightMil: worldExtent.heightMil,
        localWidthMil: padDef.widthMil,
        localHeightMil: padDef.heightMil,
        rotation: totalAngle,
        plated: padDef.plated,
        holeDiameterMil: padDef.holeDiameterMil,
        holeType: padDef.holeType,
        holeWidthMil: padDef.holeWidthMil,
        holeHeightMil: padDef.holeHeightMil,
        holeRotation: padDef.holeRotation,
        topSolderExpansion: padDef.topSolderExpansion,
        bottomSolderExpansion: padDef.bottomSolderExpansion,
      };
      compPads.push(resolvedPad);
      pads.push(resolvedPad);

      if (netName !== '') {
        const list = nets.get(netName);
        const ep = { ref: designator || compRec.id, pin: padDef.padNumber };
        if (list) list.push(ep);
        else nets.set(netName, [ep]);
      }
    }

    components.push({
      id: compRec.id,
      designator,
      deviceName,
      footprintUuid,
      layerId,
      x,
      y,
      angle,
      worldBBox,
      pads: compPads,
      attrs: parentAttrs,
    });
  }

  // Also include standalone PAD records in main PCB document (if any)
  for (const padRec of mainDoc?.byType.get('PAD') ?? []) {
    const p = padRec.payload;
    const defaultPad = parseJsonObjectSafe(p.defaultPad) ?? {};
    const localWidthMil = Number(defaultPad.width ?? p.width ?? 20);
    const localHeightMil = Number(defaultPad.height ?? p.height ?? 20);
    const rawPadRot = Number(p.padAngle ?? p.rotation ?? 0);
    const rotation = Number.isFinite(rawPadRot) ? rawPadRot : 0;
    const worldExtent = rotatedExtent(localWidthMil, localHeightMil, rotation);
    const holeInfo = parsePadHole(p);
    const pad: PcbResolvedPad = {
      id: padRec.id,
      componentId: '',
      designator: '',
      padNumber: typeof p.num === 'string' ? p.num : padRec.id,
      localId: padRec.id,
      netName: typeof p.netName === 'string' ? p.netName : '',
      layerId: Number(p.layerId ?? LAYER_CODE.TOP),
      x: Number(p.centerX ?? 0),
      y: Number(p.centerY ?? 0),
      widthMil: worldExtent.widthMil,
      heightMil: worldExtent.heightMil,
      localWidthMil,
      localHeightMil,
      rotation,
      plated: coerceBool(p.plated, true),
      holeDiameterMil: holeInfo.holeDiameterMil,
      holeType: holeInfo.holeType,
      holeWidthMil: holeInfo.holeWidthMil,
      holeHeightMil: holeInfo.holeHeightMil,
      holeRotation: holeInfo.holeRotation,
      topSolderExpansion:
        p.topSolderExpansion === null || p.topSolderExpansion === undefined
          ? null
          : Number(p.topSolderExpansion),
      bottomSolderExpansion:
        p.bottomSolderExpansion === null || p.bottomSolderExpansion === undefined
          ? null
          : Number(p.bottomSolderExpansion),
    };
    pads.push(pad);
  }

  const tracks: PcbTrackModel[] = [];
  for (const line of mainDoc?.byType.get('LINE') ?? []) {
    tracks.push({
      id: line.id,
      netName: typeof line.payload.netName === 'string' ? line.payload.netName : '',
      layerId: Number(line.payload.layerId ?? LAYER_CODE.TOP),
      startX: Number(line.payload.startX ?? 0),
      startY: Number(line.payload.startY ?? 0),
      endX: Number(line.payload.endX ?? 0),
      endY: Number(line.payload.endY ?? 0),
      widthMil: Number(line.payload.width ?? 0),
    });
  }

  const vias: PcbViaModel[] = [];
  for (const v of mainDoc?.byType.get('VIA') ?? []) {
    vias.push({
      id: v.id,
      netName: typeof v.payload.netName === 'string' ? v.payload.netName : '',
      x: Number(v.payload.centerX ?? 0),
      y: Number(v.payload.centerY ?? 0),
      holeDiameterMil: Number(v.payload.holeDiameter ?? 0),
      viaDiameterMil: Number(v.payload.viaDiameter ?? 0),
      topSolderExpansion:
        v.payload.topSolderExpansion === null || v.payload.topSolderExpansion === undefined
          ? null
          : Number(v.payload.topSolderExpansion),
      bottomSolderExpansion:
        v.payload.bottomSolderExpansion === null || v.payload.bottomSolderExpansion === undefined
          ? null
          : Number(v.payload.bottomSolderExpansion),
    });
  }

  const pouredMap = new Map<string, { polys: Point2D[][]; regions: PcbPourRegion[] }>();
  for (const pd of mainDoc?.byType.get('POURED') ?? []) {
    const idParts = parseKeyedId(pd.id);
    const pourId = idParts?.[1] ?? pd.id;
    const fills = Array.isArray(pd.payload.pourFill) ? pd.payload.pourFill : [];
    const polys: Point2D[][] = [];
    const regions: PcbPourRegion[] = [];
    for (const f of fills) {
      const obj = parseJsonObjectSafe(f);
      if (obj) {
        const rings = decodeComplexPolygon(obj.path);
        polys.push(...rings);
        regions.push(...classifyPourRegions(rings));
      }
    }
    pouredMap.set(pourId, { polys, regions });
  }

  const pours: PcbPourModel[] = [];
  for (const pour of mainDoc?.byType.get('POUR') ?? []) {
    const poured = pouredMap.get(pour.id);
    pours.push({
      id: pour.id,
      netName: typeof pour.payload.netName === 'string' ? pour.payload.netName : '',
      layerId: Number(pour.payload.layerId ?? LAYER_CODE.BOTTOM),
      outline: decodeComplexPolygon(pour.payload.path),
      filledPolygons: poured?.polys ?? [],
      filledRegions: poured?.regions ?? [],
    });
  }

  const strings: PcbStringModel[] = [];
  for (const s of mainDoc?.byType.get('STRING') ?? []) {
    const sx = Number(s.payload.x ?? 0);
    const sy = Number(s.payload.y ?? 0);
    const textVal = typeof s.payload.text === 'string' ? s.payload.text : '';
    const fontSize = Number(s.payload.fontSize ?? 40);
    const estWidth = Math.max(fontSize, textVal.length * fontSize * 0.6);
    strings.push({
      id: s.id,
      layerId: Number(s.payload.layerId ?? LAYER_CODE.TOP_SILK),
      text: textVal,
      x: sx,
      y: sy,
      mirror: coerceBool(s.payload.mirror, false),
      bbox: {
        minX: sx,
        minY: sy - fontSize / 2,
        maxX: sx + estWidth,
        maxY: sy + fontSize / 2,
      },
    });
  }

  return {
    filePath,
    title,
    uuid,
    boardUuid,
    parsed,
    docs,
    footprints,
    layers,
    hasEmptyNet,
    declaredNets,
    declaredNetsOrderViolations,
    padNetsRaw,
    boardOutline,
    boardBBox,
    components,
    pads,
    tracks,
    vias,
    pours,
    strings,
    nets,
  };
}

/** Load and parse an `.eprj3` folder-based project from disk into a semantic model. */
export async function loadEprj3Project(projectDir: string): Promise<Eprj3Project> {
  const rootDir = resolve(projectDir);
  const entries = await readdir(rootDir, { withFileTypes: true });
  const manifestFile = entries.find((e) => e.isFile() && e.name.endsWith('.eprj3'));
  const manifestPath = manifestFile
    ? join(rootDir, manifestFile.name)
    : join(rootDir, `${basename(rootDir)}.eprj3`);

  let manifestValid = false;
  let manifestError: string | undefined;
  let manifest: Eprj3Manifest = {
    name: basename(rootDir),
    format: '',
    profile: { boards: {}, schematics: {}, sheets: {}, pcbs: {}, panels: {} },
  };

  if (!existsSync(manifestPath)) {
    manifestError = `Missing manifest file: ${manifestPath}`;
  } else {
    try {
      const raw = await readFile(manifestPath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if (
          typeof obj.name === 'string' &&
          obj.format === 'folder' &&
          obj.profile !== null &&
          typeof obj.profile === 'object'
        ) {
          manifest = obj as unknown as Eprj3Manifest;
          manifestValid = true;
        } else {
          manifestError = 'Manifest missing required name, format="folder", or profile';
        }
      } else {
        manifestError = 'Manifest root must be a JSON object';
      }
    } catch (err) {
      manifestError = `Invalid manifest JSON: ${String(err)}`;
    }
  }

  const expectedFilesMissing: string[] = [];
  const sheets: SchSheetModel[] = [];
  const auxFiles: SchematicAuxiliaryFile[] = [];
  const pcbs: PcbDocModel[] = [];
  const panels: PanelDocModel[] = [];

  const schematicsMap = manifest.profile?.schematics ?? {};
  const sheetsMap = manifest.profile?.sheets ?? {};

  // Check expected schematic folders, .esch2 sheets, and .ecfg files from manifest
  for (const schEntry of Object.values(schematicsMap)) {
    const schDir = join(rootDir, 'sch', schEntry.name);
    const ecfgPath = join(schDir, `${schEntry.name}.ecfg`);
    if (!existsSync(ecfgPath)) {
      expectedFilesMissing.push(ecfgPath);
    } else {
      const raw = await readFile(ecfgPath, 'utf8');
      const parsed = parseLineLog(raw, ecfgPath);
      auxFiles.push({
        filePath: ecfgPath,
        kind: 'ecfg',
        parsed,
        docs: parsed.docs.map(resolveEmbeddedDoc),
      });
    }

    const evarPath = join(schDir, `${schEntry.name}.evar`);
    if (existsSync(evarPath)) {
      const raw = await readFile(evarPath, 'utf8');
      const parsed = parseLineLog(raw, evarPath);
      auxFiles.push({
        filePath: evarPath,
        kind: 'evar',
        parsed,
        docs: parsed.docs.map(resolveEmbeddedDoc),
      });
    }
  }

  for (const sheetEntry of Object.values(sheetsMap)) {
    const schEntry = schematicsMap[sheetEntry.schematic_uuid];
    if (!schEntry) continue;
    const sheetPath = join(rootDir, 'sch', schEntry.name, `${sheetEntry.title}.esch2`);
    if (!existsSync(sheetPath)) {
      expectedFilesMissing.push(sheetPath);
    } else {
      const raw = await readFile(sheetPath, 'utf8');
      sheets.push(loadSchematicSheet(sheetPath, schEntry.name, sheetEntry.title, raw));
    }
  }

  // Fallback discovery if manifest had no sheets or was broken
  if (!manifestValid && existsSync(join(rootDir, 'sch'))) {
    const schDirs = await readdir(join(rootDir, 'sch'), { withFileTypes: true });
    for (const dir of schDirs) {
      if (!dir.isDirectory()) continue;
      const subDir = join(rootDir, 'sch', dir.name);
      const subFiles = await readdir(subDir);
      for (const f of subFiles) {
        if (f.endsWith('.esch2')) {
          const fp = join(subDir, f);
          sheets.push(loadSchematicSheet(fp, dir.name, basename(f, '.esch2'), await readFile(fp, 'utf8')));
        }
      }
    }
  }

  for (const pcbEntry of Object.values(manifest.profile?.pcbs ?? {})) {
    const pcbPath = join(rootDir, 'pcb', `${pcbEntry.title}.epcb2`);
    if (!existsSync(pcbPath)) {
      expectedFilesMissing.push(pcbPath);
    } else {
      const raw = await readFile(pcbPath, 'utf8');
      pcbs.push(loadPcbFile(pcbPath, pcbEntry.title, raw));
    }
  }

  for (const panelEntry of Object.values(manifest.profile?.panels ?? {})) {
    const panelPath = join(rootDir, 'panel', `${panelEntry.title}.epan2`);
    if (!existsSync(panelPath)) {
      expectedFilesMissing.push(panelPath);
    } else {
      const raw = await readFile(panelPath, 'utf8');
      const parsed = parseLineLog(raw, panelPath);
      panels.push({
        filePath: panelPath,
        title: panelEntry.title,
        parsed,
        docs: parsed.docs.map(resolveEmbeddedDoc),
      });
    }
  }

  return {
    rootDir,
    manifestPath,
    manifest,
    manifestValid,
    manifestError,
    expectedFilesMissing,
    sheets,
    auxFiles,
    pcbs,
    panels,
  };
}
