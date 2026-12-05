import { existsSync, statSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { loadEprj3Project, runAllOfflineGates } from '@jlc/eprj3';
import {
  BomLockSchema,
  CircuitIRSchema,
  HardwareSpecSchema,
  PcbIRSchema,
  parseJsonFile,
  parseYamlFile,
  type BomLock,
  type CircuitIR,
  type HardwareSpec,
  type PcbIR,
  type WishInput,
} from '@jlc/ir';
import {
  WORKFLOW_FILES,
  WorkflowManager,
  type GateName,
  type ProjectArtifacts,
  type SyncAndValidateResult,
  type WorkflowStateFile,
} from '@jlc/workflow';
import { runAudit, type AuditResult } from './audit.js';
import { httpError as buildHttpError, type HttpError } from './errors.js';
import type { Job, JobKind, JobRegistry } from './jobs.js';

export interface ProjectRecord {
  readonly id: string;
  readonly dir: string;
  readonly registeredAt: string;
}

function generateProjectId(): string {
  return `proj-${crypto.randomUUID()}`;
}

/** Server-side project registry: the browser only ever sees opaque project ids. */
export class ProjectRegistry {
  private readonly records = new Map<string, ProjectRecord>();

  register(dir: string): ProjectRecord {
    const existing = [...this.records.values()].find((r) => resolve(r.dir) === resolve(dir));
    if (existing) {
      return existing;
    }
    const record: ProjectRecord = {
      id: generateProjectId(),
      dir: resolve(dir),
      registeredAt: new Date().toISOString(),
    };
    this.records.set(record.id, record);
    return record;
  }

  get(id: string): ProjectRecord | undefined {
    return this.records.get(id);
  }

  list(): ProjectRecord[] {
    return [...this.records.values()];
  }
}

export type ArtifactKind =
  | 'schematic_png'
  | 'pcb_top_png'
  | 'pcb_bottom_png'
  | 'gerber_zip'
  | 'bom_csv'
  | 'cpl_csv'
  | 'delivery_report_md'
  | 'delivery_report_json';

const ARTIFACT_FIELD_BY_KIND: Record<ArtifactKind, keyof ProjectArtifacts> = {
  schematic_png: 'schematicPng',
  pcb_top_png: 'pcbTopPng',
  pcb_bottom_png: 'pcbBottomPng',
  gerber_zip: 'gerberZip',
  bom_csv: 'bomCsv',
  cpl_csv: 'cplCsv',
  delivery_report_md: 'deliveryReportMd',
  delivery_report_json: 'deliveryReportJson',
};

export interface ReadArtifactResult {
  path: string;
  contentType: string;
  fileName: string;
}

function readArtifact(
  state: WorkflowStateFile,
  kind: ArtifactKind,
): ReadArtifactResult {
  const artifacts = state.projectArtifacts;
  if (artifacts === undefined) {
    throw new Error(`No artifacts recorded for state (project=${state.projectName})`);
  }
  const field = ARTIFACT_FIELD_BY_KIND[kind];
  const absPath = artifacts[field];
  if (absPath === undefined || !existsSync(absPath) || !statSync(absPath).isFile()) {
    throw new Error(`Artifact '${kind}' is not available yet`);
  }
  // Path-traversal guard: artifacts must live inside the project directory.
  const projectRoot = resolve(state.projectDir);
  if (resolve(absPath) !== projectRoot && !resolve(absPath).startsWith(`${projectRoot}${sep}`)) {
    throw new Error(`Artifact '${kind}' path escapes the project directory`);
  }
  return {
    path: absPath,
    contentType: contentTypeFor(absPath),
    fileName: basename(absPath),
  };
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
  '.csv': 'text/csv; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export function contentTypeFor(filePath: string): string {
  const ext = filePath.slice(filePath.lastIndexOf('.'));
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

function parseGateParam(raw: string): GateName {
  const norm = raw.trim().toLowerCase();
  if (norm === '1' || norm === 'gate1') return 'gate1';
  if (norm === '2' || norm === 'gate2') return 'gate2';
  if (norm === '3' || norm === 'gate3') return 'gate3';
  throw new Error(`Invalid gate "${raw}"; expected 1|2|3 or gate1|gate2|gate3`);
}

function parseJobKind(raw: unknown): JobKind {
  if (raw === 'sch_compile' || raw === 'pcb_compile' || raw === 'run') {
    return raw;
  }
  throw new Error(`Invalid job kind "${String(raw)}"; expected sch_compile|pcb_compile|run`);
}

export interface RouteContext {
  manager: WorkflowManager;
  registry: JobRegistry;
  projects: ProjectRegistry;
}

export interface StreamDescriptor {
  path: string;
  contentType: string;
  fileName: string;
}

export type HandlerOutcome =
  | { status: number; data: unknown }
  | { status: number; stream: StreamDescriptor }
  | HttpError;

export type RouteHandler = (
  ctx: RouteContext,
  params: Record<string, string>,
  body: unknown,
) => Promise<HandlerOutcome>;

function requireParam(params: Record<string, string>, name: string): string {
  const value = params[name];
  if (value === undefined) {
    throw httpError('INVALID_USAGE', `Missing path parameter "${name}"`);
  }
  return value;
}

function httpError(
  code: string,
  message: string,
  details?: unknown,
): HttpError {
  return buildHttpError(code, message, details);
}

async function readIr<T>(
  dir: string,
  fileName: string,
  parser: () => Promise<T>,
  label: string,
): Promise<T> {
  const filePath = join(dir, fileName);
  if (!existsSync(filePath)) {
    throw new Error(`Missing ${fileName} in ${dir}`);
  }
  try {
    return await parser();
  } catch (err) {
    throw new Error(
      `Invalid ${label} (${filePath}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function requireProject(ctx: RouteContext, id: string): ProjectRecord {
  const record = ctx.projects.get(id);
  if (record === undefined) {
    throw httpError('WORKSPACE_NOT_INITIALIZED', `Unknown project id "${id}"`);
  }
  return record;
}

/** Run a submitted job against the engine, emitting started/succeeded/failed events. */
export async function executeJob(ctx: RouteContext, job: Job): Promise<void> {
  const record = ctx.projects.get(job.projectId);
  if (record === undefined) {
    ctx.registry.emit(job.id, {
      type: 'failed',
      at: new Date().toISOString(),
      data: { code: 'WORKSPACE_NOT_INITIALIZED', message: `Unknown project id "${job.projectId}"` },
    });
    return;
  }
  ctx.registry.emit(job.id, { type: 'started', at: new Date().toISOString() });
  try {
    if (job.kind === 'sch_compile') {
      const { state } = await ctx.manager.compileSchematicStage(record.dir);
      ctx.registry.emit(job.id, { type: 'succeeded', at: new Date().toISOString(), data: { state } });
    } else if (job.kind === 'pcb_compile') {
      const { state } = await ctx.manager.compilePcbStage(record.dir);
      ctx.registry.emit(job.id, { type: 'succeeded', at: new Date().toISOString(), data: { state } });
    } else {
      const res = await ctx.manager.runWorkflow(record.dir, { auto: job.auto });
      ctx.registry.emit(job.id, {
        type: 'succeeded',
        at: new Date().toISOString(),
        data: { pausedAtGate: res.pausedAtGate, state: res.state },
      });
    }
  } catch (err) {
    ctx.registry.fail(job.id, err);
  }
}

export function createRouteHandlers(): Record<string, RouteHandler> {
  return {
    'GET /api/health': async () => ({ status: 200, data: { status: 'ok' } }),

    'POST /api/projects': async (ctx, _params, body) => {
      const rec = (body ?? {}) as { dir?: unknown; title?: unknown; prompt?: unknown; name?: unknown };
      const dir = rec.dir;
      if (typeof dir !== 'string' || dir.trim().length === 0) {
        return httpError('INVALID_USAGE', 'Body field "dir" (non-empty string) is required');
      }
      let wishOverride: WishInput | undefined;
      if (rec.title !== undefined || rec.prompt !== undefined) {
        if (typeof rec.title !== 'string' || rec.title.trim().length === 0 ||
            typeof rec.prompt !== 'string' || rec.prompt.trim().length === 0) {
          return httpError(
            'INVALID_USAGE',
            'Both "title" and "prompt" must be non-empty strings when creating wish.yaml',
          );
        }
        wishOverride = {
          schemaVersion: '1.0.0',
          projectName: typeof rec.name === 'string' && rec.name.trim().length > 0 ? rec.name : basename(resolve(dir)),
          title: rec.title,
          prompt: rec.prompt,
          constraints: [],
          targetApps: [],
        };
      } else if (rec.name !== undefined) {
        return httpError('INVALID_USAGE', '"name" requires "title" and "prompt" when creating wish.yaml');
      }
      const record = ctx.projects.register(dir);
      const state = await ctx.manager.initProject(record.dir, wishOverride);
      return { status: 200, data: { projectId: record.id, state } };
    },

    'GET /api/projects': async (ctx) => {
      const items = [];
      for (const record of ctx.projects.list()) {
        try {
          const status = await ctx.manager.getStatus(record.dir);
          items.push({
            projectId: record.id,
            projectName: status.state.projectName,
            currentState: status.state.currentState,
            invalidatedGates: status.invalidatedGates,
          });
        } catch (err) {
          items.push({
            projectId: record.id,
            dir: record.dir,
            error: { code: 'STAGE_EXECUTION_FAILED', message: err instanceof Error ? err.message : String(err) },
          });
        }
      }
      return { status: 200, data: { projects: items } };
    },

    'GET /api/projects/:id/status': async (ctx, params) => {
      const projectId = requireParam(params, 'id');
      const record = requireProject(ctx, projectId);
      const status: SyncAndValidateResult = await ctx.manager.getStatus(record.dir);
      return {
        status: 200,
        data: {
          projectId: record.id,
          state: status.state,
          invalidatedGates: status.invalidatedGates,
          reasons: status.reasons,
        },
      };
    },

    'POST /api/projects/:id/spec/validate': async (ctx, params) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const state = await ctx.manager.validateSpecStage(record.dir);
      return { status: 200, data: { projectId: record.id, state } };
    },

    'POST /api/projects/:id/bom/resolve': async (ctx, params) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const { state, bomLock } = await ctx.manager.resolveBomStage(record.dir);
      return {
        status: 200,
        data: { projectId: record.id, state, partCount: bomLock.parts.length, bomLock },
      };
    },

    'POST /api/projects/:id/gates/:gate/approve': async (ctx, params, body) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const gate = parseGateParam(requireParam(params, 'gate'));
      const approvedBy = (body as { approvedBy?: unknown } | null)?.approvedBy;
      if (approvedBy !== undefined && (typeof approvedBy !== 'string' || approvedBy.trim().length === 0)) {
        return httpError('INVALID_USAGE', '"approvedBy" must be a non-empty string');
      }
      const state = await ctx.manager.approveGate(record.dir, gate, {
        ...(approvedBy !== undefined ? { approvedBy } : {}),
      });
      return { status: 200, data: { projectId: record.id, gate, state } };
    },

    'POST /api/projects/:id/jobs': async (ctx, params, body) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const kind = parseJobKind((body as { kind?: unknown } | null)?.kind);
      const auto = (body as { auto?: unknown } | null)?.auto === true;
      const job = ctx.registry.submit(record.id, kind, auto);
      void executeJob(ctx, job).catch((err) => {
        ctx.registry.fail(job.id, err);
      });
      return { status: 202, data: { projectId: record.id, jobId: job.id, job } };
    },

    'GET /api/projects/:id/jobs': async (ctx, params) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      return { status: 200, data: { projectId: record.id, jobs: ctx.registry.list(record.id) } };
    },

    'GET /api/jobs/:jobId': async (ctx, params) => {
      const jobId = requireParam(params, 'jobId');
      const job = ctx.registry.get(jobId);
      if (job === undefined) {
        return httpError('WORKSPACE_NOT_INITIALIZED', `Unknown job id "${jobId}"`);
      }
      return { status: 200, data: { job } };
    },

    'GET /api/projects/:id/spec': async (ctx, params) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const spec = await readIr(
        record.dir,
        WORKFLOW_FILES.spec,
        () => parseYamlFile(join(record.dir, WORKFLOW_FILES.spec), HardwareSpecSchema),
        'spec.yaml',
      );
      return { status: 200, data: { projectId: record.id, spec } };
    },

    'GET /api/projects/:id/bom': async (ctx, params) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const bomLock = await readIr(
        record.dir,
        WORKFLOW_FILES.bom,
        () => parseJsonFile(join(record.dir, WORKFLOW_FILES.bom), BomLockSchema),
        'bom.lock.json',
      );
      return { status: 200, data: { projectId: record.id, bomLock } };
    },

    'GET /api/projects/:id/circuit': async (ctx, params) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const circuit = await readIr(
        record.dir,
        WORKFLOW_FILES.circuit,
        () => parseJsonFile(join(record.dir, WORKFLOW_FILES.circuit), CircuitIRSchema),
        'circuit.ir.json',
      );
      return { status: 200, data: { projectId: record.id, circuit } };
    },

    'GET /api/projects/:id/pcb': async (ctx, params) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const pcb = await readIr(
        record.dir,
        WORKFLOW_FILES.pcb,
        () => parseJsonFile(join(record.dir, WORKFLOW_FILES.pcb), PcbIRSchema),
        'pcb.ir.json',
      );
      return { status: 200, data: { projectId: record.id, pcb } };
    },

    'GET /api/projects/:id/artifacts/:kind': async (ctx, params) => {
      const record = requireProject(ctx, requireParam(params, 'id'));
      const kind = params.kind;
      if (kind === undefined || !(kind in ARTIFACT_FIELD_BY_KIND)) {
        return httpError('INVALID_USAGE', `Unknown artifact kind "${kind ?? ''}"`);
      }
      let state: WorkflowStateFile;
      try {
        state = (await ctx.manager.getStatus(record.dir)).state;
      } catch (err) {
        return httpError('STAGE_EXECUTION_FAILED', err instanceof Error ? err.message : String(err));
      }
      try {
        const artifact = readArtifact(state, kind as ArtifactKind);
        return { status: 200, stream: { path: artifact.path, contentType: artifact.contentType, fileName: artifact.fileName } };
      } catch (err) {
        return httpError('WORKSPACE_NOT_INITIALIZED', err instanceof Error ? err.message : String(err));
      }
    },

    'POST /api/audit': async (_ctx, _params, body) => {
      const rec = (body ?? {}) as { eprj3Dir?: unknown; circuit?: unknown };
      if (typeof rec.eprj3Dir !== 'string' || rec.eprj3Dir.trim().length === 0) {
        return httpError('INVALID_USAGE', 'Body field "eprj3Dir" (non-empty string) is required');
      }
      let result: AuditResult;
      try {
        result = await runAudit(rec.eprj3Dir, typeof rec.circuit === 'string' ? rec.circuit : undefined);
      } catch (err) {
        return httpError('INVALID_IR_FILE', err instanceof Error ? err.message : String(err));
      }
      return {
        status: 200,
        data: {
          ok: result.ok,
          stage: result.stage,
          gates: result.audit.gates,
          netlistAudit: result.audit.netlistAudit,
          totalDurationMs: result.audit.totalDurationMs,
        },
      };
    },
  };
}
