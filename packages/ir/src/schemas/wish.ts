import { z } from 'zod';
import { IR_SCHEMA_VERSION } from './common.js';

export const WishInputSchema = z.object({
  schemaVersion: z.literal(IR_SCHEMA_VERSION).default(IR_SCHEMA_VERSION),
  projectName: z
    .string()
    .regex(/^[a-zA-Z0-9-]+$/, 'Project name must match ^[a-zA-Z0-9-]+$'),
  title: z.string().min(1),
  prompt: z.string().min(1),
  constraints: z.array(z.string()).default([]),
  targetApps: z.array(z.string()).default([]),
  notes: z.string().optional(),
});

export type WishInput = z.infer<typeof WishInputSchema>;
