import {
  cancelAutoJob,
  exportPcbDsn,
  getAllRatlines,
  getAutoJobStatus,
  importPcbSes,
  openAndActivatePcbDocument,
  startAutoRouting,
  type ManagedSession,
} from '@jlc/bridge';
import type { PcbIR } from '@jlc/ir';
import { CompilerError } from './errors.js';

export interface RouterBackendRequest {
  pcbIR: PcbIR;
  pcbUuid: string;
  session?: ManagedSession;
  dsnContent?: string;
  timeoutMs?: number;
  pollInitialMs?: number;
  pollMaxMs?: number;
}

export interface RouterBackendResult {
  backendName: string;
  routedNets: number;
  unroutedRatlines: number;
  durationMs: number;
  sesContent?: string;
}

/** Pluggable PCB routing backend interface (`LcedaUltraFastRouter` or external Specctra DSN/SES). */
export interface IRouterBackend {
  readonly name: string;
  route(request: RouterBackendRequest): Promise<RouterBackendResult>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function countConfiguredNets(pcbIR: PcbIR): number {
  const nets = new Set<string>();
  for (const nc of pcbIR.netClasses) {
    for (const n of nc.nets) {
      nets.add(n);
    }
  }
  return nets.size;
}

/**
 * Default EasyEDA Pro asynchronous ULTRA_FAST autorouter.
 */
export class LcedaUltraFastRouter implements IRouterBackend {
  readonly name = 'lceda-ultra-fast';

  async route(request: RouterBackendRequest): Promise<RouterBackendResult> {
    const start = performance.now();
    const { session, pcbUuid, pcbIR } = request;
    if (!session) {
      throw new CompilerError(
        'PCB_ROUTING_FAILED',
        `LcedaUltraFastRouter requires an active ManagedSession (pcbUuid=${pcbUuid})`,
        { backend: this.name, pcbUuid },
      );
    }

    const timeoutMs = request.timeoutMs ?? 90_000;
    const pollMaxMs = request.pollMaxMs ?? 1_500;
    let pollDelayMs = request.pollInitialMs ?? 300;

    try {
      await openAndActivatePcbDocument(session, pcbUuid, Math.min(30_000, timeoutMs));

      const engineConfig = {
        layers: [
          { id: 1, dir: 'V' },
          { id: 2, dir: 'H' },
        ],
        classes: pcbIR.netClasses.map((nc) => ({
          name: nc.name,
          nets: [...nc.nets],
          width: nc.traceWidthMil,
          priority: nc.priority,
        })),
      };

      const { jobId } = await startAutoRouting(session, {
        optimization: 'ULTRA_FAST',
        existingPrimitiveMode: 'REMOVE',
        engineConfig,
      });

      const deadline = Date.now() + timeoutMs;
      while (true) {
        const jobStatus = await getAutoJobStatus(session, jobId);
        const state =
          (typeof jobStatus?.state === 'string' ? jobStatus.state : undefined) ??
          (typeof jobStatus?.status === 'string' ? jobStatus.status : undefined);

        if (state === 'completed') {
          break;
        }
        if (
          state === 'failed' ||
          state === 'canceled' ||
          state === 'cancelled' ||
          state === 'error'
        ) {
          throw new CompilerError(
            'PCB_ROUTING_FAILED',
            `Autorouter job "${jobId}" ended with status "${state}": ${jobStatus?.message ?? 'no message'}`,
            { backend: this.name, pcbUuid, jobId, status: jobStatus },
          );
        }
        if (Date.now() >= deadline) {
          try {
            await cancelAutoJob(session, jobId);
          } catch {
            // ignore cancellation error after timeout
          }
          throw new CompilerError(
            'PCB_ROUTING_FAILED',
            `Autorouter job "${jobId}" timed out after ${timeoutMs}ms (last status=${String(state)})`,
            { backend: this.name, pcbUuid, jobId, timeoutMs, status: jobStatus },
          );
        }

        await sleep(pollDelayMs);
        pollDelayMs = Math.min(pollMaxMs, Math.round(pollDelayMs * 1.4));
      }

      const ratlines = await getAllRatlines(session);
      const unroutedRatlines =
        typeof ratlines.total === 'number'
          ? ratlines.total
          : Array.isArray(ratlines.items)
            ? ratlines.items.length
            : 0;
      return {
        backendName: this.name,
        routedNets: countConfiguredNets(pcbIR),
        unroutedRatlines,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
      };
    } catch (err) {
      if (err instanceof CompilerError) throw err;
      throw new CompilerError(
        'PCB_ROUTING_FAILED',
        `LcedaUltraFastRouter failed for pcbUuid "${pcbUuid}": ${err instanceof Error ? err.message : String(err)}`,
        { backend: this.name, pcbUuid },
        err,
      );
    }
  }
}

export interface SpecctraExternalRouterOptions {
  dsnExecutor?: (dsnContent: string) => Promise<string>;
}

/**
 * Pluggable external Specctra DSN/SES router slot (e.g. FreeRouting).
 */
export class SpecctraExternalRouter implements IRouterBackend {
  readonly name = 'specctra-external';
  private readonly dsnExecutor?: (dsnContent: string) => Promise<string>;

  constructor(options?: SpecctraExternalRouterOptions) {
    this.dsnExecutor = options?.dsnExecutor;
  }

  async route(request: RouterBackendRequest): Promise<RouterBackendResult> {
    if (!this.dsnExecutor) {
      throw new CompilerError(
        'ROUTER_NOT_IMPLEMENTED',
        'SpecctraExternalRouter external DSN/SES integration is not wired in this build',
        { backend: this.name, pcbUuid: request.pcbUuid },
      );
    }

    const start = performance.now();
    const { session, pcbUuid, pcbIR } = request;
    if (!session) {
      throw new CompilerError(
        'PCB_ROUTING_FAILED',
        `SpecctraExternalRouter requires an active ManagedSession (pcbUuid=${pcbUuid})`,
        { backend: this.name, pcbUuid },
      );
    }

    try {
      const dsnText =
        request.dsnContent ?? (await exportPcbDsn(session, pcbIR.projectName)).text;
      const sesContent = await this.dsnExecutor(dsnText);
      if (!sesContent || sesContent.trim().length === 0) {
        throw new CompilerError(
          'PCB_ROUTING_FAILED',
          'External DSN executor returned empty SES content',
          { backend: this.name, pcbUuid },
        );
      }

      await importPcbSes(session, `${pcbIR.projectName}.ses`, sesContent);
      const ratlines = await getAllRatlines(session);
      const unroutedRatlines =
        typeof ratlines.total === 'number'
          ? ratlines.total
          : Array.isArray(ratlines.items)
            ? ratlines.items.length
            : 0;

      return {
        backendName: this.name,
        routedNets: countConfiguredNets(pcbIR),
        unroutedRatlines,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        sesContent,
      };
    } catch (err) {
      if (err instanceof CompilerError) throw err;
      throw new CompilerError(
        'PCB_ROUTING_FAILED',
        `SpecctraExternalRouter failed for pcbUuid "${pcbUuid}": ${err instanceof Error ? err.message : String(err)}`,
        { backend: this.name, pcbUuid },
        err,
      );
    }
  }
}
