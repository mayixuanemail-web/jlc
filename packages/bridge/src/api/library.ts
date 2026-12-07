import { BridgeError } from '../errors.js';
import type { ManagedSession } from '../session.js';

export interface RawLibraryRef {
  name?: string;
  uuid: string;
  libraryUuid?: string;
  type?: number;
}

export interface RawDeviceItem {
  uuid: string;
  libraryUuid?: string;
  name?: string;
  displayTitle?: string;
  description?: string;
  symbolName?: string;
  symbolUuid?: string;
  symbol?: RawLibraryRef | null;
  footprintName?: string;
  footprintUuid?: string;
  footprint?: RawLibraryRef | null;
  model3DName?: string;
  model3DUuid?: string;
  model3D?: RawLibraryRef | null;
  manufacturer?: string;
  manufacturerId?: string;
  supplier?: string;
  supplierId?: string;
  otherProperty?: Record<string, string | undefined>;
  [key: string]: unknown;
}

export interface RawDeviceDetail {
  uuid: string;
  libraryUuid?: string;
  libraryType?: string;
  name?: string;
  description?: string;
  subPartNames?: string[];
  association?: {
    symbolType?: number;
    symbolUuid?: string;
    symbol?: RawLibraryRef;
    footprintUuid?: string;
    footprint?: RawLibraryRef;
    [key: string]: unknown;
  };
  property?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface GeometryBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SymbolPinGeometry {
  pinId?: string;
  pinNumber?: string;
  number?: string;
  pinName?: string;
  name?: string;
  x: number;
  y: number;
  rotation?: number;
  side?: string;
  length?: number;
  direction?: string;
  electricalType?: string;
}

export interface SymbolGeometry {
  uuid: string;
  bodyBBox?: GeometryBBox;
  fullBBox?: GeometryBBox;
  bbox?: GeometryBBox;
  pins: SymbolPinGeometry[];
  textAnchors?: unknown[];
}

export interface FootprintPadGeometry {
  padNumber?: string;
  number?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  layer?: number | string;
  bbox?: GeometryBBox;
  [key: string]: unknown;
}

export interface FootprintGeometry {
  uuid: string;
  bodyBBox?: GeometryBBox;
  fullBBox?: GeometryBBox;
  overallBBox?: GeometryBBox;
  bbox?: GeometryBBox;
  pads: FootprintPadGeometry[];
}

export interface BatchSearchQuery {
  wd: string;
  limit?: number;
  offset?: number;
}

export interface BatchSearchGroup {
  wd: string;
  total: number;
  devices: RawDeviceItem[];
  usedFallback?: boolean;
}

/** Query the default LCSC system library UUID (retrying briefly during cold-start init). */
export async function getSystemLibraryUuid(
  session: ManagedSession,
): Promise<string> {
  const uuid = await session.invoke<string | null>(
    `
for (let attempt = 0; attempt < 6; attempt++) {
  try {
    const id = await eda.lib_LibrariesList.getSystemLibraryUuid();
    if (id) return id;
  } catch (e) {
    if (attempt === 5) throw e;
  }
  await new Promise(r => eda.sys_Timer.setTimeoutTimer('lib-wait-' + Math.random(), 600, r));
}
return null;
`,
  );

  if (!uuid) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      'Failed to obtain system library UUID from LIB_LibrariesList.getSystemLibraryUuid',
    );
  }
  return uuid;
}

/**
 * Look up a component in the LCSC system library by exact C-number (works on cold start).
 * Normalizes array vs single-object returns across `v4.1.x` releases.
 */
export async function getDeviceByLcscId(
  session: ManagedSession,
  lcscId: string,
  libraryUuid?: string,
): Promise<RawDeviceItem | null> {
  return await session.invoke<RawDeviceItem | null>(
    `
const { lcscId, libraryUuid } = __CLI__.args;
const res = libraryUuid
  ? await eda.lib_Device.getByLcscIds(lcscId, libraryUuid)
  : await eda.lib_Device.getByLcscIds(lcscId);
if (Array.isArray(res)) {
  return res[0] ?? null;
}
return res && typeof res === 'object' ? res : null;
`,
    { args: { lcscId, ...(libraryUuid ? { libraryUuid } : {}) } },
  );
}

/** Fetch full device attributes/association details via `LIB_Device.get`. */
export async function getDeviceDetail(
  session: ManagedSession,
  deviceUuid: string,
  libraryUuid?: string,
): Promise<RawDeviceDetail | null> {
  return await session.invoke<RawDeviceDetail | null>(
    `
const { deviceUuid, libraryUuid } = __CLI__.args;
const res = libraryUuid
  ? await eda.lib_Device.get(deviceUuid, libraryUuid)
  : await eda.lib_Device.get(deviceUuid);
return res ?? null;
`,
    { args: { deviceUuid, ...(libraryUuid ? { libraryUuid } : {}) } },
  );
}

/**
 * Keyword search against LCSC catalog (`LIB_Device.search`), retrying on `DOCUMENT_NOT_READY`
 * and the v4.1.126 Chinese cold-start message `库列表尚未初始化` during the client cold-start window.
 */
export async function searchDevices(
  session: ManagedSession,
  keyword: string,
  options?: {
    libraryUuid?: string;
    itemsOfPage?: number;
    page?: number;
    maxRetries?: number;
  },
): Promise<RawDeviceItem[]> {
  const maxRetries = options?.maxRetries ?? 5;
  const itemsOfPage = options?.itemsOfPage ?? 10;
  const page = options?.page ?? 1;

  return await session.invoke<RawDeviceItem[]>(
    `
const { keyword, libraryUuid, itemsOfPage, page, maxRetries } = __CLI__.args;
let lastErr = null;
for (let attempt = 0; attempt <= maxRetries; attempt++) {
  try {
    const res = await eda.lib_Device.search(
      keyword,
      libraryUuid,
      undefined,
      undefined,
      itemsOfPage,
      page,
    );
    return Array.isArray(res) ? res : [];
  } catch (e) {
    lastErr = e;
    const msg = String(e?.message || e);
    if (
      attempt < maxRetries &&
      (e?.code === 'DOCUMENT_NOT_READY' ||
        msg.includes('DOCUMENT_NOT_READY') ||
        msg.includes('库列表尚未初始化'))
    ) {
      await new Promise(r => eda.sys_Timer.setTimeoutTimer('search-wait-' + Math.random(), 600, r));
      continue;
    }
    throw e;
  }
}
throw lastErr;
`,
    {
      args: {
        keyword,
        ...(options?.libraryUuid ? { libraryUuid: options.libraryUuid } : {}),
        itemsOfPage,
        page,
        maxRetries,
      },
    },
  );
}

/** Exact property search (e.g. `{ supplierId: 'C6186' }`). */
export async function searchDevicesByProperties(
  session: ManagedSession,
  props: Record<string, string>,
): Promise<RawDeviceItem[]> {
  return await session.invoke<RawDeviceItem[]>(
    `
const { props } = __CLI__.args;
const res = await eda.lib_Device.searchByProperties(props);
return Array.isArray(res) ? res : [];
`,
    { args: { props } },
  );
}

/**
 * Run `LIB_Device.batchSearchDevices`, automatically falling back to `searchDevices`
 * per query if anonymous `HALF_OFFLINE` mode triggers `INTERNAL_ERROR` (`unexpected batch-search response shape`).
 */
export async function batchSearchDevices(
  session: ManagedSession,
  queries: readonly BatchSearchQuery[],
  options?: { uid?: string },
): Promise<BatchSearchGroup[]> {
  if (queries.length === 0) return [];

  try {
    const groups = await session.invoke<BatchSearchGroup[]>(
      `
const { uid, queries } = __CLI__.args;
const res = await eda.lib_Device.batchSearchDevices({
  ...(uid ? { uid } : {}),
  queries,
});
return Array.isArray(res) ? res : [];
`,
      { args: { ...(options?.uid ? { uid: options.uid } : {}), queries: [...queries] } },
    );
    return groups;
  } catch (err) {
    const details = err instanceof BridgeError ? err.details : undefined;
    const msg = err instanceof Error ? err.message : String(err);
    const isKnownBatchShapeBug =
      msg.includes('unexpected batch-search response shape') ||
      details?.cliErrorCode === 'EXECUTION_ERROR';

    if (!isKnownBatchShapeBug) {
      throw err;
    }

    const fallbackResults: BatchSearchGroup[] = [];
    for (const q of queries) {
      const devices = await searchDevices(session, q.wd, {
        itemsOfPage: q.limit ?? 10,
        page: q.offset && q.limit ? Math.floor(q.offset / q.limit) + 1 : 1,
      });
      fallbackResults.push({
        wd: q.wd,
        total: devices.length,
        devices,
        usedFallback: true,
      });
    }
    return fallbackResults;
  }
}

/** Query structured symbol bounding box & pin geometry via `LIB_Symbol.getGeometry`. */
export async function getSymbolGeometry(
  session: ManagedSession,
  symbolUuid: string,
  libraryUuid: string,
  subPartName?: string,
): Promise<SymbolGeometry | null> {
  return await session.invoke<SymbolGeometry | null>(
    `
const { symbolUuid, libraryUuid, subPartName } = __CLI__.args;
const res = subPartName
  ? await eda.lib_Symbol.getGeometry(symbolUuid, libraryUuid, subPartName)
  : await eda.lib_Symbol.getGeometry(symbolUuid, libraryUuid);
return res ?? null;
`,
    {
      args: {
        symbolUuid,
        libraryUuid,
        ...(subPartName ? { subPartName } : {}),
      },
    },
  );
}

/** Query structured footprint bounding box & pad geometry via `LIB_Footprint.getGeometry`. */
export async function getFootprintGeometry(
  session: ManagedSession,
  footprintUuid: string,
  libraryUuid: string,
): Promise<FootprintGeometry | null> {
  return await session.invoke<FootprintGeometry | null>(
    `
const { footprintUuid, libraryUuid } = __CLI__.args;
const res = await eda.lib_Footprint.getGeometry(footprintUuid, libraryUuid);
return res ?? null;
`,
    { args: { footprintUuid, libraryUuid } },
  );
}
