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
if (typeof EPCB_AutoRoutingExistingPrimitiveMode !== 'undefined' && typeof props.existingPrimitiveMode === 'string') {
  const key = props.existingPrimitiveMode;
  if (EPCB_AutoRoutingExistingPrimitiveMode[key] !== undefined) {
    props.existingPrimitiveMode = EPCB_AutoRoutingExistingPrimitiveMode[key];
  }
}
if (typeof EPCB_AutoRoutingCornerStyle !== 'undefined' && typeof props.cornerStyle === 'string') {
  const key = props.cornerStyle;
  if (EPCB_AutoRoutingCornerStyle[key] !== undefined) {
    props.cornerStyle = EPCB_AutoRoutingCornerStyle[key];
  }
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
): Promise<{ groupId?: string } | unknown> {
  return await session.invoke(
    `return await eda.pcb_Document.beginCommandGroup(__CLI__.args.name);`,
    { args: { ...(name ? { name } : {}) } },
  );
}

export async function commitPcbCommandGroup(
  session: ManagedSession,
  groupId?: string,
): Promise<unknown> {
  return await session.invoke(
    `return await eda.pcb_Document.commitCommandGroup(__CLI__.args.groupId);`,
    { args: { ...(groupId !== undefined ? { groupId } : {}) } },
  );
}

export async function rollbackPcbCommandGroup(
  session: ManagedSession,
  groupId?: string,
): Promise<unknown> {
  return await session.invoke(
    `return await eda.pcb_Document.rollbackCommandGroup(__CLI__.args.groupId);`,
    { args: { ...(groupId !== undefined ? { groupId } : {}) } },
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

export interface PcbCanvasOrigin {
  offsetX: number;
  offsetY: number;
}

export interface CreatePcbMountingHoleOptions {
  padNumber?: string;
  x: number;
  y: number;
  drillMil: number;
  outerMil?: number;
  rotation?: number;
  net?: string;
  metallization?: boolean;
  primitiveLock?: boolean;
}

export interface PcbPadBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PcbPadSnapshot {
  primitiveId: string;
  padNumber: string;
  x: number;
  y: number;
  rotation: number;
  width: number;
  height: number;
  layer: number;
  net: string;
  shape: unknown[];
  hole: unknown[] | null;
  bbox: PcbPadBBox;
}

export interface PcbComponentSnapshot {
  primitiveId: string;
  designator: string;
  name: string;
  layer: number;
  x: number;
  y: number;
  rotation: number;
  pads: PcbPadSnapshot[];
}

export interface PcbComponentUpdate {
  primitiveId: string;
  x?: number;
  y?: number;
  rotation?: number;
  layer?: number;
  primitiveLock?: boolean;
  designator?: string;
  name?: string;
}

export interface BatchModifyPcbComponentsResult {
  updatedCount: number;
  primitiveIds: string[];
  groupId?: string;
}

export interface PcbNetClassConfig {
  name: string;
  nets: string[];
  traceWidthMil?: number;
  clearanceMil?: number;
  viaDiameterMil?: number;
  viaHoleMil?: number;
  color?: { r: number; g: number; b: number; alpha: number } | null;
}

export interface PcbManufacturingRulesInput {
  minTraceWidthMil?: number;
  minClearanceMil?: number;
  minDrillMil?: number;
  minAnnularRingMil?: number;
  copperToEdgeMil?: number;
  defaultViaDiameterMil?: number;
  defaultViaHoleMil?: number;
}

export interface ConfigurePcbDesignRulesOptions {
  netClasses?: PcbNetClassConfig[];
  manufacturingRules?: PcbManufacturingRulesInput;
}

export interface ConfigurePcbDesignRulesResult {
  netClassesCreated: string[];
  netClassesUpdated: string[];
  ruleConfigUpdated: boolean;
  netRulesUpdated: boolean;
}

export interface AllRatlinesResult {
  items: unknown[];
  total: number;
}

export interface CreatePcbPourOptions {
  net: string;
  layer: 'top' | 'bottom' | 1 | 2;
  path: readonly (string | number)[];
  fillMethod?: 'solid' | '45grid' | '90grid';
  preserveSilos?: boolean;
  pourName?: string;
  priority?: number;
  lineWidthMil?: number;
  primitiveLock?: boolean;
}

export interface CreatePcbPourResult {
  primitiveId: string;
  pourName?: string;
  priority?: number;
}

export interface ExportedBinaryFile {
  fileName: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array;
}

export interface ExportedCsvFile {
  fileName: string;
  text: string;
  bytes: Uint8Array;
}

export interface ExportedDsnFile extends ExportedBinaryFile {
  text: string;
}

export interface ExportPcbSidePngOptions {
  tabId?: string;
  side: 'top' | 'bottom';
  settleMs?: number;
  fileName?: string;
}

/**
 * Open a PCB document tab, wait until ready, and activate it so canvas/routing/DRC APIs
 * target the active PCB document.
 */
export async function openAndActivatePcbDocument(
  session: ManagedSession,
  pcbUuid: string,
  timeoutMs = 30_000,
): Promise<string> {
  const res = await session.invoke<{
    ok: boolean;
    tabId?: string;
    reason?: string;
  }>(
    `
const { pcbUuid, timeoutMs } = __CLI__.args;
const tabId = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!tabId) {
  return { ok: false, reason: 'openDocument returned undefined' };
}
const ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, timeoutMs);
if (!ready) {
  return { ok: false, tabId, reason: 'waitForDocumentReady timed out or returned false' };
}
const activated = await eda.dmt_EditorControl.activateDocument(tabId);
if (!activated) {
  return { ok: false, tabId, reason: 'activateDocument returned false' };
}
return { ok: true, tabId };
`,
    { args: { pcbUuid, timeoutMs }, timeoutMs: timeoutMs + 5_000 },
  );

  if (!res?.ok || !res.tabId) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to open and activate PCB document "${pcbUuid}": ${res?.reason ?? 'unknown error'}`,
      { pcbUuid, tabId: res?.tabId, reason: res?.reason },
    );
  }
  return res.tabId;
}

export async function setPcbCanvasOrigin(
  session: ManagedSession,
  x: number,
  y: number,
): Promise<void> {
  const ok = await session.invoke<boolean>(
    `
const { x, y } = __CLI__.args;
return Boolean(await eda.pcb_Document.setCanvasOrigin(x, y));
`,
    { args: { x, y } },
  );
  if (!ok) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `PCB_Document.setCanvasOrigin(${x}, ${y}) returned false`,
      { x, y },
    );
  }
}

export async function getPcbCanvasOrigin(
  session: ManagedSession,
): Promise<PcbCanvasOrigin> {
  const origin = await session.invoke<PcbCanvasOrigin | null | undefined>(
    `return await eda.pcb_Document.getCanvasOrigin();`,
  );
  if (
    !origin ||
    typeof origin.offsetX !== 'number' ||
    typeof origin.offsetY !== 'number'
  ) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      'PCB_Document.getCanvasOrigin() returned invalid origin',
      { origin },
    );
  }
  return { offsetX: origin.offsetX, offsetY: origin.offsetY };
}

/**
 * Create board outline polyline on Board Outline layer (`11`) from an EasyEDA polygon source array.
 */
export async function createPcbBoardOutline(
  session: ManagedSession,
  path: readonly (string | number)[],
  lineWidthMil = 10,
): Promise<{ primitiveId: string }> {
  const res = await session.invoke<{
    ok: boolean;
    primitiveId?: string;
    reason?: string;
  }>(
    `
const { path, lineWidthMil } = __CLI__.args;
const polygon = eda.pcb_MathPolygon.createPolygon(path);
if (!polygon) {
  return { ok: false, reason: 'PCB_MathPolygon.createPolygon returned undefined' };
}
const poly = await eda.pcb_PrimitivePolyline.create('', 11, polygon, lineWidthMil, false);
if (!poly) {
  return { ok: false, reason: 'PCB_PrimitivePolyline.create returned undefined' };
}
return { ok: true, primitiveId: poly.getState_PrimitiveId() };
`,
    { args: { path: [...path], lineWidthMil } },
  );

  if (!res?.ok || !res.primitiveId) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to create PCB board outline: ${res?.reason ?? 'unknown error'}`,
      { path, lineWidthMil },
    );
  }
  return { primitiveId: res.primitiveId };
}

/**
 * Create a non-plated (by default) mounting hole pad on Multi-Layer (`12`).
 */
export async function createPcbMountingHole(
  session: ManagedSession,
  options: CreatePcbMountingHoleOptions,
): Promise<{ primitiveId: string }> {
  const padNumber = options.padNumber ?? 'MH1';
  const outerMil =
    options.outerMil ?? Math.round((options.drillMil + 0.8 / 0.0254) * 100) / 100;
  const rotation = options.rotation ?? 0;
  const net = options.net ?? '';
  const metallization = options.metallization ?? false;
  const primitiveLock = options.primitiveLock ?? false;

  const res = await session.invoke<{
    ok: boolean;
    primitiveId?: string;
    reason?: string;
  }>(
    `
const { padNumber, x, y, rotation, outerMil, net, drillMil, metallization, primitiveLock } = __CLI__.args;
const pad = await eda.pcb_PrimitivePad.create(
  12,
  padNumber,
  x,
  y,
  rotation,
  ['ELLIPSE', outerMil, outerMil],
  net,
  ['ROUND', drillMil],
  0,
  0,
  0,
  metallization,
  0,
  undefined,
  null,
  null,
  primitiveLock,
);
if (!pad) {
  return { ok: false, reason: 'PCB_PrimitivePad.create returned undefined' };
}
return { ok: true, primitiveId: pad.getState_PrimitiveId() };
`,
    {
      args: {
        padNumber,
        x: options.x,
        y: options.y,
        rotation,
        outerMil,
        net,
        drillMil: options.drillMil,
        metallization,
        primitiveLock,
      },
    },
  );

  if (!res?.ok || !res.primitiveId) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to create PCB mounting hole "${padNumber}": ${res?.reason ?? 'unknown error'}`,
      { ...options, padNumber, outerMil },
    );
  }
  return { primitiveId: res.primitiveId };
}

/**
 * Read all live placed PCB components and their pad coordinates/sizes/bboxes in a single batched IPC call.
 */
export async function getAllPcbComponents(
  session: ManagedSession,
): Promise<PcbComponentSnapshot[]> {
  return await session.invoke<PcbComponentSnapshot[]>(
    `/*batch:getAllPcbComponents*/
const computePadGeom = (x, y, rotation, shape) => {
  if (!Array.isArray(shape) || shape.length === 0) {
    return {
      width: 0,
      height: 0,
      bbox: { minX: x, minY: y, maxX: x, maxY: y },
    };
  }
  const kind = String(shape[0]).toUpperCase();
  if (kind === 'POLYGON' && Array.isArray(shape[1])) {
    const coords = shape[1];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const rad = ((rotation || 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    for (let i = 0; i + 1 < coords.length; i += 2) {
      const lx = Number(coords[i]) || 0;
      const ly = Number(coords[i + 1]) || 0;
      const wx = x + lx * cos - ly * sin;
      const wy = y + lx * sin + ly * cos;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
    }
    if (!Number.isFinite(minX)) {
      return { width: 0, height: 0, bbox: { minX: x, minY: y, maxX: x, maxY: y } };
    }
    return {
      width: maxX - minX,
      height: maxY - minY,
      bbox: { minX, minY, maxX, maxY },
    };
  }
  const w = typeof shape[1] === 'number' ? shape[1] : 0;
  const h = typeof shape[2] === 'number' ? shape[2] : w;
  const rad = ((rotation || 0) * Math.PI) / 180;
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));
  const halfW = (w * absCos + h * absSin) / 2;
  const halfH = (w * absSin + h * absCos) / 2;
  return {
    width: w,
    height: h,
    bbox: {
      minX: x - halfW,
      minY: y - halfH,
      maxX: x + halfW,
      maxY: y + halfH,
    },
  };
};

const comps = (await eda.pcb_PrimitiveComponent.getAll()) || [];
const out = [];
for (const comp of comps) {
  const primitiveId = comp.getState_PrimitiveId();
  const rawPins = typeof comp.getAllPins === 'function'
    ? await comp.getAllPins()
    : await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(primitiveId);
  const pins = Array.isArray(rawPins) ? rawPins : [];
  const pads = pins.map((pin) => {
    const px = Number(pin.getState_X());
    const py = Number(pin.getState_Y());
    const prot = Number(pin.getState_Rotation() || 0);
    const shape = pin.getState_Pad ? pin.getState_Pad() : [];
    const hole = pin.getState_Hole ? (pin.getState_Hole() ?? null) : null;
    const geom = computePadGeom(px, py, prot, shape);
    return {
      primitiveId: pin.getState_PrimitiveId(),
      padNumber: String(pin.getState_PadNumber() ?? ''),
      x: px,
      y: py,
      rotation: prot,
      width: geom.width,
      height: geom.height,
      layer: Number(pin.getState_Layer()),
      net: String(pin.getState_Net() ?? ''),
      shape: Array.isArray(shape) ? shape : [],
      hole: Array.isArray(hole) ? hole : null,
      bbox: geom.bbox,
    };
  });
  out.push({
    primitiveId,
    designator: String(comp.getState_Designator() ?? ''),
    name: String(comp.getState_Name() ?? ''),
    layer: Number(comp.getState_Layer()),
    x: Number(comp.getState_X()),
    y: Number(comp.getState_Y()),
    rotation: Number(comp.getState_Rotation() || 0),
    pads,
  });
}
return out;
`,
    { timeoutMs: 60_000 },
  );
}

/**
 * Apply component placement/rotation/layer updates inside a transactional command group,
 * rolling back cleanly if any modification or commit fails.
 */
export async function batchModifyPcbComponents(
  session: ManagedSession,
  updates: readonly PcbComponentUpdate[],
  commandGroupName = 'pcbPlacement',
): Promise<BatchModifyPcbComponentsResult> {
  if (updates.length === 0) {
    return { updatedCount: 0, primitiveIds: [] };
  }

  const raw = await session.invoke<
    | { ok: true; updatedIds: string[]; groupId?: string }
    | {
        ok: false;
        index?: number;
        primitiveId?: string;
        rolledBack?: boolean;
        error?: string;
      }
  >(
    `/*batch:pcbPlacement*/
const { updates, commandGroupName } = __CLI__.args;
const grp = await eda.pcb_Document.beginCommandGroup(commandGroupName);
const groupId = grp && typeof grp === 'object' ? grp.groupId : grp;
if (!groupId) {
  return { ok: false, rolledBack: false, error: 'beginCommandGroup did not return groupId' };
}
const updatedIds = [];
try {
  for (let i = 0; i < updates.length; i++) {
    const u = updates[i];
    const props = {};
    if (u.x !== undefined) props.x = u.x;
    if (u.y !== undefined) props.y = u.y;
    if (u.rotation !== undefined) props.rotation = u.rotation;
    if (u.layer !== undefined) props.layer = u.layer;
    if (u.primitiveLock !== undefined) props.primitiveLock = u.primitiveLock;
    if (u.designator !== undefined) props.designator = u.designator;
    if (u.name !== undefined) props.name = u.name;
    const modified = await eda.pcb_PrimitiveComponent.modify(u.primitiveId, props);
    if (!modified) {
      await eda.pcb_Document.rollbackCommandGroup(groupId);
      return {
        ok: false,
        index: i,
        primitiveId: u.primitiveId,
        rolledBack: true,
        error: 'PCB_PrimitiveComponent.modify returned falsy',
      };
    }
    updatedIds.push(u.primitiveId);
  }
  const committed = await eda.pcb_Document.commitCommandGroup(groupId);
  if (!committed) {
    await eda.pcb_Document.rollbackCommandGroup(groupId);
    return {
      ok: false,
      index: updates.length - 1,
      rolledBack: true,
      error: 'PCB_Document.commitCommandGroup returned false',
    };
  }
  return { ok: true, updatedIds, groupId };
} catch (err) {
  try {
    await eda.pcb_Document.rollbackCommandGroup(groupId);
  } catch (_) {
    // ignore rollback secondary failure
  }
  return {
    ok: false,
    rolledBack: true,
    error: err?.message || String(err),
  };
}
`,
    { args: { updates: [...updates], commandGroupName }, timeoutMs: 60_000 },
  );

  if (!raw?.ok) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Batch PCB placement failed${raw?.rolledBack ? ' (rolled back)' : ''}: ${raw?.error ?? 'unknown error'}`,
      {
        index: raw?.index,
        primitiveId: raw?.primitiveId,
        rolledBack: raw?.rolledBack,
        error: raw?.error,
      },
    );
  }

  return {
    updatedCount: raw.updatedIds.length,
    primitiveIds: raw.updatedIds,
    ...(raw.groupId !== undefined ? { groupId: raw.groupId } : {}),
  };
}

/**
 * Idempotently configure PCB net classes, DRC design rule constraints, and net-class rule bindings.
 */
export async function configurePcbDesignRules(
  session: ManagedSession,
  options: ConfigurePcbDesignRulesOptions,
): Promise<ConfigurePcbDesignRulesResult> {
  const raw = await session.invoke<{
    ok: boolean;
    reason?: string;
    netClassesCreated?: string[];
    netClassesUpdated?: string[];
    ruleConfigUpdated?: boolean;
    netRulesUpdated?: boolean;
  }>(
    `/*batch:designRules*/
const { netClasses, manufacturingRules } = __CLI__.args;
const milToMm = (mil) => mil * 0.0254;
const netClassesCreated = [];
const netClassesUpdated = [];

const existingList = (await eda.pcb_Drc.getAllNetClasses()) || [];
const existingByName = new Map(existingList.map((c) => [c.name, c]));

for (const nc of netClasses || []) {
  const existing = existingByName.get(nc.name);
  if (!existing) {
    const created = await eda.pcb_Drc.createNetClass(nc.name, nc.nets || [], nc.color ?? null);
    if (created) {
      netClassesCreated.push(nc.name);
      existingByName.set(nc.name, { name: nc.name, nets: [...(nc.nets || [])] });
    }
  } else {
    const currentNets = new Set(Array.isArray(existing.nets) ? existing.nets : []);
    const missing = (nc.nets || []).filter((n) => !currentNets.has(n));
    if (missing.length > 0) {
      await eda.pcb_Drc.addNetToNetClass(nc.name, missing);
    }
    netClassesUpdated.push(nc.name);
  }
}

let ruleConfigUpdated = false;
let netRulesUpdated = false;
const classTrackRuleNames = new Map();
const classViaRuleNames = new Map();

const currentRuleWrapper = await eda.pcb_Drc.getCurrentRuleConfiguration();
const cfg = currentRuleWrapper && currentRuleWrapper.config ? currentRuleWrapper.config : undefined;

if (cfg) {
  let dirty = false;

  if (manufacturingRules) {
    if (manufacturingRules.minTraceWidthMil !== undefined && cfg.Physics?.Track) {
      const minMm = milToMm(manufacturingRules.minTraceWidthMil);
      for (const preset of Object.values(cfg.Physics.Track)) {
        const data = preset?.form?.data;
        if (data && typeof data === 'object') {
          for (const layerEntry of Object.values(data)) {
            if (layerEntry && typeof layerEntry === 'object') {
              layerEntry.minValue = minMm;
              if (typeof layerEntry.defaultValue === 'number' && layerEntry.defaultValue < minMm) {
                layerEntry.defaultValue = minMm;
              }
              dirty = true;
            }
          }
        }
      }
    }

    const viaForm = cfg.Physics?.['Via Size']?.viaSize?.form;
    if (viaForm && typeof viaForm === 'object') {
      if (manufacturingRules.minDrillMil !== undefined) {
        viaForm.viaInnerdiameterMin = milToMm(manufacturingRules.minDrillMil);
        dirty = true;
      }
      if (manufacturingRules.defaultViaHoleMil !== undefined) {
        viaForm.viaInnerdiameterDefault = milToMm(manufacturingRules.defaultViaHoleMil);
        dirty = true;
      }
      if (manufacturingRules.defaultViaDiameterMil !== undefined) {
        viaForm.viaOuterdiameterDefault = milToMm(manufacturingRules.defaultViaDiameterMil);
        dirty = true;
      }
      if (
        manufacturingRules.minDrillMil !== undefined &&
        manufacturingRules.minAnnularRingMil !== undefined
      ) {
        viaForm.viaOuterdiameterMin = milToMm(
          manufacturingRules.minDrillMil + 2 * manufacturingRules.minAnnularRingMil,
        );
        dirty = true;
      }
    }

    const safeSpacing = cfg.Spacing?.['Safe Spacing'];
    if (safeSpacing && typeof safeSpacing === 'object') {
      const minClearanceMm =
        manufacturingRules.minClearanceMil !== undefined
          ? milToMm(manufacturingRules.minClearanceMil)
          : undefined;
      const copperToEdgeMm =
        manufacturingRules.copperToEdgeMil !== undefined
          ? milToMm(manufacturingRules.copperToEdgeMil)
          : undefined;

      for (const preset of Object.values(safeSpacing)) {
        const rows = preset?.row;
        const tables = preset?.tables;
        if (!Array.isArray(rows) || !tables) continue;
        const boardOutlineIdx = rows.indexOf('Board Outline');
        for (const tbl of Object.values(tables)) {
          const content = tbl?.content;
          if (!Array.isArray(content)) continue;
          if (minClearanceMm !== undefined) {
            for (let r = 0; r < content.length; r++) {
              if (rows[r] === 'Board Outline' || rows[r] === 'Hole') continue;
              const rowVals = content[r];
              if (Array.isArray(rowVals)) {
                for (let c = 0; c < rowVals.length; c++) {
                  if (typeof rowVals[c] === 'number' && rowVals[c] < minClearanceMm) {
                    rowVals[c] = minClearanceMm;
                    dirty = true;
                  }
                }
              }
            }
          }
          if (copperToEdgeMm !== undefined && boardOutlineIdx >= 0 && Array.isArray(content[boardOutlineIdx])) {
            const rowVals = content[boardOutlineIdx];
            for (let c = 0; c < rowVals.length; c++) {
              rowVals[c] = copperToEdgeMm;
            }
            dirty = true;
          }
        }
      }
    }
  }

  for (const nc of netClasses || []) {
    if (nc.traceWidthMil !== undefined && cfg.Physics?.Track) {
      const baseTrack =
        cfg.Physics.Track.copperThickness1oz || Object.values(cfg.Physics.Track)[0];
      if (baseTrack) {
        const ruleName = 'JLC_' + nc.name;
        const cloned = JSON.parse(JSON.stringify(baseTrack));
        const widthMm = milToMm(nc.traceWidthMil);
        cloned.editName = ruleName;
        cloned.isSetDefault = false;
        const data = cloned.form?.data;
        if (data && typeof data === 'object') {
          for (const layerEntry of Object.values(data)) {
            if (layerEntry && typeof layerEntry === 'object') {
              layerEntry.defaultValue = widthMm;
              if (typeof layerEntry.minValue === 'number' && layerEntry.minValue > widthMm) {
                layerEntry.minValue = widthMm;
              }
              if (typeof layerEntry.maxValue === 'number' && layerEntry.maxValue < widthMm) {
                layerEntry.maxValue = widthMm;
              }
            }
          }
        }
        cfg.Physics.Track[ruleName] = cloned;
        classTrackRuleNames.set(nc.name, ruleName);
        dirty = true;
      }
    }

    if (
      (nc.viaDiameterMil !== undefined || nc.viaHoleMil !== undefined) &&
      cfg.Physics?.['Via Size']
    ) {
      const baseVia =
        cfg.Physics['Via Size'].viaSize || Object.values(cfg.Physics['Via Size'])[0];
      if (baseVia) {
        const viaRuleName = 'JLC_VIA_' + nc.name;
        const clonedVia = JSON.parse(JSON.stringify(baseVia));
        clonedVia.editName = viaRuleName;
        clonedVia.isSetDefault = false;
        if (clonedVia.form && typeof clonedVia.form === 'object') {
          if (nc.viaDiameterMil !== undefined) {
            clonedVia.form.viaOuterdiameterDefault = milToMm(nc.viaDiameterMil);
          }
          if (nc.viaHoleMil !== undefined) {
            clonedVia.form.viaInnerdiameterDefault = milToMm(nc.viaHoleMil);
          }
        }
        cfg.Physics['Via Size'][viaRuleName] = clonedVia;
        classViaRuleNames.set(nc.name, viaRuleName);
        dirty = true;
      }
    }
  }

  if (dirty) {
    const okCfg = await eda.pcb_Drc.overwriteCurrentRuleConfiguration(cfg);
    if (!okCfg) {
      return { ok: false, reason: 'PCB_Drc.overwriteCurrentRuleConfiguration returned false' };
    }
    ruleConfigUpdated = true;
  }
}

if (classTrackRuleNames.size > 0 || classViaRuleNames.size > 0) {
  const netRules = (await eda.pcb_Drc.getNetRules()) || [];
  let rulesChanged = false;
  for (const entry of netRules) {
    if (!entry || entry.type !== 'netClass') continue;
    const trackRule = classTrackRuleNames.get(entry.name);
    const viaRule = classViaRuleNames.get(entry.name);
    if (trackRule) {
      entry.Track = trackRule;
      rulesChanged = true;
    }
    if (viaRule) {
      entry['Via Size'] = viaRule;
      rulesChanged = true;
    }
    if (Array.isArray(entry.sub)) {
      for (const sub of entry.sub) {
        if (sub && typeof sub === 'object') {
          if (trackRule) sub.Track = trackRule;
          if (viaRule) sub['Via Size'] = viaRule;
        }
      }
    }
  }
  if (rulesChanged) {
    const okNet = await eda.pcb_Drc.overwriteNetRules(netRules);
    if (!okNet) {
      return { ok: false, reason: 'PCB_Drc.overwriteNetRules returned false' };
    }
    netRulesUpdated = true;
  }
}

return {
  ok: true,
  netClassesCreated,
  netClassesUpdated,
  ruleConfigUpdated,
  netRulesUpdated,
};
`,
    {
      args: {
        netClasses: options.netClasses ?? [],
        manufacturingRules: options.manufacturingRules,
      },
      timeoutMs: 60_000,
    },
  );

  if (!raw?.ok) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to configure PCB design rules: ${raw?.reason ?? 'unknown error'}`,
      { options, reason: raw?.reason },
    );
  }

  return {
    netClassesCreated: raw.netClassesCreated ?? [],
    netClassesUpdated: raw.netClassesUpdated ?? [],
    ruleConfigUpdated: Boolean(raw.ruleConfigUpdated),
    netRulesUpdated: Boolean(raw.netRulesUpdated),
  };
}

export async function clearPcbRouting(
  session: ManagedSession,
  type: 'all' | 'net' | 'connection' = 'all',
): Promise<boolean> {
  return Boolean(
    await session.invoke<boolean>(
      `return Boolean(await eda.pcb_Document.clearRouting(__CLI__.args.type));`,
      { args: { type } },
    ),
  );
}

export async function startCalculatingRatlines(
  session: ManagedSession,
): Promise<void> {
  const ok = await session.invoke<boolean>(
    `return Boolean(await eda.pcb_Document.startCalculatingRatline());`,
  );
  if (!ok) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      'PCB_Document.startCalculatingRatline() returned false',
    );
  }
}

/**
 * Fetch all ratlines across cursor pages inside a single IPC call.
 */
export async function getAllRatlines(
  session: ManagedSession,
  options?: { net?: string; limit?: number },
): Promise<AllRatlinesResult> {
  return await session.invoke<AllRatlinesResult>(
    `
const { net, limit } = __CLI__.args;
const pageSize = typeof limit === 'number' && limit > 0 ? limit : 200;
const items = [];
let cursor = undefined;
for (let page = 0; page < 100; page++) {
  const opts = { limit: pageSize };
  if (net !== undefined) opts.net = net;
  if (cursor !== undefined) opts.cursor = cursor;
  const res = await eda.pcb_Document.getRatlines(opts);
  const pageItems = Array.isArray(res?.items) ? res.items : [];
  items.push(...pageItems);
  if (!res?.hasMore || !res?.nextCursor || pageItems.length === 0) {
    break;
  }
  cursor = res.nextCursor;
}
return { items, total: items.length };
`,
    {
      args: {
        ...(options?.net !== undefined ? { net: options.net } : {}),
        limit: options?.limit ?? 200,
      },
      timeoutMs: 60_000,
    },
  );
}

export async function createPcbPour(
  session: ManagedSession,
  options: CreatePcbPourOptions,
): Promise<CreatePcbPourResult> {
  if (!options.net || options.net.trim().length === 0) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      'PCB_PrimitivePour.create requires a non-empty net name',
      { options },
    );
  }

  const layerId =
    options.layer === 'top' ? 1 : options.layer === 'bottom' ? 2 : options.layer;
  const fillMethod = options.fillMethod ?? 'solid';
  const preserveSilos = options.preserveSilos ?? false;
  const lineWidthMil = options.lineWidthMil ?? 8;
  const primitiveLock = options.primitiveLock ?? false;

  const res = await session.invoke<{
    ok: boolean;
    primitiveId?: string;
    pourName?: string;
    priority?: number;
    reason?: string;
  }>(
    `
const { net, layerId, path, fillMethod, preserveSilos, pourName, priority, lineWidthMil, primitiveLock } = __CLI__.args;
const polygon = eda.pcb_MathPolygon.createPolygon(path);
if (!polygon) {
  return { ok: false, reason: 'PCB_MathPolygon.createPolygon returned undefined' };
}
const pour = await eda.pcb_PrimitivePour.create(
  net,
  layerId,
  polygon,
  fillMethod,
  preserveSilos,
  pourName,
  priority,
  lineWidthMil,
  primitiveLock,
);
if (!pour) {
  return { ok: false, reason: 'PCB_PrimitivePour.create returned undefined' };
}
return {
  ok: true,
  primitiveId: pour.getState_PrimitiveId(),
  pourName: pour.getState_PourName ? pour.getState_PourName() : pourName,
  priority: pour.getState_PourPriority ? pour.getState_PourPriority() : priority,
};
`,
    {
      args: {
        net: options.net,
        layerId,
        path: [...options.path],
        fillMethod,
        preserveSilos,
        ...(options.pourName !== undefined ? { pourName: options.pourName } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {}),
        lineWidthMil,
        primitiveLock,
      },
    },
  );

  if (!res?.ok || !res.primitiveId) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to create PCB copper pour on net "${options.net}": ${res?.reason ?? 'unknown error'}`,
      { options, reason: res?.reason },
    );
  }

  return {
    primitiveId: res.primitiveId,
    ...(res.pourName !== undefined ? { pourName: res.pourName } : {}),
    ...(res.priority !== undefined ? { priority: res.priority } : {}),
  };
}

function escapeCsvCell(cell: string): string {
  if (
    cell.includes(',') ||
    cell.includes('"') ||
    cell.includes('\n') ||
    cell.includes('\r')
  ) {
    return `"${cell.replace(/"/g, '""')}"`;
  }
  return cell;
}

/**
 * Decode exported `lceda-pro` BOM/CPL bytes (handling UTF-16LE `0xFF 0xFE` BOM,
 * UTF-16BE `0xFE 0xFF` BOM, UTF-8 BOM, and plain UTF-8) into a normalized UTF-8 string,
 * optionally converting tab-delimited rows into RFC-4180 comma-separated CSV.
 */
export function decodeExportedCsvBytes(
  bytes: Uint8Array,
  convertTabsToCommas = false,
): string {
  let decoded: string;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    decoded = new TextDecoder('utf-16le').decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    decoded = new TextDecoder('utf-16be').decode(bytes.subarray(2));
  } else if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    decoded = new TextDecoder('utf-8').decode(bytes.subarray(3));
  } else {
    decoded = new TextDecoder('utf-8').decode(bytes);
  }

  const normalized = decoded.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!convertTabsToCommas) {
    return normalized;
  }

  return normalized
    .split('\n')
    .map((line) => {
      if (!line.includes('\t')) {
        return line;
      }
      return line
        .split('\t')
        .map((cell) => {
          const trimmed =
            cell.length >= 2 && cell.startsWith('"') && cell.endsWith('"')
              ? cell.slice(1, -1).replace(/""/g, '"')
              : cell;
          return escapeCsvCell(trimmed);
        })
        .join(',');
    })
    .join('\n');
}

const CHUNKED_FILE_READER_JS = `
const readFileAsBase64 = async (file) => {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 8192) {
    bin += String.fromCharCode(...buf.subarray(i, i + 8192));
  }
  return {
    fileName: file.name || '',
    mimeType: file.type || '',
    size: file.size || buf.length,
    base64: btoa(bin),
  };
};
`;

export async function exportPcbGerber(
  session: ManagedSession,
  fileName = 'Gerber',
): Promise<ExportedBinaryFile> {
  const cleanName = fileName.replace(/\.zip$/i, '');
  const raw = await session.invoke<{
    ok: boolean;
    fileName?: string;
    mimeType?: string;
    size?: number;
    base64?: string;
  }>(
    `
${CHUNKED_FILE_READER_JS}
const file = await eda.pcb_ManufactureData.getGerberFile(__CLI__.args.fileName);
if (!file) return { ok: false };
return { ok: true, ...(await readFileAsBase64(file)) };
`,
    { args: { fileName: cleanName }, timeoutMs: 60_000 },
  );

  if (!raw?.ok || !raw.base64) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `PCB_ManufactureData.getGerberFile("${cleanName}") returned empty result`,
      { fileName: cleanName },
    );
  }

  const bytes = new Uint8Array(Buffer.from(raw.base64, 'base64'));
  return {
    fileName: `${cleanName}.zip`,
    mimeType: raw.mimeType || 'application/zip',
    size: bytes.byteLength,
    bytes,
  };
}

export async function exportPcbBomCsv(
  session: ManagedSession,
  fileName = 'BOM',
): Promise<ExportedCsvFile> {
  const cleanName = fileName.replace(/\.csv$/i, '');
  const raw = await session.invoke<{
    ok: boolean;
    fileName?: string;
    base64?: string;
  }>(
    `
${CHUNKED_FILE_READER_JS}
const file = await eda.pcb_ManufactureData.getBomFile(__CLI__.args.fileName, 'csv');
if (!file) return { ok: false };
return { ok: true, ...(await readFileAsBase64(file)) };
`,
    { args: { fileName: cleanName }, timeoutMs: 60_000 },
  );

  if (!raw?.ok || !raw.base64) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `PCB_ManufactureData.getBomFile("${cleanName}", "csv") returned empty result`,
      { fileName: cleanName },
    );
  }

  const rawBytes = new Uint8Array(Buffer.from(raw.base64, 'base64'));
  const text = decodeExportedCsvBytes(rawBytes, true);
  return {
    fileName: `${cleanName}.csv`,
    text,
    bytes: new TextEncoder().encode(text),
  };
}

export async function exportPcbCplCsv(
  session: ManagedSession,
  fileName = 'CPL',
): Promise<ExportedCsvFile> {
  const cleanName = fileName.replace(/\.csv$/i, '');
  const raw = await session.invoke<{
    ok: boolean;
    fileName?: string;
    base64?: string;
  }>(
    `
${CHUNKED_FILE_READER_JS}
const file = await eda.pcb_ManufactureData.getPickAndPlaceFile(__CLI__.args.fileName, 'csv', 'mm');
if (!file) return { ok: false };
return { ok: true, ...(await readFileAsBase64(file)) };
`,
    { args: { fileName: cleanName }, timeoutMs: 60_000 },
  );

  if (!raw?.ok || !raw.base64) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `PCB_ManufactureData.getPickAndPlaceFile("${cleanName}", "csv", "mm") returned empty result`,
      { fileName: cleanName },
    );
  }

  const rawBytes = new Uint8Array(Buffer.from(raw.base64, 'base64'));
  const text = decodeExportedCsvBytes(rawBytes, true);
  return {
    fileName: `${cleanName}.csv`,
    text,
    bytes: new TextEncoder().encode(text),
  };
}

export async function exportPcbDsn(
  session: ManagedSession,
  fileName = 'board',
): Promise<ExportedDsnFile> {
  const cleanName = fileName.replace(/\.dsn$/i, '');
  const raw = await session.invoke<{
    ok: boolean;
    fileName?: string;
    mimeType?: string;
    base64?: string;
  }>(
    `
${CHUNKED_FILE_READER_JS}
const file = await eda.pcb_ManufactureData.getDsnFile(__CLI__.args.fileName);
if (!file) return { ok: false };
return { ok: true, ...(await readFileAsBase64(file)) };
`,
    { args: { fileName: cleanName }, timeoutMs: 60_000 },
  );

  if (!raw?.ok || !raw.base64) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `PCB_ManufactureData.getDsnFile("${cleanName}") returned empty result`,
      { fileName: cleanName },
    );
  }

  const bytes = new Uint8Array(Buffer.from(raw.base64, 'base64'));
  return {
    fileName: `${cleanName}.dsn`,
    mimeType: raw.mimeType || 'text/plain',
    size: bytes.byteLength,
    bytes,
    text: new TextDecoder('utf-8').decode(bytes),
  };
}

export async function importPcbSes(
  session: ManagedSession,
  fileName: string,
  sesContent: string | Uint8Array,
): Promise<void> {
  const rawBytes =
    typeof sesContent === 'string'
      ? Buffer.from(sesContent, 'utf8')
      : Buffer.from(sesContent);
  const base64 = rawBytes.toString('base64');

  const ok = await session.invoke<boolean>(
    `
const { fileName, base64 } = __CLI__.args;
const bin = atob(base64);
const bytes = new Uint8Array(bin.length);
for (let i = 0; i < bin.length; i++) {
  bytes[i] = bin.charCodeAt(i);
}
const file = new File([bytes], fileName, { type: 'text/plain' });
return Boolean(await eda.pcb_Document.importAutoRouteSesFile(file));
`,
    { args: { fileName, base64 }, timeoutMs: 60_000 },
  );

  if (!ok) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `PCB_Document.importAutoRouteSesFile("${fileName}") returned false`,
      { fileName },
    );
  }
}

/**
 * Render and capture a PNG image of either the `'top'` or `'bottom'` side of the active PCB canvas,
 * restoring default layer visibility afterward.
 */
export async function exportPcbSidePng(
  session: ManagedSession,
  options: ExportPcbSidePngOptions,
): Promise<ExportedBinaryFile> {
  const settleMs = options.settleMs ?? 400;
  const sideLayers =
    options.side === 'top'
      ? [1, 3, 5, 11, 12, 47, 48]
      : [2, 4, 6, 11, 12, 47, 48];
  const activeLayer = options.side === 'top' ? 1 : 2;
  const restoreLayers = [1, 2, 3, 4, 5, 6, 11, 12, 47, 48];

  const raw = await session.invoke<{
    ok: boolean;
    mimeType?: string;
    size?: number;
    base64?: string;
    reason?: string;
  }>(
    `
${CHUNKED_FILE_READER_JS}
const { tabId, sideLayers, activeLayer, restoreLayers, settleMs } = __CLI__.args;
try {
  await eda.pcb_Layer.setLayerVisible(sideLayers, true);
  await eda.pcb_Layer.selectLayer(activeLayer);
  await eda.pcb_Document.zoomToBoardOutline();
  if (settleMs > 0) {
    await new Promise((r) => eda.sys_Timer.setTimeoutTimer('pcb-png-' + Math.random(), settleMs, r));
  }
  const blob = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tabId);
  if (!blob) {
    return { ok: false, reason: 'getCurrentRenderedAreaImage returned undefined' };
  }
  return { ok: true, ...(await readFileAsBase64(blob)) };
} finally {
  try {
    await eda.pcb_Layer.setLayerVisible(restoreLayers, true);
    await eda.pcb_Layer.selectLayer(1);
  } catch (_) {
    // ignore restore error
  }
}
`,
    {
      args: {
        ...(options.tabId !== undefined ? { tabId: options.tabId } : {}),
        sideLayers,
        activeLayer,
        restoreLayers,
        settleMs,
      },
      timeoutMs: Math.max(30_000, settleMs + 15_000),
    },
  );

  if (!raw?.ok || !raw.base64) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to export ${options.side} PCB PNG: ${raw?.reason ?? 'empty image'}`,
      { side: options.side, tabId: options.tabId, reason: raw?.reason },
    );
  }

  const bytes = new Uint8Array(Buffer.from(raw.base64, 'base64'));
  return {
    fileName: options.fileName ?? `${options.side}.png`,
    mimeType: raw.mimeType || 'image/png',
    size: bytes.byteLength,
    bytes,
  };
}
