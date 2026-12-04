import { BridgeError } from '../errors.js';
import { assertInnerSourceResult } from '../runner.js';
import type { ManagedSession } from '../session.js';
import type { GeometryBBox } from './library.js';

export interface SchPageIdentity {
  projectId: string;
  schematicName: string;
  pageName: string;
}

export interface AddSourceComponentOptions extends SchPageIdentity {
  libraryUuid: string;
  name: string;
  x: number;
  y: number;
  designator?: string;
  rotation?: number;
  mirror?: boolean;
  subPartName?: string;
  properties?: Record<string, string | number | boolean>;
}

export interface SourceComponentResult {
  primitiveId: string;
  designator: string;
}

export interface AddSourceNetFlagOptions extends SchPageIdentity {
  type: 'Power' | 'Ground' | 'AnalogGround' | 'ProtectGround' | string;
  net: string;
  x: number;
  y: number;
  rotation?: number;
  mirror?: boolean;
}

export interface AddSourceRectangleOptions extends SchPageIdentity {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
}

export interface AddSourceTextOptions extends SchPageIdentity {
  text: string;
  x: number;
  y: number;
  rotation?: number;
}

export interface SchDrcViolation {
  type: 'fatalError' | 'error' | 'warn' | string;
  rule?: string;
  message?: string;
  primitives?: unknown[];
}

export interface ExportedSchematicPng {
  fileName: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array;
}

export interface AddSourceWireOptions extends SchPageIdentity {
  line: number[] | number[][];
  net?: string;
}

export interface AddSourceNetLabelOptions extends SchPageIdentity {
  net: string;
  x: number;
  y: number;
  rotation?: number;
}

export interface SourcePinGeometryItem {
  pinId: string;
  pinNumber: string;
  pinName: string;
  x: number;
  y: number;
  side: 'left' | 'right' | 'top' | 'bottom' | string;
  length: number;
  direction: string;
  bodyBBox: GeometryBBox;
}

async function invokeSourceApi<T>(
  session: ManagedSession,
  operation: string,
  code: string,
  args: Record<string, unknown>,
): Promise<T> {
  const inner = await session.invoke<unknown>(code, { args });
  return assertInnerSourceResult<T>(inner, operation);
}

export async function addSourceComponent(
  session: ManagedSession,
  options: AddSourceComponentOptions,
): Promise<SourceComponentResult> {
  return await invokeSourceApi<SourceComponentResult>(
    session,
    'SCH_SourcePrimitiveComponent.add',
    `return await eda.sch_SourcePrimitiveComponent.add(__CLI__.args);`,
    { ...options },
  );
}

export async function addSourceNetFlag(
  session: ManagedSession,
  options: AddSourceNetFlagOptions,
): Promise<{ primitiveId: string }> {
  return await invokeSourceApi<{ primitiveId: string }>(
    session,
    'SCH_SourcePrimitiveComponent.addNetFlag',
    `return await eda.sch_SourcePrimitiveComponent.addNetFlag(__CLI__.args);`,
    { ...options },
  );
}

export async function addSourceRectangle(
  session: ManagedSession,
  options: AddSourceRectangleOptions,
): Promise<{ primitiveId: string }> {
  return await invokeSourceApi<{ primitiveId: string }>(
    session,
    'SCH_SourcePrimitiveRectangle.add',
    `return await eda.sch_SourcePrimitiveRectangle.add(__CLI__.args);`,
    { ...options },
  );
}

export async function addSourceText(
  session: ManagedSession,
  options: AddSourceTextOptions,
): Promise<{ primitiveId: string }> {
  return await invokeSourceApi<{ primitiveId: string }>(
    session,
    'SCH_SourcePrimitiveText.add',
    `return await eda.sch_SourcePrimitiveText.add(__CLI__.args);`,
    { ...options },
  );
}

export async function addSourceWire(
  session: ManagedSession,
  options: AddSourceWireOptions,
): Promise<{ primitiveId: string; net?: string }> {
  return await invokeSourceApi<{ primitiveId: string; net?: string }>(
    session,
    'SCH_SourcePrimitiveWire.add',
    `return await eda.sch_SourcePrimitiveWire.add(__CLI__.args);`,
    { ...options },
  );
}

export async function addSourceNetLabel(
  session: ManagedSession,
  options: AddSourceNetLabelOptions,
): Promise<{ primitiveId: string; net: string }> {
  return await invokeSourceApi<{ primitiveId: string; net: string }>(
    session,
    'SCH_SourcePrimitiveAttribute.addNetLabel',
    `return await eda.sch_SourcePrimitiveAttribute.addNetLabel(__CLI__.args);`,
    { ...options },
  );
}

export async function getSourcePinGeometry(
  session: ManagedSession,
  identity: SchPageIdentity,
  primitiveId: string,
): Promise<SourcePinGeometryItem[]> {
  return await invokeSourceApi<SourcePinGeometryItem[]>(
    session,
    'SCH_SourcePin.getGeometry',
    `return await eda.sch_SourcePin.getGeometry(__CLI__.args);`,
    { ...identity, primitiveId },
  );
}

export async function setSourcePinNoConnect(
  session: ManagedSession,
  identity: SchPageIdentity,
  primitiveId: string,
  pinId: string,
  noConnect = true,
): Promise<{ primitiveId: string; pinId: string; noConnect: boolean }> {
  return await invokeSourceApi<{
    primitiveId: string;
    pinId: string;
    noConnect: boolean;
  }>(
    session,
    'SCH_SourcePin.setNoConnect',
    `return await eda.sch_SourcePin.setNoConnect(__CLI__.args);`,
    { ...identity, primitiveId, pinId, noConnect },
  );
}

export async function waitForSchPersistReady(
  session: ManagedSession,
  options: { projectId: string; docIds?: string[]; timeoutMs?: number },
): Promise<Record<string, unknown>> {
  return await invokeSourceApi<Record<string, unknown>>(
    session,
    'SCH_SourceDocument.waitForPersistReady',
    `return await eda.sch_SourceDocument.waitForPersistReady(__CLI__.args);`,
    { ...options },
  );
}

export async function getSchPersistState(
  session: ManagedSession,
  projectId: string,
): Promise<Record<string, unknown>> {
  return await invokeSourceApi<Record<string, unknown>>(
    session,
    'SCH_SourceDocument.getPersistState',
    `return await eda.sch_SourceDocument.getPersistState(__CLI__.args);`,
    { projectId },
  );
}

export async function waitForSchDocsConsistent(
  session: ManagedSession,
  timeoutMs = 60_000,
): Promise<{ ok: boolean; timeout?: boolean; [key: string]: unknown }> {
  const res = await session.invoke<{
    ok: boolean;
    timeout?: boolean;
    [key: string]: unknown;
  }>(
    `return await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: __CLI__.args.timeoutMs });`,
    { args: { timeoutMs }, timeoutMs: timeoutMs + 5_000 },
  );
  if (!res || res.ok !== true) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      'SCH_Document.waitForAllDocsConsistent did not achieve consistency (ensure schematic editor is active)',
      { result: res, timeoutMs },
    );
  }
  return res;
}

export async function saveSchDocument(session: ManagedSession): Promise<void> {
  const ok = await session.invoke<boolean>(`return Boolean(await eda.sch_Document.save());`);
  if (!ok) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      'SCH_Document.save() returned false',
    );
  }
}

export async function runSchDrc(
  session: ManagedSession,
  strict = true,
  userInterface = false,
): Promise<boolean> {
  return await session.invoke<boolean>(
    `
const { strict, userInterface } = __CLI__.args;
return Boolean(await eda.sch_Drc.check(strict, userInterface, false));
`,
    { args: { strict, userInterface } },
  );
}

/** Run `SCH_Drc.check(strict, false, true)` returning detailed violation objects. */
export async function runSchDrcDetailed(
  session: ManagedSession,
  strict = true,
): Promise<SchDrcViolation[]> {
  return await session.invoke<SchDrcViolation[]>(
    `
const { strict } = __CLI__.args;
const raw = await eda.sch_Drc.check(strict, false, true);
if (!Array.isArray(raw)) return [];
return raw.map((item) =>
  typeof item === 'string'
    ? { type: 'error', message: item }
    : {
        type: typeof item?.type === 'string' ? item.type : 'error',
        rule: typeof item?.rule === 'string' ? item.rule : undefined,
        message: typeof item?.message === 'string' ? item.message : undefined,
        primitives: Array.isArray(item?.primitives) ? item.primitives : undefined,
      },
);
`,
    { args: { strict } },
  );
}

/** Export schematic sheet PNG via `SCH_ManufactureData.getPngFile` and transfer bytes cleanly as Base64. */
export async function exportSchematicPng(
  session: ManagedSession,
  options?: { fileName?: string; width?: number; height?: number },
): Promise<ExportedSchematicPng> {
  const cleanName = (options?.fileName ?? 'schematic').replace(/\.png$/i, '');
  const resolution: { width?: number; height?: number } | undefined =
    options?.width !== undefined || options?.height !== undefined
      ? {
          ...(options.width !== undefined ? { width: options.width } : {}),
          ...(options.height !== undefined ? { height: options.height } : {}),
        }
      : undefined;

  const raw = await session.invoke<{
    ok: boolean;
    fileName?: string;
    mimeType?: string;
    size?: number;
    base64?: string;
  }>(
    `
const { fileName, resolution } = __CLI__.args;
const file = resolution
  ? await eda.sch_ManufactureData.getPngFile(fileName, resolution)
  : await eda.sch_ManufactureData.getPngFile(fileName);
if (!file) {
  return { ok: false };
}
const buf = new Uint8Array(await file.arrayBuffer());
let bin = '';
for (let i = 0; i < buf.length; i += 8192) {
  bin += String.fromCharCode(...buf.subarray(i, i + 8192));
}
return {
  ok: true,
  fileName: file.name || (fileName + '.png'),
  mimeType: file.type || 'image/png',
  size: file.size || buf.length,
  base64: btoa(bin),
};
`,
    { args: { fileName: cleanName, ...(resolution ? { resolution } : {}) } },
  );

  if (!raw?.ok || !raw.base64) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `SCH_ManufactureData.getPngFile("${cleanName}") returned empty result`,
      { fileName: cleanName },
    );
  }

  const bytes = new Uint8Array(Buffer.from(raw.base64, 'base64'));
  return {
    fileName: raw.fileName ?? `${cleanName}.png`,
    mimeType: raw.mimeType ?? 'image/png',
    size: bytes.byteLength,
    bytes,
  };
}

export interface BatchSchPass1Payload {
  rectangles?: Array<Omit<AddSourceRectangleOptions, keyof SchPageIdentity>>;
  texts?: Array<Omit<AddSourceTextOptions, keyof SchPageIdentity>>;
  components: Array<Omit<AddSourceComponentOptions, keyof SchPageIdentity>>;
}

export interface BatchSchPass1Result {
  rectangleIds: string[];
  textIds: string[];
  components: SourceComponentResult[];
}

export interface BatchPinGeometryEntry {
  primitiveId: string;
  pins: SourcePinGeometryItem[];
}

export interface BatchSchConnectionsPayload {
  noConnects: Array<{
    primitiveId: string;
    pinId: string;
    noConnect?: boolean;
  }>;
  wires: Array<Omit<AddSourceWireOptions, keyof SchPageIdentity>>;
  netFlags: Array<Omit<AddSourceNetFlagOptions, keyof SchPageIdentity>>;
  netLabels: Array<Omit<AddSourceNetLabelOptions, keyof SchPageIdentity>>;
}

export interface BatchSchConnectionsResult {
  noConnects: number;
  wires: number;
  netFlags: number;
  netLabels: number;
}

/** Execute Pass 1 schematic additions (block rectangles, labels, and components) in a single IPC call. */
export async function batchAddSourcePass1(
  session: ManagedSession,
  identity: SchPageIdentity,
  payload: BatchSchPass1Payload,
): Promise<BatchSchPass1Result> {
  const raw = await session.invoke<
    | { ok: true; value: BatchSchPass1Result }
    | { ok: false; stage: string; index: number; error: unknown }
  >(
    `/*batch:pass1*/
const { identity, payload } = __CLI__.args;
const rectangleIds = [];
const textIds = [];
const components = [];
const rects = payload.rectangles ?? [];
for (let i = 0; i < rects.length; i++) {
  const res = await eda.sch_SourcePrimitiveRectangle.add({ ...identity, ...rects[i] });
  if (!res || res.ok !== true) {
    return { ok: false, stage: 'rectangle', index: i, error: res };
  }
  rectangleIds.push(res.value.primitiveId);
}
const texts = payload.texts ?? [];
for (let i = 0; i < texts.length; i++) {
  const res = await eda.sch_SourcePrimitiveText.add({ ...identity, ...texts[i] });
  if (!res || res.ok !== true) {
    return { ok: false, stage: 'text', index: i, error: res };
  }
  textIds.push(res.value.primitiveId);
}
const comps = payload.components ?? [];
for (let i = 0; i < comps.length; i++) {
  const res = await eda.sch_SourcePrimitiveComponent.add({ ...identity, ...comps[i] });
  if (!res || res.ok !== true) {
    return { ok: false, stage: 'component', index: i, error: res };
  }
  components.push(res.value);
}
return { ok: true, value: { rectangleIds, textIds, components } };
`,
    { args: { identity, payload }, timeoutMs: 60_000 },
  );

  if (!raw || raw.ok !== true) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Batch Pass 1 failed at ${raw?.stage ?? 'unknown'}[${raw?.index ?? -1}]`,
      { stage: raw?.stage, index: raw?.index, detail: raw?.error },
    );
  }
  return raw.value;
}

/** Query `SCH_SourcePin.getGeometry` for all placed components in a single IPC call. */
export async function batchGetSourcePinGeometry(
  session: ManagedSession,
  identity: SchPageIdentity,
  primitiveIds: readonly string[],
): Promise<BatchPinGeometryEntry[]> {
  const raw = await session.invoke<
    | { ok: true; value: BatchPinGeometryEntry[] }
    | { ok: false; stage: string; index: number; primitiveId: string; error: unknown }
  >(
    `/*batch:pinGeometry*/
const { identity, primitiveIds } = __CLI__.args;
const results = [];
for (let i = 0; i < primitiveIds.length; i++) {
  const primitiveId = primitiveIds[i];
  const res = await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId });
  if (!res || res.ok !== true) {
    return { ok: false, stage: 'pinGeometry', index: i, primitiveId, error: res };
  }
  results.push({ primitiveId, pins: res.value });
}
return { ok: true, value: results };
`,
    { args: { identity, primitiveIds: [...primitiveIds] }, timeoutMs: 60_000 },
  );

  if (!raw || raw.ok !== true) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Batch pin geometry lookup failed for "${raw?.primitiveId ?? 'unknown'}"`,
      { index: raw?.index, primitiveId: raw?.primitiveId, detail: raw?.error },
    );
  }
  return raw.value;
}

/** Execute Pass 2 schematic connections (No-Connects, wires, NetFlags, and NetLabels) in a single IPC call. */
export async function batchAddSourceConnections(
  session: ManagedSession,
  identity: SchPageIdentity,
  payload: BatchSchConnectionsPayload,
): Promise<BatchSchConnectionsResult> {
  const raw = await session.invoke<
    | { ok: true; value: BatchSchConnectionsResult }
    | { ok: false; stage: string; index: number; error: unknown }
  >(
    `/*batch:connections*/
const { identity, payload } = __CLI__.args;
const noConnects = payload.noConnects ?? [];
for (let i = 0; i < noConnects.length; i++) {
  const nc = noConnects[i];
  const res = await eda.sch_SourcePin.setNoConnect({
    ...identity,
    primitiveId: nc.primitiveId,
    pinId: nc.pinId,
    noConnect: nc.noConnect ?? true,
  });
  if (!res || res.ok !== true) {
    return { ok: false, stage: 'noConnect', index: i, error: res };
  }
}
const wires = payload.wires ?? [];
for (let i = 0; i < wires.length; i++) {
  const res = await eda.sch_SourcePrimitiveWire.add({ ...identity, ...wires[i] });
  if (!res || res.ok !== true) {
    return { ok: false, stage: 'wire', index: i, error: res };
  }
}
const netFlags = payload.netFlags ?? [];
for (let i = 0; i < netFlags.length; i++) {
  const res = await eda.sch_SourcePrimitiveComponent.addNetFlag({ ...identity, ...netFlags[i] });
  if (!res || res.ok !== true) {
    return { ok: false, stage: 'netFlag', index: i, error: res };
  }
}
const netLabels = payload.netLabels ?? [];
for (let i = 0; i < netLabels.length; i++) {
  const res = await eda.sch_SourcePrimitiveAttribute.addNetLabel({ ...identity, ...netLabels[i] });
  if (!res || res.ok !== true) {
    return { ok: false, stage: 'netLabel', index: i, error: res };
  }
}
return {
  ok: true,
  value: {
    noConnects: noConnects.length,
    wires: wires.length,
    netFlags: netFlags.length,
    netLabels: netLabels.length,
  },
};
`,
    { args: { identity, payload }, timeoutMs: 60_000 },
  );

  if (!raw || raw.ok !== true) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Batch Pass 2 connections failed at ${raw?.stage ?? 'unknown'}[${raw?.index ?? -1}]`,
      { stage: raw?.stage, index: raw?.index, detail: raw?.error },
    );
  }
  return raw.value;
}
