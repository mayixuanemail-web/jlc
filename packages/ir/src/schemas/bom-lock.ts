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
});

export const BomLockSchema = z.object({
  schemaVersion: z.literal(IR_SCHEMA_VERSION).default(IR_SCHEMA_VERSION),
  projectName: z
    .string()
    .regex(/^[a-zA-Z0-9-]+$/, 'Project name must match ^[a-zA-Z0-9-]+$'),
  specSha256: Sha256Schema,
  parts: z.array(LockedPartSchema).min(1),
});

export type PinElectricalType = z.infer<typeof PinElectricalTypeSchema>;
export type LockedPin = z.infer<typeof LockedPinSchema>;
export type LockedPart = z.infer<typeof LockedPartSchema>;
export type BomLock = z.infer<typeof BomLockSchema>;
