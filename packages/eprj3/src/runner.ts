import type { CircuitIR, GateResult, NetlistAudit } from '@jlc/ir';
import { runErcGate } from './gates/erc-gate.js';
import { runFormatGate } from './gates/format-gate.js';
import { runIntentGate } from './gates/intent-gate.js';
import { runLayoutLintGate } from './gates/layout-lint-gate.js';
import { runPcbDrcGate } from './gates/pcb-drc-gate.js';
import { DEFAULT_PCB_DRC_RULES, type Eprj3Project, type PcbDrcRules } from './model.js';
import { auditNetlists } from './netlist-audit.js';

export interface OfflineSuiteResult {
  ok: boolean;
  gates: GateResult[];
  netlistAudit: NetlistAudit;
  totalDurationMs: number;
}

/** Run offline `.eprj3` gates (`G1`–`G5`, or schematic-only Gate 2 subset) plus netlist audit. */
export function runAllOfflineGates(
  project: Eprj3Project,
  options: {
    circuitIR?: CircuitIR;
    pcbDrcRules?: PcbDrcRules;
    stage?: 'full' | 'schematic';
  } = {},
): OfflineSuiteResult {
  const start = performance.now();
  const isSchematicOnly = options.stage === 'schematic';
  const gates: GateResult[] = [
    runFormatGate(project),
    runErcGate(project, options.circuitIR, { checkPcbParity: !isSchematicOnly }),
    runLayoutLintGate(project),
    ...(isSchematicOnly
      ? []
      : [runPcbDrcGate(project, options.pcbDrcRules ?? DEFAULT_PCB_DRC_RULES)]),
    runIntentGate(project, options.circuitIR),
  ];
  const netlistAudit = auditNetlists(project, options.circuitIR, {
    includePcb: !isSchematicOnly,
  });
  const ok = gates.every((g) => g.ok) && netlistAudit.ok;
  return {
    ok,
    gates,
    netlistAudit,
    totalDurationMs: Math.round((performance.now() - start) * 100) / 100,
  };
}
