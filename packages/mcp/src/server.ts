import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEprj3Project, runAllOfflineGates } from '@jlc/eprj3';
import { CircuitIRSchema, parseJsonFile, type CircuitIR } from '@jlc/ir';
import {
  GateNameSchema,
  WorkflowError,
  WorkflowManager,
} from '@jlc/workflow';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z, ZodError } from 'zod';

export interface JlcWishMcpServerDeps {
  workflowManager?: WorkflowManager;
}

class McpToolError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    details?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'McpToolError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

function sanitizeForJson(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { byteLength: value.byteLength };
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeForJson);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = sanitizeForJson(v);
      }
    }
    return out;
  }
  return value;
}

function formatToolSuccess(data: Record<string, unknown>) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(sanitizeForJson({ ok: true, ...data }), null, 2),
      },
    ],
  };
}

function extractErrorEnvelope(err: unknown): {
  code: string;
  message: string;
  details?: unknown;
} {
  if (err instanceof WorkflowError || err instanceof McpToolError) {
    return {
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    };
  }
  if (err instanceof ZodError) {
    return {
      code: 'VALIDATION_ERROR',
      message: err.message,
      details: { issues: err.issues },
    };
  }
  if (err instanceof Error) {
    const maybeCode = (err as { code?: unknown }).code;
    const maybeDetails = (err as { details?: unknown }).details;
    return {
      code:
        typeof maybeCode === 'string' && maybeCode.length > 0
          ? maybeCode
          : 'MCP_TOOL_ERROR',
      message: err.message,
      ...(maybeDetails !== undefined ? { details: maybeDetails } : {}),
    };
  }
  return {
    code: 'MCP_TOOL_ERROR',
    message: String(err),
  };
}

function formatToolError(err: unknown) {
  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          sanitizeForJson({ ok: false, error: extractErrorEnvelope(err) }),
          null,
          2,
        ),
      },
    ],
  };
}

/**
 * Create the `jlc-wish-mcp` MCP server exposing the 8 hardware-wish tools.
 * Never writes non-protocol bytes to `stdout` (`StdioServerTransport` owns `stdout`).
 */
export function createJlcWishMcpServer(
  deps: JlcWishMcpServerDeps = {},
): McpServer {
  const workflowManager = deps.workflowManager ?? new WorkflowManager();
  const server = new McpServer({
    name: 'jlc-wish-mcp',
    version: '0.1.0',
  });

  server.registerTool(
    'wish_status',
    {
      description:
        'Inspect current hardware wish workflow state, IR SHA-256 locks, gate approvals, and any upstream invalidations.',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
      },
    },
    async ({ projectDir }) => {
      try {
        const status = await workflowManager.getStatus(projectDir);
        return formatToolSuccess({
          state: status.state,
          invalidatedGates: status.invalidatedGates,
          reasons: status.reasons,
        });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_validate_spec',
    {
      description:
        'Validate spec.yaml against HardwareSpecSchema and V1 design guardrails (G001-G008), advancing state to SPEC_DRAFT.',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
      },
    },
    async ({ projectDir }) => {
      try {
        const state = await workflowManager.validateSpecStage(projectDir);
        return formatToolSuccess({ state });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_resolve_bom',
    {
      description:
        'Resolve BOM parts against the Golden Catalog and live LCSC library, writing bom.lock.json and advancing to BOM_LOCKED.',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
      },
    },
    async ({ projectDir }) => {
      try {
        const { state, bomLock } =
          await workflowManager.resolveBomStage(projectDir);
        return formatToolSuccess({ state, bomLock });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_approve_gate',
    {
      description:
        'Record human approval for Gate 1 (Spec+BOM), Gate 2 (Schematic), or Gate 3 (PCB+Manufacturing) after verifying upstream SHA-256 integrity.',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
        gate: GateNameSchema.describe(
          'Gate identifier to approve: gate1, gate2, or gate3',
        ),
        approvedBy: z
          .string()
          .min(1)
          .optional()
          .describe('Approver name (defaults to "human")'),
      },
    },
    async ({ projectDir, gate, approvedBy }) => {
      try {
        const state = await workflowManager.approveGate(
          projectDir,
          gate,
          approvedBy !== undefined ? { approvedBy } : undefined,
        );
        return formatToolSuccess({ gate, state });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_compile_sch',
    {
      description:
        'Compile circuit.ir.json and bom.lock.json into a verified .eprj3 schematic and schematic PNG (requires Gate 1 approval).',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
      },
    },
    async ({ projectDir }) => {
      try {
        const { state, result } =
          await workflowManager.compileSchematicStage(projectDir);
        return formatToolSuccess({ state, result });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_compile_pcb',
    {
      description:
        'Compile, route, pour, verify, and export Gerber/BOM/CPL/PNGs for pcb.ir.json from the persisted .eprj3 workspace (requires Gate 2 approval).',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
      },
    },
    async ({ projectDir }) => {
      try {
        const { state, result } =
          await workflowManager.compilePcbStage(projectDir);
        return formatToolSuccess({ state, result });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_run',
    {
      description:
        'Run or resume the hardware wish workflow from the current synchronized state, pausing at unapproved human gates unless auto=true.',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
        auto: z
          .boolean()
          .optional()
          .describe(
            'When true, automatically approve Gates 1-3 after verification (defaults to false)',
          ),
      },
    },
    async ({ projectDir, auto }) => {
      try {
        const runResult = await workflowManager.runWorkflow(
          projectDir,
          auto !== undefined ? { auto } : undefined,
        );
        return formatToolSuccess({ ...runResult });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_audit_eprj3',
    {
      description:
        'Run offline @jlc/eprj3 G1-G5 verification gates and netlist parity audit on an .eprj3 project directory.',
      inputSchema: {
        eprj3Dir: z
          .string()
          .min(1)
          .describe('Path to the .eprj3 project directory to audit'),
        circuitIrPath: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Optional path to circuit.ir.json for 3-way IR/SCH/PCB netlist and design-intent verification',
          ),
      },
    },
    async ({ eprj3Dir, circuitIrPath }) => {
      try {
        const resolvedDir = resolve(eprj3Dir);
        if (!existsSync(resolvedDir) || !statSync(resolvedDir).isDirectory()) {
          throw new McpToolError(
            'EPRJ3_NOT_FOUND',
            `eprj3 directory does not exist or is not a directory: ${resolvedDir}`,
            { eprj3Dir: resolvedDir },
          );
        }

        let circuitIR: CircuitIR | undefined;
        if (circuitIrPath !== undefined) {
          const resolvedCircuitPath = resolve(circuitIrPath);
          if (!existsSync(resolvedCircuitPath)) {
            throw new McpToolError(
              'INVALID_IR_FILE',
              `Missing circuit.ir.json file: ${resolvedCircuitPath}`,
              { circuitIrPath: resolvedCircuitPath },
            );
          }
          try {
            circuitIR = await parseJsonFile(
              resolvedCircuitPath,
              CircuitIRSchema,
            );
          } catch (err) {
            throw new McpToolError(
              'INVALID_IR_FILE',
              `Invalid circuit.ir.json at ${resolvedCircuitPath}: ${err instanceof Error ? err.message : String(err)}`,
              { circuitIrPath: resolvedCircuitPath },
              err,
            );
          }
        }

        const project = await loadEprj3Project(resolvedDir);
        const hasPcbInManifest =
          Object.keys(project.manifest.profile?.pcbs ?? {}).length > 0;
        const stage =
          project.pcbs.length === 0 &&
          !hasPcbInManifest &&
          project.sheets.length > 0
            ? 'schematic'
            : 'full';

        const audit = runAllOfflineGates(project, {
          ...(circuitIR ? { circuitIR } : {}),
          stage,
        });

        return formatToolSuccess({
          eprj3Dir: resolvedDir,
          manifestValid: project.manifestValid,
          ...(project.manifestError
            ? { manifestError: project.manifestError }
            : {}),
          expectedFilesMissing: project.expectedFilesMissing,
          stage,
          audit,
        });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  return server;
}
