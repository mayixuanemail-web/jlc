import { z } from 'zod';
import {
  BBoxSchema,
  IR_SCHEMA_VERSION,
  LcscIdSchema,
  Point2DSchema,
  Sha256Schema,
} from './common.js';

export const PinElectricalTypeSchema = z.enum([
  'input',
  'output',
  'bidirectional',
  'power',
  'passive',
  'nc',
  'unspecified',
]);

export const LockedPinSchema = z.object({
  number: z.string().min(1),
  name: z.string().min(1),
  electricalType: PinElectricalTypeSchema.default('unspecified'),
  offsetSchUnits: Point2DSchema.optional(),
});

export const RequirementBindingSchema = z.object({
  reqId: z.string().min(1),
  role: z.string().min(1),
  count: z.number().int().positive(),
  partKey: z.string().min(1),
  lcscId: LcscIdSchema,
});

export const LockedPartSchema = z.object({
  partKey: z.string().min(1),
  lcscId: LcscIdSchema,
  deviceUuid: z.string().min(1),
  symbolUuid: z.string().min(1),
  footprintUuid: z.string().min(1),
  jlcTier: z.enum(['basic', 'extended']),
  value: z.string().min(1),
  package: z.string().min(1),
  manufacturer: z.string().optional(),
  mpn: z.string().optional(),
  pins: z.array(LockedPinSchema).min(1),
  footprintBboxMil: BBoxSchema,
  verifiedAt: z.string().min(1),
  dfmWarnings: z.array(z.string()).optional(),
  recommendedEdgeOrientationDeg: z.record(z.string(), z.number().finite()).optional(),
});

export const BomLockSchema = z.object({
  schemaVersion: z.literal(IR_SCHEMA_VERSION).default(IR_SCHEMA_VERSION),
  projectName: z
    .string()
    .regex(/^[a-zA-Z0-9-]+$/, 'Project name must match ^[a-zA-Z0-9-]+$'),
  specSha256: Sha256Schema,
  parts: z.array(LockedPartSchema).min(1),
  requirementBindings: z.array(RequirementBindingSchema).optional(),
});

export type PinElectricalType = z.infer<typeof PinElectricalTypeSchema>;
export type LockedPin = z.infer<typeof LockedPinSchema>;
export type RequirementBinding = z.infer<typeof RequirementBindingSchema>;
export type LockedPart = z.infer<typeof LockedPartSchema>;
export type BomLock = z.infer<typeof BomLockSchema>;
