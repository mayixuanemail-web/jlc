import type { GateIssue, GateResult } from '@jlc/ir';
import {
  bboxContainsBBox,
  bboxesOverlap,
  isOrthogonal,
  pointToSegmentDistance,
  segmentIntersectsBBoxInterior,
  segmentLength,
  type Point2D,
} from '../geometry.js';
import type { Eprj3Project } from '../model.js';

function isOnIntegerGrid(val: number): boolean {
  return Math.abs(val - Math.round(val)) <= 1e-4;
}

function pointKey(x: number, y: number): string {
  return `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
}

/** G3: Offline Schematic Layout Lint Gate (`L001`–`L010`). */
export function runLayoutLintGate(project: Eprj3Project): GateResult {
  const start = performance.now();
  const issues: GateIssue[] = [];

  for (const sheet of project.sheets) {
    const normalComps = sheet.components.filter((c) => c.kind === 'normal');
    const nonFrameComps = sheet.components.filter((c) => c.kind !== 'frame');

    // L001: Component symbol body overlaps
    for (let i = 0; i < normalComps.length; i++) {
      for (let j = i + 1; j < normalComps.length; j++) {
        const a = normalComps[i]!;
        const b = normalComps[j]!;
        if (bboxesOverlap(a.worldBBox, b.worldBBox)) {
          issues.push({
            code: 'L001',
            severity: 'error',
            location: { file: sheet.filePath, ref: `${a.designator}/${b.designator}`, x: a.x, y: a.y },
            message: `Symbol bodies overlap between '${a.designator || a.id}' and '${b.designator || b.id}'`,
          });
        }
      }
    }

    // L002: Component outside sheet frame or straddling functional box
    for (const comp of normalComps) {
      if (sheet.sheetFrameBBox && !bboxContainsBBox(sheet.sheetFrameBBox, comp.worldBBox)) {
        issues.push({
          code: 'L002',
          severity: 'error',
          location: { file: sheet.filePath, ref: comp.designator || comp.id, x: comp.x, y: comp.y },
          message: `Component '${comp.designator || comp.id}' extends outside sheet frame bounds`,
        });
      }
      for (const rect of sheet.rects) {
        if (
          bboxesOverlap(comp.worldBBox, rect.bbox) &&
          !bboxContainsBBox(rect.bbox, comp.worldBBox) &&
          !bboxContainsBBox(comp.worldBBox, rect.bbox)
        ) {
          issues.push({
            code: 'L002',
            severity: 'error',
            location: { file: sheet.filePath, ref: comp.designator || comp.id, x: comp.x, y: comp.y },
            message: `Component '${comp.designator || comp.id}' straddles functional group rectangle '${rect.id}'`,
          });
        }
      }
    }

    // L008: Component origins off 10-mil (1 schematic unit) integer grid
    for (const comp of nonFrameComps) {
      if (!isOnIntegerGrid(comp.x) || !isOnIntegerGrid(comp.y)) {
        issues.push({
          code: 'L008',
          severity: 'error',
          location: { file: sheet.filePath, ref: comp.designator || comp.id, x: comp.x, y: comp.y },
          message: `Component '${comp.designator || comp.id}' origin (${comp.x}, ${comp.y}) is off 10-mil schematic grid`,
        });
      }
    }

    // Wire segment checks: L003, L004, L005, L008, L010
    const nonZeroSegs: typeof sheet.wireSegments = [];
    for (const seg of sheet.wireSegments) {
      const a: Point2D = { x: seg.startX, y: seg.startY };
      const b: Point2D = { x: seg.endX, y: seg.endY };
      const len = segmentLength(a, b);

      if (len < 1e-6) {
        issues.push({
          code: 'L005',
          severity: 'error',
          location: { file: sheet.filePath, x: seg.startX, y: seg.startY },
          message: `Zero-length wire segment '${seg.id}' at (${seg.startX}, ${seg.startY})`,
        });
        continue;
      }

      nonZeroSegs.push(seg);

      if (!isOrthogonal(a, b)) {
        issues.push({
          code: 'L003',
          severity: 'error',
          location: { file: sheet.filePath, x: seg.startX, y: seg.startY },
          message: `Non-orthogonal wire segment '${seg.id}' from (${seg.startX}, ${seg.startY}) to (${seg.endX}, ${seg.endY})`,
        });
      }

      if (
        !isOnIntegerGrid(seg.startX) ||
        !isOnIntegerGrid(seg.startY) ||
        !isOnIntegerGrid(seg.endX) ||
        !isOnIntegerGrid(seg.endY)
      ) {
        issues.push({
          code: 'L008',
          severity: 'error',
          location: { file: sheet.filePath, x: seg.startX, y: seg.startY },
          message: `Wire segment '${seg.id}' endpoint is off 10-mil schematic grid`,
        });
      }

      for (const comp of normalComps) {
        if (segmentIntersectsBBoxInterior(a, b, comp.worldBBox, 0.25)) {
          issues.push({
            code: 'L004',
            severity: 'error',
            location: { file: sheet.filePath, ref: comp.designator || comp.id, x: seg.startX, y: seg.startY },
            message: `Wire segment '${seg.id}' passes through symbol body of '${comp.designator || comp.id}'`,
          });
        }
      }
    }

    // L010: Redundant overlapping collinear wire segments
    for (let i = 0; i < nonZeroSegs.length; i++) {
      for (let j = i + 1; j < nonZeroSegs.length; j++) {
        const s1 = nonZeroSegs[i]!;
        const s2 = nonZeroSegs[j]!;
        const v1 = Math.abs(s1.startX - s1.endX) < 1e-6;
        const v2 = Math.abs(s2.startX - s2.endX) < 1e-6;
        const h1 = Math.abs(s1.startY - s1.endY) < 1e-6;
        const h2 = Math.abs(s2.startY - s2.endY) < 1e-6;

        let overlap = false;
        if (v1 && v2 && Math.abs(s1.startX - s2.startX) < 1e-6) {
          const min1 = Math.min(s1.startY, s1.endY);
          const max1 = Math.max(s1.startY, s1.endY);
          const min2 = Math.min(s2.startY, s2.endY);
          const max2 = Math.max(s2.startY, s2.endY);
          overlap = Math.min(max1, max2) - Math.max(min1, min2) > 1e-6;
        } else if (h1 && h2 && Math.abs(s1.startY - s2.startY) < 1e-6) {
          const min1 = Math.min(s1.startX, s1.endX);
          const max1 = Math.max(s1.startX, s1.endX);
          const min2 = Math.min(s2.startX, s2.endX);
          const max2 = Math.max(s2.startX, s2.endX);
          overlap = Math.min(max1, max2) - Math.max(min1, min2) > 1e-6;
        }

        if (overlap) {
          issues.push({
            code: 'L010',
            severity: 'error',
            location: { file: sheet.filePath, x: s1.startX, y: s1.startY },
            message: `Collinear overlapping wire segments '${s1.id}' and '${s2.id}'`,
          });
        }
      }
    }

    // L009: Dangling wire endpoint checks
    const pinHotspots = new Set<string>();
    for (const comp of nonFrameComps) {
      for (const pin of comp.pins) {
        pinHotspots.add(pointKey(pin.x, pin.y));
      }
      if ((comp.kind === 'net_flag' || comp.kind === 'net_port') && comp.pins.length === 0) {
        pinHotspots.add(pointKey(comp.x, comp.y));
      }
    }

    const endpointDegree = new Map<string, number>();
    for (const seg of nonZeroSegs) {
      const k1 = pointKey(seg.startX, seg.startY);
      const k2 = pointKey(seg.endX, seg.endY);
      endpointDegree.set(k1, (endpointDegree.get(k1) ?? 0) + 1);
      endpointDegree.set(k2, (endpointDegree.get(k2) ?? 0) + 1);
    }

    const isPointOnOtherSegment = (pt: Point2D, selfId: string): boolean => {
      for (const other of nonZeroSegs) {
        if (other.id === selfId) continue;
        if (
          pointToSegmentDistance(
            pt,
            { x: other.startX, y: other.startY },
            { x: other.endX, y: other.endY },
          ) <= 1e-3
        ) {
          return true;
        }
      }
      return false;
    };

    const isTerminatedAtWireLabel = (pt: Point2D, wireGroupId: string): boolean => {
      const grp = sheet.wireGroups.get(wireGroupId);
      if (!grp?.netLabel) return false;
      const lbl = grp.netLabel;
      return Math.hypot(pt.x - lbl.x, pt.y - lbl.y) <= 2.5;
    };

    for (const seg of nonZeroSegs) {
      for (const pt of [
        { x: seg.startX, y: seg.startY },
        { x: seg.endX, y: seg.endY },
      ]) {
        const key = pointKey(pt.x, pt.y);
        const hitsPin = pinHotspots.has(key);
        const hitsWire = (endpointDegree.get(key) ?? 0) >= 2 || isPointOnOtherSegment(pt, seg.id);
        const hitsLabel = isTerminatedAtWireLabel(pt, seg.wireGroupId);
        if (!hitsPin && !hitsWire && !hitsLabel) {
          issues.push({
            code: 'L009',
            severity: 'error',
            location: { file: sheet.filePath, x: pt.x, y: pt.y },
            message: `Dangling wire endpoint at (${pt.x}, ${pt.y}) on segment '${seg.id}'`,
          });
        }
      }
    }

    // L006 & L007: Text / NetLabel overlaps
    const labelItems = [
      ...sheet.netLabels.map((l) => ({ id: l.id, text: l.netName, bbox: l.bbox, x: l.x, y: l.y })),
      ...sheet.texts.map((t) => ({ id: t.id, text: t.value, bbox: t.bbox, x: t.x, y: t.y })),
    ];

    for (let i = 0; i < labelItems.length; i++) {
      for (let j = i + 1; j < labelItems.length; j++) {
        const a = labelItems[i]!;
        const b = labelItems[j]!;
        if (bboxesOverlap(a.bbox, b.bbox)) {
          issues.push({
            code: 'L006',
            severity: 'error',
            location: { file: sheet.filePath, x: a.x, y: a.y },
            message: `Label/text '${a.text}' overlaps '${b.text}'`,
          });
        }
      }

      const item = labelItems[i]!;
      for (const comp of normalComps) {
        if (bboxesOverlap(item.bbox, comp.worldBBox)) {
          issues.push({
            code: 'L007',
            severity: 'error',
            location: { file: sheet.filePath, ref: comp.designator || comp.id, x: item.x, y: item.y },
            message: `Label/text '${item.text}' overlaps component symbol '${comp.designator || comp.id}'`,
          });
        }
      }
    }
  }

  return {
    gateId: 'G3',
    gateName: 'Schematic Layout Lint',
    ok: !issues.some((i) => i.severity === 'error'),
    checkedAt: new Date().toISOString(),
    durationMs: Math.round((performance.now() - start) * 100) / 100,
    issues,
  };
}
