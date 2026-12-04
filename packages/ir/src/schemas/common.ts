import { z } from 'zod';

export const IR_SCHEMA_VERSION = '1.0.0' as const;

export const DesignatorSchema = z
  .string()
  .regex(/^[A-Z]+[0-9]+$/, 'Invalid reference designator (expected e.g. U1, R1, C2)');

export const LcscIdSchema = z
  .string()
  .regex(/^C[0-9]+$/, 'Invalid LCSC part number (expected e.g. C123456)');

export const NetNameSchema = z
  .string()
  .min(1, 'Net name must not be empty')
  .refine((s) => !/\s/.test(s), 'Net name must not contain whitespace');

export const Sha256Schema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, 'Invalid SHA-256 lowercase hex digest');

export const Point2DSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

export const BBoxSchema = z
  .object({
    minX: z.number().finite(),
    minY: z.number().finite(),
    maxX: z.number().finite(),
    maxY: z.number().finite(),
  })
  .refine((b) => b.maxX >= b.minX && b.maxY >= b.minY, 'BBox max must be >= min');

export const BoardEdgeSchema = z.enum(['north', 'south', 'east', 'west']);

export const ForbiddenFeatureTagSchema = z.enum([
  'ac_mains',
  'high_voltage_isolation',
  'rf_antenna',
  'bga',
  'high_speed_length_match',
  'impedance_controlled_diff_pair',
]);

export type Point2D = z.infer<typeof Point2DSchema>;
export type BBox = z.infer<typeof BBoxSchema>;
export type BoardEdge = z.infer<typeof BoardEdgeSchema>;
export type ForbiddenFeatureTag = z.infer<typeof ForbiddenFeatureTagSchema>;
