import { ForbiddenFeatureTagSchema } from './schemas/common.js';
import type { HardwareSpec } from './schemas/spec.js';

export const V1_MAX_LAYERS = 2;
export const V1_MAX_COMPONENTS = 40;
export const V1_MAX_VOLTAGE_V = 48;
export const V1_MIN_BOARD_MM = 10;
export const V1_MAX_BOARD_MM = 150;

export interface GuardrailIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  field?: string;
}

export interface GuardrailResult {
  ok: boolean;
  errors: GuardrailIssue[];
  warnings: GuardrailIssue[];
}

/** Enforce V1 scope limits (2 layers, <=40 components, <=48V DC, no forbidden domains). */
export function evaluateV1Guardrails(spec: HardwareSpec): GuardrailResult {
  const errors: GuardrailIssue[] = [];
  const warnings: GuardrailIssue[] = [];

  if (spec.board.layers !== V1_MAX_LAYERS) {
    errors.push({
      code: 'G001',
      severity: 'error',
      field: 'board.layers',
      message: `V1 only supports ${V1_MAX_LAYERS}-layer boards, got ${spec.board.layers}`,
    });
  }

  const bomTotalCount = spec.bomRequirements.reduce((sum, item) => sum + item.count, 0);
  if (spec.estimatedComponentCount > V1_MAX_COMPONENTS || bomTotalCount > V1_MAX_COMPONENTS) {
    errors.push({
      code: 'G002',
      severity: 'error',
      field: 'estimatedComponentCount',
      message: `V1 limits total components to <= ${V1_MAX_COMPONENTS} (estimated=${spec.estimatedComponentCount}, bomSum=${bomTotalCount})`,
    });
  }

  if (spec.isAcMains) {
    errors.push({
      code: 'G003',
      severity: 'error',
      field: 'isAcMains',
      message: 'V1 strictly forbids AC mains or high-voltage isolation designs',
    });
  }

  const railViolations = spec.powerRails.filter(
    (rail) =>
      Math.abs(rail.nominalVoltageV) > V1_MAX_VOLTAGE_V ||
      (rail.maxVoltageV ?? 0) > V1_MAX_VOLTAGE_V,
  );
  if (spec.maxVoltageV > V1_MAX_VOLTAGE_V || railViolations.length > 0) {
    errors.push({
      code: 'G004',
      severity: 'error',
      field: 'maxVoltageV',
      message: `V1 limits operating voltage to <= ${V1_MAX_VOLTAGE_V}V DC (spec.maxVoltageV=${spec.maxVoltageV}, violatingRails=${railViolations.map((r) => r.name).join(',') || 'none'})`,
    });
  }

  for (const tag of spec.featureTags) {
    if (ForbiddenFeatureTagSchema.safeParse(tag).success) {
      errors.push({
        code: 'G005',
        severity: 'error',
        field: 'featureTags',
        message: `V1 forbids feature tag "${tag}"`,
      });
    }
  }

  if (
    spec.board.widthMm < V1_MIN_BOARD_MM ||
    spec.board.widthMm > V1_MAX_BOARD_MM ||
    spec.board.heightMm < V1_MIN_BOARD_MM ||
    spec.board.heightMm > V1_MAX_BOARD_MM
  ) {
    errors.push({
      code: 'G006',
      severity: 'error',
      field: 'board',
      message: `V1 board dimensions must stay within [${V1_MIN_BOARD_MM}, ${V1_MAX_BOARD_MM}] mm, got ${spec.board.widthMm}x${spec.board.heightMm} mm`,
    });
  }

  const mfg = spec.manufacturing;
  if (
    mfg.minTraceMil < 5 ||
    mfg.minClearanceMil < 5 ||
    mfg.minDrillMil < 12 ||
    mfg.minAnnularRingMil < 4 ||
    mfg.copperToEdgeMil < 12
  ) {
    errors.push({
      code: 'G007',
      severity: 'error',
      field: 'manufacturing',
      message: `Manufacturing rules violate JLC 2-layer minimums (trace>=5mil, clearance>=5mil, drill>=12mil, annularRing>=4mil, copperToEdge>=12mil)`,
    });
  }

  if (!spec.powerRails.some((rail) => rail.source === 'ground')) {
    errors.push({
      code: 'G008',
      severity: 'error',
      field: 'powerRails',
      message: 'Specification must define at least one ground power rail (source="ground")',
    });
  }

  if (spec.bomRequirements.length > 0 && bomTotalCount !== spec.estimatedComponentCount) {
    warnings.push({
      code: 'W001',
      severity: 'warning',
      field: 'bomRequirements',
      message: `bomRequirements total count (${bomTotalCount}) differs from estimatedComponentCount (${spec.estimatedComponentCount})`,
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}
