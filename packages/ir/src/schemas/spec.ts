import { z } from 'zod';
import {
  BoardEdgeSchema,
  IR_SCHEMA_VERSION,
  LcscIdSchema,
  NetNameSchema,
} from './common.js';

export const PowerRailSchema = z.object({
  name: NetNameSchema,
  nominalVoltageV: z.number().finite(),
  maxVoltageV: z.number().finite().nonnegative().optional(),
  maxCurrentMa: z.number().finite().nonnegative(),
  source: z.enum(['input', 'regulated', 'ground']),
  description: z.string().optional(),
});

export const ExternalInterfaceSchema = z.object({
  id: z.string().min(1),
  kind: z.enum([
    'usbc',
    'header',
    'jst',
    'terminal',
    'button',
    'led',
    'sensor',
    'other',
  ]),
  preferredEdge: BoardEdgeSchema.optional(),
  signals: z.array(NetNameSchema).default([]),
  notes: z.string().optional(),
});

export const BoardMechanicsSchema = z.object({
  layers: z.number().int().positive(),
  widthMm: z.number().finite().positive(),
  heightMm: z.number().finite().positive(),
  cornerRadiusMm: z.number().finite().nonnegative().default(1),
  mountingHoles: z
    .array(
      z.object({
        xMm: z.number().finite(),
        yMm: z.number().finite(),
        drillMm: z.number().finite().positive(),
      }),
    )
    .default([]),
});

export const ManufacturingRulesSchema = z.object({
  fab: z.string().min(1).default('jlc_standard_2layer'),
  minTraceMil: z.number().finite().positive().default(6),
  minClearanceMil: z.number().finite().positive().default(6),
  minDrillMil: z.number().finite().positive().default(12),
  minAnnularRingMil: z.number().finite().positive().default(4),
  copperToEdgeMil: z.number().finite().positive().default(12),
});

export const BomSelectionGoalSchema = z.enum([
  'easy_solder',
  'high_integration',
  'low_cost',
  'compact',
  'jlc_basic_first',
  'domestic_first',
]);
export type BomSelectionGoal = z.infer<typeof BomSelectionGoalSchema>;

export const ComponentOriginSchema = z.enum(['domestic', 'international', 'any']);
export type ComponentOrigin = z.infer<typeof ComponentOriginSchema>;

export const PassivePackageSchema = z.enum([
  '0402',
  '0603',
  '0805',
  '1206',
  'through_hole',
]);
export type PassivePackage = z.infer<typeof PassivePackageSchema>;

export const SolderabilityLevelSchema = z.enum(['easy', 'medium', 'hard']);
export type SolderabilityLevel = z.infer<typeof SolderabilityLevelSchema>;

export const BomPreferencesSchema = z.object({
  goals: z.array(BomSelectionGoalSchema).optional(),
  preferredPassivePackage: PassivePackageSchema.optional(),
  allowedPassivePackages: z.array(PassivePackageSchema).optional(),
  origin: ComponentOriginSchema.optional(),
  preferBasicParts: z.boolean().optional(),
  avoidPackages: z.array(z.string().min(1)).optional(),
  allowBareRfChip: z.boolean().optional(),
  naturalLanguageNotes: z.array(z.string().min(1)).optional(),
});
export type BomPreferences = z.infer<typeof BomPreferencesSchema>;

export const BomRequirementSchema = z.object({
  role: z.string().min(1),
  description: z.string().min(1),
  preferredLcscId: LcscIdSchema.optional(),
  catalogId: z.string().min(1).optional(),
  count: z.number().int().positive().default(1),
  specs: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .default({}),
  category: z.string().min(1).optional(),
  preferredPackage: z.string().min(1).optional(),
  origin: ComponentOriginSchema.optional(),
  requiredFeatures: z.array(z.string().min(1)).optional(),
  preferModule: z.boolean().optional(),
  goals: z.array(BomSelectionGoalSchema).optional(),
  strictConstraints: z.boolean().optional(),
  id: z.string().min(1).optional(),
  gender: z.enum(['male', 'female', 'any']).optional(),
  requiredCapabilities: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
  mounting: z.enum(['smd', 'through_hole', 'any']).optional(),
});

export const HardwareSpecSchema = z.object({
  schemaVersion: z.literal(IR_SCHEMA_VERSION).default(IR_SCHEMA_VERSION),
  projectName: z
    .string()
    .regex(/^[a-zA-Z0-9-]+$/, 'Project name must match ^[a-zA-Z0-9-]+$'),
  title: z.string().min(1),
  summary: z.string().min(1),
  estimatedComponentCount: z.number().int().positive(),
  maxVoltageV: z.number().finite().nonnegative(),
  isAcMains: z.boolean().default(false),
  featureTags: z.array(z.string()).default([]),
  board: BoardMechanicsSchema,
  manufacturing: ManufacturingRulesSchema.default(() =>
    ManufacturingRulesSchema.parse({}),
  ),
  powerRails: z.array(PowerRailSchema).min(1),
  interfaces: z.array(ExternalInterfaceSchema).default([]),
  bomRequirements: z.array(BomRequirementSchema).default([]),
  bomPreferences: BomPreferencesSchema.optional(),
  acceptanceNotes: z.array(z.string()).default([]),
});

export type PowerRail = z.infer<typeof PowerRailSchema>;
export type ExternalInterface = z.infer<typeof ExternalInterfaceSchema>;
export type BoardMechanics = z.infer<typeof BoardMechanicsSchema>;
export type ManufacturingRules = z.infer<typeof ManufacturingRulesSchema>;
export type BomRequirement = z.infer<typeof BomRequirementSchema>;
export type HardwareSpec = z.infer<typeof HardwareSpecSchema>;
