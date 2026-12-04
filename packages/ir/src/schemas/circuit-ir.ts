import { z } from 'zod';
import {
  DesignatorSchema,
  IR_SCHEMA_VERSION,
  NetNameSchema,
  Sha256Schema,
} from './common.js';

export const CircuitBlockSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
});

export const ComponentInstanceSchema = z.object({
  ref: DesignatorSchema,
  partKey: z.string().min(1),
  blockId: z.string().min(1),
  value: z.string().optional(),
  role: z.string().optional(),
  attributes: z.record(z.string(), z.string()).default({}),
});

export const PinEndpointSchema = z.object({
  ref: DesignatorSchema,
  pin: z.string().min(1),
});

export const CircuitNetSchema = z.object({
  name: NetNameSchema,
  kind: z.enum(['power', 'ground', 'signal']).default('signal'),
  connections: z.array(PinEndpointSchema).min(1),
});

export const DesignIntentRuleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('polarity'),
    ref: DesignatorSchema,
    positivePin: z.string().min(1),
    negativePin: z.string().min(1),
    allowShunt: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('decoupling'),
    targetRef: DesignatorSchema,
    powerNet: NetNameSchema,
    groundNet: NetNameSchema,
    capRefs: z.array(DesignatorSchema).min(1),
  }),
  z.object({
    kind: z.literal('usbc_cc_pulldown'),
    connectorRef: DesignatorSchema,
    ccPins: z.array(z.string().min(1)).min(1),
    resistorRefs: z.array(DesignatorSchema).min(1),
    targetOhms: z.number().positive().default(5100),
  }),
  z.object({
    kind: z.literal('led_current_limit'),
    ledRef: DesignatorSchema,
    resistorRef: DesignatorSchema,
    supplyNet: NetNameSchema,
  }),
  z.object({
    kind: z.literal('voltage_divider'),
    topRef: DesignatorSchema,
    bottomRef: DesignatorSchema,
    inputNet: NetNameSchema,
    midNet: NetNameSchema,
    groundNet: NetNameSchema,
    expectedRatio: z.number().gt(0).lt(1),
    tolerancePct: z.number().positive().default(5),
  }),
]);

export const CircuitIRSchema = z.object({
  schemaVersion: z.literal(IR_SCHEMA_VERSION).default(IR_SCHEMA_VERSION),
  projectName: z
    .string()
    .regex(/^[a-zA-Z0-9-]+$/, 'Project name must match ^[a-zA-Z0-9-]+$'),
  bomSha256: Sha256Schema,
  blocks: z.array(CircuitBlockSchema).min(1),
  components: z.array(ComponentInstanceSchema).min(1),
  nets: z.array(CircuitNetSchema).min(1),
  noConnect: z.array(PinEndpointSchema).default([]),
  intents: z.array(DesignIntentRuleSchema).default([]),
});

export type CircuitBlock = z.infer<typeof CircuitBlockSchema>;
export type ComponentInstance = z.infer<typeof ComponentInstanceSchema>;
export type PinEndpoint = z.infer<typeof PinEndpointSchema>;
export type CircuitNet = z.infer<typeof CircuitNetSchema>;
export type DesignIntentRule = z.infer<typeof DesignIntentRuleSchema>;
export type CircuitIR = z.infer<typeof CircuitIRSchema>;
