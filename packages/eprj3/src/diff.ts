import type { Eprj3Project } from './model.js';

export interface ComponentMoveDelta {
  ref: string;
  before: { x: number; y: number; angleOrRot: number; value?: string; layerId?: number };
  after: { x: number; y: number; angleOrRot: number; value?: string; layerId?: number };
}

export interface NetDelta {
  netName: string;
  addedPins: string[];
  removedPins: string[];
}

export interface Eprj3SemanticDiff {
  hasChanges: boolean;
  schematic: {
    addedComponents: string[];
    removedComponents: string[];
    modifiedComponents: ComponentMoveDelta[];
    addedNets: string[];
    removedNets: string[];
    modifiedNets: NetDelta[];
  };
  pcb: {
    addedComponents: string[];
    removedComponents: string[];
    modifiedComponents: ComponentMoveDelta[];
    addedNets: string[];
    removedNets: string[];
    modifiedNets: NetDelta[];
    trackCountDelta: number;
    viaCountDelta: number;
    pourCountDelta: number;
  };
}

function collectSchState(project: Eprj3Project): {
  comps: Map<string, { x: number; y: number; rot: number; value: string }>;
  nets: Map<string, Set<string>>;
} {
  const comps = new Map<string, { x: number; y: number; rot: number; value: string }>();
  const nets = new Map<string, Set<string>>();
  for (const sheet of project.sheets) {
    for (const c of sheet.components) {
      if (c.kind === 'normal' && c.designator !== '') {
        comps.set(c.designator, { x: c.x, y: c.y, rot: c.rotation, value: c.value });
      }
    }
    for (const net of sheet.nets.values()) {
      let set = nets.get(net.name);
      if (!set) {
        set = new Set<string>();
        nets.set(net.name, set);
      }
      for (const p of net.pins) {
        set.add(`${p.ref}.${p.pin}`);
      }
    }
  }
  return { comps, nets };
}

function collectPcbState(project: Eprj3Project): {
  comps: Map<string, { x: number; y: number; angle: number; layerId: number }>;
  nets: Map<string, Set<string>>;
  trackCount: number;
  viaCount: number;
  pourCount: number;
} {
  const comps = new Map<string, { x: number; y: number; angle: number; layerId: number }>();
  const nets = new Map<string, Set<string>>();
  let trackCount = 0;
  let viaCount = 0;
  let pourCount = 0;

  for (const pcb of project.pcbs) {
    for (const c of pcb.components) {
      if (c.designator !== '') {
        comps.set(c.designator, { x: c.x, y: c.y, angle: c.angle, layerId: c.layerId });
      }
    }
    for (const [netName, eps] of pcb.nets.entries()) {
      let set = nets.get(netName);
      if (!set) {
        set = new Set<string>();
        nets.set(netName, set);
      }
      for (const ep of eps) {
        set.add(`${ep.ref}.${ep.pin}`);
      }
    }
    trackCount += pcb.tracks.length;
    viaCount += pcb.vias.length;
    pourCount += pcb.pours.length;
  }
  return { comps, nets, trackCount, viaCount, pourCount };
}

function diffNetMaps(
  before: Map<string, Set<string>>,
  after: Map<string, Set<string>>,
): { addedNets: string[]; removedNets: string[]; modifiedNets: NetDelta[] } {
  const addedNets: string[] = [];
  const removedNets: string[] = [];
  const modifiedNets: NetDelta[] = [];

  for (const netName of [...before.keys()].sort()) {
    if (!after.has(netName)) {
      removedNets.push(netName);
    }
  }
  for (const netName of [...after.keys()].sort()) {
    const bPins = before.get(netName);
    const aPins = after.get(netName)!;
    if (!bPins) {
      addedNets.push(netName);
      continue;
    }
    const addedPins = [...aPins].filter((p) => !bPins.has(p)).sort();
    const removedPins = [...bPins].filter((p) => !aPins.has(p)).sort();
    if (addedPins.length > 0 || removedPins.length > 0) {
      modifiedNets.push({ netName, addedPins, removedPins });
    }
  }

  return { addedNets, removedNets, modifiedNets };
}

/** Compute semantic differences across schematic and PCB views between two `.eprj3` snapshots. */
export function diffEprj3Projects(
  before: Eprj3Project,
  after: Eprj3Project,
): Eprj3SemanticDiff {
  const schBefore = collectSchState(before);
  const schAfter = collectSchState(after);

  const schAdded: string[] = [];
  const schRemoved: string[] = [];
  const schModified: ComponentMoveDelta[] = [];

  for (const ref of [...schBefore.comps.keys()].sort()) {
    if (!schAfter.comps.has(ref)) schRemoved.push(ref);
  }
  for (const [ref, a] of [...schAfter.comps.entries()].sort((x, y) => x[0].localeCompare(y[0]))) {
    const b = schBefore.comps.get(ref);
    if (!b) {
      schAdded.push(ref);
      continue;
    }
    if (b.x !== a.x || b.y !== a.y || b.rot !== a.rot || b.value !== a.value) {
      schModified.push({
        ref,
        before: { x: b.x, y: b.y, angleOrRot: b.rot, value: b.value },
        after: { x: a.x, y: a.y, angleOrRot: a.rot, value: a.value },
      });
    }
  }
  const schNetDelta = diffNetMaps(schBefore.nets, schAfter.nets);

  const pcbBefore = collectPcbState(before);
  const pcbAfter = collectPcbState(after);

  const pcbAdded: string[] = [];
  const pcbRemoved: string[] = [];
  const pcbModified: ComponentMoveDelta[] = [];

  for (const ref of [...pcbBefore.comps.keys()].sort()) {
    if (!pcbAfter.comps.has(ref)) pcbRemoved.push(ref);
  }
  for (const [ref, a] of [...pcbAfter.comps.entries()].sort((x, y) => x[0].localeCompare(y[0]))) {
    const b = pcbBefore.comps.get(ref);
    if (!b) {
      pcbAdded.push(ref);
      continue;
    }
    if (b.x !== a.x || b.y !== a.y || b.angle !== a.angle || b.layerId !== a.layerId) {
      pcbModified.push({
        ref,
        before: { x: b.x, y: b.y, angleOrRot: b.angle, layerId: b.layerId },
        after: { x: a.x, y: a.y, angleOrRot: a.angle, layerId: a.layerId },
      });
    }
  }
  const pcbNetDelta = diffNetMaps(pcbBefore.nets, pcbAfter.nets);

  const trackCountDelta = pcbAfter.trackCount - pcbBefore.trackCount;
  const viaCountDelta = pcbAfter.viaCount - pcbBefore.viaCount;
  const pourCountDelta = pcbAfter.pourCount - pcbBefore.pourCount;

  const hasChanges =
    schAdded.length > 0 ||
    schRemoved.length > 0 ||
    schModified.length > 0 ||
    schNetDelta.addedNets.length > 0 ||
    schNetDelta.removedNets.length > 0 ||
    schNetDelta.modifiedNets.length > 0 ||
    pcbAdded.length > 0 ||
    pcbRemoved.length > 0 ||
    pcbModified.length > 0 ||
    pcbNetDelta.addedNets.length > 0 ||
    pcbNetDelta.removedNets.length > 0 ||
    pcbNetDelta.modifiedNets.length > 0 ||
    trackCountDelta !== 0 ||
    viaCountDelta !== 0 ||
    pourCountDelta !== 0;

  return {
    hasChanges,
    schematic: {
      addedComponents: schAdded,
      removedComponents: schRemoved,
      modifiedComponents: schModified,
      ...schNetDelta,
    },
    pcb: {
      addedComponents: pcbAdded,
      removedComponents: pcbRemoved,
      modifiedComponents: pcbModified,
      ...pcbNetDelta,
      trackCountDelta,
      viaCountDelta,
      pourCountDelta,
    },
  };
}
