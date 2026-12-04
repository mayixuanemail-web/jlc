import { z } from 'zod';
import { Sha256Schema } from './common.js';

export const IssueSeveritySchema = z.enum(['error', 'warning', 'info']);

export const GateIssueSchema = z.object({
  code: z.string().min(1),
  severity: IssueSeveritySchema,
  message: z.string().min(1),
  location: z
    .object({
      file: z.string().optional(),
      ref: z.string().optional(),
      net: z.string().optional(),
      pin: z.string().optional(),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
    })
    .optional(),
  hint: z.string().optional(),
});

export const GateResultSchema = z.object({
  gateId: z.string().min(1),
  gateName: z.string().min(1),
  ok: z.boolean(),
  checkedAt: z.string().min(1),
  durationMs: z.number().nonnegative(),
  issues: z.array(GateIssueSchema),
});

export const NetlistDiffEntrySchema = z.object({
  netName: z.string(),
  endpoint: z.string(),
  status: z.enum([
    'missing_in_sch',
    'extra_in_sch',
    'missing_in_pcb',
    'extra_in_pcb',
    'mismatch',
  ]),
  detail: z.string(),
});

export const NetlistAuditSchema = z.object({
  ok: z.boolean(),
  irPinCount: z.number().int().nonnegative(),
  schPinCount: z.number().int().nonnegative(),
  pcbPinCount: z.number().int().nonnegative(),
  diffs: z.array(NetlistDiffEntrySchema),
});

export const DeliveryReportSchema = z.object({
  projectName: z.string().min(1),
  generatedAt: z.string().min(1),
  overallOk: z.boolean(),
  gateResults: z.array(GateResultSchema),
  netlistAudit: NetlistAuditSchema,
  artifacts: z.array(
    z.object({
      kind: z.string().min(1),
      path: z.string().min(1),
      sizeBytes: z.number().int().nonnegative(),
      sha256: Sha256Schema,
    }),
  ),
  verifiedLocally: z.array(z.string()),
  verifiedByClient: z.array(z.string()),
  manualReviewRequired: z.array(z.string()),
});

export type IssueSeverity = z.infer<typeof IssueSeveritySchema>;
export type GateIssue = z.infer<typeof GateIssueSchema>;
export type GateResult = z.infer<typeof GateResultSchema>;
export type NetlistDiffEntry = z.infer<typeof NetlistDiffEntrySchema>;
export type NetlistAudit = z.infer<typeof NetlistAuditSchema>;
export type DeliveryReport = z.infer<typeof DeliveryReportSchema>;
