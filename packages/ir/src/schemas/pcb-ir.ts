import { z } from 'zod';
import {
  BoardEdgeSchema,
  DesignatorSchema,
  IR_SCHEMA_VERSION,
  NetNameSchema,
  Sha256Schema,
} from './common.js';
import { BoardMechanicsSchema } from './spec.js';

export const EdgeAnchorPlacementSchema = z.object({
  strategy: z.literal('edge_anchor'),
  ref: DesignatorSchema,
  edge: BoardEdgeSchema,
  offsetMm: z.number().finite(),
  insetMm: z.number().finite().default(0),
  rotationDeg: z.number().finite().default(0),
  layer: z.enum(['top', 'bottom']).default('top'),
});

export const RelativePlacementSchema = z.object({
  strategy: z.literal('near_component'),
  ref: DesignatorSchema,
  anchorRef: DesignatorSchema,
  dxMm: z.number().finite(),
  dyMm: z.number().finite(),
  rotationDeg: z.number().finite().default(0),
  layer: z.enum(['top', 'bottom']).default('top'),
});

export const AbsolutePlacementSchema = z.object({
  strategy: z.literal('absolute'),
  ref: DesignatorSchema,
  xMm: z.number().finite(),
  yMm: z.number().finite(),
  rotationDeg: z.number().finite().default(0),
  layer: z.enum(['top', 'bottom']).default('top'),
});

export const PlacementRuleSchema = z.discriminatedUnion('strategy', [
  EdgeAnchorPlacementSchema,
  RelativePlacementSchema,
  AbsolutePlacementSchema,
]);

export const NetClassRuleSchema = z.object({
  name: z.string().min(1),
  nets: z.array(NetNameSchema).min(1),
  traceWidthMil: z.number().finite().positive(),
  clearanceMil: z.number().finite().positive().optional(),
  viaDiameterMil: z.number().finite().positive().optional(),
  viaHoleMil: z.number().finite().positive().optional(),
  priority: z.number().int().nonnegative().default(10),
});

export const CopperPourSpecSchema = z.object({
  net: NetNameSchema,
  layer: z.enum(['top', 'bottom']),
  clearanceFromEdgeMil: z.number().finite().nonnegative().default(12),
  thermalRelief: z.boolean().default(true),
});

export const PcbIRSchema = z.object({
  schemaVersion: z.literal(IR_SCHEMA_VERSION).default(IR_SCHEMA_VERSION),
  projectName: z
    .string()
    .regex(/^[a-zA-Z0-9-]+$/, 'Project name must match ^[a-zA-Z0-9-]+$'),
  circuitSha256: Sha256Schema,
  board: BoardMechanicsSchema,
  placements: z.array(PlacementRuleSchema).min(1),
  netClasses: z.array(NetClassRuleSchema).default([]),
  pours: z.array(CopperPourSpecSchema).default([]),
});

export type EdgeAnchorPlacement = z.infer<typeof EdgeAnchorPlacementSchema>;
export type RelativePlacement = z.infer<typeof RelativePlacementSchema>;
export type AbsolutePlacement = z.infer<typeof AbsolutePlacementSchema>;
export type PlacementRule = z.infer<typeof PlacementRuleSchema>;
export type NetClassRule = z.infer<typeof NetClassRuleSchema>;
export type CopperPourSpec = z.infer<typeof CopperPourSpecSchema>;
export type PcbIR = z.infer<typeof PcbIRSchema>;
