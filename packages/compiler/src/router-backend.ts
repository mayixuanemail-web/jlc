import type { ManagedSession } from '@jlc/bridge';
import type { PcbIR } from '@jlc/ir';
import { CompilerError } from './errors.js';

export interface RouterBackendRequest {
  pcbIR: PcbIR;
  pcbUuid: string;
  session?: ManagedSession;
  dsnContent?: string;
  timeoutMs?: number;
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

/**
 * Default EasyEDA Pro asynchronous ULTRA_FAST autorouter slot (implemented in M4 PCB compiler).
 */
export class LcedaUltraFastRouter implements IRouterBackend {
  readonly name = 'lceda-ultra-fast';

  async route(request: RouterBackendRequest): Promise<RouterBackendResult> {
    throw new CompilerError(
      'ROUTER_NOT_IMPLEMENTED',
      `LcedaUltraFastRouter PCB routing execution is scheduled for Milestone M4 (pcbUuid=${request.pcbUuid})`,
      { backend: this.name, pcbUuid: request.pcbUuid },
    );
  }
}

/**
 * Reserved external Specctra DSN/SES router plugin slot (e.g. FreeRouting).
 */
export class SpecctraExternalRouter implements IRouterBackend {
  readonly name = 'specctra-external';

  async route(request: RouterBackendRequest): Promise<RouterBackendResult> {
    throw new CompilerError(
      'ROUTER_NOT_IMPLEMENTED',
      'SpecctraExternalRouter external DSN/SES integration is not wired in this build',
      { backend: this.name, pcbUuid: request.pcbUuid },
    );
  }
}
