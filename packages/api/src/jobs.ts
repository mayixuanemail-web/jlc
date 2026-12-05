export type JobKind = 'sch_compile' | 'pcb_compile' | 'run';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface JobEvent {
  type: string;
  at: string;
  data?: unknown;
}

export interface Job {
  readonly id: string;
  readonly projectId: string;
  readonly kind: JobKind;
  readonly auto: boolean;
  status: JobStatus;
  readonly createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: unknown;
  error?: { code: string; message: string; details?: Record<string, unknown> };
  events: JobEvent[];
}

export class JobConflictError extends Error {
  readonly code = 'JOB_CONFLICT';

  constructor(
    readonly jobKind: JobKind,
    readonly activeJobId: string,
  ) {
    super(
      `A ${jobKind} job is already queued or running for this project (activeJobId=${activeJobId})`,
    );
    this.name = 'JobConflictError';
  }

  get envelope() {
    return {
      ok: false as const,
      error: {
        code: this.code,
        message: this.message,
        details: { jobKind: this.jobKind, activeJobId: this.activeJobId },
      },
    };
  }
}

function generateJobId(): string {
  return `job-${crypto.randomUUID()}`;
}

/**
 * In-memory job registry: one job per (project, kind) — minute-scale engine
 * stages are submitted as 202 jobs and advanced through SSE events.
 */
export class JobRegistry {
  private readonly jobs = new Map<string, Job>();
  private readonly byProject = new Map<string, Job[]>();

  submit(projectId: string, kind: JobKind, auto: boolean): Job {
    const active = this.byProject
      .get(projectId)
      ?.find((j) => j.kind === kind && (j.status === 'queued' || j.status === 'running'));
    if (active) {
      throw new JobConflictError(kind, active.id);
    }

    const job: Job = {
      id: generateJobId(),
      projectId,
      kind,
      auto,
      status: 'queued',
      createdAt: new Date().toISOString(),
      events: [{ type: 'queued', at: new Date().toISOString() }],
    };
    this.jobs.set(job.id, job);
    const list = this.byProject.get(projectId) ?? [];
    list.push(job);
    this.byProject.set(projectId, list);
    return job;
  }

  get(jobId: string): Job | undefined {
    return this.jobs.get(jobId);
  }

  list(projectId: string): Job[] {
    return [...(this.byProject.get(projectId) ?? [])];
  }

  /** Append an event and advance status; terminal states are final. */
  emit(jobId: string, event: JobEvent): void {
    const job = this.jobs.get(jobId);
    if (job === undefined) {
      return;
    }
    job.events.push(event);
    if (event.type === 'started') {
      job.status = 'running';
      job.startedAt = event.at;
    } else if (event.type === 'succeeded') {
      job.status = 'succeeded';
      job.finishedAt = event.at;
      if (event.data !== undefined) {
        job.result = event.data;
      }
    } else if (event.type === 'failed') {
      job.status = 'failed';
      job.finishedAt = event.at;
      if (event.data !== undefined) {
        job.error = event.data as Job['error'];
      }
    }
  }

  fail(jobId: string, err: unknown): void {
    const code = err instanceof Error && 'code' in err ? String(err.code) : 'STAGE_EXECUTION_FAILED';
    const message = err instanceof Error ? err.message : String(err);
    const details =
      err !== null && typeof err === 'object' && 'details' in err
        ? (err as { details?: Record<string, unknown> }).details
        : undefined;
    this.emit(jobId, {
      type: 'failed',
      at: new Date().toISOString(),
      data: { code, message, ...(details !== undefined ? { details } : {}) },
    });
  }
}
