export interface Point2D {
  x: number;
  y: number;
}

export interface BBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const CANVAS_ALLOWED_DOC_TYPES = new Set([
  'SCH_PAGE',
  'SYMBOL',
  'SIMULATION',
  'PCB',
  'FOOTPRINT',
  'PANEL',
  'PANEL_LIB',
]);

export const LAYER_CODE = {
  TOP: 1,
  BOTTOM: 2,
  TOP_SILK: 3,
  BOTTOM_SILK: 4,
  TOP_SOLDER: 5,
  BOTTOM_SOLDER: 6,
  TOP_PASTE: 7,
  BOTTOM_PASTE: 8,
  TOP_ASSEMBLY: 9,
  BOTTOM_ASSEMBLY: 10,
  BOARD_OUTLINE: 11,
  MULTI: 12,
  DOCUMENT: 13,
  MECHANICAL: 14,
  INNER_MIN: 15,
  INNER_MAX: 46,
  HOLE: 47,
  COMPONENT_SHAPE: 48,
  DRILL_DRAWING: 56,
  RATLINE: 57,
} as const;

/** Coerce V3/V4 numeric (`0`/`1`), boolean, or string boolean flags consistently. */
export function coerceBool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const norm = value.trim().toLowerCase();
    if (norm === '1' || norm === 'true') return true;
    if (norm === '0' || norm === 'false' || norm === '') return false;
  }
  return fallback;
}

/** Transform a local coordinate into world/parent coordinates (mirror X -> CCW rotate -> translate). */
export function transformPoint(
  localX: number,
  localY: number,
  originX: number,
  originY: number,
  angleDeg: number,
  mirror = false,
): Point2D {
  const mx = mirror ? -localX : localX;
  const my = localY;
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = mx * cos - my * sin;
  const ry = mx * sin + my * cos;
  return {
    x: originX + (Math.abs(rx) < 1e-12 ? 0 : rx),
    y: originY + (Math.abs(ry) < 1e-12 ? 0 : ry),
  };
}

/** Transform and compute the axis-aligned bounding box of a rotated local BBox. */
export function rotateBBox(
  localBBox: BBox2D,
  originX: number,
  originY: number,
  angleDeg: number,
  mirror = false,
): BBox2D {
  const corners = [
    transformPoint(localBBox.minX, localBBox.minY, originX, originY, angleDeg, mirror),
    transformPoint(localBBox.maxX, localBBox.minY, originX, originY, angleDeg, mirror),
    transformPoint(localBBox.maxX, localBBox.maxY, originX, originY, angleDeg, mirror),
    transformPoint(localBBox.minX, localBBox.maxY, originX, originY, angleDeg, mirror),
  ];
  return pointsBBox(corners);
}

/** Compute the axis-aligned bounding box of a list of points. */
export function pointsBBox(points: Point2D[]): BBox2D {
  if (points.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Decode an EasyEDA Pro `TPcbSinglePolygon` path into closed polygon vertices.
 * Supports:
 * - `["R", x, y, w, h, rot, cornerRadius]` where `(x, y)` is top-left and `h` extends in `-y`
 * - `["CIRCLE", cx, cy, r]`
 * - `[x0, y0, "L"|"ARC"|"CARC", ...]`
 */
export function decodeSinglePolygon(path: unknown): Point2D[] {
  if (!Array.isArray(path) || path.length === 0) {
    return [];
  }

  if (path[0] === 'R') {
    const x = Number(path[1]);
    const y = Number(path[2]);
    const w = Number(path[3]);
    const h = Number(path[4]);
    const rot = Number(path[5] ?? 0);
    if (![x, y, w, h, rot].every(Number.isFinite) || w <= 0 || h <= 0) {
      return [];
    }
    // In EasyEDA Y-up format, ["R", x, y, w, h, ...] anchors at top-left (x, y) and extends -h along Y.
    const cornersLocal: Point2D[] = [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: -h },
      { x: 0, y: -h },
    ];
    const pts = cornersLocal.map((c) => transformPoint(c.x, c.y, x, y, rot, false));
    pts.push({ ...pts[0]! });
    return pts;
  }

  if (path[0] === 'CIRCLE') {
    const cx = Number(path[1]);
    const cy = Number(path[2]);
    const r = Number(path[3]);
    if (![cx, cy, r].every(Number.isFinite) || r <= 0) {
      return [];
    }
    const segments = 24;
    const pts: Point2D[] = [];
    for (let i = 0; i <= segments; i++) {
      const a = (2 * Math.PI * i) / segments;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
  }

  if (typeof path[0] !== 'number' || typeof path[1] !== 'number') {
    return [];
  }

  const pts: Point2D[] = [{ x: path[0], y: path[1] }];
  let idx = 2;
  let currentOp = 'L';

  while (idx < path.length) {
    const token = path[idx];
    if (typeof token === 'string') {
      currentOp = token.toUpperCase();
      idx++;
      continue;
    }

    if (currentOp === 'L') {
      const nx = path[idx];
      const ny = path[idx + 1];
      if (typeof nx === 'number' && typeof ny === 'number') {
        pts.push({ x: nx, y: ny });
        idx += 2;
      } else {
        break;
      }
    } else if (currentOp === 'ARC' || currentOp === 'CARC') {
      const angle = path[idx];
      const ex = path[idx + 1];
      const ey = path[idx + 2];
      if (
        typeof angle === 'number' &&
        typeof ex === 'number' &&
        typeof ey === 'number'
      ) {
        pts.push({ x: ex, y: ey });
        idx += 3;
      } else {
        break;
      }
    } else {
      break;
    }
  }

  if (pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y) > 1e-6) {
      pts.push({ ...first });
    }
  }

  return pts;
}

/** Decode either a `TPcbSinglePolygon` or `TPcbComplexPolygon` (array of sub-rings). */
export function decodeComplexPolygon(path: unknown): Point2D[][] {
  if (!Array.isArray(path) || path.length === 0) {
    return [];
  }
  const first = path[0];
  if (typeof first === 'number' || typeof first === 'string') {
    const ring = decodeSinglePolygon(path);
    return ring.length >= 3 ? [ring] : [];
  }
  const rings: Point2D[][] = [];
  for (const sub of path) {
    const ring = decodeSinglePolygon(sub);
    if (ring.length >= 3) {
      rings.push(ring);
    }
  }
  return rings;
}

/** Test if two axis-aligned bounding boxes strictly overlap (touching edges alone return false). */
export function bboxesOverlap(a: BBox2D, b: BBox2D, tol = 1e-6): boolean {
  return (
    a.minX < b.maxX - tol &&
    a.maxX > b.minX + tol &&
    a.minY < b.maxY - tol &&
    a.maxY > b.minY + tol
  );
}

/** Test if outer bounding box contains inner bounding box with optional tolerance. */
export function bboxContainsBBox(outer: BBox2D, inner: BBox2D, tol = 1e-6): boolean {
  return (
    inner.minX >= outer.minX - tol &&
    inner.maxX <= outer.maxX + tol &&
    inner.minY >= outer.minY - tol &&
    inner.maxY <= outer.maxY + tol
  );
}

export function segmentLength(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function isOrthogonal(a: Point2D, b: Point2D, tol = 1e-6): boolean {
  return Math.abs(a.x - b.x) <= tol || Math.abs(a.y - b.y) <= tol;
}

/** Minimum Euclidean distance from a point to a line segment. */
export function pointToSegmentDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

function orientation(p: Point2D, q: Point2D, r: Point2D): number {
  const val = (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y);
  if (Math.abs(val) < 1e-9) return 0;
  return val > 0 ? 1 : 2;
}

function onSegment(p: Point2D, q: Point2D, r: Point2D): boolean {
  return (
    q.x <= Math.max(p.x, r.x) + 1e-9 &&
    q.x >= Math.min(p.x, r.x) - 1e-9 &&
    q.y <= Math.max(p.y, r.y) + 1e-9 &&
    q.y >= Math.min(p.y, r.y) - 1e-9
  );
}

/** Test whether two closed segments intersect. */
export function segmentsIntersect(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): boolean {
  const o1 = orientation(a1, a2, b1);
  const o2 = orientation(a1, a2, b2);
  const o3 = orientation(b1, b2, a1);
  const o4 = orientation(b1, b2, a2);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(a1, b1, a2)) return true;
  if (o2 === 0 && onSegment(a1, b2, a2)) return true;
  if (o3 === 0 && onSegment(b1, a1, b2)) return true;
  if (o4 === 0 && onSegment(b1, a2, b2)) return true;
  return false;
}

/** Minimum Euclidean distance between two line segments. */
export function segmentToSegmentDistance(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
): number {
  if (segmentsIntersect(a1, a2, b1, b2)) {
    return 0;
  }
  return Math.min(
    pointToSegmentDistance(a1, b1, b2),
    pointToSegmentDistance(a2, b1, b2),
    pointToSegmentDistance(b1, a1, a2),
    pointToSegmentDistance(b2, a1, a2),
  );
}

/** Ray-casting point-in-polygon check (inclusive of boundary). */
export function pointInPolygon(pt: Point2D, ring: Point2D[]): boolean {
  if (ring.length < 3) return false;
  for (let i = 0; i < ring.length - 1; i++) {
    if (pointToSegmentDistance(pt, ring[i]!, ring[i + 1]!) < 1e-6) {
      return true;
    }
  }
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]!.x;
    const yi = ring[i]!.y;
    const xj = ring[j]!.x;
    const yj = ring[j]!.y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Minimum distance from a point to a polygon's edges. */
export function pointToPolygonEdgeDistance(pt: Point2D, ring: Point2D[]): number {
  if (ring.length < 2) return Infinity;
  let minD = Infinity;
  for (let i = 0; i < ring.length - 1; i++) {
    const d = pointToSegmentDistance(pt, ring[i]!, ring[i + 1]!);
    if (d < minD) minD = d;
  }
  return minD;
}

/** Minimum distance from a segment to any edge of a polygon ring. */
export function segmentToPolygonEdgeDistance(
  a: Point2D,
  b: Point2D,
  ring: Point2D[],
): number {
  if (ring.length < 2) return Infinity;
  let minD = Infinity;
  for (let i = 0; i < ring.length - 1; i++) {
    const d = segmentToSegmentDistance(a, b, ring[i]!, ring[i + 1]!);
    if (d < minD) minD = d;
  }
  return minD;
}

/** Liang-Barsky check whether a segment enters the strict interior of an AABB. */
export function segmentIntersectsBBoxInterior(
  a: Point2D,
  b: Point2D,
  bbox: BBox2D,
  inset = 0.05,
): boolean {
  const minX = bbox.minX + inset;
  const maxX = bbox.maxX - inset;
  const minY = bbox.minY + inset;
  const maxY = bbox.maxY - inset;
  if (minX >= maxX || minY >= maxY) return false;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  if (
    clip(-dx, a.x - minX) &&
    clip(dx, maxX - a.x) &&
    clip(-dy, a.y - minY) &&
    clip(dy, maxY - a.y)
  ) {
    return t1 > t0;
  }
  return false;
}

/** Angle in degrees [0, 180] between vectors (otherA - shared) and (otherB - shared). */
export function angleBetweenSegmentsDeg(
  shared: Point2D,
  otherA: Point2D,
  otherB: Point2D,
): number {
  const ux = otherA.x - shared.x;
  const uy = otherA.y - shared.y;
  const vx = otherB.x - shared.x;
  const vy = otherB.y - shared.y;
  const magU = Math.hypot(ux, uy);
  const magV = Math.hypot(vx, vy);
  if (magU < 1e-9 || magV < 1e-9) return 180;
  const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (magU * magV)));
  return (Math.acos(cos) * 180) / Math.PI;
}

/**
 * Parse engineering resistance (`Ω`, `R`, `k`, `M`, `5k1`, etc.) or capacitance
 * (`pF`, `nF`, `uF`, `µF`, `mF`, etc.) values into base SI units (Ohms or Farads).
 */
export function parseEngineeringValue(
  raw: string,
  hint?: 'resistance' | 'capacitance',
): { kind: 'resistance' | 'capacitance'; value: number } | null {
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned) return null;

  // Shorthand infix like 5k1, 4R7, 2M2, 100n, 10u
  const infixMatch = cleaned.match(/^(\d+(?:\.\d+)?)([rRkKmM])(\d+)$/);
  if (infixMatch && hint !== 'capacitance') {
    const major = infixMatch[1]!;
    const unit = infixMatch[2]!;
    const minor = infixMatch[3]!;
    const numeric = Number(`${major}.${minor}`);
    if (!Number.isFinite(numeric)) return null;
    const mult =
      unit === 'R' || unit === 'r'
        ? 1
        : unit === 'k' || unit === 'K'
          ? 1e3
          : 1e6;
    return { kind: 'resistance', value: numeric * mult };
  }

  const capMatch = cleaned.match(/^(\d+(?:\.\d+)?)(pF?|nF?|uF?|µF?|μF?|mF)$/i);
  if (capMatch && (hint === 'capacitance' || /f$/i.test(cleaned) || /[pnuµμ]/i.test(cleaned))) {
    const num = Number(capMatch[1]);
    if (!Number.isFinite(num)) return null;
    const unit = capMatch[2]!.toLowerCase();
    let mult = 1;
    if (unit.startsWith('p')) mult = 1e-12;
    else if (unit.startsWith('n')) mult = 1e-9;
    else if (unit.startsWith('u') || unit.startsWith('µ') || unit.startsWith('μ')) mult = 1e-6;
    else if (unit.startsWith('m')) mult = 1e-3;
    return { kind: 'capacitance', value: num * mult };
  }

  const resMatch = cleaned.match(/^(\d+(?:\.\d+)?)(R|Ω|ohm|kΩ?|KΩ?|kohm|MΩ?|Mohm)?$/i);
  if (resMatch && (hint !== 'capacitance' || !capMatch)) {
    const num = Number(resMatch[1]);
    const suffix = resMatch[2] ?? '';
    if (!Number.isFinite(num)) return null;
    if (suffix === '' && hint === 'capacitance') return null;
    if (suffix === '' && hint !== 'resistance') return null;
    let mult = 1;
    if (/^k/i.test(suffix)) mult = 1e3;
    else if (suffix.startsWith('M')) mult = 1e6;
    else if (suffix.startsWith('m')) mult = 1e-3;
    return { kind: 'resistance', value: num * mult };
  }

  return null;
}
