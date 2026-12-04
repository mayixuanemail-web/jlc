import { BridgeError } from '../errors.js';
import type { ManagedSession } from '../session.js';

export interface AutoRoutingProps {
  RoutingNets?: string[];
  ignoreNets?: string[];
  optimization?: 'ULTRA_FAST' | 'FAST' | 'MEDIUM' | 'SLOW' | string;
  layers?: number[];
  cornerStyle?: string;
  existingPrimitiveMode?: string;
  engineConfig?: Record<string, unknown>;
}

export interface AutoJobStatus {
  jobId: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'canceled' | string;
  progress?: number;
  message?: string;
  [key: string]: unknown;
}

export interface PcbDrcResult {
  passed?: boolean;
  ok?: boolean;
  violations?: unknown[];
  groups?: unknown[];
  [key: string]: unknown;
}

/**
 * Evaluate serialized inner DRC execution result from `PCB_Drc.checkDetailed()`.
 * Any `INCOMPLETE_RESULT` or thrown error is converted to `BridgeError('DRC_INCOMPLETE_RESULT')`
 * so incomplete DRC checks are NEVER treated as passing.
 */
export function parsePcbDrcDetailedResponse(payload: {
  ok: boolean;
  result?: PcbDrcResult;
  errorCode?: string;
  errorMessage?: string;
}): PcbDrcResult {
  if (!payload.ok) {
    throw new BridgeError(
      'DRC_INCOMPLETE_RESULT',
      `PCB_Drc.checkDetailed failed [${payload.errorCode ?? 'INCOMPLETE_RESULT'}]: ${payload.errorMessage ?? 'DRC rules failed to complete'}`,
      {
        errorCode: payload.errorCode ?? 'INCOMPLETE_RESULT',
        errorMessage: payload.errorMessage,
      },
    );
  }
  if (!payload.result || typeof payload.result !== 'object') {
    throw new BridgeError(
      'DRC_INCOMPLETE_RESULT',
      'PCB_Drc.checkDetailed returned empty result',
    );
  }
  return payload.result;
}

/** Open a document tab by UUID and wait until editor rendering/model is ready. */
export async function openAndWaitForDocument(
  session: ManagedSession,
  documentUuid: string,
  timeoutMs = 30_000,
): Promise<string> {
  const tabId = await session.invoke<string | undefined>(
    `
const { documentUuid, timeoutMs } = __CLI__.args;
const tabId = await eda.dmt_EditorControl.openDocument(documentUuid);
if (!tabId) return undefined;
await eda.dmt_EditorControl.waitForDocumentReady(tabId, timeoutMs);
return tabId;
`,
    { args: { documentUuid, timeoutMs }, timeoutMs: timeoutMs + 5_000 },
  );

  if (!tabId) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to open document tab for "${documentUuid}"`,
      { documentUuid },
    );
  }
  return tabId;
}

/** Import netlist/changes from schematic (`schematicUuid` — NOT sheet page UUID), skipping UI prompt with `force = true`. */
export async function importChangesFromSchematic(
  session: ManagedSession,
  schematicUuid: string,
  force = true,
): Promise<void> {
  const ok = await session.invoke<boolean>(
    `
const { schematicUuid, force } = __CLI__.args;
return Boolean(await eda.pcb_Document.importChanges(schematicUuid, force));
`,
    { args: { schematicUuid, force } },
  );
  if (!ok) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `PCB_Document.importChanges(${schematicUuid}, ${force}) returned false`,
      { schematicUuid, force },
    );
  }
}

export async function startAutoRouting(
  session: ManagedSession,
  props?: AutoRoutingProps,
): Promise<{ jobId: string }> {
  const handle = await session.invoke<{ jobId?: string }>(
    `
const props = { ...(__CLI__.args.props || {}) };
if (typeof EPCB_AutoRoutingOptimization !== 'undefined' && typeof props.optimization === 'string') {
  const key = props.optimization;
  if (EPCB_AutoRoutingOptimization[key] !== undefined) {
    props.optimization = EPCB_AutoRoutingOptimization[key];
  }
} else if (props.optimization === undefined && typeof EPCB_AutoRoutingOptimization !== 'undefined') {
  props.optimization = EPCB_AutoRoutingOptimization.ULTRA_FAST;
}
return await eda.pcb_Document.startAutoRouting(props);
`,
    { args: { props: props ?? { optimization: 'ULTRA_FAST' } } },
  );
  if (!handle?.jobId) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      'PCB_Document.startAutoRouting did not return a jobId',
    );
  }
  return { jobId: handle.jobId };
}

export async function getAutoJobStatus(
  session: ManagedSession,
  jobId: string,
): Promise<AutoJobStatus | null> {
  return await session.invoke<AutoJobStatus | null>(
    `return (await eda.pcb_Document.getAutoJobStatus(__CLI__.args.jobId)) ?? null;`,
    { args: { jobId } },
  );
}

export async function cancelAutoJob(
  session: ManagedSession,
  jobId: string,
): Promise<void> {
  await session.invoke<unknown>(
    `return await eda.pcb_Document.cancelAutoJob(__CLI__.args.jobId);`,
    { args: { jobId } },
  );
}

export async function getRatlines(
  session: ManagedSession,
  options?: Record<string, unknown>,
): Promise<{
  items: unknown[];
  nextCursor?: string;
  hasMore: boolean;
  total?: number;
}> {
  return await session.invoke(
    `return await eda.pcb_Document.getRatlines(__CLI__.args.options);`,
    { args: { ...(options ? { options } : {}) } },
  );
}

export async function rebuildAllCopperRegions(
  session: ManagedSession,
): Promise<unknown[]> {
  return await session.invoke<unknown[]>(
    `return (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()) || [];`,
  );
}

export async function rebuildCopperRegionsByLayer(
  session: ManagedSession,
  layer: number | string,
): Promise<unknown[]> {
  return await session.invoke<unknown[]>(
    `return (await eda.pcb_PrimitivePour.rebuildCopperRegionsByLayer(__CLI__.args.layer)) || [];`,
    { args: { layer } },
  );
}

export async function beginPcbCommandGroup(
  session: ManagedSession,
  name?: string,
): Promise<unknown> {
  return await session.invoke(
    `return await eda.pcb_Document.beginCommandGroup(__CLI__.args.name);`,
    { args: { ...(name ? { name } : {}) } },
  );
}

export async function commitPcbCommandGroup(
  session: ManagedSession,
): Promise<unknown> {
  return await session.invoke(`return await eda.pcb_Document.commitCommandGroup();`);
}

export async function rollbackPcbCommandGroup(
  session: ManagedSession,
): Promise<unknown> {
  return await session.invoke(
    `return await eda.pcb_Document.rollbackCommandGroup();`,
  );
}

export async function savePcbDocument(session: ManagedSession): Promise<void> {
  const ok = await session.invoke<boolean>(`return Boolean(await eda.pcb_Document.save());`);
  if (!ok) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      'PCB_Document.save() returned false',
    );
  }
}

export async function runPcbDrcDetailed(
  session: ManagedSession,
  options?: { includeGroups?: boolean },
): Promise<PcbDrcResult> {
  const payload = await session.invoke<{
    ok: boolean;
    result?: PcbDrcResult;
    errorCode?: string;
    errorMessage?: string;
  }>(
    `
try {
  const result = await eda.pcb_Drc.checkDetailed(__CLI__.args.options);
  return { ok: true, result };
} catch (e) {
  return {
    ok: false,
    errorCode: e?.code || e?.name || 'INCOMPLETE_RESULT',
    errorMessage: e?.message || String(e),
  };
}
`,
    { args: { ...(options ? { options } : {}) } },
  );
  return parsePcbDrcDetailedResponse(payload);
}
