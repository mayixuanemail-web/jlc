import type { SourcePinGeometryItem } from '@jlc/bridge';
import {
  bboxesOverlap,
  segmentIntersectsBBoxInterior,
  segmentsIntersect,
  type BBox2D,
} from '@jlc/eprj3';
import {
  snapToGrid,
  type BomLock,
  type CircuitIR,
  type LockedPart,
} from '@jlc/ir';
import { CompilerError } from './errors.js';

/** Safe drawable interior inside EasyEDA Pro A4 sheet (`[0,0]..[1170,825]`), clearing the bottom-right title block. */
export const SAFE_A4_BOUNDS: BBox2D = {
  minX: 40,
  minY: 210,
  maxX: 1130,
  maxY: 790,
};

const SCH_GRID = 10;

export interface PlacedComponentPlan {
  ref: string;
  partKey: string;
  blockId: string;
  x: number;
  y: number;
  rotation: number;
  mirror: boolean;
  value?: string;
}

export interface BlockFramePlan {
  blockId: string;
  title: string;
  rect: { x: number; y: number; width: number; height: number };
  titleText: { text: string; x: number; y: number };
}

export interface SchematicPlacementPlan {
  components: PlacedComponentPlan[];
  blockFrames: BlockFramePlan[];
}

export interface ComponentLiveGeometry {
  ref: string;
  primitiveId: string;
  pins: SourcePinGeometryItem[];
}

export interface PlannedWireOp {
  ref: string;
  pinNumber: string;
  netName: string;
  line: number[];
}

export interface PlannedNetFlagOp {
  net: string;
  type: 'Power' | 'Ground';
  x: number;
  y: number;
}

export interface PlannedNetLabelOp {
  net: string;
  x: number;
  y: number;
}

export interface PlannedNoConnectOp {
  ref: string;
  pinNumber: string;
  primitiveId: string;
  pinId: string;
}

export interface SchematicConnectionPlan {
  wires: PlannedWireOp[];
  netFlags: PlannedNetFlagOp[];
  netLabels: PlannedNetLabelOp[];
  noConnects: PlannedNoConnectOp[];
}

function snap10(v: number): number {
  return snapToGrid(v, SCH_GRID);
}

function estimatePartFootprintSch(part: LockedPart | undefined): {
  halfW: number;
  halfH: number;
} {
  if (!part || part.pins.length === 0) {
    return { halfW: 30, halfH: 20 };
  }
  let maxX = 20;
  let maxY = 10;
  for (const pin of part.pins) {
    if (pin.offsetSchUnits) {
      maxX = Math.max(maxX, Math.abs(pin.offsetSchUnits.x));
      maxY = Math.max(maxY, Math.abs(pin.offsetSchUnits.y));
    }
  }
  return {
    halfW: snap10(maxX + 10),
    halfH: snap10(maxY + 10),
  };
}

function clampBoxInsideSafeBounds(box: BBox2D): boolean {
  return (
    box.minX >= SAFE_A4_BOUNDS.minX &&
    box.maxX <= SAFE_A4_BOUNDS.maxX &&
    box.minY >= SAFE_A4_BOUNDS.minY &&
    box.maxY <= SAFE_A4_BOUNDS.maxY
  );
}

/**
 * Compute deterministic non-overlapping A4 schematic placements for every component
 * and functional block in `circuitIR`.
 */
export function planSchematicPlacement(
  circuitIR: CircuitIR,
  bomLock: BomLock,
  options?: { spacingScale?: number },
): SchematicPlacementPlan {
  const scale = options?.spacingScale ?? 1;
  const partMap = new Map(bomLock.parts.map((p) => [p.partKey, p]));

  const blocks = circuitIR.blocks;
  const numBlocks = blocks.length;
  if (numBlocks === 0) {
    throw new CompilerError(
      'SCH_PLACEMENT_FAILED',
      'CircuitIR contains zero functional blocks for schematic placement',
    );
  }

  const compsByBlock = new Map<string, CircuitIR['components']>();
  for (const b of blocks) {
    compsByBlock.set(b.id, []);
  }
  for (const c of circuitIR.components) {
    const bucket = compsByBlock.get(c.blockId);
    if (!bucket) {
      throw new CompilerError(
        'SCH_PLACEMENT_FAILED',
        `Component "${c.ref}" references unknown block "${c.blockId}"`,
        { ref: c.ref, blockId: c.blockId },
      );
    }
    bucket.push(c);
  }

  const blockGapX = snap10(Math.max(30, 50 * scale));
  const rowGapY = snap10(Math.max(40, 50 * scale));
  const framePadX = snap10(Math.max(50, 70 * scale));
  const framePadBottom = snap10(Math.max(30, 40 * scale));
  const framePadTop = snap10(Math.max(30, 30 * scale));

  // Measure each block's vertical stack first
  const blockSpecs = blocks.map((block) => {
    const comps = compsByBlock.get(block.id) ?? [];
    let maxHalfW = 40;
    let totalStackH = 0;
    const itemSizes = comps.map((c) => {
      const sz = estimatePartFootprintSch(partMap.get(c.partKey));
      maxHalfW = Math.max(maxHalfW, sz.halfW);
      totalStackH += sz.halfH * 2;
      return sz;
    });
    if (comps.length > 1) {
      totalStackH += rowGapY * (comps.length - 1);
    }
    const rectW = snap10(maxHalfW * 2 + framePadX * 2);
    const rectH = snap10(totalStackH + framePadBottom + framePadTop);
    return { block, comps, itemSizes, maxHalfW, rectW, rectH, totalStackH };
  });

  const totalWidthNeeded =
    blockSpecs.reduce((acc, b) => acc + b.rectW, 0) +
    blockGapX * Math.max(0, blockSpecs.length - 1);

  const availW = SAFE_A4_BOUNDS.maxX - SAFE_A4_BOUNDS.minX;
  const availH = SAFE_A4_BOUNDS.maxY - SAFE_A4_BOUNDS.minY;

  const maxNeededH = Math.max(...blockSpecs.map((b) => b.rectH + 20));
  if (totalWidthNeeded > availW || maxNeededH > availH) {
    throw new CompilerError(
      'SCH_PLACEMENT_FAILED',
      `Schematic layout (${totalWidthNeeded}x${maxNeededH}) exceeds safe A4 sheet bounds (${availW}x${availH})`,
      { totalWidthNeeded, maxNeededH, availW, availH, scale },
    );
  }

  const components: PlacedComponentPlan[] = [];
  const blockFrames: BlockFramePlan[] = [];

  let cursorX = snap10(
    SAFE_A4_BOUNDS.minX + Math.floor((availW - totalWidthNeeded) / 2),
  );
  const topAnchorY = SAFE_A4_BOUNDS.maxY - 30;

  for (const bSpec of blockSpecs) {
    const rectX = snap10(cursorX);
    const rectY = snap10(topAnchorY - bSpec.rectH);
    const centerX = snap10(rectX + bSpec.rectW / 2);

    let compTopY = snap10(topAnchorY - framePadTop);
    for (let i = 0; i < bSpec.comps.length; i++) {
      const comp = bSpec.comps[i]!;
      const sz = bSpec.itemSizes[i]!;
      const compY = snap10(compTopY - sz.halfH);
      const compBox: BBox2D = {
        minX: centerX - sz.halfW,
        minY: compY - sz.halfH,
        maxX: centerX + sz.halfW,
        maxY: compY + sz.halfH,
      };
      if (!clampBoxInsideSafeBounds(compBox)) {
        throw new CompilerError(
          'SCH_PLACEMENT_FAILED',
          `Component "${comp.ref}" placement exceeds safe A4 bounds`,
          { ref: comp.ref, compBox },
        );
      }
      components.push({
        ref: comp.ref,
        partKey: comp.partKey,
        blockId: comp.blockId,
        x: centerX,
        y: compY,
        rotation: 0,
        mirror: false,
        ...(comp.value ? { value: comp.value } : {}),
      });
      compTopY = snap10(compY - sz.halfH - rowGapY);
    }

    blockFrames.push({
      blockId: bSpec.block.id,
      title: bSpec.block.name,
      rect: {
        x: rectX,
        y: rectY,
        width: bSpec.rectW,
        height: bSpec.rectH,
      },
      titleText: {
        text: bSpec.block.name,
        x: snap10(rectX + 10),
        y: snap10(rectY + bSpec.rectH + 10),
      },
    });

    cursorX = snap10(cursorX + bSpec.rectW + blockGapX);
  }

  return { components, blockFrames };
}

interface PlacedSeg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  netName: string;
}

function linePointsToSegments(line: readonly number[], netName: string): PlacedSeg[] {
  const segs: PlacedSeg[] = [];
  for (let i = 0; i + 3 < line.length; i += 2) {
    const ax = line[i]!;
    const ay = line[i + 1]!;
    const bx = line[i + 2]!;
    const by = line[i + 3]!;
    if (Math.hypot(bx - ax, by - ay) > 1e-6) {
      segs.push({ ax, ay, bx, by, netName });
    }
  }
  return segs;
}

function pointOnSegment(px: number, py: number, s: PlacedSeg): boolean {
  if (Math.abs(s.ax - s.bx) < 1e-6 && Math.abs(px - s.ax) < 1e-6) {
    return py >= Math.min(s.ay, s.by) - 1e-6 && py <= Math.max(s.ay, s.by) + 1e-6;
  }
  if (Math.abs(s.ay - s.by) < 1e-6 && Math.abs(py - s.ay) < 1e-6) {
    return px >= Math.min(s.ax, s.bx) - 1e-6 && px <= Math.max(s.ax, s.bx) + 1e-6;
  }
  return false;
}

function segmentsCollide(a: PlacedSeg, b: PlacedSeg): boolean {
  if (
    !segmentsIntersect(
      { x: a.ax, y: a.ay },
      { x: a.bx, y: a.by },
      { x: b.ax, y: b.ay },
      { x: b.bx, y: b.by },
    )
  ) {
    return false;
  }
  return true;
}

function expandBBox(b: BBox2D, pad: number): BBox2D {
  return {
    minX: b.minX - pad,
    minY: b.minY - pad,
    maxX: b.maxX + pad,
    maxY: b.maxY + pad,
  };
}

function getNetFlagBox(type: 'Power' | 'Ground', x: number, y: number): BBox2D {
  if (type === 'Power') {
    return { minX: x - 12, minY: y, maxX: x + 12, maxY: y + 18 };
  }
  return { minX: x - 14, minY: y - 22, maxX: x + 14, maxY: y };
}

function getNetLabelBox(net: string, x: number, y: number): BBox2D {
  const estWidth = Math.max(8, net.length * 4);
  return { minX: x, minY: y - 5, maxX: x + estWidth + 2, maxY: y + 5 };
}

function outwardVector(side: string): { dx: number; dy: number } {
  const norm = side.toLowerCase();
  if (norm === 'left') return { dx: -1, dy: 0 };
  if (norm === 'right') return { dx: 1, dy: 0 };
  if (norm === 'top') return { dx: 0, dy: 1 };
  if (norm === 'bottom') return { dx: 0, dy: -1 };
  return { dx: -1, dy: 0 };
}

/**
 * Generate non-crossing orthogonal stub wires, NetFlags, NetLabels, and No-Connects
 * directly from live pin hotspots reported by `SCH_SourcePin.getGeometry`.
 */
export function planPinConnections(
  circuitIR: CircuitIR,
  liveComponents: readonly ComponentLiveGeometry[],
  initialOccupiedBoxes: readonly BBox2D[] = [],
): SchematicConnectionPlan {
  const pinMap = new Map<
    string,
    { primitiveId: string; pin: SourcePinGeometryItem }
  >();
  const bodyBoxes: BBox2D[] = [];
  const seenBodies = new Set<string>();

  for (const comp of liveComponents) {
    for (const pin of comp.pins) {
      pinMap.set(`${comp.ref}.${pin.pinNumber}`, {
        primitiveId: comp.primitiveId,
        pin,
      });
      const bKey = `${comp.ref}:${pin.bodyBBox.minX},${pin.bodyBBox.minY},${pin.bodyBBox.maxX},${pin.bodyBBox.maxY}`;
      if (!seenBodies.has(bKey)) {
        seenBodies.add(bKey);
        bodyBoxes.push(pin.bodyBBox);
      }
    }
  }

  const wires: PlannedWireOp[] = [];
  const netFlags: PlannedNetFlagOp[] = [];
  const netLabels: PlannedNetLabelOp[] = [];
  const noConnects: PlannedNoConnectOp[] = [];

  const occupiedSegs: PlacedSeg[] = [];
  const occupiedTerminalBoxes: BBox2D[] = [...initialOccupiedBoxes];

  // Reserve a short exit corridor box outside every pin so sibling wires/flags never block neighbors
  const pinCorridors: Array<{ ownerKey: string; box: BBox2D }> = [];
  for (const comp of liveComponents) {
    for (const p of comp.pins) {
      const px = Math.round(p.x);
      const py = Math.round(p.y);
      const { dx, dy } = outwardVector(p.side);
      const ex = px + dx * 15;
      const ey = py + dy * 15;
      pinCorridors.push({
        ownerKey: `${comp.ref}.${p.pinNumber}`,
        box: {
          minX: Math.min(px, ex) - 1,
          minY: Math.min(py, ey) - 1,
          maxX: Math.max(px, ex) + 1,
          maxY: Math.max(py, ey) + 1,
        },
      });
    }
  }

  // Process No-Connect pins first
  const ncPinKeys = new Set<string>();
  for (const nc of circuitIR.noConnect) {
    const key = `${nc.ref}.${nc.pin}`;
    const entry = pinMap.get(key);
    if (!entry) {
      throw new CompilerError(
        'SCH_PIN_NOT_FOUND',
        `No-Connect pin "${key}" not found in live SCH_SourcePin geometry`,
        { ref: nc.ref, pin: nc.pin },
      );
    }
    ncPinKeys.add(key);
    noConnects.push({
      ref: nc.ref,
      pinNumber: nc.pin,
      primitiveId: entry.primitiveId,
      pinId: entry.pin.pinId,
    });
  }

  // Group net endpoints to wire cleanly
  interface PinWorkItem {
    ref: string;
    pinNumber: string;
    netName: string;
    netKind: 'power' | 'ground' | 'signal';
    pin: SourcePinGeometryItem;
  }

  const workItems: PinWorkItem[] = [];
  for (const net of circuitIR.nets) {
    for (const ep of net.connections) {
      const key = `${ep.ref}.${ep.pin}`;
      const entry = pinMap.get(key);
      if (!entry) {
        throw new CompilerError(
          'SCH_PIN_NOT_FOUND',
          `Connected pin "${key}" (net "${net.name}") not found in live SCH_SourcePin geometry`,
          { ref: ep.ref, pin: ep.pin, net: net.name },
        );
      }
      workItems.push({
        ref: ep.ref,
        pinNumber: ep.pin,
        netName: net.name,
        netKind: net.kind,
        pin: entry.pin,
      });
    }
  }

  // Sort pins cleanly: signal pins with straight left/right stubs first, then top-most & bottom-most power/ground pins
  workItems.sort((a, b) => {
    const aIsSig = a.netKind === 'signal' ? 0 : 1;
    const bIsSig = b.netKind === 'signal' ? 0 : 1;
    if (aIsSig !== bIsSig) return aIsSig - bIsSig;
    const midY = (a.pin.bodyBBox.minY + a.pin.bodyBBox.maxY) / 2;
    const aDistEdge = Math.abs(a.pin.y - midY);
    const bDistEdge = Math.abs(b.pin.y - midY);
    return bDistEdge - aDistEdge;
  });

  const wiredKeys = new Set<string>();

  // Reserve short clearance zones around unused pins / NC pins so neighbor stubs don't collide
  for (const item of workItems) {
    const px = Math.round(item.pin.x);
    const py = Math.round(item.pin.y);
    const { dx, dy } = outwardVector(item.pin.side);
    const isSignal = item.netKind === 'signal';
    const flagType: 'Power' | 'Ground' =
      item.netKind === 'ground' ? 'Ground' : 'Power';
    const estW = Math.max(8, item.netName.length * 4);
    const minLeftSigStub = Math.ceil((estW + 20) / 10) * 10;
    const ownerKey = `${item.ref}.${item.pinNumber}`;

    const unwiredSameSide = workItems.filter(
      (u) =>
        u.ref === item.ref &&
        `${u.ref}.${u.pinNumber}` !== ownerKey &&
        !wiredKeys.has(`${u.ref}.${u.pinNumber}`) &&
        u.pin.side === item.pin.side,
    );
    const hasUnwiredBelow = unwiredSameSide.some((u) => Math.round(u.pin.y) < py);
    const hasUnwiredAbove = unwiredSameSide.some((u) => Math.round(u.pin.y) > py);

    // Protect unwired same-side sibling pins' outward exit lanes from flags or perpendicular wires
    const unwiredExitRays: BBox2D[] = unwiredSameSide.map((u) => {
      const ux = Math.round(u.pin.x);
      const uy = Math.round(u.pin.y);
      const { dx: udx, dy: udy } = outwardVector(u.pin.side);
      if (udx !== 0) {
        return {
          minX: Math.min(ux, ux + udx * 140),
          minY: uy - 2,
          maxX: Math.max(ux, ux + udx * 140),
          maxY: uy + 2,
        };
      }
      return {
        minX: ux - 2,
        minY: Math.min(uy, uy + udy * 80),
        maxX: ux + 2,
        maxY: Math.max(uy, uy + udy * 80),
      };
    });

    // Generate candidate L-shaped / straight orthogonal paths sorted from shortest/cleanest outward
    const candidates: Array<{ line: number[]; tx: number; ty: number }> = [];

    if (dx !== 0) {
      const centerBodyY = (item.pin.bodyBBox.minY + item.pin.bodyBBox.maxY) / 2;
      const preferUp =
        item.netKind === 'power' ||
        (item.netKind === 'signal' && py >= centerBodyY);
      const yOffsets =
        item.netKind === 'signal'
          ? [0, preferUp ? 20 : -20, preferUp ? 30 : -30, -20, 20, 40, -40]
          : item.netKind === 'ground'
            ? hasUnwiredBelow
              ? [30, 40, 50, 60, 80, 0, -20, -30, -40, 20, -60, -80]
              : [0, -20, -30, -40, 20, 30, 40, 50, -60, 60, -80, 80]
            : hasUnwiredAbove
              ? [-30, -40, -50, -60, -80, 0, 20, 30, 40, -20, 60, 80]
              : [0, 20, 30, 40, -20, -30, -40, 60, -60, 80, -80];

      const xSteps =
        dx < 0 && isSignal
          ? [
              minLeftSigStub,
              minLeftSigStub + 20,
              minLeftSigStub + 40,
              minLeftSigStub + 60,
              minLeftSigStub + 80,
            ]
          : [30, 50, 70, 90, 110, 130, 150];

      for (const yOff of yOffsets) {
        for (const xLen of xSteps) {
          const ex = Math.round(px + dx * xLen);
          const ey = Math.round(py + yOff);
          if (yOff === 0) {
            candidates.push({ line: [px, py, ex, py], tx: ex, ty: py });
          } else {
            candidates.push({
              line: [px, py, ex, py, ex, ey],
              tx: ex,
              ty: ey,
            });
          }
        }
      }
    } else {
      const ySteps = [20, 40, 60, 80];
      const xOffsets = [0, 30, -30, 60, -60, 90, -90];
      for (const xOff of xOffsets) {
        for (const yLen of ySteps) {
          const ex = Math.round(px + xOff);
          const ey = Math.round(py + dy * yLen);
          if (xOff === 0) {
            candidates.push({ line: [px, py, px, ey], tx: px, ty: ey });
          } else {
            candidates.push({
              line: [px, py, px, ey, ex, ey],
              tx: ex,
              ty: ey,
            });
          }
        }
      }
    }

    let chosen: {
      line: number[];
      tx: number;
      ty: number;
      segs: PlacedSeg[];
      tBox: BBox2D;
    } | null = null;

    for (const cand of candidates) {
      const tBox = isSignal
        ? getNetLabelBox(item.netName, cand.tx, cand.ty)
        : getNetFlagBox(flagType, cand.tx, cand.ty);

      if (!clampBoxInsideSafeBounds(tBox)) {
        continue;
      }

      const segs = linePointsToSegments(cand.line, item.netName);
      if (segs.length === 0) continue;

      let ok = true;
      for (const seg of segs) {
        // Check endpoints inside safe bounds
        if (
          seg.ax < SAFE_A4_BOUNDS.minX ||
          seg.ax > SAFE_A4_BOUNDS.maxX ||
          seg.ay < SAFE_A4_BOUNDS.minY ||
          seg.ay > SAFE_A4_BOUNDS.maxY ||
          seg.bx < SAFE_A4_BOUNDS.minX ||
          seg.bx > SAFE_A4_BOUNDS.maxX ||
          seg.by < SAFE_A4_BOUNDS.minY ||
          seg.by > SAFE_A4_BOUNDS.maxY
        ) {
          ok = false;
          break;
        }
        // Check against all symbol body boxes (no wire crossing bodies!)
        for (const bBox of bodyBoxes) {
          if (
            segmentIntersectsBBoxInterior(
              { x: seg.ax, y: seg.ay },
              { x: seg.bx, y: seg.by },
              bBox,
              0.25,
            )
          ) {
            ok = false;
            break;
          }
        }
        if (!ok) break;

        // Do not cross another pin's exit corridor
        for (const pc of pinCorridors) {
          if (pc.ownerKey === ownerKey) continue;
          if (
            segmentIntersectsBBoxInterior(
              { x: seg.ax, y: seg.ay },
              { x: seg.bx, y: seg.by },
              pc.box,
              0.25,
            )
          ) {
            ok = false;
            break;
          }
        }
        if (!ok) break;

        // Check against existing segments
        for (const ex of occupiedSegs) {
          if (segmentsCollide(seg, ex)) {
            ok = false;
            break;
          }
        }
        if (!ok) break;

        // Ensure wire doesn't run right through an existing label/flag box
        for (const tb of occupiedTerminalBoxes) {
          if (
            segmentIntersectsBBoxInterior(
              { x: seg.ax, y: seg.ay },
              { x: seg.bx, y: seg.by },
              tb,
              0.25,
            ) ||
            pointOnSegment(tb.minX, tb.minY, seg)
          ) {
            ok = false;
            break;
          }
        }
        if (!ok) break;

        // Avoid crossing outward exit lanes of unwired same-side sibling pins
        for (const ray of unwiredExitRays) {
          if (
            segmentIntersectsBBoxInterior(
              { x: seg.ax, y: seg.ay },
              { x: seg.bx, y: seg.by },
              ray,
              0.25,
            )
          ) {
            ok = false;
            break;
          }
        }
        if (!ok) break;
      }
      if (!ok) continue;

      // Avoid placing terminal boxes across unwired same-side sibling pin exit lanes
      for (const ray of unwiredExitRays) {
        if (bboxesOverlap(tBox, ray)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      // Check terminal box against component bodies, other pin corridors, existing terminal boxes, and existing wires
      for (const bBox of bodyBoxes) {
        if (bboxesOverlap(tBox, expandBBox(bBox, 1))) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      for (const pc of pinCorridors) {
        if (pc.ownerKey === ownerKey) continue;
        if (bboxesOverlap(tBox, pc.box)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      for (const tb of occupiedTerminalBoxes) {
        if (bboxesOverlap(tBox, expandBBox(tb, 1))) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      for (const ex of occupiedSegs) {
        if (
          segmentIntersectsBBoxInterior(
            { x: ex.ax, y: ex.ay },
            { x: ex.bx, y: ex.by },
            tBox,
            0.25,
          )
        ) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      chosen = { ...cand, segs, tBox };
      break;
    }

    if (!chosen) {
      throw new CompilerError(
        'SCH_WIRING_FAILED',
        `Unable to find collision-free stub route for ${item.ref}.${item.pinNumber} (${item.netName})`,
        { ref: item.ref, pin: item.pinNumber, net: item.netName, px, py },
      );
    }

    occupiedSegs.push(...chosen.segs);
    occupiedTerminalBoxes.push(chosen.tBox);
    wiredKeys.add(ownerKey);

    wires.push({
      ref: item.ref,
      pinNumber: item.pinNumber,
      netName: item.netName,
      line: chosen.line,
    });
    if (isSignal) {
      netLabels.push({ net: item.netName, x: chosen.tx, y: chosen.ty });
    } else {
      netFlags.push({
        net: item.netName,
        type: flagType,
        x: chosen.tx,
        y: chosen.ty,
      });
    }
  }

  return { wires, netFlags, netLabels, noConnects };
}
