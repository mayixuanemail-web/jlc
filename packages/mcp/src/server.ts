import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEprj3Project, runAllOfflineGates } from '@jlc/eprj3';
import {
  BomPreferencesSchema,
  BomSelectionGoalSchema,
  CircuitIRSchema,
  ComponentOriginSchema,
  HardwareSpecSchema,
  WishInputSchema,
  parseJsonFile,
  type CircuitIR,
  type WishInput,
} from '@jlc/ir';
import {
  type AnalyzeBomNeedsOptions,
  type ApproveGateOptions,
  type CompilePcbStageOptions,
  type CompileSchematicStageOptions,
  GateNameSchema,
  type ProposeBomStageOptions,
  type ResolveBomStageOptions,
  type ResolveBomStageResult,
  type RunWorkflowOptions,
  type RunWorkflowResult,
  type SearchCatalogPartsOptions,
  type WorkflowBomNeedsAnalysis,
  WorkflowError,
  WorkflowManager,
  type WorkflowStateFile,
  type GateName,
  type SyncAndValidateResult,
} from '@jlc/workflow';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z, ZodError } from 'zod';
import { getMcpSchemaGuide, SCHEMA_TARGETS } from './schemas-guide.js';

export interface JlcWishMcpServerDeps {
  workflowManager?: McpWorkflowManager;
}

/**
 * Structural view of the `WorkflowManager` methods the MCP server actually
 * invokes. Both the real `WorkflowManager` and lightweight test doubles satisfy
 * this interface without casts (method syntax keeps returns bivariant).
 */
export interface McpPartEvaluation {
  lcscId?: string;
  partKey?: string;
  name?: string;
  description?: string;
  value?: string;
  package?: string;
  manufacturer?: string;
  jlcTier?: 'basic' | 'extended';
  origin?: 'domestic' | 'international' | 'unknown';
  solderability?: 'easy' | 'medium' | 'hard';
  integrationLevel?: 'high' | 'medium' | 'low';
  formFactor?: 'smd_passive' | 'ic' | 'module' | 'connector' | 'electromechanical';
  requiresExternalRf?: boolean;
  features?: readonly string[];
  score?: number;
  satisfiesHardConstraints?: boolean;
  unmetConstraints?: readonly string[];
  matchedReasons?: readonly string[];
  tradeoffs?: readonly string[];
  warnings?: readonly string[];
  source?: 'golden_catalog' | 'parametric_db' | 'live_search' | 'mixed';
  /** Live-stock quantity when the live library reports it. */
  stock?: number;
  /** Live unit price in USD when the live library reports it. */
  priceUsd?: number;
  /** Live datasheet URL when the live library reports it. */
  datasheetUrl?: string;
  /** Connector gender classification when present. */
  gender?: string;
  /** Structured electrical specs extracted from the candidate. */
  electricalSpecs?: object;
}

export interface McpEffectivePreferences {
  goals?: readonly string[];
  preferredPassivePackage?: string;
  allowedPassivePackages?: readonly string[];
  origin?: string;
  avoidPackages?: readonly string[];
  allowBareRfChip?: boolean;
  preferModule?: boolean;
}

export interface McpBomProposalItem {
  role?: string;
  description?: string;
  count?: number;
  candidates?: readonly McpPartEvaluation[];
}

export interface McpBomProposalResult {
  projectName?: string;
  specSha256?: string;
  effectivePreferences?: McpEffectivePreferences;
  conflicts?: readonly string[];
  warnings?: readonly string[];
  clarificationQuestions?: ReadonlyArray<{
    id?: string;
    topic?: string;
    question?: string;
    options?: readonly string[];
  }>;
  allHardConstraintsSatisfied?: boolean;
  proposals?: readonly McpBomProposalItem[];
  /** WP-E: requirement slots without a fully-resolving proposal candidate. */
  unresolvedSlots?: number;
  /** WP-E: deterministic cost summary across unique SKUs. */
  costSummary?: unknown;
  /** WP-E: deterministic B001-B009 engineering lint report (advisory). */
  lintReport?: unknown;
}

export interface McpSearchPartsResult {
  req?: unknown;
  source: 'golden_catalog' | 'parametric_db' | 'live_search' | 'mixed';
  candidates: readonly McpPartEvaluation[];
  appliedPreferences?: McpEffectivePreferences;
  warnings?: readonly string[];
}

/** Shared defaults for batch searches (per-query fields win). */
export interface McpSearchCatalogPartsBatchOptions {
  source?: 'catalog' | 'local' | 'auto' | 'live';
  catalogPath?: string;
}

/** Result of one batch search call. */
export interface McpSearchCatalogPartsBatchResult {
  results: readonly McpSearchPartsResult[];
  totalQueries: number;
  batchElapsedMs: number;
}

/** Options for the reference-block discovery tool. */
export interface McpGetReferenceBlocksOptions {
  query?: string;
  tags?: string[];
  category?: string;
  maxResults?: number;
}

export interface McpWorkflowManager {
  initProject(
    projectDir: string,
    wishOverride?: WishInput,
  ): Promise<WorkflowStateFile>;
  getStatus(projectDir: string): Promise<SyncAndValidateResult>;
  validateSpecStage(projectDir: string): Promise<WorkflowStateFile>;
  resolveBomStage(
    projectDir: string,
    options?: ResolveBomStageOptions,
  ): Promise<ResolveBomStageResult>;
  analyzeBomNeeds(options: AnalyzeBomNeedsOptions): Promise<WorkflowBomNeedsAnalysis>;
  searchCatalogParts(
    options: SearchCatalogPartsOptions,
  ): Promise<McpSearchPartsResult>;
  /**
   * WP-F: run many structured part queries in ONE call, sharing at most one
   * warm read-only session. Optional on the structural interface — the MCP
   * server falls back to sequential `searchCatalogParts` calls when a
   * lightweight manager omits it.
   */
  searchCatalogPartsBatch?(
    queries: readonly SearchCatalogPartsOptions[],
    shared?: McpSearchCatalogPartsBatchOptions,
  ): Promise<McpSearchCatalogPartsBatchResult>;
  /**
   * WP-F: match curated V1 reference circuit blocks for a natural-language
   * query. Optional; `wish_get_reference_blocks` reports `TOOL_NOT_SUPPORTED`
   * when the injected manager omits it.
   */
  getReferenceBlocks?(
    options?: McpGetReferenceBlocksOptions,
  ): Promise<unknown>;
  proposeBomStage(
    projectDir: string,
    options?: ProposeBomStageOptions,
  ): Promise<McpBomProposalResult>;
  approveGate(
    projectDir: string,
    gate: GateName,
    options?: ApproveGateOptions,
  ): Promise<WorkflowStateFile>;
  compileSchematicStage(
    projectDir: string,
    options?: CompileSchematicStageOptions,
  ): Promise<{ state: WorkflowStateFile; result: unknown }>;
  compilePcbStage(
    projectDir: string,
    options?: CompilePcbStageOptions,
  ): Promise<{ state: WorkflowStateFile; result: unknown }>;
  runWorkflow(
    projectDir: string,
    options?: RunWorkflowOptions,
  ): Promise<RunWorkflowResult>;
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

function formatToolSuccess(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          sanitizeForJson({ ok: true, ...(data as Record<string, unknown>) }),
          null,
          2,
        ),
      },
    ],
  };
}

/**
 * DEF-06: build the structured MCP error envelope. `WorkflowError.details`
 * already carries `causeCode` / `causeDetails` (triedQueries, unmetConstraints,
 * closestCandidates) merged in by the workflow stage wrappers, so the envelope
 * must forward `details` verbatim instead of reducing errors to plain strings.
 */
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

/** Omit `undefined` option properties so forwarded option bags stay clean. */
function defineOption<T extends object>(
  entries: readonly (readonly [string, unknown])[],
): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out as T;
}

/** One structured part search query shared by `wish_search_parts` and `wish_search_parts_batch`. */
const SINGLE_SEARCH_QUERY_OBJECT = z.object({
  query: z
    .string()
    .optional()
    .describe('Natural-language or keyword query, e.g. "国产带蓝牙功能的mcu"'),
  role: z
    .string()
    .optional()
    .describe('Explicit structured role (defaults to first role detected in query)'),
  category: z
    .string()
    .optional()
    .describe('Golden Catalog category filter'),
  preferredPackage: z
    .string()
    .optional()
    .describe('Preferred package constraint'),
  origin: ComponentOriginSchema.optional().describe(
    'Origin constraint: domestic, international, or any',
  ),
  requiredFeatures: z
    .array(z.string())
    .optional()
    .describe('Mandatory feature tags (hard constraint)'),
  goals: z
    .array(BomSelectionGoalSchema)
    .optional()
    .describe('Soft goals: easy_solder, high_integration, low_cost, compact, jlc_basic_first, domestic_first'),
  preferModule: z
    .boolean()
    .optional()
    .describe('Prefer module-form parts (e.g. onboard-antenna BLE modules)'),
  allowBareRfChip: z
    .boolean()
    .optional()
    .describe('Explicitly allow bare RF SoCs (keeps G005 antenna warnings attached)'),
  limit: z
    .number()
    .int()
    .positive()
    .max(50)
    .optional()
    .describe('Maximum candidates (default 10, max 50)'),
  // WP-C2 Plane A structured filters (all optional).
  mounting: z
    .enum(['smd', 'through_hole', 'any'])
    .optional()
    .describe('Mounting style constraint'),
  gender: z
    .enum(['male', 'female', 'any'])
    .optional()
    .describe('Connector gender constraint'),
  ohms: z
    .number()
    .finite()
    .positive()
    .optional()
    .describe('Resistance in ohms'),
  farads: z
    .number()
    .finite()
    .positive()
    .optional()
    .describe('Capacitance in farads'),
  henrys: z
    .number()
    .finite()
    .positive()
    .optional()
    .describe('Inductance in henrys'),
  minPowerW: z
    .number()
    .finite()
    .positive()
    .optional()
    .describe('Minimum power rating in watts'),
  minVoltageV: z
    .number()
    .finite()
    .positive()
    .optional()
    .describe('Minimum voltage rating in volts'),
  minCurrentA: z
    .number()
    .finite()
    .positive()
    .optional()
    .describe('Minimum current rating in amps'),
  pinCount: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Exact pin count'),
  pitchMm: z
    .number()
    .finite()
    .positive()
    .optional()
    .describe('Pin pitch in mm'),
  requiredCapabilities: z
    .array(z.string().min(1))
    .optional()
    .describe('Mandatory capability keys (hard constraint)'),
  avoidPackages: z
    .array(z.string().min(1))
    .optional()
    .describe('Packages to avoid (Tier 2 hard constraint)'),
  basicOnly: z
    .boolean()
    .optional()
    .describe('Restrict hits to JLCPCB Basic-tier parts'),
  inStockOnly: z
    .boolean()
    .optional()
    .describe('Restrict hits to verified-stock parts'),
});

/**
 * Create the `jlc-wish-mcp` MCP server exposing the 15 hardware-wish tools
 * (8 pipeline tools + 7 interactive BOM consultation / schema discovery /
 * batch search / reference-block tools). Never writes non-protocol bytes to
 * `stdout` (`StdioServerTransport` owns `stdout`).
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
        'Resolve BOM parts against the Golden Catalog and live LCSC library, writing bom.lock.json and advancing to BOM_LOCKED. Returns per-requirement resolutions, aggregated warnings, preference conflicts, the 1:1 requirementBindings map, the deterministic lintReport (B001-B009), and the costSummary whenever the manager produces them (DEF-05 / DEF-06).',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
      },
    },
    async ({ projectDir }) => {
      try {
        const result = await workflowManager.resolveBomStage(projectDir);
        return formatToolSuccess({
          state: result.state,
          bomLock: result.bomLock,
          ...(result.resolutions !== undefined
            ? { resolutions: result.resolutions }
            : {}),
          ...(result.warnings !== undefined
            ? { warnings: result.warnings }
            : {}),
          ...(result.conflicts !== undefined
            ? { conflicts: result.conflicts }
            : {}),
          ...(result.lintReport !== undefined
            ? { lintReport: result.lintReport }
            : {}),
          ...(result.costSummary !== undefined
            ? { costSummary: result.costSummary }
            : {}),
          ...(result.requirementBindings !== undefined
            ? { requirementBindings: result.requirementBindings }
            : {}),
        });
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

  server.registerTool(
    'wish_init',
    {
      description:
        'Initialize a hardware wish workspace: validate wish.yaml (or the inline wish argument) and write state.json at INIT.',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
        wish: WishInputSchema.optional().describe(
          'Optional inline wish (WishInputSchema); required when wish.yaml does not yet exist on disk',
        ),
      },
    },
    async ({ projectDir, wish }) => {
      try {
        const state = await workflowManager.initProject(projectDir, wish);
        return formatToolSuccess({ projectDir, state });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_get_schema',
    {
      description:
        'Read-only schema discovery: exact Zod field documentation for wish/spec/BOM preferences/circuit/pcb IRs plus Golden Catalog statistics. Pass includeParts: true (with target "all" or "bomCatalog") to also receive the compact Golden Catalog part index. Never mutates state and never requires projectDir.',
      inputSchema: {
        target: z
          .enum(SCHEMA_TARGETS)
          .optional()
          .describe(
            'Schema section to document: all, wish, spec, bomPreferences, circuit, pcb, or bomCatalog (default "all")',
          ),
        includeExamples: z
          .boolean()
          .optional()
          .describe('Include minimal valid examples (default true)'),
        includeParts: z
          .boolean()
          .optional()
          .describe(
            'Include the compact Golden Catalog part index on bomCatalog (default false)',
          ),
      },
    },
    async ({ target, includeExamples, includeParts }) => {
      try {
        const guide = getMcpSchemaGuide({
          ...(target !== undefined ? { target } : {}),
          ...(includeExamples !== undefined ? { includeExamples } : {}),
          ...(includeParts !== undefined ? { includeParts } : {}),
        });
        return formatToolSuccess(guide);
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_analyze_bom',
    {
      description:
        'Interactive BOM consultation: turn customer phrases ("0603", "易于焊接", "高集成度", "国产蓝牙MCU") into structured bomPreferences, detected roles/features, conflicts, and clarifying questions. Read-only; at least one of projectDir, prompt, spec, or wish is required.',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .optional()
          .describe('Workspace directory whose wish.yaml / spec.yaml drive the analysis'),
        prompt: z
          .string()
          .min(1)
          .optional()
          .describe('Free-form customer prompt'),
        spec: HardwareSpecSchema.optional().describe(
          'Inline HardwareSpec (alternative to reading spec.yaml from projectDir)',
        ),
        wish: z
          .union([WishInputSchema, z.string()])
          .optional()
          .describe('Inline wish (object or raw text)'),
        catalogPath: z
          .string()
          .optional()
          .describe('Golden Catalog JSON path (analysis is text-only)'),
      },
    },
    async ({ projectDir, prompt, spec, wish, catalogPath }) => {
      try {
        const provided: string[] = [];
        if (projectDir !== undefined) provided.push('projectDir');
        if (prompt !== undefined) provided.push('prompt');
        if (spec !== undefined) provided.push('spec');
        if (wish !== undefined) provided.push('wish');
        if (provided.length === 0) {
          throw new McpToolError(
            'MISSING_ANALYSIS_INPUT',
            'wish_analyze_bom requires at least one of projectDir, prompt, spec, or wish',
            {
              provided,
              required: ['projectDir', 'prompt', 'spec', 'wish'],
            },
          );
        }

        const analysisOptions = defineOption<AnalyzeBomNeedsOptions>([
          ['projectDir', projectDir],
          ['prompt', prompt],
          ['spec', spec],
          ['wish', wish],
          ['catalogPath', catalogPath],
        ] as const);
        const analysis = await workflowManager.analyzeBomNeeds(analysisOptions);
        return formatToolSuccess({ ...analysis });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_search_parts',
    {
      description:
        'Search Golden Catalog / live LCSC parts by natural-language query or structured constraints (incl. WP-C2 Plane A filters: mounting, gender, ohms/farads/henrys, minPowerW/minVoltageV/minCurrentA, pinCount, pitchMm, requiredCapabilities, avoidPackages, basicOnly, inStockOnly), returning scored candidates with hard-constraint satisfaction flags (satisfiesHardConstraints, unmetConstraints, warnings).',
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe('Natural-language or keyword query, e.g. "国产带蓝牙功能的mcu"'),
        role: z
          .string()
          .optional()
          .describe('Explicit structured role (defaults to first role detected in query)'),
        category: z
          .string()
          .optional()
          .describe('Golden Catalog category filter'),
        preferredPackage: z
          .string()
          .optional()
          .describe('Preferred package constraint'),
        origin: ComponentOriginSchema.optional().describe(
          'Origin constraint: domestic, international, or any',
        ),
        requiredFeatures: z
          .array(z.string())
          .optional()
          .describe('Mandatory feature tags (hard constraint)'),
        goals: z
          .array(BomSelectionGoalSchema)
          .optional()
          .describe('Soft goals: easy_solder, high_integration, low_cost, compact, jlc_basic_first, domestic_first'),
        preferModule: z
          .boolean()
          .optional()
          .describe('Prefer module-form parts (e.g. onboard-antenna BLE modules)'),
        allowBareRfChip: z
          .boolean()
          .optional()
          .describe('Explicitly allow bare RF SoCs (keeps G005 antenna warnings attached)'),
        limit: z
          .number()
          .int()
          .positive()
          .max(50)
          .optional()
          .describe('Maximum candidates (default 10, max 50)'),
        catalogPath: z
          .string()
          .optional()
          .describe('Golden Catalog JSON path'),
        source: z
          .enum(['catalog', 'local', 'auto', 'live'])
          .optional()
          .describe('Resolution source: catalog (zero-Electron), local, auto, or live'),
        // WP-C2 Plane A structured filters (all optional).
        mounting: z
          .enum(['smd', 'through_hole', 'any'])
          .optional()
          .describe('Mounting style constraint'),
        gender: z
          .enum(['male', 'female', 'any'])
          .optional()
          .describe('Connector gender constraint'),
        ohms: z
          .number()
          .finite()
          .positive()
          .optional()
          .describe('Resistance in ohms'),
        farads: z
          .number()
          .finite()
          .positive()
          .optional()
          .describe('Capacitance in farads'),
        henrys: z
          .number()
          .finite()
          .positive()
          .optional()
          .describe('Inductance in henrys'),
        minPowerW: z
          .number()
          .finite()
          .positive()
          .optional()
          .describe('Minimum power rating in watts'),
        minVoltageV: z
          .number()
          .finite()
          .positive()
          .optional()
          .describe('Minimum voltage rating in volts'),
        minCurrentA: z
          .number()
          .finite()
          .positive()
          .optional()
          .describe('Minimum current rating in amps'),
        pinCount: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Exact pin count'),
        pitchMm: z
          .number()
          .finite()
          .positive()
          .optional()
          .describe('Pin pitch in mm'),
        requiredCapabilities: z
          .array(z.string().min(1))
          .optional()
          .describe('Mandatory capability keys (hard constraint)'),
        avoidPackages: z
          .array(z.string().min(1))
          .optional()
          .describe('Packages to avoid (Tier 2 hard constraint)'),
        basicOnly: z
          .boolean()
          .optional()
          .describe('Restrict hits to JLCPCB Basic-tier parts'),
        inStockOnly: z
          .boolean()
          .optional()
          .describe('Restrict hits to verified-stock parts'),
      },
    },
    async ({
      query,
      role,
      category,
      preferredPackage,
      origin,
      requiredFeatures,
      goals,
      preferModule,
      allowBareRfChip,
      limit,
      catalogPath,
      source,
      mounting,
      gender,
      ohms,
      farads,
      henrys,
      minPowerW,
      minVoltageV,
      minCurrentA,
      pinCount,
      pitchMm,
      requiredCapabilities,
      avoidPackages,
      basicOnly,
      inStockOnly,
    }) => {
      try {
        const searchOptions = defineOption<SearchCatalogPartsOptions>([
          ['query', query],
          ['role', role],
          ['category', category],
          ['preferredPackage', preferredPackage],
          ['origin', origin],
          ['requiredFeatures', requiredFeatures],
          ['goals', goals],
          ['preferModule', preferModule],
          ['allowBareRfChip', allowBareRfChip],
          ['limit', limit],
          ['catalogPath', catalogPath],
          ['source', source],
          ['mounting', mounting],
          ['gender', gender],
          ['ohms', ohms],
          ['farads', farads],
          ['henrys', henrys],
          ['minPowerW', minPowerW],
          ['minVoltageV', minVoltageV],
          ['minCurrentA', minCurrentA],
          ['pinCount', pinCount],
          ['pitchMm', pitchMm],
          ['requiredCapabilities', requiredCapabilities],
          ['avoidPackages', avoidPackages],
          ['basicOnly', basicOnly],
          ['inStockOnly', inStockOnly],
        ] as const);
        const result = await workflowManager.searchCatalogParts(searchOptions);
        return formatToolSuccess({
          ...result,
          candidateCount: result.candidates.length,
        });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_propose_bom',
    {
      description:
        'Non-mutating BOM proposal preview: Top-K Golden Catalog / live candidates for every spec.bomRequirements item with conflict tradeoffs, the deterministic lintReport (B001-B009), the costSummary across unique SKUs, and unresolvedSlots (requirement slots without a fully-resolving candidate). Never writes bom.lock.json or state.json.',
      inputSchema: {
        projectDir: z
          .string()
          .min(1)
          .describe('Path to the hardware wish workspace directory'),
        source: z
          .enum(['catalog', 'local', 'auto', 'live'])
          .optional()
          .describe('Resolution source: catalog (default), local, auto, or live'),
        topK: z
          .number()
          .int()
          .positive()
          .max(10)
          .optional()
          .describe('Candidates per requirement (default 3, max 10)'),
        bomPreferencesOverride: BomPreferencesSchema.optional().describe(
          'Global BOM preferences that win over spec.bomPreferences and parsed wish text',
        ),
        catalogPath: z
          .string()
          .optional()
          .describe('Golden Catalog JSON path'),
      },
    },
    async ({ projectDir, source, topK, bomPreferencesOverride, catalogPath }) => {
      try {
        const proposeOptions = defineOption<ProposeBomStageOptions>([
          ['source', source],
          ['topK', topK],
          ['bomPreferencesOverride', bomPreferencesOverride],
          ['catalogPath', catalogPath],
        ] as const);
        const proposal = await workflowManager.proposeBomStage(
          projectDir,
          proposeOptions,
        );
        return formatToolSuccess({ ...proposal });
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_search_parts_batch',
    {
      description:
        'WP-F: run many structured part queries in ONE call (max 20), sharing at most one warm read-only session; per-query fields win over the shared source/catalogPath. Returns { results, totalQueries, batchElapsedMs } with the same scored candidates as wish_search_parts (satisfiesHardConstraints, unmetConstraints, warnings).',
      inputSchema: {
        queries: z
          .array(SINGLE_SEARCH_QUERY_OBJECT)
          .min(1)
          .max(20)
          .describe('Structured part queries (1-20); per-query fields win over the shared options'),
        source: z
          .enum(['catalog', 'local', 'auto', 'live'])
          .optional()
          .describe('Shared resolution source applied to every query unless a query overrides it'),
        catalogPath: z
          .string()
          .optional()
          .describe('Shared Golden Catalog JSON path applied to every query'),
      },
    },
    async ({ queries, source, catalogPath }) => {
      try {
        const shared = defineOption<McpSearchCatalogPartsBatchOptions>([
          ['source', source],
          ['catalogPath', catalogPath],
        ] as const);
        let batch: McpSearchCatalogPartsBatchResult;
        if (typeof workflowManager.searchCatalogPartsBatch === 'function') {
          batch = await workflowManager.searchCatalogPartsBatch(queries, shared);
        } else {
          // Resilient fallback for lightweight managers without the batch hook.
          const results: McpSearchPartsResult[] = [];
          for (const query of queries) {
            results.push(await workflowManager.searchCatalogParts(query));
          }
          batch = { results, totalQueries: queries.length, batchElapsedMs: 0 };
        }
        return formatToolSuccess(batch);
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'wish_get_reference_blocks',
    {
      description:
        'WP-F: discover curated V1 reference circuit blocks (power rails, MCU cores, buses, sensors, actuators, ...) matched against a natural-language query, each block carrying its required & companion LCSC slots (recommendedLcscId + alternatives) and key design rules.',
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe('Natural-language query, e.g. "RS485" or "24V buck"'),
        tags: z
          .array(z.string().min(1))
          .optional()
          .describe('Tag filter; a block must carry every tag (case-insensitive)'),
        category: z
          .string()
          .optional()
          .describe(
            'Category filter: power, mcu, interface, sensor, actuator, audio, indicator, connector',
          ),
        maxResults: z
          .number()
          .int()
          .positive()
          .max(16)
          .optional()
          .describe('Result cap (default 6, max 16)'),
      },
    },
    async ({ query, tags, category, maxResults }) => {
      try {
        if (typeof workflowManager.getReferenceBlocks !== 'function') {
          throw new McpToolError(
            'TOOL_NOT_SUPPORTED',
            'wish_get_reference_blocks is not supported by the injected workflow manager',
          );
        }
        const blocks = await workflowManager.getReferenceBlocks(
          defineOption<McpGetReferenceBlocksOptions>([
            ['query', query],
            ['tags', tags],
            ['category', category],
            ['maxResults', maxResults],
          ] as const),
        );
        return formatToolSuccess(blocks);
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  return server;
}
