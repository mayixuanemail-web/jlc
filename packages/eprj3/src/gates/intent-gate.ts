import type { CircuitIR, GateIssue, GateResult } from '@jlc/ir';
import { parseEngineeringValue } from '../geometry.js';
import type { Eprj3Project, SchComponentModel } from '../model.js';

function isGroundNet(netName?: string): boolean {
  return /^(GND|AGND|DGND|PGND|VSS)$/i.test(netName ?? '');
}

function isPositiveSupplyNet(netName?: string): boolean {
  return /^(VBUS|VCC|VDD|VIN|VOUT|VBAT|3V3|5V|12V|\+?[0-9]+(\.[0-9]+)?V)$/i.test(
    netName ?? '',
  );
}

function componentPinNets(
  comp: SchComponentModel,
  pinToNet: Map<string, string>,
): Map<string, string> {
  const result = new Map<string, string>();
  for (const pin of comp.pins) {
    const net = pinToNet.get(`${comp.designator}.${pin.pinNumber}`) ?? pin.netName;
    if (net) result.set(pin.pinNumber, net);
  }
  return result;
}

/** G5: Offline Design Intent Gate (`I001`–`I006`). */
export function runIntentGate(
  project: Eprj3Project,
  circuitIR?: CircuitIR,
): GateResult {
  const start = performance.now();
  const issues: GateIssue[] = [];

  const compByRef = new Map<string, SchComponentModel>();
  const pinToNet = new Map<string, string>();

  for (const sheet of project.sheets) {
    for (const comp of sheet.components) {
      if (comp.kind === 'normal' && comp.designator !== '') {
        compByRef.set(comp.designator, comp);
      }
    }
    for (const net of sheet.nets.values()) {
      for (const p of net.pins) {
        pinToNet.set(`${p.ref}.${p.pin}`, net.name);
      }
    }
  }

  // I005: Passive R/C engineering value sanity check
  for (const [ref, comp] of compByRef.entries()) {
    const isR = /^R[0-9]+$/i.test(ref);
    const isC = /^C[0-9]+$/i.test(ref);
    if (!isR && !isC) continue;

    const parsed = parseEngineeringValue(
      comp.value,
      isR ? 'resistance' : 'capacitance',
    );
    if (!parsed) {
      issues.push({
        code: 'I005',
        severity: 'error',
        location: { ref },
        message: `Component '${ref}' has missing or unparseable engineering value '${comp.value}'`,
      });
      continue;
    }

    if (isR && parsed.value !== 0 && (parsed.value < 1 || parsed.value > 1e7)) {
      issues.push({
        code: 'I005',
        severity: 'error',
        location: { ref },
        message: `Resistor '${ref}' value ${parsed.value} ohm is outside plausible range [1, 10M] ohm (or 0R)`,
      });
    } else if (isC && (parsed.value < 1e-12 || parsed.value > 1e-2)) {
      issues.push({
        code: 'I005',
        severity: 'error',
        location: { ref },
        message: `Capacitor '${ref}' value ${parsed.value} F is outside plausible range [1pF, 10mF]`,
      });
    }
  }

  if (!circuitIR) {
    // Fallback polarity sanity check when CircuitIR is absent
    for (const [ref, comp] of compByRef.entries()) {
      if (!/^D[0-9]+$/i.test(ref)) continue;
      const anode = comp.pins.find((p) => p.pinName === 'A' || p.pinNumber === '2');
      const cathode = comp.pins.find((p) => p.pinName === 'K' || p.pinNumber === '1');
      if (anode && cathode) {
        const aNet = pinToNet.get(`${ref}.${anode.pinNumber}`);
        const kNet = pinToNet.get(`${ref}.${cathode.pinNumber}`);
        if (isGroundNet(aNet) && !isPositiveSupplyNet(kNet)) {
          issues.push({
            code: 'I001',
            severity: 'error',
            location: { ref, net: aNet },
            message: `Diode/LED '${ref}' anode is tied to ground '${aNet}'`,
          });
        }
      }
    }
  } else {
    for (const rule of circuitIR.intents) {
      switch (rule.kind) {
        case 'polarity': {
          const posNet = pinToNet.get(`${rule.ref}.${rule.positivePin}`);
          const negNet = pinToNet.get(`${rule.ref}.${rule.negativePin}`);
          if (!rule.allowShunt && (isGroundNet(posNet) || isPositiveSupplyNet(negNet))) {
            issues.push({
              code: 'I001',
              severity: 'error',
              location: { ref: rule.ref, net: posNet ?? negNet },
              message: `Polarity violation on '${rule.ref}': positivePin(${rule.positivePin})='${posNet ?? 'UNCONNECTED'}', negativePin(${rule.negativePin})='${negNet ?? 'UNCONNECTED'}'`,
            });
          }
          break;
        }

        case 'decoupling': {
          const target = compByRef.get(rule.targetRef);
          if (!target) {
            issues.push({
              code: 'I002',
              severity: 'error',
              location: { ref: rule.targetRef, net: rule.powerNet },
              message: `Decoupling target '${rule.targetRef}' missing in schematic`,
            });
            break;
          }
          const targetNets = new Set(componentPinNets(target, pinToNet).values());
          const targetOk =
            targetNets.has(rule.powerNet) && targetNets.has(rule.groundNet);

          let validCaps = 0;
          for (const capRef of rule.capRefs) {
            const cap = compByRef.get(capRef);
            if (!cap) continue;
            const capNets = new Set(componentPinNets(cap, pinToNet).values());
            if (capNets.has(rule.powerNet) && capNets.has(rule.groundNet)) {
              validCaps++;
            }
          }

          if (!targetOk || validCaps === 0) {
            issues.push({
              code: 'I002',
              severity: 'error',
              location: { ref: rule.targetRef, net: rule.powerNet },
              message: `Decoupling check failed for '${rule.targetRef}' across '${rule.powerNet}' / '${rule.groundNet}' (validCaps=${validCaps})`,
            });
          }
          break;
        }

        case 'usbc_cc_pulldown': {
          if (rule.ccPins.length !== rule.resistorRefs.length) {
            issues.push({
              code: 'I003',
              severity: 'error',
              location: { ref: rule.connectorRef },
              message: `USB-C CC pulldown requires 1 dedicated resistor per CC pin (ccPins=${rule.ccPins.length}, resistors=${rule.resistorRefs.length})`,
            });
            break;
          }

          const usedCcNets = new Set<string>();
          const usedResistors = new Set<string>();
          let ccOk = true;

          for (const ccPin of rule.ccPins) {
            const ccNet = pinToNet.get(`${rule.connectorRef}.${ccPin}`);
            if (!ccNet || isGroundNet(ccNet) || isPositiveSupplyNet(ccNet) || usedCcNets.has(ccNet)) {
              ccOk = false;
              break;
            }
            usedCcNets.add(ccNet);

            let matchedR: string | null = null;
            for (const rRef of rule.resistorRefs) {
              if (usedResistors.has(rRef)) continue;
              const rComp = compByRef.get(rRef);
              if (!rComp) continue;
              const rNets = [...componentPinNets(rComp, pinToNet).values()];
              const hasCc = rNets.includes(ccNet);
              const hasGnd = rNets.some((n) => isGroundNet(n));
              const parsed = parseEngineeringValue(rComp.value, 'resistance');
              const valOk =
                parsed !== null &&
                Math.abs(parsed.value - rule.targetOhms) / rule.targetOhms <= 0.05;
              if (hasCc && hasGnd && valOk) {
                matchedR = rRef;
                break;
              }
            }

            if (!matchedR) {
              ccOk = false;
              break;
            }
            usedResistors.add(matchedR);
          }

          if (!ccOk) {
            issues.push({
              code: 'I003',
              severity: 'error',
              location: { ref: rule.connectorRef },
              message: `USB-C CC1/CC2 dedicated ${rule.targetOhms} ohm pulldown verification failed on '${rule.connectorRef}'`,
            });
          }
          break;
        }

        case 'led_current_limit': {
          const led = compByRef.get(rule.ledRef);
          const res = compByRef.get(rule.resistorRef);
          if (!led || !res) {
            issues.push({
              code: 'I004',
              severity: 'error',
              location: { ref: rule.ledRef, net: rule.supplyNet },
              message: `LED current-limit components missing ('${rule.ledRef}' / '${rule.resistorRef}')`,
            });
            break;
          }

          const parsedR = parseEngineeringValue(res.value, 'resistance');
          const ledNets = [...componentPinNets(led, pinToNet).values()];
          const resNets = [...componentPinNets(res, pinToNet).values()];

          const directShort =
            ledNets.includes(rule.supplyNet) && ledNets.some((n) => isGroundNet(n));
          const highSideValid =
            resNets.includes(rule.supplyNet) &&
            ledNets.some((n) => isGroundNet(n)) &&
            resNets.some((n) => n !== rule.supplyNet && !isGroundNet(n) && ledNets.includes(n));
          const lowSideValid =
            ledNets.includes(rule.supplyNet) &&
            resNets.some((n) => isGroundNet(n)) &&
            resNets.some((n) => n !== rule.supplyNet && !isGroundNet(n) && ledNets.includes(n));

          if (
            !parsedR ||
            parsedR.value < 10 ||
            parsedR.value > 1e5 ||
            directShort ||
            (!highSideValid && !lowSideValid)
          ) {
            issues.push({
              code: 'I004',
              severity: 'error',
              location: { ref: rule.ledRef, net: rule.supplyNet },
              message: `LED '${rule.ledRef}' missing valid series current-limiting resistor '${rule.resistorRef}' from '${rule.supplyNet}'`,
            });
          }
          break;
        }

        case 'voltage_divider': {
          const top = compByRef.get(rule.topRef);
          const bot = compByRef.get(rule.bottomRef);
          if (!top || !bot) {
            issues.push({
              code: 'I006',
              severity: 'error',
              location: { net: rule.midNet },
              message: `Voltage divider resistors '${rule.topRef}'/'${rule.bottomRef}' missing`,
            });
            break;
          }

          const topNets = new Set(componentPinNets(top, pinToNet).values());
          const botNets = new Set(componentPinNets(bot, pinToNet).values());
          const rTop = parseEngineeringValue(top.value, 'resistance');
          const rBot = parseEngineeringValue(bot.value, 'resistance');

          const topoOk =
            topNets.has(rule.inputNet) &&
            topNets.has(rule.midNet) &&
            botNets.has(rule.midNet) &&
            botNets.has(rule.groundNet);

          if (!topoOk || !rTop || !rBot || rTop.value <= 0 || rBot.value <= 0) {
            issues.push({
              code: 'I006',
              severity: 'error',
              location: { net: rule.midNet },
              message: `Voltage divider topology or resistor values invalid on '${rule.midNet}'`,
            });
            break;
          }

          const actualRatio = rBot.value / (rTop.value + rBot.value);
          const relErrPct = (Math.abs(actualRatio - rule.expectedRatio) / rule.expectedRatio) * 100;
          if (relErrPct > rule.tolerancePct) {
            issues.push({
              code: 'I006',
              severity: 'error',
              location: { net: rule.midNet },
              message: `Voltage divider ratio ${actualRatio.toFixed(4)} deviates by ${relErrPct.toFixed(2)}% from expected ${rule.expectedRatio.toFixed(4)} (limit ${rule.tolerancePct}%)`,
            });
          }
          break;
        }
      }
    }
  }

  return {
    gateId: 'G5',
    gateName: 'Design Intent Verification',
    ok: !issues.some((i) => i.severity === 'error'),
    checkedAt: new Date().toISOString(),
    durationMs: Math.round((performance.now() - start) * 100) / 100,
    issues,
  };
}
