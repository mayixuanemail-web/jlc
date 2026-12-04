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
  identification: 'Power' | 'Ground' | 'AnalogGround' | 'ProtectGround' | string;
  net: string;
  x: number;
  y: number;
  rotation?: number;
  mirror?: boolean;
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
return Boolean(await eda.sch_Drc.check(strict, userInterface));
`,
    { args: { strict, userInterface } },
  );
}
