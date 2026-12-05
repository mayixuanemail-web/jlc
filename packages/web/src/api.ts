import type {
  ApiEnvelope,
  ArtifactKind,
  AuditReport,
  Job,
  ProjectStatus,
  ProjectSummary,
} from './types.js';

export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = code;
    this.status = status;
  }
}

async function parseEnvelope<T>(res: Response): Promise<T> {
  const body = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || body.ok !== true) {
    const error = body.error ?? { code: 'INTERNAL_ERROR', message: `HTTP ${res.status}` };
    throw new ApiRequestError(error.code, error.message, res.status);
  }
  return body.data as T;
}

export interface CreateProjectInput {
  dir: string;
  title?: string;
  prompt?: string;
  name?: string;
}

export const api = {
  async listProjects(): Promise<ProjectSummary[]> {
    const data = await parseEnvelope<{ projects: ProjectSummary[] }>(
      await fetch('/api/projects'),
    );
    return data.projects;
  },

  async createProject(input: CreateProjectInput): Promise<{ projectId: string }> {
    const data = await parseEnvelope<{ projectId: string }>(
      await fetch('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
    return data;
  },

  async getStatus(projectId: string): Promise<ProjectStatus> {
    const data = await parseEnvelope<ProjectStatus>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/status`),
    );
    return data;
  },

  async validateSpec(projectId: string): Promise<unknown> {
    return parseEnvelope(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/spec/validate`, {
        method: 'POST',
      }),
    );
  },

  async resolveBom(projectId: string): Promise<{ partCount: number }> {
    const data = await parseEnvelope<{ partCount: number }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/bom/resolve`, {
        method: 'POST',
      }),
    );
    return data;
  },

  async approveGate(projectId: string, gate: 'gate1' | 'gate2' | 'gate3', approvedBy?: string): Promise<unknown> {
    return parseEnvelope(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/gates/${gate}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(approvedBy !== undefined ? { approvedBy } : {}),
      }),
    );
  },

  async submitJob(projectId: string, kind: 'sch_compile' | 'pcb_compile' | 'run', auto = false): Promise<{ jobId: string }> {
    const data = await parseEnvelope<{ jobId: string }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/jobs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, auto }),
      }),
    );
    return data;
  },

  async listJobs(projectId: string): Promise<Job[]> {
    const data = await parseEnvelope<{ jobs: Job[] }>(
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/jobs`),
    );
    return data.jobs;
  },

  async getJob(jobId: string): Promise<Job> {
    const data = await parseEnvelope<{ job: Job }>(
      await fetch(`/api/jobs/${encodeURIComponent(jobId)}`),
    );
    return data.job;
  },

  async followJobEvents(jobId: string, onEvent: (event: { type: string; at?: string; data?: unknown }) => void): Promise<void> {
    const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/events`);
    if (!res.ok || !res.body) {
      throw new ApiRequestError('INTERNAL_ERROR', `SSE stream failed: HTTP ${res.status}`, res.status);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
        if (dataLine !== undefined) {
          onEvent(JSON.parse(dataLine.slice(6)) as { type: string; data?: unknown });
        }
      }
    }
  },

  artifactUrl(projectId: string, kind: ArtifactKind): string {
    return `/api/projects/${encodeURIComponent(projectId)}/artifacts/${kind}`;
  },

  async runAudit(eprj3Dir: string, circuit?: string): Promise<AuditReport> {
    const data = await parseEnvelope<AuditReport>(
      await fetch('/api/audit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(circuit !== undefined ? { eprj3Dir, circuit } : { eprj3Dir }),
      }),
    );
    return data;
  },
};
