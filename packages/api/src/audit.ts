import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEprj3Project, runAllOfflineGates } from '@jlc/eprj3';
import { CircuitIRSchema, parseJsonFile, type CircuitIR } from '@jlc/ir';

export interface AuditResult {
  ok: boolean;
  stage: 'schematic' | 'full';
  eprj3Dir: string;
  audit: ReturnType<typeof runAllOfflineGates>;
}

/** Run G1–G5 offline gates (+ optional 3-way netlist audit) against any .eprj3 directory. */
export async function runAudit(
  eprj3Dir: string,
  circuitPath?: string,
): Promise<AuditResult> {
  const dir = resolve(eprj3Dir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`Missing or non-directory .eprj3 path: ${dir}`);
  }

  let circuitIR: CircuitIR | undefined;
  if (circuitPath !== undefined) {
    const circuitFile = resolve(circuitPath);
    if (!existsSync(circuitFile)) {
      throw new Error(`Missing circuit.ir.json file: ${circuitFile}`);
    }
    circuitIR = await parseJsonFile(circuitFile, CircuitIRSchema);
  }

  const project = await loadEprj3Project(dir);
  const hasPcbInManifest =
    Object.keys(project.manifest.profile?.pcbs ?? {}).length > 0;
  const stage: 'schematic' | 'full' =
    project.pcbs.length === 0 &&
    !hasPcbInManifest &&
    project.sheets.length > 0
      ? 'schematic'
      : 'full';

  const audit = runAllOfflineGates(project, {
    ...(circuitIR ? { circuitIR } : {}),
    stage,
  });
  return { ok: audit.ok, stage, eprj3Dir: dir, audit };
}
