import type { CircuitIR, GateIssue, GateResult, PinElectricalType } from '@jlc/ir';
import type { Eprj3Project } from '../model.js';

const POWER_NET_PATTERN =
  /^(GND|AGND|DGND|PGND|VSS|VEE|VCC|VDD|VBUS|VIN|VOUT|VBAT|\+?[0-9]+(\.[0-9]+)?V|[0-9]+V[0-9]*)$/i;

/** G2: Offline Electrical Rules Check (`E001`–`E008`, `W001`–`W003`). */
export function runErcGate(
  project: Eprj3Project,
  circuitIR?: CircuitIR,
  options: { checkPcbParity?: boolean } = {},
): GateResult {
  const start = performance.now();
  const issues: GateIssue[] = [];

  const schDesignators = new Map<string, string>();
  const aggNets = new Map<
    string,
    {
      autoNamed: boolean;
      pins: Array<{ ref: string; pin: string; electricalType: PinElectricalType; file: string }>;
      conflictingLabels: Set<string>;
      file: string;
    }
  >();

  for (const sheet of project.sheets) {
    for (const comp of sheet.components) {
      if (comp.kind !== 'normal') continue;

      if (comp.designator !== '') {
        if (schDesignators.has(comp.designator)) {
          issues.push({
            code: 'E004',
            severity: 'error',
            location: { file: sheet.filePath, ref: comp.designator, x: comp.x, y: comp.y },
            message: `Duplicate schematic designator '${comp.designator}'`,
          });
        } else {
          schDesignators.set(comp.designator, sheet.filePath);
        }
      }

      if (!comp.hasExplicitValueAttr && comp.value.trim() === '') {
        issues.push({
          code: 'W002',
          severity: 'warning',
          location: { file: sheet.filePath, ref: comp.designator || comp.id },
          message: `Component '${comp.designator || comp.id}' is missing explicit Value attribute`,
        });
      }

      for (const pin of comp.pins) {
        if (!pin.noConnect && !pin.netName) {
          issues.push({
            code: 'E001',
            severity: 'error',
            location: {
              file: sheet.filePath,
              ref: comp.designator || comp.id,
              pin: pin.pinNumber,
              x: pin.x,
              y: pin.y,
            },
            message: `Unconnected pin '${comp.designator || comp.id}.${pin.pinNumber}' (${pin.pinName}) without No-Connect marker`,
          });
        }
      }
    }

    for (const net of sheet.nets.values()) {
      let agg = aggNets.get(net.name);
      if (!agg) {
        agg = {
          autoNamed: net.autoNamed,
          pins: [],
          conflictingLabels: new Set<string>(),
          file: sheet.filePath,
        };
        aggNets.set(net.name, agg);
      }
      for (const p of net.pins) {
        agg.pins.push({ ...p, file: sheet.filePath });
      }
      for (const lbl of net.conflictingLabels) {
        agg.conflictingLabels.add(lbl);
      }
    }
  }

  for (const [netName, net] of aggNets.entries()) {
    if (net.conflictingLabels.size > 1) {
      issues.push({
        code: 'E007',
        severity: 'error',
        location: { file: net.file, net: netName },
        message: `Conflicting net names merged onto same electrical node: ${[...net.conflictingLabels].join(', ')}`,
      });
    }

    if (net.pins.length < 2) {
      issues.push({
        code: 'E002',
        severity: 'error',
        location: {
          file: net.file,
          net: netName,
          ref: net.pins[0]?.ref,
          pin: net.pins[0]?.pin,
        },
        message: `Single-pin dangling net '${netName}' has only ${net.pins.length} connected pin(s)`,
      });
    }

    const outputDrivers = net.pins.filter((p) => p.electricalType === 'output');
    if (outputDrivers.length >= 2) {
      issues.push({
        code: 'E008',
        severity: 'error',
        location: { file: net.file, net: netName },
        message: `Multiple declared output pins driving net '${netName}': ${outputDrivers.map((p) => `${p.ref}.${p.pin}`).join(', ')}`,
      });
    }

    if (net.autoNamed) {
      issues.push({
        code: 'W001',
        severity: 'warning',
        location: { file: net.file, net: netName },
        message: `Unnamed wire cluster assigned auto-net '${netName}'`,
        hint: 'Add explicit net label or NetFlag',
      });
    }

    for (const pin of net.pins) {
      if (pin.electricalType === 'power' && !POWER_NET_PATTERN.test(netName)) {
        issues.push({
          code: 'W003',
          severity: 'warning',
          location: { file: pin.file, net: netName, ref: pin.ref, pin: pin.pin },
          message: `Power pin '${pin.ref}.${pin.pin}' is connected to non-power-named net '${netName}'`,
        });
      }
    }
  }

  // Cross-check schematic vs PCB component parity when PCB exists and enabled
  if (options.checkPcbParity !== false && project.pcbs.length > 0) {
    const pcbDesignators = new Map<string, string>();
    for (const pcb of project.pcbs) {
      for (const comp of pcb.components) {
        if (comp.designator !== '') {
          pcbDesignators.set(comp.designator, pcb.filePath);
        }
      }
    }

    for (const [ref, file] of schDesignators.entries()) {
      if (!pcbDesignators.has(ref)) {
        issues.push({
          code: 'E005',
          severity: 'error',
          location: { file, ref },
          message: `Schematic component '${ref}' is missing from PCB`,
        });
      }
    }

    for (const [ref, file] of pcbDesignators.entries()) {
      if (!schDesignators.has(ref)) {
        issues.push({
          code: 'E006',
          severity: 'error',
          location: { file, ref },
          message: `PCB component '${ref}' is missing from schematic`,
        });
      }
    }
  }

  // Compare schematic netlist against CircuitIR when provided
  if (circuitIR) {
    const schPinToNet = new Map<string, string>();
    for (const [netName, net] of aggNets.entries()) {
      for (const p of net.pins) {
        schPinToNet.set(`${p.ref}.${p.pin}`, netName);
      }
    }
    const irPinToNet = new Map<string, string>();
    for (const net of circuitIR.nets) {
      for (const ep of net.connections) {
        const key = `${ep.ref}.${ep.pin}`;
        irPinToNet.set(key, net.name);
        const schNet = schPinToNet.get(key);
        if (schNet !== net.name) {
          issues.push({
            code: 'E003',
            severity: 'error',
            location: { net: net.name, ref: ep.ref, pin: ep.pin },
            message: `Intent mismatch for '${key}': CircuitIR expects net '${net.name}', schematic has '${schNet ?? 'UNCONNECTED'}'`,
          });
        }
      }
    }
    for (const [key, schNet] of schPinToNet.entries()) {
      if (!irPinToNet.has(key)) {
        const [ref, pin] = key.split('.');
        issues.push({
          code: 'E003',
          severity: 'error',
          location: { net: schNet, ref, pin },
          message: `Extra schematic connection '${key}' on net '${schNet}' not present in CircuitIR`,
        });
      }
    }
  }

  return {
    gateId: 'G2',
    gateName: 'Electrical Rules Check (ERC)',
    ok: !issues.some((i) => i.severity === 'error'),
    checkedAt: new Date().toISOString(),
    durationMs: Math.round((performance.now() - start) * 100) / 100,
    issues,
  };
}
