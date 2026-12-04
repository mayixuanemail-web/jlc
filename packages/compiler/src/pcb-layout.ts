import type { PcbComponentSnapshot } from '@jlc/bridge';
import {
  bboxesOverlap,
  pointsBBox,
  rotateBBox,
  transformPoint,
  type BBox2D,
  type Point2D,
} from '@jlc/eprj3';
import {
  mmToMil,
  sha256CanonicalJson,
  validatePcbAgainstCircuit,
  type BoardMechanics,
  type BomLock,
  type CircuitIR,
  type PcbIR,
  type PlacementRule,
} from '@jlc/ir';
import { CompilerError } from './errors.js';

export interface PcbPlacementOptions {
  /** Minimum copper-to-board-edge clearance (`D003`), default 12 mil. */
  copperToEdgeMil?: number;
  /** Maximum body overhang tolerance outside board outline (`D014`), default 20 mil. */
  componentEdgeToleranceMil?: number;
  /** Minimum courtyard gap between same-layer component bodies (`D013`), default 12 mil. */
  courtyardGapMil?: number;
  /** Additional clearance beyond mounting hole pad radius, default 12 mil. */
  holeClearanceMil?: number;
  /** Retry attempt index for deterministic perturbation on self-healing rounds. */
  attemptIndex?: number;
  /** Extra spacing added on retry rounds (in mil). */
  extraSpacingMil?: number;
}

export interface SolvedPcbPlacementItem {
  ref: string;
  partKey: string;
  strategy: PlacementRule['strategy'];
  edgeLocked: boolean;
  layer: 'top' | 'bottom';
  layerId: 1 | 2;
  xMil: number;
  yMil: number;
  rotationDeg: number;
  worldBBox: BBox2D;
  worldPadBBox: BBox2D;
}

export interface SolvedPcbPlacementPlan {
  boardWidthMil: number;
  boardHeightMil: number;
  cornerRadiusMil: number;
  placements: SolvedPcbPlacementItem[];
  byRef: Record<string, SolvedPcbPlacementItem>;
}

interface LocalPadRect {
  corners: [Point2D, Point2D, Point2D, Point2D];
}

interface ComponentLocalGeom {
  bodyBBox: BBox2D;
  pads: LocalPadRect[];
}

function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

/**
 * Verify preconditions before PCB compilation (`circuitSha256`, `validatePcbAgainstCircuit`,
 * and every placed/circuit component present in `bomLock`).
 */
export function assertPcbPreconditions(
  pcbIR: PcbIR,
  circuitIR: CircuitIR,
  bomLock: BomLock,
): void {
  const actualCircuitSha = sha256CanonicalJson(circuitIR);
  if (pcbIR.circuitSha256 !== actualCircuitSha) {
    throw new CompilerError(
      'PRECONDITION_INVALID',
      `PcbIR circuitSha256 (${pcbIR.circuitSha256}) does not match CircuitIR SHA-256 (${actualCircuitSha})`,
      { expected: actualCircuitSha, actual: pcbIR.circuitSha256 },
    );
  }

  const bomKeys = new Set(bomLock.parts.map((p) => p.partKey));
  for (const comp of circuitIR.components) {
    if (!bomKeys.has(comp.partKey)) {
      throw new CompilerError(
        'PART_NOT_IN_BOM',
        `Component "${comp.ref}" references partKey "${comp.partKey}" missing from BomLock`,
        { ref: comp.ref, partKey: comp.partKey },
      );
    }
  }

  const check = validatePcbAgainstCircuit(pcbIR, circuitIR);
  if (!check.ok) {
    throw new CompilerError(
      'PRECONDITION_INVALID',
      `validatePcbAgainstCircuit failed with ${check.issues.length} issue(s): ${check.issues.map((i) => `${i.code}:${i.message}`).join('; ')}`,
      { issues: check.issues },
    );
  }

  const placedRefs = new Set(pcbIR.placements.map((p) => p.ref));
  for (const comp of circuitIR.components) {
    if (!placedRefs.has(comp.ref)) {
      throw new CompilerError(
        'PRECONDITION_INVALID',
        `Circuit component "${comp.ref}" is missing a placement rule in PcbIR`,
        { ref: comp.ref },
      );
    }
  }
}

/**
 * Compute EasyEDA Pro Y-up board outline polygon path on Board Outline layer (`11`).
 * Format: `['R', 0, heightMil, widthMil, heightMil, 0, cornerRadiusMil]`.
 */
export function computeBoardOutlinePath(
  board: BoardMechanics,
): ['R', number, number, number, number, number, number] {
  const widthMil = round3(mmToMil(board.widthMm));
  const heightMil = round3(mmToMil(board.heightMm));
  const cornerRadiusMil = round3(mmToMil(board.cornerRadiusMm));
  return ['R', 0, heightMil, widthMil, heightMil, 0, cornerRadiusMil];
}

function worldToLocalPoint(
  wx: number,
  wy: number,
  originX: number,
  originY: number,
  rotationDeg: number,
  mirror: boolean,
): Point2D {
  const dx = wx - originX;
  const dy = wy - originY;
  const rad = (-rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ux = dx * cos - dy * sin;
  const uy = dx * sin + dy * cos;
  return {
    x: mirror ? -ux : ux,
    y: uy,
  };
}

function unionBBox(a: BBox2D, b: BBox2D): BBox2D {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function buildLocalGeometry(
  fallbackBBox: BBox2D,
  liveSnap?: PcbComponentSnapshot,
): ComponentLocalGeom {
  if (!liveSnap || liveSnap.pads.length === 0) {
    const corners: [Point2D, Point2D, Point2D, Point2D] = [
      { x: fallbackBBox.minX, y: fallbackBBox.minY },
      { x: fallbackBBox.maxX, y: fallbackBBox.minY },
      { x: fallbackBBox.maxX, y: fallbackBBox.maxY },
      { x: fallbackBBox.minX, y: fallbackBBox.maxY },
    ];
    return {
      bodyBBox: { ...fallbackBBox },
      pads: [{ corners }],
    };
  }

  const snapMirror = liveSnap.layer === 2;
  const localPads: LocalPadRect[] = [];
  const padPoints: Point2D[] = [];

  for (const pad of liveSnap.pads) {
    const hw = (pad.width || 0) / 2;
    const hh = (pad.height || 0) / 2;
    let worldCorners: [Point2D, Point2D, Point2D, Point2D];

    if (hw > 0 || hh > 0) {
      const prad = ((pad.rotation || 0) * Math.PI) / 180;
      const pcos = Math.cos(prad);
      const psin = Math.sin(prad);
      const localOffsets: [Point2D, Point2D, Point2D, Point2D] = [
        { x: -hw, y: -hh },
        { x: hw, y: -hh },
        { x: hw, y: hh },
        { x: -hw, y: hh },
      ];
      worldCorners = localOffsets.map((o) => ({
        x: pad.x + o.x * pcos - o.y * psin,
        y: pad.y + o.x * psin + o.y * pcos,
      })) as [Point2D, Point2D, Point2D, Point2D];
    } else {
      worldCorners = [
        { x: pad.bbox.minX, y: pad.bbox.minY },
        { x: pad.bbox.maxX, y: pad.bbox.minY },
        { x: pad.bbox.maxX, y: pad.bbox.maxY },
        { x: pad.bbox.minX, y: pad.bbox.maxY },
      ];
    }

    const localCorners = worldCorners.map((wc) =>
      worldToLocalPoint(
        wc.x,
        wc.y,
        liveSnap.x,
        liveSnap.y,
        liveSnap.rotation,
        snapMirror,
      ),
    ) as [Point2D, Point2D, Point2D, Point2D];

    localPads.push({ corners: localCorners });
    padPoints.push(...localCorners);
  }

  const padsLocalBBox = pointsBBox(padPoints);
  return {
    bodyBBox: unionBBox(fallbackBBox, padsLocalBBox),
    pads: localPads,
  };
}

function computeWorldPadBBox(
  localPads: readonly LocalPadRect[],
  originX: number,
  originY: number,
  rotationDeg: number,
  mirror: boolean,
): BBox2D {
  const pts: Point2D[] = [];
  for (const pad of localPads) {
    for (const c of pad.corners) {
      pts.push(transformPoint(c.x, c.y, originX, originY, rotationDeg, mirror));
    }
  }
  return pointsBBox(pts);
}

function computeWorldBodyBBox(
  localBody: BBox2D,
  originX: number,
  originY: number,
  rotationDeg: number,
  mirror: boolean,
): BBox2D {
  return rotateBBox(localBody, originX, originY, rotationDeg, mirror);
}

function topoSortPlacements(placements: readonly PlacementRule[]): PlacementRule[] {
  const byRef = new Map(placements.map((p) => [p.ref, p]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: PlacementRule[] = [];

  const visit = (ref: string): void => {
    if (visited.has(ref)) return;
    if (visiting.has(ref)) {
      throw new CompilerError(
        'PCB_PLACEMENT_FAILED',
        `Cyclic placement dependency involving "${ref}"`,
        { ref },
      );
    }
    const rule = byRef.get(ref);
    if (!rule) return;
    visiting.add(ref);
    if (rule.strategy === 'near_component') {
      visit(rule.anchorRef);
    }
    visiting.delete(ref);
    visited.add(ref);
    sorted.push(rule);
  };

  for (const p of placements) {
    visit(p.ref);
  }
  return sorted;
}

function expandBox(box: BBox2D, pad: number): BBox2D {
  return {
    minX: box.minX - pad,
    minY: box.minY - pad,
    maxX: box.maxX + pad,
    maxY: box.maxY + pad,
  };
}

function pointToBoxDist(px: number, py: number, box: BBox2D): number {
  const dx = Math.max(0, box.minX - px, px - box.maxX);
  const dy = Math.max(0, box.minY - py, py - box.maxY);
  return Math.hypot(dx, dy);
}

/**
 * Deterministically solve constrained 2D PCB component placement in EasyEDA Y-up mil coordinates:
 * - Preserves `rotationDeg` and `layer` from `pcbIR.placements`
 * - Anchors `edge_anchor`, `absolute`, and `near_component` DAG rules
 * - Clamps pads >= `copperToEdgeMil` (`D003`) and body world bbox within `componentEdgeToleranceMil` (`D014`)
 * - Resolves same-layer courtyard overlaps (`D013`) and mounting-hole keepouts by nudging non-edge-locked parts.
 */
export function solveConstrainedPlacement(
  pcbIR: PcbIR,
  circuitIR: CircuitIR,
  bomLock: BomLock,
  liveFootprints?: readonly PcbComponentSnapshot[],
  options: PcbPlacementOptions = {},
): SolvedPcbPlacementPlan {
  assertPcbPreconditions(pcbIR, circuitIR, bomLock);

  const copperToEdgeMil = options.copperToEdgeMil ?? 12;
  const componentEdgeToleranceMil = options.componentEdgeToleranceMil ?? 20;
  const courtyardGapMil = options.courtyardGapMil ?? 12;
  const holeClearanceMil = options.holeClearanceMil ?? 12;
  const attemptIndex = options.attemptIndex ?? 0;
  const extraSpacingMil = options.extraSpacingMil ?? attemptIndex * 6;

  const boardWidthMil = mmToMil(pcbIR.board.widthMm);
  const boardHeightMil = mmToMil(pcbIR.board.heightMm);
  const cornerRadiusMil = mmToMil(pcbIR.board.cornerRadiusMm);

  const partMap = new Map(bomLock.parts.map((p) => [p.partKey, p]));
  const compMap = new Map(circuitIR.components.map((c) => [c.ref, c]));
  const liveByRef = new Map(
    (liveFootprints ?? []).map((s) => [s.designator, s]),
  );

  const mountingHoles = pcbIR.board.mountingHoles.map((mh) => {
    const drillMil = mmToMil(mh.drillMm);
    const outerMil = drillMil + mmToMil(0.8);
    return {
      x: mmToMil(mh.xMm),
      y: mmToMil(mh.yMm),
      drillMil,
      outerMil,
      keepoutRadius: outerMil / 2 + holeClearanceMil + extraSpacingMil,
    };
  });

  interface MutablePlacement {
    ref: string;
    partKey: string;
    strategy: PlacementRule['strategy'];
    edgeAnchorEdge?: 'north' | 'south' | 'east' | 'west';
    edgeLocked: boolean;
    layer: 'top' | 'bottom';
    layerId: 1 | 2;
    mirror: boolean;
    x: number;
    y: number;
    initialX: number;
    initialY: number;
    rotationDeg: number;
    localGeom: ComponentLocalGeom;
    localBodyRotated0: BBox2D;
    localPadsRotated0: BBox2D;
    worldBBox: BBox2D;
    worldPadBBox: BBox2D;
  }

  const ordered = topoSortPlacements(pcbIR.placements);
  const items: MutablePlacement[] = [];
  const itemByRef = new Map<string, MutablePlacement>();

  const updateWorldBoxes = (m: MutablePlacement): void => {
    m.worldBBox = computeWorldBodyBBox(
      m.localGeom.bodyBBox,
      m.x,
      m.y,
      m.rotationDeg,
      m.mirror,
    );
    m.worldPadBBox = computeWorldPadBBox(
      m.localGeom.pads,
      m.x,
      m.y,
      m.rotationDeg,
      m.mirror,
    );
  };

  const clampInsideBoard = (m: MutablePlacement): void => {
    // Enforce D003 (pads >= copperToEdgeMil from board edges)
    updateWorldBoxes(m);
    if (m.worldPadBBox.minX < copperToEdgeMil) {
      m.x += copperToEdgeMil - m.worldPadBBox.minX;
    }
    updateWorldBoxes(m);
    if (m.worldPadBBox.maxX > boardWidthMil - copperToEdgeMil) {
      m.x -= m.worldPadBBox.maxX - (boardWidthMil - copperToEdgeMil);
    }
    updateWorldBoxes(m);
    if (m.worldPadBBox.minY < copperToEdgeMil) {
      m.y += copperToEdgeMil - m.worldPadBBox.minY;
    }
    updateWorldBoxes(m);
    if (m.worldPadBBox.maxY > boardHeightMil - copperToEdgeMil) {
      m.y -= m.worldPadBBox.maxY - (boardHeightMil - copperToEdgeMil);
    }

    // Enforce D014 (body bbox within componentEdgeToleranceMil)
    updateWorldBoxes(m);
    if (m.worldBBox.minX < -componentEdgeToleranceMil) {
      m.x += -componentEdgeToleranceMil - m.worldBBox.minX;
    }
    updateWorldBoxes(m);
    if (m.worldBBox.maxX > boardWidthMil + componentEdgeToleranceMil) {
      m.x -= m.worldBBox.maxX - (boardWidthMil + componentEdgeToleranceMil);
    }
    updateWorldBoxes(m);
    if (m.worldBBox.minY < -componentEdgeToleranceMil) {
      m.y += -componentEdgeToleranceMil - m.worldBBox.minY;
    }
    updateWorldBoxes(m);
    if (m.worldBBox.maxY > boardHeightMil + componentEdgeToleranceMil) {
      m.y -= m.worldBBox.maxY - (boardHeightMil + componentEdgeToleranceMil);
    }
    updateWorldBoxes(m);
  };

  const isBoardValid = (m: MutablePlacement): boolean => {
    const tol = 1e-3;
    const padsOk =
      m.worldPadBBox.minX >= copperToEdgeMil - tol &&
      m.worldPadBBox.maxX <= boardWidthMil - copperToEdgeMil + tol &&
      m.worldPadBBox.minY >= copperToEdgeMil - tol &&
      m.worldPadBBox.maxY <= boardHeightMil - copperToEdgeMil + tol;
    const bodyOk =
      m.worldBBox.minX >= -componentEdgeToleranceMil - tol &&
      m.worldBBox.maxX <= boardWidthMil + componentEdgeToleranceMil + tol &&
      m.worldBBox.minY >= -componentEdgeToleranceMil - tol &&
      m.worldBBox.maxY <= boardHeightMil + componentEdgeToleranceMil + tol;
    return padsOk && bodyOk;
  };

  for (const rule of ordered) {
    const comp = compMap.get(rule.ref);
    const part = comp ? partMap.get(comp.partKey) : undefined;
    if (!comp || !part) {
      throw new CompilerError(
        'PART_NOT_IN_BOM',
        `Missing BOM part metadata for "${rule.ref}"`,
        { ref: rule.ref },
      );
    }

    const mirror = rule.layer === 'bottom';
    const layerId: 1 | 2 = mirror ? 2 : 1;
    const rotationDeg = rule.rotationDeg;
    const localGeom = buildLocalGeometry(
      part.footprintBboxMil,
      liveByRef.get(rule.ref),
    );
    const localBodyRotated0 = computeWorldBodyBBox(
      localGeom.bodyBBox,
      0,
      0,
      rotationDeg,
      mirror,
    );
    const localPadsRotated0 = computeWorldPadBBox(
      localGeom.pads,
      0,
      0,
      rotationDeg,
      mirror,
    );

    let x = 0;
    let y = 0;

    if (rule.strategy === 'edge_anchor') {
      const insetMil = mmToMil(rule.insetMm);
      const offsetMil = mmToMil(rule.offsetMm);
      if (rule.edge === 'west') {
        x = insetMil - localBodyRotated0.minX;
        y = offsetMil;
      } else if (rule.edge === 'east') {
        x = boardWidthMil - insetMil - localBodyRotated0.maxX;
        y = offsetMil;
      } else if (rule.edge === 'south') {
        x = offsetMil;
        y = insetMil - localBodyRotated0.minY;
      } else {
        // north
        x = offsetMil;
        y = boardHeightMil - insetMil - localBodyRotated0.maxY;
      }
    } else if (rule.strategy === 'absolute') {
      x = mmToMil(rule.xMm);
      y = mmToMil(rule.yMm);
    } else {
      const anchor = itemByRef.get(rule.anchorRef);
      if (!anchor) {
        throw new CompilerError(
          'PCB_PLACEMENT_FAILED',
          `Anchor component "${rule.anchorRef}" for "${rule.ref}" was not resolved`,
          { ref: rule.ref, anchorRef: rule.anchorRef },
        );
      }
      x = anchor.x + mmToMil(rule.dxMm);
      y = anchor.y + mmToMil(rule.dyMm);
    }

    const item: MutablePlacement = {
      ref: rule.ref,
      partKey: comp.partKey,
      strategy: rule.strategy,
      ...(rule.strategy === 'edge_anchor' ? { edgeAnchorEdge: rule.edge } : {}),
      edgeLocked: rule.strategy === 'edge_anchor',
      layer: rule.layer,
      layerId,
      mirror,
      x,
      y,
      initialX: x,
      initialY: y,
      rotationDeg,
      localGeom,
      localBodyRotated0,
      localPadsRotated0,
      worldBBox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      worldPadBBox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };

    clampInsideBoard(item);
    if (!isBoardValid(item)) {
      throw new CompilerError(
        'PCB_PLACEMENT_FAILED',
        `Component "${rule.ref}" cannot fit inside board bounds (${boardWidthMil.toFixed(1)}x${boardHeightMil.toFixed(1)} mil) while respecting edge clearances`,
        {
          ref: rule.ref,
          worldBBox: item.worldBBox,
          worldPadBBox: item.worldPadBBox,
        },
      );
    }

    items.push(item);
    itemByRef.set(item.ref, item);
  }

  // Deterministic iterative conflict resolution for courtyard overlaps + mounting hole keepouts
  const effectiveGap = courtyardGapMil + extraSpacingMil;
  const nudgeStepPad = 1.0;
  const maxPhase1Iters = 120;

  const hasPlacementConflict = (candidate: MutablePlacement, ignoreIdx?: number): boolean => {
    if (!isBoardValid(candidate)) return true;
    for (const mh of mountingHoles) {
      if (pointToBoxDist(mh.x, mh.y, candidate.worldBBox) < mh.keepoutRadius - 1e-3) {
        return true;
      }
    }
    const candBox = expandBox(candidate.worldBBox, effectiveGap / 2);
    for (let k = 0; k < items.length; k++) {
      if (k === ignoreIdx) continue;
      const other = items[k]!;
      if (other.layerId !== candidate.layerId) continue;
      const otherBox = expandBox(other.worldBBox, effectiveGap / 2);
      if (bboxesOverlap(candBox, otherBox, 1e-3)) {
        return true;
      }
    }
    return false;
  };

  for (let iter = 0; iter < maxPhase1Iters; iter++) {
    let moved = false;

    // 1. Pairwise same-layer courtyard separation
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        if (a.layerId !== b.layerId) continue;

        const boxA = expandBox(a.worldBBox, effectiveGap / 2);
        const boxB = expandBox(b.worldBBox, effectiveGap / 2);
        if (!bboxesOverlap(boxA, boxB, 1e-3)) continue;

        if (a.edgeLocked && b.edgeLocked) {
          throw new CompilerError(
            'PCB_PLACEMENT_FAILED',
            `Edge-anchored components "${a.ref}" and "${b.ref}" overlap and cannot both stay pinned to edges`,
            { refA: a.ref, refB: b.ref, boxA: a.worldBBox, boxB: b.worldBBox },
          );
        }

        const ox = Math.min(boxA.maxX, boxB.maxX) - Math.max(boxA.minX, boxB.minX);
        const oy = Math.min(boxA.maxY, boxB.maxY) - Math.max(boxA.minY, boxB.minY);
        const cxA = (a.worldBBox.minX + a.worldBBox.maxX) / 2;
        const cyA = (a.worldBBox.minY + a.worldBBox.maxY) / 2;
        const cxB = (b.worldBBox.minX + b.worldBBox.maxX) / 2;
        const cyB = (b.worldBBox.minY + b.worldBBox.maxY) / 2;

        const preferX = attemptIndex % 2 === 0 ? ox <= oy : ox <= oy * 1.15;

        let dx = 0;
        let dy = 0;
        if (preferX) {
          const dirX = cxA <= cxB ? 1 : -1;
          dx = dirX * (ox + nudgeStepPad);
        } else {
          const dirY = cyA <= cyB ? 1 : -1;
          dy = dirY * (oy + nudgeStepPad);
        }

        const prevAx = a.x;
        const prevAy = a.y;
        const prevBx = b.x;
        const prevBy = b.y;

        if (a.edgeLocked) {
          b.x += dx;
          b.y += dy;
          clampInsideBoard(b);
        } else if (b.edgeLocked) {
          a.x -= dx;
          a.y -= dy;
          clampInsideBoard(a);
        } else {
          a.x -= dx * 0.5;
          a.y -= dy * 0.5;
          b.x += dx * 0.5;
          b.y += dy * 0.5;
          clampInsideBoard(a);
          clampInsideBoard(b);
        }

        // If clamping or symmetric trap prevented separation, push movable part along orthogonal axis
        const boxA2 = expandBox(a.worldBBox, effectiveGap / 2);
        const boxB2 = expandBox(b.worldBBox, effectiveGap / 2);
        const noProgress =
          Math.hypot(a.x - prevAx, a.y - prevAy) < 0.25 &&
          Math.hypot(b.x - prevBx, b.y - prevBy) < 0.25;
        if (noProgress || bboxesOverlap(boxA2, boxB2, 1e-3)) {
          const ox2 = Math.min(boxA2.maxX, boxB2.maxX) - Math.max(boxA2.minX, boxB2.minX);
          const oy2 = Math.min(boxA2.maxY, boxB2.maxY) - Math.max(boxA2.minY, boxB2.minY);
          const signY = cyA <= cyB ? 1 : -1;
          const signX = cxA <= cxB ? 1 : -1;
          const altDx = preferX ? 0 : signX * (ox2 + nudgeStepPad);
          const altDy = preferX ? signY * (oy2 + nudgeStepPad) : 0;
          if (!b.edgeLocked) {
            b.x += altDx;
            b.y += altDy;
            clampInsideBoard(b);
          } else if (!a.edgeLocked) {
            a.x -= altDx;
            a.y -= altDy;
            clampInsideBoard(a);
          }
        }

        moved = true;
      }
    }

    // 2. Mounting hole keepout avoidance
    for (const item of items) {
      for (const mh of mountingHoles) {
        const dist = pointToBoxDist(mh.x, mh.y, item.worldBBox);
        if (dist >= mh.keepoutRadius - 1e-3) continue;

        const cx = (item.worldBBox.minX + item.worldBBox.maxX) / 2;
        const cy = (item.worldBBox.minY + item.worldBBox.maxY) / 2;
        let vx = cx - mh.x;
        let vy = cy - mh.y;
        const mag = Math.hypot(vx, vy);
        if (mag < 1e-6) {
          vx = 0;
          vy = 1;
        } else {
          vx /= mag;
          vy /= mag;
        }
        const push = mh.keepoutRadius - dist + nudgeStepPad;

        if (item.edgeLocked) {
          // Edge-locked parts can only slide parallel to their anchored edge
          if (item.edgeAnchorEdge === 'west' || item.edgeAnchorEdge === 'east') {
            const signY = cy >= mh.y ? 1 : -1;
            item.y += signY * push;
          } else {
            const signX = cx >= mh.x ? 1 : -1;
            item.x += signX * push;
          }
        } else {
          item.x += vx * push;
          item.y += vy * push;
        }
        clampInsideBoard(item);
        moved = true;
      }
    }

    if (!moved) {
      break;
    }
  }

  // Phase 2: Deterministic largest-first spiral relocation for any movable components
  // still trapped in conflicts after Phase 1 nudging.
  const placeIndicesLargestFirst = (
    indices: number[],
    settledSet: Set<number>,
    useInitialOrigin: boolean,
  ): boolean => {
    const sorted = [...indices].sort((ia, ib) => {
      const ba = items[ia]!.worldBBox;
      const bb = items[ib]!.worldBBox;
      const areaA = (ba.maxX - ba.minX) * (ba.maxY - ba.minY);
      const areaB = (bb.maxX - bb.minX) * (bb.maxY - bb.minY);
      return areaB - areaA || ia - ib;
    });

    const conflictsWithActive = (candidate: MutablePlacement): boolean => {
      if (!isBoardValid(candidate)) return true;
      for (const mh of mountingHoles) {
        if (pointToBoxDist(mh.x, mh.y, candidate.worldBBox) < mh.keepoutRadius - 1e-3) {
          return true;
        }
      }
      const candBox = expandBox(candidate.worldBBox, effectiveGap / 2);
      for (const k of settledSet) {
        const other = items[k]!;
        if (other.layerId !== candidate.layerId) continue;
        const otherBox = expandBox(other.worldBBox, effectiveGap / 2);
        if (bboxesOverlap(candBox, otherBox, 1e-3)) {
          return true;
        }
      }
      return false;
    };

    const step = 15;
    const maxRings = Math.ceil(Math.hypot(boardWidthMil, boardHeightMil) / step);
    let allPlaced = true;

    for (const idx of sorted) {
      const item = items[idx]!;
      const baseX = useInitialOrigin ? item.initialX : item.x;
      const baseY = useInitialOrigin ? item.initialY : item.y;
      let found = false;

      item.x = baseX;
      item.y = baseY;
      clampInsideBoard(item);
      if (!conflictsWithActive(item)) {
        found = true;
      }

      for (let r = 1; r <= maxRings && !found; r++) {
        const candidates: Array<{ x: number; y: number }> = [];
        for (let gx = -r; gx <= r; gx++) {
          for (let gy = -r; gy <= r; gy++) {
            if (Math.abs(gx) !== r && Math.abs(gy) !== r) continue;
            candidates.push({
              x: baseX + gx * step,
              y: baseY + gy * step,
            });
          }
        }
        candidates.sort((c1, c2) => {
          const d1 = Math.hypot(c1.x - baseX, c1.y - baseY);
          const d2 = Math.hypot(c2.x - baseX, c2.y - baseY);
          if (Math.abs(d1 - d2) > 1e-6) return d1 - d2;
          if (attemptIndex % 2 === 1) {
            return c2.y - c1.y || c2.x - c1.x;
          }
          return c1.y - c2.y || c1.x - c2.x;
        });

        for (const cand of candidates) {
          item.x = cand.x;
          item.y = cand.y;
          clampInsideBoard(item);
          if (!conflictsWithActive(item)) {
            found = true;
            break;
          }
        }
      }

      if (!found) {
        item.x = baseX;
        item.y = baseY;
        clampInsideBoard(item);
        allPlaced = false;
      }
      settledSet.add(idx);
    }

    return allPlaced;
  };

  const conflictingIndices: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (!item.edgeLocked && hasPlacementConflict(item, i)) {
      conflictingIndices.push(i);
    }
  }

  if (conflictingIndices.length > 0) {
    const conflictSet = new Set(conflictingIndices);
    const activePlaced = new Set<number>();
    for (let i = 0; i < items.length; i++) {
      if (!conflictSet.has(i)) {
        activePlaced.add(i);
      }
    }

    const okPartial = placeIndicesLargestFirst(conflictingIndices, activePlaced, false);
    if (!okPartial) {
      // Full largest-first re-packing of all non-edge-locked components around pinned edges
      const edgeOnly = new Set<number>();
      const allMovable: number[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i]!.edgeLocked) {
          edgeOnly.add(i);
        } else {
          allMovable.push(i);
        }
      }
      placeIndicesLargestFirst(allMovable, edgeOnly, true);
    }
  }

  // Final strict verification pass (zero overlaps, zero hole collisions, D003 + D014 satisfied)
  for (let i = 0; i < items.length; i++) {
    const a = items[i]!;
    if (!isBoardValid(a)) {
      throw new CompilerError(
        'PCB_PLACEMENT_FAILED',
        `Component "${a.ref}" violates board edge clearances after placement solving`,
        {
          ref: a.ref,
          worldBBox: a.worldBBox,
          worldPadBBox: a.worldPadBBox,
        },
      );
    }

    for (const mh of mountingHoles) {
      const dist = pointToBoxDist(mh.x, mh.y, a.worldBBox);
      if (dist < mh.keepoutRadius - 1e-2) {
        throw new CompilerError(
          'PCB_PLACEMENT_FAILED',
          `Component "${a.ref}" collides with mounting hole keepout at (${mh.x.toFixed(1)}, ${mh.y.toFixed(1)}) mil (dist=${dist.toFixed(2)} < ${mh.keepoutRadius.toFixed(2)})`,
          { ref: a.ref, mhX: mh.x, mhY: mh.y, dist, keepoutRadius: mh.keepoutRadius },
        );
      }
    }

    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]!;
      if (a.layerId !== b.layerId) continue;
      if (bboxesOverlap(a.worldBBox, b.worldBBox, 1e-3)) {
        throw new CompilerError(
          'PCB_PLACEMENT_FAILED',
          `Unresolvable component courtyard overlap between "${a.ref}" and "${b.ref}" on ${a.layer} layer`,
          {
            refA: a.ref,
            refB: b.ref,
            boxA: a.worldBBox,
            boxB: b.worldBBox,
          },
        );
      }
    }
  }

  const placements: SolvedPcbPlacementItem[] = items.map((m) => ({
    ref: m.ref,
    partKey: m.partKey,
    strategy: m.strategy,
    edgeLocked: m.edgeLocked,
    layer: m.layer,
    layerId: m.layerId,
    xMil: round3(m.x),
    yMil: round3(m.y),
    rotationDeg: m.rotationDeg,
    worldBBox: {
      minX: round3(m.worldBBox.minX),
      minY: round3(m.worldBBox.minY),
      maxX: round3(m.worldBBox.maxX),
      maxY: round3(m.worldBBox.maxY),
    },
    worldPadBBox: {
      minX: round3(m.worldPadBBox.minX),
      minY: round3(m.worldPadBBox.minY),
      maxX: round3(m.worldPadBBox.maxX),
      maxY: round3(m.worldPadBBox.maxY),
    },
  }));

  const byRef: Record<string, SolvedPcbPlacementItem> = {};
  for (const p of placements) {
    byRef[p.ref] = p;
  }

  return {
    boardWidthMil: round3(boardWidthMil),
    boardHeightMil: round3(boardHeightMil),
    cornerRadiusMil: round3(cornerRadiusMil),
    placements,
    byRef,
  };
}
