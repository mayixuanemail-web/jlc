import { V1_MAX_COMPONENTS, V1_MAX_LAYERS } from './guardrails.js';
import type { BomLock, LockedPart } from './schemas/bom-lock.js';
import type { CircuitIR, DesignIntentRule } from './schemas/circuit-ir.js';
import type { PcbIR } from './schemas/pcb-ir.js';

export interface ValidationIssue {
  code: string;
  message: string;
  path?: string;
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
}

function validateIntentRules(
  intents: DesignIntentRule[],
  componentParts: Map<string, LockedPart>,
  netSet: Set<string>,
  issues: ValidationIssue[],
): void {
  const checkRef = (ref: string, path: string): LockedPart | undefined => {
    const part = componentParts.get(ref);
    if (!part) {
      issues.push({
        code: 'UNKNOWN_INTENT_REF',
        path,
        message: `Intent references unknown component "${ref}"`,
      });
    }
    return part;
  };

  const checkNet = (net: string, path: string): void => {
    if (!netSet.has(net)) {
      issues.push({
        code: 'UNKNOWN_INTENT_NET',
        path,
        message: `Intent references unknown net "${net}"`,
      });
    }
  };

  const checkPin = (part: LockedPart | undefined, ref: string, pin: string, path: string): void => {
    if (!part) return;
    if (!part.pins.some((p) => p.number === pin)) {
      issues.push({
        code: 'HALLUCINATED_INTENT_PIN',
        path,
        message: `Intent references non-existent pin "${pin}" on "${ref}" (${part.lcscId})`,
      });
    }
  };

  for (let i = 0; i < intents.length; i++) {
    const rule = intents[i];
    if (!rule) continue;
    const basePath = `intents[${i}]`;

    switch (rule.kind) {
      case 'polarity': {
        const part = checkRef(rule.ref, `${basePath}.ref`);
        checkPin(part, rule.ref, rule.positivePin, `${basePath}.positivePin`);
        checkPin(part, rule.ref, rule.negativePin, `${basePath}.negativePin`);
        break;
      }
      case 'decoupling': {
        checkRef(rule.targetRef, `${basePath}.targetRef`);
        checkNet(rule.powerNet, `${basePath}.powerNet`);
        checkNet(rule.groundNet, `${basePath}.groundNet`);
        for (const capRef of rule.capRefs) {
          checkRef(capRef, `${basePath}.capRefs`);
        }
        break;
      }
      case 'usbc_cc_pulldown': {
        const conn = checkRef(rule.connectorRef, `${basePath}.connectorRef`);
        for (const pin of rule.ccPins) {
          checkPin(conn, rule.connectorRef, pin, `${basePath}.ccPins`);
        }
        for (const rRef of rule.resistorRefs) {
          checkRef(rRef, `${basePath}.resistorRefs`);
        }
        break;
      }
      case 'led_current_limit': {
        checkRef(rule.ledRef, `${basePath}.ledRef`);
        checkRef(rule.resistorRef, `${basePath}.resistorRef`);
        checkNet(rule.supplyNet, `${basePath}.supplyNet`);
        break;
      }
      case 'voltage_divider': {
        checkRef(rule.topRef, `${basePath}.topRef`);
        checkRef(rule.bottomRef, `${basePath}.bottomRef`);
        checkNet(rule.inputNet, `${basePath}.inputNet`);
        checkNet(rule.midNet, `${basePath}.midNet`);
        checkNet(rule.groundNet, `${basePath}.groundNet`);
        break;
      }
    }
  }
}

/** Validate a CircuitIR against a frozen BomLock (zero hallucinated pins or unknown parts). */
export function validateCircuitAgainstBom(
  circuit: CircuitIR,
  bom: BomLock,
): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (circuit.components.length > V1_MAX_COMPONENTS) {
    issues.push({
      code: 'CIRCUIT_TOO_MANY_COMPONENTS',
      path: 'components',
      message: `Circuit has ${circuit.components.length} components, exceeding V1 limit of ${V1_MAX_COMPONENTS}`,
    });
  }

  const blockIds = new Set(circuit.blocks.map((b) => b.id));
  const bomByKey = new Map<string, LockedPart>();
  for (const part of bom.parts) {
    bomByKey.set(part.partKey, part);
  }

  const componentParts = new Map<string, LockedPart>();
  const seenRefs = new Set<string>();

  for (let i = 0; i < circuit.components.length; i++) {
    const comp = circuit.components[i];
    if (!comp) continue;

    if (seenRefs.has(comp.ref)) {
      issues.push({
        code: 'DUPLICATE_REF',
        path: `components[${i}].ref`,
        message: `Duplicate component reference designator "${comp.ref}"`,
      });
    } else {
      seenRefs.add(comp.ref);
    }

    if (!blockIds.has(comp.blockId)) {
      issues.push({
        code: 'UNKNOWN_BLOCK_ID',
        path: `components[${i}].blockId`,
        message: `Component "${comp.ref}" references unknown blockId "${comp.blockId}"`,
      });
    }

    const part = bomByKey.get(comp.partKey);
    if (!part) {
      issues.push({
        code: 'UNKNOWN_PART_KEY',
        path: `components[${i}].partKey`,
        message: `Component "${comp.ref}" references unknown BOM partKey "${comp.partKey}"`,
      });
    } else if (!componentParts.has(comp.ref)) {
      componentParts.set(comp.ref, part);
    }
  }

  const pinToNet = new Map<string, string>();
  const netSet = new Set<string>();

  for (let i = 0; i < circuit.nets.length; i++) {
    const net = circuit.nets[i];
    if (!net) continue;

    if (netSet.has(net.name)) {
      issues.push({
        code: 'DUPLICATE_NET_NAME',
        path: `nets[${i}].name`,
        message: `Duplicate net name "${net.name}"`,
      });
    } else {
      netSet.add(net.name);
    }

    for (let j = 0; j < net.connections.length; j++) {
      const ep = net.connections[j];
      if (!ep) continue;
      const epPath = `nets[${i}].connections[${j}]`;

      if (!seenRefs.has(ep.ref)) {
        issues.push({
          code: 'UNKNOWN_NET_COMPONENT',
          path: `${epPath}.ref`,
          message: `Net "${net.name}" references unknown component "${ep.ref}"`,
        });
        continue;
      }

      const part = componentParts.get(ep.ref);
      if (part && !part.pins.some((p) => p.number === ep.pin)) {
        issues.push({
          code: 'HALLUCINATED_PIN',
          path: `${epPath}.pin`,
          message: `Pin "${ep.pin}" does not exist on component "${ep.ref}" (locked part "${part.partKey}" / ${part.lcscId})`,
        });
        continue;
      }

      const pinKey = `${ep.ref}.${ep.pin}`;
      const existingNet = pinToNet.get(pinKey);
      if (existingNet !== undefined) {
        if (existingNet !== net.name) {
          issues.push({
            code: 'PIN_MULTI_NET',
            path: epPath,
            message: `Pin "${pinKey}" is connected to multiple nets ("${existingNet}" and "${net.name}")`,
          });
        } else {
          issues.push({
            code: 'DUPLICATE_NET_ENDPOINT',
            path: epPath,
            message: `Pin "${pinKey}" is listed multiple times in net "${net.name}"`,
          });
        }
      } else {
        pinToNet.set(pinKey, net.name);
      }
    }
  }

  for (let i = 0; i < circuit.noConnect.length; i++) {
    const nc = circuit.noConnect[i];
    if (!nc) continue;
    const ncPath = `noConnect[${i}]`;

    if (!seenRefs.has(nc.ref)) {
      issues.push({
        code: 'UNKNOWN_NC_COMPONENT',
        path: `${ncPath}.ref`,
        message: `noConnect references unknown component "${nc.ref}"`,
      });
      continue;
    }

    const part = componentParts.get(nc.ref);
    if (part && !part.pins.some((p) => p.number === nc.pin)) {
      issues.push({
        code: 'HALLUCINATED_NC_PIN',
        path: `${ncPath}.pin`,
        message: `noConnect references non-existent pin "${nc.pin}" on "${nc.ref}" (${part.lcscId})`,
      });
      continue;
    }

    const pinKey = `${nc.ref}.${nc.pin}`;
    const connectedNet = pinToNet.get(pinKey);
    if (connectedNet !== undefined) {
      issues.push({
        code: 'NC_PIN_CONNECTED',
        path: ncPath,
        message: `Pin "${pinKey}" is marked noConnect but is connected to net "${connectedNet}"`,
      });
    }
  }

  validateIntentRules(circuit.intents, componentParts, netSet, issues);

  return {
    ok: issues.length === 0,
    issues,
  };
}

/** Validate a PcbIR against its upstream CircuitIR (layers, refs, placement DAG, nets). */
export function validatePcbAgainstCircuit(
  pcb: PcbIR,
  circuit: CircuitIR,
): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (pcb.board.layers !== V1_MAX_LAYERS) {
    issues.push({
      code: 'INVALID_PCB_LAYERS',
      path: 'board.layers',
      message: `V1 PCB must have ${V1_MAX_LAYERS} layers, got ${pcb.board.layers}`,
    });
  }

  const circuitRefs = new Set(circuit.components.map((c) => c.ref));
  const circuitNets = new Set(circuit.nets.map((n) => n.name));
  const placedRefs = new Set<string>();
  const relativeParents = new Map<string, string>();

  for (let i = 0; i < pcb.placements.length; i++) {
    const rule = pcb.placements[i];
    if (!rule) continue;

    if (!circuitRefs.has(rule.ref)) {
      issues.push({
        code: 'UNKNOWN_PCB_COMPONENT',
        path: `placements[${i}].ref`,
        message: `Placement references unknown circuit component "${rule.ref}"`,
      });
    }

    if (placedRefs.has(rule.ref)) {
      issues.push({
        code: 'DUPLICATE_PLACEMENT',
        path: `placements[${i}].ref`,
        message: `Duplicate placement rule for component "${rule.ref}"`,
      });
    } else {
      placedRefs.add(rule.ref);
    }

    if (rule.strategy === 'near_component') {
      if (!circuitRefs.has(rule.anchorRef)) {
        issues.push({
          code: 'UNKNOWN_ANCHOR_REF',
          path: `placements[${i}].anchorRef`,
          message: `Relative placement for "${rule.ref}" references unknown anchor component "${rule.anchorRef}"`,
        });
      }
      if (!relativeParents.has(rule.ref)) {
        relativeParents.set(rule.ref, rule.anchorRef);
      }
    }
  }

  for (let i = 0; i < pcb.placements.length; i++) {
    const rule = pcb.placements[i];
    if (!rule || rule.strategy !== 'near_component') continue;
    if (circuitRefs.has(rule.anchorRef) && !placedRefs.has(rule.anchorRef)) {
      issues.push({
        code: 'UNPLACED_ANCHOR_REF',
        path: `placements[${i}].anchorRef`,
        message: `Relative placement for "${rule.ref}" anchors to "${rule.anchorRef}", which has no placement rule`,
      });
    }
  }

  // Detect cycles in near_component dependency graph via DFS
  const visitState = new Map<string, 'visiting' | 'visited'>();
  const reportedCycleNodes = new Set<string>();

  const dfs = (node: string, stack: string[]): void => {
    const state = visitState.get(node);
    if (state === 'visited') return;
    if (state === 'visiting') {
      const cycleStart = stack.indexOf(node);
      const cyclePath = [...stack.slice(Math.max(0, cycleStart)), node].join(' -> ');
      if (!reportedCycleNodes.has(node)) {
        reportedCycleNodes.add(node);
        issues.push({
          code: 'PLACEMENT_CYCLE',
          path: 'placements',
          message: `Cyclic relative placement dependency detected: ${cyclePath}`,
        });
      }
      return;
    }

    visitState.set(node, 'visiting');
    const parent = relativeParents.get(node);
    if (parent !== undefined && placedRefs.has(parent)) {
      dfs(parent, [...stack, node]);
    }
    visitState.set(node, 'visited');
  };

  for (const ref of relativeParents.keys()) {
    if (!visitState.has(ref)) {
      dfs(ref, []);
    }
  }

  for (let i = 0; i < pcb.netClasses.length; i++) {
    const nc = pcb.netClasses[i];
    if (!nc) continue;
    for (let j = 0; j < nc.nets.length; j++) {
      const netName = nc.nets[j];
      if (netName !== undefined && !circuitNets.has(netName)) {
        issues.push({
          code: 'UNKNOWN_NETCLASS_NET',
          path: `netClasses[${i}].nets[${j}]`,
          message: `NetClass "${nc.name}" references unknown net "${netName}"`,
        });
      }
    }
  }

  for (let i = 0; i < pcb.pours.length; i++) {
    const pour = pcb.pours[i];
    if (!pour) continue;
    if (!circuitNets.has(pour.net)) {
      issues.push({
        code: 'UNKNOWN_POUR_NET',
        path: `pours[${i}].net`,
        message: `Copper pour on ${pour.layer} references unknown net "${pour.net}"`,
      });
    }
  }

  return {
    ok: issues.length === 0,
    issues,
  };
}
