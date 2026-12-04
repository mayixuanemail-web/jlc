import type { GateIssue, GateResult } from '@jlc/ir';
import {
  LAYER_CODE,
  angleBetweenSegmentsDeg,
  bboxContainsBBox,
  bboxesOverlap,
  pointInPolygon,
  pointToPolygonEdgeDistance,
  pointToSegmentDistance,
  segmentToPolygonEdgeDistance,
  segmentToSegmentDistance,
  type BBox2D,
  type Point2D,
} from '../geometry.js';
import {
  DEFAULT_PCB_DRC_RULES,
  type Eprj3Project,
  type PcbDrcRules,
  type PcbResolvedPad,
} from '../model.js';

function padBBox(pad: PcbResolvedPad): BBox2D {
  return {
    minX: pad.x - pad.widthMil / 2,
    minY: pad.y - pad.heightMil / 2,
    maxX: pad.x + pad.widthMil / 2,
    maxY: pad.y + pad.heightMil / 2,
  };
}

function bboxToBBoxDistance(a: BBox2D, b: BBox2D): number {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

function segmentToBBoxDistance(a: Point2D, b: Point2D, box: BBox2D): number {
  if (
    a.x >= box.minX &&
    a.x <= box.maxX &&
    a.y >= box.minY &&
    a.y <= box.maxY
  ) {
    return 0;
  }
  const corners: Point2D[] = [
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY },
    { x: box.minX, y: box.maxY },
    { x: box.minX, y: box.minY },
  ];
  // Also check interior containment via Liang-Barsky / segment-to-edge distance
  const edgeDist = segmentToPolygonEdgeDistance(a, b, corners);
  const mid: Point2D = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (
    mid.x >= box.minX &&
    mid.x <= box.maxX &&
    mid.y >= box.minY &&
    mid.y <= box.maxY
  ) {
    return 0;
  }
  return edgeDist;
}

function pointToBBoxDistance(pt: Point2D, box: BBox2D): number {
  const dx = Math.max(0, box.minX - pt.x, pt.x - box.maxX);
  const dy = Math.max(0, box.minY - pt.y, pt.y - box.maxY);
  return Math.hypot(dx, dy);
}

function layersOverlap(l1: number, l2: number): boolean {
  if (l1 === l2) return true;
  if (l1 === LAYER_CODE.MULTI && (l2 === LAYER_CODE.TOP || l2 === LAYER_CODE.BOTTOM)) return true;
  if (l2 === LAYER_CODE.MULTI && (l1 === LAYER_CODE.TOP || l1 === LAYER_CODE.BOTTOM)) return true;
  return false;
}

/** G4: Offline PCB DRC/DFM Gate (`D001`–`D014`). */
export function runPcbDrcGate(
  project: Eprj3Project,
  rules: PcbDrcRules = DEFAULT_PCB_DRC_RULES,
): GateResult {
  const start = performance.now();
  const issues: GateIssue[] = [];

  for (const pcb of project.pcbs) {
    // D005: Missing or invalid board outline
    const outerRing = pcb.boardOutline[0];
    if (!outerRing || outerRing.length < 4 || !pcb.boardBBox) {
      issues.push({
        code: 'D005',
        severity: 'error',
        location: { file: pcb.filePath },
        message: 'PCB is missing a closed valid board outline',
      });
    } else if (
      pcb.boardBBox.maxX - pcb.boardBBox.minX <= 0 ||
      pcb.boardBBox.maxY - pcb.boardBBox.minY <= 0
    ) {
      issues.push({
        code: 'D005',
        severity: 'error',
        location: { file: pcb.filePath },
        message: 'PCB board outline has zero area',
      });
    }

    // D006: Copper on inner layers exceeding V1 stackup
    if (rules.maxSignalLayers <= 2) {
      for (const track of pcb.tracks) {
        if (track.layerId >= LAYER_CODE.INNER_MIN && track.layerId <= LAYER_CODE.INNER_MAX) {
          issues.push({
            code: 'D006',
            severity: 'error',
            location: { file: pcb.filePath, net: track.netName, x: track.startX, y: track.startY },
            message: `Track '${track.id}' placed on inner layer ${track.layerId}, exceeding 2-layer limit`,
          });
        }
      }
      for (const pad of pcb.pads) {
        if (pad.layerId >= LAYER_CODE.INNER_MIN && pad.layerId <= LAYER_CODE.INNER_MAX) {
          issues.push({
            code: 'D006',
            severity: 'error',
            location: { file: pcb.filePath, ref: pad.designator, pin: pad.padNumber },
            message: `Pad '${pad.designator}.${pad.padNumber}' on disallowed inner layer ${pad.layerId}`,
          });
        }
      }
      for (const pour of pcb.pours) {
        if (pour.layerId >= LAYER_CODE.INNER_MIN && pour.layerId <= LAYER_CODE.INNER_MAX) {
          issues.push({
            code: 'D006',
            severity: 'error',
            location: { file: pcb.filePath, net: pour.netName },
            message: `Copper pour '${pour.id}' on disallowed inner layer ${pour.layerId}`,
          });
        }
      }
    }

    // D002: Track width < minimum
    for (const track of pcb.tracks) {
      if (track.widthMil < rules.minTraceWidthMil) {
        issues.push({
          code: 'D002',
          severity: 'error',
          location: { file: pcb.filePath, net: track.netName, x: track.startX, y: track.startY },
          message: `Track '${track.id}' width ${track.widthMil} mil < minimum ${rules.minTraceWidthMil} mil`,
        });
      }
    }

    // D007, D009, D010: Pad & Via checks
    for (const pad of pcb.pads) {
      if (pad.topSolderExpansion === 0 || pad.bottomSolderExpansion === 0) {
        issues.push({
          code: 'D007',
          severity: 'error',
          location: { file: pcb.filePath, ref: pad.designator, pin: pad.padNumber, x: pad.x, y: pad.y },
          message: `Pad '${pad.designator}.${pad.padNumber}' explicitly sets solder expansion to 0 instead of null rule inheritance`,
        });
      }
      if (pad.holeDiameterMil > 0) {
        if (pad.holeDiameterMil < rules.minDrillMil) {
          issues.push({
            code: 'D009',
            severity: 'error',
            location: { file: pcb.filePath, ref: pad.designator, pin: pad.padNumber, x: pad.x, y: pad.y },
            message: `Pad '${pad.designator}.${pad.padNumber}' drill ${pad.holeDiameterMil} mil < minimum ${rules.minDrillMil} mil`,
          });
        }
        const outer = Math.min(pad.widthMil, pad.heightMil);
        const annularRing = (outer - pad.holeDiameterMil) / 2;
        if (annularRing < rules.minAnnularRingMil) {
          issues.push({
            code: 'D010',
            severity: 'error',
            location: { file: pcb.filePath, ref: pad.designator, pin: pad.padNumber, x: pad.x, y: pad.y },
            message: `Pad '${pad.designator}.${pad.padNumber}' annular ring ${annularRing.toFixed(2)} mil < minimum ${rules.minAnnularRingMil} mil`,
          });
        }
      }
    }

    for (const via of pcb.vias) {
      if (via.topSolderExpansion === 0 || via.bottomSolderExpansion === 0) {
        issues.push({
          code: 'D007',
          severity: 'error',
          location: { file: pcb.filePath, net: via.netName, x: via.x, y: via.y },
          message: `Via '${via.id}' sets solder expansion to 0 instead of null rule inheritance`,
        });
      }
      if (via.holeDiameterMil < rules.minDrillMil) {
        issues.push({
          code: 'D009',
          severity: 'error',
          location: { file: pcb.filePath, net: via.netName, x: via.x, y: via.y },
          message: `Via '${via.id}' drill ${via.holeDiameterMil} mil < minimum ${rules.minDrillMil} mil`,
        });
      }
      const annularRing = (via.viaDiameterMil - via.holeDiameterMil) / 2;
      if (annularRing < rules.minAnnularRingMil) {
        issues.push({
          code: 'D010',
          severity: 'error',
          location: { file: pcb.filePath, net: via.netName, x: via.x, y: via.y },
          message: `Via '${via.id}' annular ring ${annularRing.toFixed(2)} mil < minimum ${rules.minAnnularRingMil} mil`,
        });
      }
    }

    // D008: Bottom-layer strings must have mirror=true
    for (const str of pcb.strings) {
      if (
        (str.layerId === LAYER_CODE.BOTTOM || str.layerId === LAYER_CODE.BOTTOM_SILK) &&
        !str.mirror
      ) {
        issues.push({
          code: 'D008',
          severity: 'error',
          location: { file: pcb.filePath, x: str.x, y: str.y },
          message: `Bottom-layer text '${str.text}' on layer ${str.layerId} must have mirror=true`,
        });
      }
    }

    // D003: Copper outside board outline or closer than copperToEdgeMil
    if (outerRing && outerRing.length >= 4) {
      for (const track of pcb.tracks) {
        const a: Point2D = { x: track.startX, y: track.startY };
        const b: Point2D = { x: track.endX, y: track.endY };
        const halfW = track.widthMil / 2;
        if (!pointInPolygon(a, outerRing) || !pointInPolygon(b, outerRing)) {
          issues.push({
            code: 'D003',
            severity: 'error',
            location: { file: pcb.filePath, net: track.netName, x: track.startX, y: track.startY },
            message: `Track '${track.id}' extends outside board outline`,
          });
        } else if (
          segmentToPolygonEdgeDistance(a, b, outerRing) - halfW <
          rules.copperToEdgeMil - 1e-4
        ) {
          issues.push({
            code: 'D003',
            severity: 'error',
            location: { file: pcb.filePath, net: track.netName, x: track.startX, y: track.startY },
            message: `Track '${track.id}' violates ${rules.copperToEdgeMil} mil copper-to-edge clearance`,
          });
        }
      }

      for (const pad of pcb.pads) {
        const halfSpan = Math.min(pad.widthMil, pad.heightMil) / 2;
        const pt: Point2D = { x: pad.x, y: pad.y };
        if (!pointInPolygon(pt, outerRing)) {
          issues.push({
            code: 'D003',
            severity: 'error',
            location: { file: pcb.filePath, ref: pad.designator, pin: pad.padNumber, x: pad.x, y: pad.y },
            message: `Pad '${pad.designator}.${pad.padNumber}' is outside board outline`,
          });
        } else if (
          pointToPolygonEdgeDistance(pt, outerRing) - halfSpan <
          rules.copperToEdgeMil - 1e-4
        ) {
          issues.push({
            code: 'D003',
            severity: 'error',
            location: { file: pcb.filePath, ref: pad.designator, pin: pad.padNumber, x: pad.x, y: pad.y },
            message: `Pad '${pad.designator}.${pad.padNumber}' violates ${rules.copperToEdgeMil} mil copper-to-edge clearance`,
          });
        }
      }

      for (const via of pcb.vias) {
        const pt: Point2D = { x: via.x, y: via.y };
        const halfD = via.viaDiameterMil / 2;
        if (!pointInPolygon(pt, outerRing)) {
          issues.push({
            code: 'D003',
            severity: 'error',
            location: { file: pcb.filePath, net: via.netName, x: via.x, y: via.y },
            message: `Via '${via.id}' is outside board outline`,
          });
        } else if (
          pointToPolygonEdgeDistance(pt, outerRing) - halfD <
          rules.copperToEdgeMil - 1e-4
        ) {
          issues.push({
            code: 'D003',
            severity: 'error',
            location: { file: pcb.filePath, net: via.netName, x: via.x, y: via.y },
            message: `Via '${via.id}' violates ${rules.copperToEdgeMil} mil copper-to-edge clearance`,
          });
        }
      }

      for (const pour of pcb.pours) {
        const pourOuter = pour.outline[0];
        if (!pourOuter) continue;
        for (const pt of pourOuter) {
          if (
            !pointInPolygon(pt, outerRing) ||
            pointToPolygonEdgeDistance(pt, outerRing) < rules.copperToEdgeMil - 1e-4
          ) {
            issues.push({
              code: 'D003',
              severity: 'error',
              location: { file: pcb.filePath, net: pour.netName, x: pt.x, y: pt.y },
              message: `Copper pour '${pour.id}' (${pour.netName}) violates ${rules.copperToEdgeMil} mil copper-to-edge clearance`,
            });
            break;
          }
        }
      }
    }

    // D001: Same-layer copper clearance between different nets
    type CopperGeom =
      | { kind: 'pad'; id: string; netName: string; layerId: number; box: BBox2D; x: number; y: number }
      | { kind: 'via'; id: string; netName: string; layerId: number; pt: Point2D; r: number }
      | { kind: 'track'; id: string; netName: string; layerId: number; a: Point2D; b: Point2D; r: number };

    const geoms: CopperGeom[] = [
      ...pcb.pads
        .filter((p) => p.netName !== '')
        .map((p) => ({
          kind: 'pad' as const,
          id: `${p.designator}.${p.padNumber}`,
          netName: p.netName,
          layerId: p.layerId,
          box: padBBox(p),
          x: p.x,
          y: p.y,
        })),
      ...pcb.vias
        .filter((v) => v.netName !== '')
        .map((v) => ({
          kind: 'via' as const,
          id: v.id,
          netName: v.netName,
          layerId: LAYER_CODE.MULTI,
          pt: { x: v.x, y: v.y },
          r: v.viaDiameterMil / 2,
        })),
      ...pcb.tracks
        .filter((t) => t.netName !== '')
        .map((t) => ({
          kind: 'track' as const,
          id: t.id,
          netName: t.netName,
          layerId: t.layerId,
          a: { x: t.startX, y: t.startY },
          b: { x: t.endX, y: t.endY },
          r: t.widthMil / 2,
        })),
    ];

    for (let i = 0; i < geoms.length; i++) {
      for (let j = i + 1; j < geoms.length; j++) {
        const g1 = geoms[i]!;
        const g2 = geoms[j]!;
        if (g1.netName === g2.netName || !layersOverlap(g1.layerId, g2.layerId)) {
          continue;
        }

        let gap = Infinity;
        if (g1.kind === 'pad' && g2.kind === 'pad') {
          gap = bboxToBBoxDistance(g1.box, g2.box);
        } else if (g1.kind === 'pad' && g2.kind === 'track') {
          gap = segmentToBBoxDistance(g2.a, g2.b, g1.box) - g2.r;
        } else if (g1.kind === 'track' && g2.kind === 'pad') {
          gap = segmentToBBoxDistance(g1.a, g1.b, g2.box) - g1.r;
        } else if (g1.kind === 'pad' && g2.kind === 'via') {
          gap = pointToBBoxDistance(g2.pt, g1.box) - g2.r;
        } else if (g1.kind === 'via' && g2.kind === 'pad') {
          gap = pointToBBoxDistance(g1.pt, g2.box) - g1.r;
        } else if (g1.kind === 'track' && g2.kind === 'track') {
          gap = segmentToSegmentDistance(g1.a, g1.b, g2.a, g2.b) - g1.r - g2.r;
        } else if (g1.kind === 'track' && g2.kind === 'via') {
          gap = pointToSegmentDistance(g2.pt, g1.a, g1.b) - g1.r - g2.r;
        } else if (g1.kind === 'via' && g2.kind === 'track') {
          gap = pointToSegmentDistance(g1.pt, g2.a, g2.b) - g1.r - g2.r;
        } else if (g1.kind === 'via' && g2.kind === 'via') {
          gap = Math.hypot(g1.pt.x - g2.pt.x, g1.pt.y - g2.pt.y) - g1.r - g2.r;
        }

        if (gap < rules.minClearanceMil - 1e-4) {
          issues.push({
            code: 'D001',
            severity: 'error',
            location: { file: pcb.filePath, net: `${g1.netName}/${g2.netName}` },
            message: `Copper clearance ${Math.max(0, gap).toFixed(2)} mil < ${rules.minClearanceMil} mil between '${g1.id}' (${g1.netName}) and '${g2.id}' (${g2.netName})`,
          });
        }
      }
    }

    // D004: Multi-pad net full connectivity across tracks, vias, multi-layer pads, and POURED copper
    const netNames = new Set(pcb.pads.filter((p) => p.netName !== '').map((p) => p.netName));
    for (const netName of netNames) {
      const netPads = pcb.pads.filter((p) => p.netName === netName);
      if (netPads.length < 2) continue;

      const netTracks = pcb.tracks.filter((t) => t.netName === netName);
      const netVias = pcb.vias.filter((v) => v.netName === netName);
      const netPoured = pcb.pours
        .filter((p) => p.netName === netName)
        .flatMap((p) => p.filledPolygons.map((ring) => ({ layerId: p.layerId, ring })));

      type NodeItem =
        | { kind: 'pad'; pad: PcbResolvedPad }
        | { kind: 'track'; track: (typeof netTracks)[number] }
        | { kind: 'via'; via: (typeof netVias)[number] }
        | { kind: 'pour'; layerId: number; ring: Point2D[] };

      const items: NodeItem[] = [
        ...netPads.map((pad) => ({ kind: 'pad' as const, pad })),
        ...netTracks.map((track) => ({ kind: 'track' as const, track })),
        ...netVias.map((via) => ({ kind: 'via' as const, via })),
        ...netPoured.map((p) => ({ kind: 'pour' as const, layerId: p.layerId, ring: p.ring })),
      ];

      const parent = items.map((_, i) => i);
      const find = (i: number): number => {
        let c = i;
        while (parent[c] !== c) {
          parent[c] = parent[parent[c]!]!;
          c = parent[c]!;
        }
        return c;
      };
      const union = (a: number, b: number): void => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
      };

      const connectedItems = (n1: NodeItem, n2: NodeItem): boolean => {
        if (n1.kind === 'pad' && n2.kind === 'track') {
          return (
            layersOverlap(n1.pad.layerId, n2.track.layerId) &&
            segmentToBBoxDistance(
              { x: n2.track.startX, y: n2.track.startY },
              { x: n2.track.endX, y: n2.track.endY },
              padBBox(n1.pad),
            ) <=
              n2.track.widthMil / 2 + 0.5
          );
        }
        if (n1.kind === 'track' && n2.kind === 'pad') {
          return connectedItems(n2, n1);
        }
        if (n1.kind === 'track' && n2.kind === 'track') {
          return (
            layersOverlap(n1.track.layerId, n2.track.layerId) &&
            segmentToSegmentDistance(
              { x: n1.track.startX, y: n1.track.startY },
              { x: n1.track.endX, y: n1.track.endY },
              { x: n2.track.startX, y: n2.track.startY },
              { x: n2.track.endX, y: n2.track.endY },
            ) <=
              (n1.track.widthMil + n2.track.widthMil) / 2 + 0.5
          );
        }
        if (n1.kind === 'via' && n2.kind === 'track') {
          return (
            pointToSegmentDistance(
              { x: n1.via.x, y: n1.via.y },
              { x: n2.track.startX, y: n2.track.startY },
              { x: n2.track.endX, y: n2.track.endY },
            ) <=
            n1.via.viaDiameterMil / 2 + n2.track.widthMil / 2 + 0.5
          );
        }
        if (n1.kind === 'track' && n2.kind === 'via') {
          return connectedItems(n2, n1);
        }
        if (n1.kind === 'pad' && n2.kind === 'via') {
          return (
            pointToBBoxDistance({ x: n2.via.x, y: n2.via.y }, padBBox(n1.pad)) <=
            n2.via.viaDiameterMil / 2 + 0.5
          );
        }
        if (n1.kind === 'via' && n2.kind === 'pad') {
          return connectedItems(n2, n1);
        }
        if (n1.kind === 'pad' && n2.kind === 'pour') {
          return (
            layersOverlap(n1.pad.layerId, n2.layerId) &&
            pointInPolygon({ x: n1.pad.x, y: n1.pad.y }, n2.ring)
          );
        }
        if (n1.kind === 'pour' && n2.kind === 'pad') {
          return connectedItems(n2, n1);
        }
        if (n1.kind === 'via' && n2.kind === 'pour') {
          return pointInPolygon({ x: n1.via.x, y: n1.via.y }, n2.ring);
        }
        if (n1.kind === 'pour' && n2.kind === 'via') {
          return connectedItems(n2, n1);
        }
        if (n1.kind === 'track' && n2.kind === 'pour') {
          return (
            layersOverlap(n1.track.layerId, n2.layerId) &&
            (pointInPolygon({ x: n1.track.startX, y: n1.track.startY }, n2.ring) ||
              pointInPolygon({ x: n1.track.endX, y: n1.track.endY }, n2.ring))
          );
        }
        if (n1.kind === 'pour' && n2.kind === 'track') {
          return connectedItems(n2, n1);
        }
        if (n1.kind === 'pad' && n2.kind === 'pad') {
          return (
            layersOverlap(n1.pad.layerId, n2.pad.layerId) &&
            bboxToBBoxDistance(padBBox(n1.pad), padBBox(n2.pad)) <= 0.5
          );
        }
        return false;
      };

      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          if (connectedItems(items[i]!, items[j]!)) {
            union(i, j);
          }
        }
      }

      const padRoots = new Set<number>();
      for (let i = 0; i < netPads.length; i++) {
        padRoots.add(find(i));
      }
      if (padRoots.size > 1) {
        issues.push({
          code: 'D004',
          severity: 'error',
          location: { file: pcb.filePath, net: netName },
          message: `Net '${netName}' is split across ${padRoots.size} disconnected pad islands (${netPads.length} pads total)`,
        });
      }
    }

    // D011: Silkscreen overlaps exposed pad on matching side
    for (const str of pcb.strings) {
      if (str.layerId !== LAYER_CODE.TOP_SILK && str.layerId !== LAYER_CODE.BOTTOM_SILK) {
        continue;
      }
      const targetLayer =
        str.layerId === LAYER_CODE.TOP_SILK ? LAYER_CODE.TOP : LAYER_CODE.BOTTOM;
      for (const pad of pcb.pads) {
        if (!layersOverlap(pad.layerId, targetLayer)) continue;
        if (bboxesOverlap(str.bbox, padBBox(pad))) {
          issues.push({
            code: 'D011',
            severity: 'error',
            location: { file: pcb.filePath, ref: pad.designator, pin: pad.padNumber, x: str.x, y: str.y },
            message: `Silkscreen text '${str.text}' overlaps pad '${pad.designator}.${pad.padNumber}'`,
          });
        }
      }
    }

    // D012: Acute trace corners (< 45 deg)
    const ptEqual = (a: Point2D, b: Point2D): boolean =>
      Math.hypot(a.x - b.x, a.y - b.y) <= 1e-3;

    for (let i = 0; i < pcb.tracks.length; i++) {
      for (let j = i + 1; j < pcb.tracks.length; j++) {
        const t1 = pcb.tracks[i]!;
        const t2 = pcb.tracks[j]!;
        if (t1.layerId !== t2.layerId || t1.netName !== t2.netName) continue;

        const t1a: Point2D = { x: t1.startX, y: t1.startY };
        const t1b: Point2D = { x: t1.endX, y: t1.endY };
        const t2a: Point2D = { x: t2.startX, y: t2.startY };
        const t2b: Point2D = { x: t2.endX, y: t2.endY };

        let shared: Point2D | null = null;
        let other1: Point2D | null = null;
        let other2: Point2D | null = null;

        if (ptEqual(t1a, t2a)) {
          shared = t1a;
          other1 = t1b;
          other2 = t2b;
        } else if (ptEqual(t1a, t2b)) {
          shared = t1a;
          other1 = t1b;
          other2 = t2a;
        } else if (ptEqual(t1b, t2a)) {
          shared = t1b;
          other1 = t1a;
          other2 = t2b;
        } else if (ptEqual(t1b, t2b)) {
          shared = t1b;
          other1 = t1a;
          other2 = t2a;
        }

        if (shared && other1 && other2) {
          const deg = angleBetweenSegmentsDeg(shared, other1, other2);
          if (deg < 45 - 1e-4) {
            issues.push({
              code: 'D012',
              severity: 'error',
              location: { file: pcb.filePath, net: t1.netName, x: shared.x, y: shared.y },
              message: `Acute trace angle ${deg.toFixed(1)} deg (< 45 deg) at (${shared.x}, ${shared.y}) on net '${t1.netName}'`,
            });
          }
        }
      }
    }

    // D013 & D014: Component courtyard overlap and board containment
    for (let i = 0; i < pcb.components.length; i++) {
      for (let j = i + 1; j < pcb.components.length; j++) {
        const a = pcb.components[i]!;
        const b = pcb.components[j]!;
        if (a.layerId === b.layerId && bboxesOverlap(a.worldBBox, b.worldBBox)) {
          issues.push({
            code: 'D013',
            severity: 'error',
            location: { file: pcb.filePath, ref: `${a.designator}/${b.designator}`, x: a.x, y: a.y },
            message: `PCB component bodies overlap between '${a.designator || a.id}' and '${b.designator || b.id}'`,
          });
        }
      }

      const comp = pcb.components[i]!;
      if (
        pcb.boardBBox &&
        !bboxContainsBBox(pcb.boardBBox, comp.worldBBox, rules.componentEdgeToleranceMil)
      ) {
        issues.push({
          code: 'D014',
          severity: 'error',
          location: { file: pcb.filePath, ref: comp.designator || comp.id, x: comp.x, y: comp.y },
          message: `PCB component '${comp.designator || comp.id}' body extends outside board outline`,
        });
      }
    }
  }

  return {
    gateId: 'G4',
    gateName: 'PCB Design Rule Check (DRC)',
    ok: !issues.some((i) => i.severity === 'error'),
    checkedAt: new Date().toISOString(),
    durationMs: Math.round((performance.now() - start) * 100) / 100,
    issues,
  };
}
