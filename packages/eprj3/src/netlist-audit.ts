import type { CircuitIR, NetlistAudit, NetlistDiffEntry } from '@jlc/ir';
import type { Eprj3Project } from './model.js';

/** Perform 3-way (CircuitIR <-> Schematic <-> PCB) or 2-way (Schematic <-> PCB) per-pin netlist audit. */
export function auditNetlists(
  project: Eprj3Project,
  circuitIR?: CircuitIR,
  options: { includePcb?: boolean } = {},
): NetlistAudit {
  const includePcb = options.includePcb !== false;
  const schPinToNet = new Map<string, string>();
  for (const sheet of project.sheets) {
    for (const net of sheet.nets.values()) {
      for (const p of net.pins) {
        schPinToNet.set(`${p.ref}.${p.pin}`, net.name);
      }
    }
  }

  const pcbPinToNet = new Map<string, string>();
  if (includePcb) {
    for (const pcb of project.pcbs) {
      for (const pad of pcb.pads) {
        if (pad.netName !== '' && pad.designator !== '') {
          pcbPinToNet.set(`${pad.designator}.${pad.padNumber}`, pad.netName);
        }
      }
    }
  }

  const irPinToNet = new Map<string, string>();
  if (circuitIR) {
    for (const net of circuitIR.nets) {
      for (const ep of net.connections) {
        irPinToNet.set(`${ep.ref}.${ep.pin}`, net.name);
      }
    }
  }

  const allPins = new Set<string>([
    ...irPinToNet.keys(),
    ...schPinToNet.keys(),
    ...pcbPinToNet.keys(),
  ]);

  const diffs: NetlistDiffEntry[] = [];

  for (const endpoint of [...allPins].sort()) {
    const irNet = irPinToNet.get(endpoint);
    const schNet = schPinToNet.get(endpoint);
    const pcbNet = pcbPinToNet.get(endpoint);

    if (circuitIR) {
      if (irNet !== undefined) {
        if (schNet === undefined) {
          diffs.push({
            netName: irNet,
            endpoint,
            status: 'missing_in_sch',
            detail: `Expected '${endpoint}' on net '${irNet}' in schematic, but pin is unconnected/missing`,
          });
        } else if (schNet !== irNet) {
          diffs.push({
            netName: irNet,
            endpoint,
            status: 'mismatch',
            detail: `Pin '${endpoint}' expected on '${irNet}' (IR), but wired to '${schNet}' in schematic`,
          });
        }

        if (includePcb) {
          if (pcbNet === undefined) {
            diffs.push({
              netName: irNet,
              endpoint,
              status: 'missing_in_pcb',
              detail: `Expected '${endpoint}' on net '${irNet}' in PCB, but pad net is empty/missing`,
            });
          } else if (pcbNet !== irNet) {
            diffs.push({
              netName: irNet,
              endpoint,
              status: 'mismatch',
              detail: `Pin '${endpoint}' expected on '${irNet}' (IR), but mapped to '${pcbNet}' in PCB`,
            });
          }
        }
      } else {
        if (schNet !== undefined) {
          diffs.push({
            netName: schNet,
            endpoint,
            status: 'extra_in_sch',
            detail: `Unexpected schematic connection '${endpoint}' on net '${schNet}' absent from CircuitIR`,
          });
        }
        if (includePcb && pcbNet !== undefined) {
          diffs.push({
            netName: pcbNet,
            endpoint,
            status: 'extra_in_pcb',
            detail: `Unexpected PCB pad net '${endpoint}' on net '${pcbNet}' absent from CircuitIR`,
          });
        }
      }
    } else if (includePcb) {
      if (schNet !== undefined && pcbNet === undefined) {
        diffs.push({
          netName: schNet,
          endpoint,
          status: 'missing_in_pcb',
          detail: `Schematic pin '${endpoint}' (${schNet}) is missing/unassigned in PCB`,
        });
      } else if (schNet === undefined && pcbNet !== undefined) {
        diffs.push({
          netName: pcbNet,
          endpoint,
          status: 'extra_in_pcb',
          detail: `PCB pad '${endpoint}' (${pcbNet}) is absent from schematic netlist`,
        });
      } else if (schNet !== undefined && pcbNet !== undefined && schNet !== pcbNet) {
        diffs.push({
          netName: schNet,
          endpoint,
          status: 'mismatch',
          detail: `Pin '${endpoint}' has net '${schNet}' in schematic vs '${pcbNet}' in PCB`,
        });
      }
    }
  }

  return {
    ok: diffs.length === 0,
    irPinCount: irPinToNet.size,
    schPinCount: schPinToNet.size,
    pcbPinCount: pcbPinToNet.size,
    diffs,
  };
}
