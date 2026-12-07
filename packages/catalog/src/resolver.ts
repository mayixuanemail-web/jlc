import {
  getDeviceByLcscId,
  getFootprintGeometry,
  getSymbolGeometry,
  getSystemLibraryUuid,
  searchDevices,
  type FootprintGeometry,
  type ManagedSession,
  type RawDeviceItem,
  type SymbolGeometry,
} from '@jlc/bridge';
import {
  BomLockSchema,
  sha256CanonicalJson,
  type BomLock,
  type BomPreferences,
  type BomRequirement,
  type HardwareSpec,
  type LockedPart,
  type LockedPin,
  type PinElectricalType,
  type RequirementBinding,
} from '@jlc/ir';
import {
  loadGoldenCatalog,
  matchGoldenPart,
  type GoldenCatalog,
  type GoldenPartEntry,
} from './catalog.js';
import {
  lintLockedBom,
  type BomCostSummary,
  type BomLintReport,
} from './bom-linter.js';
import {
  analyzeBomNeeds,
  associationReasons,
  evaluateCandidate,
  evaluateLiveDevice,
  isDescriptiveConnectorPackage,
  parametricRecordToGoldenEntry,
  searchParametricCandidates,
  PASSIVE_CATEGORIES,
  rankGoldenCandidates,
  resolveParametricDbForCall,
  type EvaluationContext,
  type PartEvaluation,
} from './preferences.js';
import type { ParametricPartsDb } from './parametric-db.js';
import { CatalogError } from './errors.js';
import { stripMpnPackagingSuffix } from './units-parser.js';

/** One entry of a batched geometry lock: device + symbol/footprint geometry. */
export interface BatchResolvedDevice {
  device: RawDeviceItem | null;
  symbolGeometry: SymbolGeometry | null;
  footprintGeometry: FootprintGeometry | null;
  error?: string;
}

/** Serializable shape returned by the in-session batch geometry lock script. */
interface BatchResolveEntry {
  lcscId: string;
  device: RawDeviceItem | null;
  symbolGeometry: SymbolGeometry | null;
  footprintGeometry: FootprintGeometry | null;
  error?: string;
}

export interface LiveLibraryClient {
  getSystemLibraryUuid(): Promise<string>;
  getDeviceByLcscId(
    lcscId: string,
    libraryUuid?: string,
  ): Promise<RawDeviceItem | null>;
  searchDevices(
    keyword: string,
    options?: { libraryUuid?: string; itemsOfPage?: number; page?: number },
  ): Promise<RawDeviceItem[]>;
  getSymbolGeometry(
    symbolUuid: string,
    libraryUuid: string,
    subPartName?: string,
  ): Promise<SymbolGeometry | null>;
  getFootprintGeometry(
    footprintUuid: string,
    libraryUuid: string,
  ): Promise<FootprintGeometry | null>;
  /**
   * OPTIONAL batched geometry lock: resolve many LCSC IDs' device +
   * symbol/footprint geometry in ONE `session.invoke` round-trip. Clients
   * without this hook (cached/mock tests) keep the per-part resolution path.
   */
  resolvePartsBatch?(
    lcscIds: readonly string[],
    systemLibraryUuid?: string,
  ): Promise<Map<string, BatchResolvedDevice>>;
}

/** Create a `LiveLibraryClient` backed by an active headless `@jlc/bridge` session. */
export function createBridgeLibraryClient(
  session: ManagedSession,
): LiveLibraryClient {
  const resolvePartsBatch = async (
    lcscIds: readonly string[],
    systemLibraryUuid?: string,
  ): Promise<Map<string, BatchResolvedDevice>> => {
    const normalized = [
      ...new Set(
        lcscIds
          .map((id) => (id ?? '').trim().toUpperCase())
          .filter((id) => id.length > 0),
      ),
    ];
    if (normalized.length === 0) return new Map();

    const entries = await session.invoke<BatchResolveEntry[]>(
      String.raw`
const { lcscIds, libraryUuid } = __CLI__.args;
const CHUNK_SIZE = 50;
const CONCURRENCY = 6;
const GEOM_MAX_ATTEMPTS = 3;

const normId = (v) => (v == null ? '' : String(v)).trim().toUpperCase();

async function waitMs(ms, tag) {
  await new Promise((r) => eda.sys_Timer.setTimeoutTimer(tag + '-' + Math.random(), ms, r));
}

async function resolveSysLib() {
  if (libraryUuid) return libraryUuid;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const id = await eda.lib_LibrariesList.getSystemLibraryUuid();
      if (id) return id;
    } catch (e) {
      if (attempt === 5) throw e;
    }
    await waitMs(600, 'batch-syslib');
  }
  throw new Error('system library UUID unavailable');
}

function supplierIdOf(dev) {
  if (!dev || typeof dev !== 'object') return '';
  if (dev.supplierId) return String(dev.supplierId);
  const props = dev.otherProperty;
  if (props && typeof props === 'object' && props['Supplier Part']) {
    return String(props['Supplier Part']);
  }
  return '';
}

async function fetchDeviceChunk(ids) {
  try {
    const res = await eda.lib_Device.getByLcscIds(ids, sysLib);
    const found = new Map();
    if (Array.isArray(res)) {
      for (const dev of res) {
        const key = normId(supplierIdOf(dev));
        if (key) found.set(key, dev);
      }
    } else if (res && typeof res === 'object') {
      const key = normId(supplierIdOf(res));
      if (key) found.set(key, res);
    }
    return found;
  } catch (e) {
    return new Map();
  }
}

async function fetchDeviceSingle(id) {
  try {
    const res = await eda.lib_Device.getByLcscIds(id, sysLib);
    if (Array.isArray(res)) return res[0] || null;
    return res && typeof res === 'object' ? res : null;
  } catch (e) {
    return null;
  }
}

async function runConcurrent(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;
  async function worker() {
    while (next < tasks.length) {
      const i = next;
      next += 1;
      results[i] = await tasks[i]();
    }
  }
  const workerCount = Math.min(limit, tasks.length);
  const workers = [];
  for (let w = 0; w < workerCount; w++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

function hasFootprintBBox(fp) {
  return Boolean(fp && (fp.bodyBBox || fp.fullBBox || fp.overallBBox || fp.bbox));
}

async function fetchGeometry(dev) {
  const symRef = dev.symbol;
  const symUuid = symRef && symRef.uuid
    ? String(symRef.uuid)
    : (dev.symbolUuid ? String(dev.symbolUuid) : '');
  const fpRef = dev.footprint;
  const fpUuid = fpRef && fpRef.uuid
    ? String(fpRef.uuid)
    : (dev.footprintUuid ? String(dev.footprintUuid) : '');
  const symLib = symRef && symRef.libraryUuid
    ? String(symRef.libraryUuid)
    : (dev.libraryUuid ? String(dev.libraryUuid) : sysLib);
  const fpLib = fpRef && fpRef.libraryUuid
    ? String(fpRef.libraryUuid)
    : (dev.libraryUuid ? String(dev.libraryUuid) : sysLib);
  if (!symUuid || !fpUuid) {
    return { error: 'missing symbol or footprint uuid' };
  }
  let lastError = 'transient null/empty geometry';
  for (let attempt = 0; attempt < GEOM_MAX_ATTEMPTS; attempt++) {
    try {
      const sym = await eda.lib_Symbol.getGeometry(symUuid, symLib);
      const fp = await eda.lib_Footprint.getGeometry(fpUuid, fpLib);
      const symOk = Boolean(sym && Array.isArray(sym.pins) && sym.pins.length > 0);
      if (symOk && hasFootprintBBox(fp)) {
        return { symbolGeometry: sym, footprintGeometry: fp };
      }
      lastError = 'transient null/empty geometry';
    } catch (e) {
      lastError = String((e && e.message) || e);
    }
    if (attempt < GEOM_MAX_ATTEMPTS - 1) {
      await waitMs(400, 'batch-geom');
    }
  }
  return { error: lastError };
}

const sysLib = await resolveSysLib();
const results = [];
const devicesById = new Map();
const missingIds = [];
for (let i = 0; i < lcscIds.length; i += CHUNK_SIZE) {
  const chunk = lcscIds.slice(i, i + CHUNK_SIZE);
  const found = await fetchDeviceChunk(chunk);
  for (const id of chunk) {
    if (found.has(id)) {
      devicesById.set(id, found.get(id));
    } else {
      missingIds.push(id);
    }
  }
}
for (const id of missingIds) {
  const dev = await fetchDeviceSingle(id);
  if (dev) devicesById.set(id, dev);
}

const tasks = [];
for (const id of lcscIds) {
  const dev = devicesById.get(id);
  if (!dev) {
    results.push({
      lcscId: id,
      device: null,
      symbolGeometry: null,
      footprintGeometry: null,
      error: 'device not found',
    });
    continue;
  }
  tasks.push(async () => {
    const entry = { lcscId: id, device: dev, symbolGeometry: null, footprintGeometry: null };
    const geo = await fetchGeometry(dev);
    if (geo.error) {
      entry.error = geo.error;
    } else {
      entry.symbolGeometry = geo.symbolGeometry;
      entry.footprintGeometry = geo.footprintGeometry;
    }
    return entry;
  });
}
const geoResults = await runConcurrent(tasks, CONCURRENCY);
for (const entry of geoResults) results.push(entry);
return results;
`,
      {
        args: {
          lcscIds: normalized,
          ...(systemLibraryUuid ? { libraryUuid: systemLibraryUuid } : {}),
        },
        timeoutMs: 180_000,
      },
    );

    const batch = new Map<string, BatchResolvedDevice>();
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!entry || typeof entry.lcscId !== 'string') continue;
      batch.set(entry.lcscId.trim().toUpperCase(), {
        device: entry.device ?? null,
        symbolGeometry: entry.symbolGeometry ?? null,
        footprintGeometry: entry.footprintGeometry ?? null,
        ...(entry.error ? { error: entry.error } : {}),
      });
    }
    return batch;
  };

  return {
    getSystemLibraryUuid: () => getSystemLibraryUuid(session),
    getDeviceByLcscId: (lcscId, libraryUuid) =>
      getDeviceByLcscId(session, lcscId, libraryUuid),
    searchDevices: (keyword, options) => searchDevices(session, keyword, options),
    getSymbolGeometry: (symbolUuid, libraryUuid, subPartName) =>
      getSymbolGeometry(session, symbolUuid, libraryUuid, subPartName),
    getFootprintGeometry: (footprintUuid, libraryUuid) =>
      getFootprintGeometry(session, footprintUuid, libraryUuid),
    resolvePartsBatch,
  };
}

/** Normalize EasyEDA Pro symbol pin direction strings to `@jlc/ir` `PinElectricalType`. */
export function mapPinDirection(direction?: string): PinElectricalType {
  const norm = (direction ?? '').trim().toUpperCase();
  if (norm === 'IN' || norm === 'INPUT') return 'input';
  if (norm === 'OUT' || norm === 'OUTPUT') return 'output';
  if (norm === 'BI' || norm === 'IO' || norm === 'BIDIRECT' || norm === 'BIDIRECTIONAL') {
    return 'bidirectional';
  }
  if (norm === 'POWER' || norm === 'PWR') return 'power';
  if (norm === 'PASSIVE') return 'passive';
  if (norm === 'NC') return 'nc';
  return 'unspecified';
}

/** Community pseudo-part IDs (`C99xxxxxxx`) cannot be populated cleanly by JLCPCB SMT. */
export function isCommunityPseudoLcscId(lcscId: string): boolean {
  return /^C99\d{6,}$/i.test(lcscId.trim());
}

/** Detect discontinued / obsolete LCSC listings from device metadata strings. */
export function isDiscontinuedDevice(dev: RawDeviceItem): boolean {
  const text = [
    dev.otherProperty?.['LCSC Part Name'],
    dev.name,
    dev.description,
    dev.displayTitle,
  ]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ');
  return /停产|discontinued|obsolete/i.test(text);
}

export function extractLcscId(dev: RawDeviceItem): string | undefined {
  const raw =
    dev.supplierId || dev.otherProperty?.['Supplier Part'] || undefined;
  return typeof raw === 'string' && raw.trim().length > 0
    ? raw.trim().toUpperCase()
    : undefined;
}

function extractSymbolRef(dev: RawDeviceItem): {
  uuid?: string;
  libraryUuid?: string;
} {
  return {
    uuid: dev.symbol?.uuid || dev.symbolUuid || dev.otherProperty?.['Symbol'],
    libraryUuid: dev.symbol?.libraryUuid || dev.libraryUuid || undefined,
  };
}

function extractFootprintRef(dev: RawDeviceItem): {
  uuid?: string;
  libraryUuid?: string;
} {
  return {
    uuid:
      dev.footprint?.uuid ||
      dev.footprintUuid ||
      dev.otherProperty?.['Footprint'],
    libraryUuid: dev.footprint?.libraryUuid || dev.libraryUuid || undefined,
  };
}

export interface SelectBestLiveCandidateOptions {
  allowDiscontinued?: boolean;
  /** Global BOM preferences feeding the shared hard-constraint + scoring pipeline. */
  bomPreferences?: BomPreferences;
  /** When true, candidates failing hard constraints are never selected. */
  strictHardConstraints?: boolean;
}

/**
 * Select the best live LCSC search candidate: rejects invalid / `C99xxxxxxx` pseudo
 * part ids, discontinued parts (unless allowed) and devices missing symbol/footprint
 * UUIDs; scores via the shared `evaluateLiveDevice` pipeline (still preferring
 * JLCPCB Basic Parts). With `strictHardConstraints` candidates failing hard constraints
 * are never selected; without it the highest-scoring candidate wins even when some
 * constraint is unmet (legacy closest-candidate live-search semantics).
 */
export function selectBestLiveCandidate(
  devices: readonly RawDeviceItem[],
  req: BomRequirement,
  options?: SelectBestLiveCandidateOptions,
): RawDeviceItem | null {
  const ctx: EvaluationContext = { req, globalPrefs: options?.bomPreferences };

  let best: RawDeviceItem | null = null;
  let bestEvaluation: PartEvaluation | null = null;

  for (const dev of devices) {
    const lcscId = extractLcscId(dev);
    if (!lcscId || !/^C[0-9]+$/i.test(lcscId) || isCommunityPseudoLcscId(lcscId)) {
      continue;
    }
    if (!options?.allowDiscontinued && isDiscontinuedDevice(dev)) {
      continue;
    }
    const sym = extractSymbolRef(dev);
    const fp = extractFootprintRef(dev);
    if (!sym.uuid || !fp.uuid) {
      continue;
    }

    const evaluation = evaluateLiveDevice(dev, ctx, ['live_search']);
    if (!evaluation) continue;

    if (options?.strictHardConstraints && !evaluation.satisfiesHardConstraints) {
      continue;
    }

    if (
      !bestEvaluation ||
      (evaluation.satisfiesHardConstraints !== bestEvaluation.satisfiesHardConstraints &&
        evaluation.satisfiesHardConstraints) ||
      evaluation.score > bestEvaluation.score
    ) {
      bestEvaluation = evaluation;
      best = dev;
    }
  }

  return best;
}

/** Whether role/category/description text indicates an LDO / linear regulator. */
function isLdoLikeRequirement(req: BomRequirement, specs: BomRequirement['specs']): boolean {
  const haystack = [
    req.description,
    req.role,
    req.category ?? '',
    typeof specs.part === 'string' ? specs.part : '',
    typeof specs.mpn === 'string' ? specs.mpn : '',
  ]
    .filter((v) => v.length > 0)
    .join(' ');
  return (
    /\bldo\b|linear.?reg|ams1117|稳压/i.test(haystack) &&
    !/buck|boost|dc[-_]?dc|step[-_]?down|step[-_]?up|switch|降压|升压/i.test(haystack)
  );
}

/** Build a concise LCSC keyword search query from a `BomRequirement`. */
export function buildSearchQueryForRequirement(req: BomRequirement): string {
  const specs = req.specs ?? {};
  const tokens: string[] = [];

  if (typeof specs.part === 'string') tokens.push(specs.part);
  if (typeof specs.mpn === 'string') tokens.push(specs.mpn);
  if (typeof specs.capacitance === 'string') tokens.push(specs.capacitance);
  if (typeof specs.ohms === 'number') {
    const ohms = specs.ohms;
    tokens.push(
      ohms >= 1_000_000
        ? `${ohms / 1_000_000}M`
        : ohms >= 1_000
          ? `${ohms / 1_000}k`
          : `${ohms}R`,
    );
  }
  if (typeof specs.outputVoltageV === 'number') {
    // Only LDO/linear-regulator parts get the "XV LDO" query form; buck / boost /
    // DC-DC / switch parts must never be turned into "24V LDO".
    if (isLdoLikeRequirement(req, specs)) {
      tokens.push(`${specs.outputVoltageV}V LDO`);
    } else {
      tokens.push(`${specs.outputVoltageV}V`);
      const convText = [
        req.description,
        req.role,
        req.category ?? '',
      ]
        .filter((v) => v.length > 0)
        .join(' ');
      if (/buck|降压|step[-_]?down/i.test(convText)) tokens.push('buck');
      else if (/boost|升压|step[-_]?up/i.test(convText)) tokens.push('boost');
      if (/dc[-_]?dc/i.test(convText)) tokens.push('DC-DC');
    }
  }
  if (typeof specs.color === 'string') tokens.push(`LED ${specs.color}`);
  if (typeof specs.package === 'string') tokens.push(specs.package);

  if (tokens.length > 0) {
    return tokens.join(' ');
  }
  return req.description.slice(0, 60);
}

/** Chinese / mixed-language query words translated to English search keywords (DEF-05). */
const QUERY_KEYWORD_TRANSLATIONS: Array<{ pattern: RegExp; token: string }> = [
  { pattern: /usb[\s_-]*to[\s_-]?(serial|uart)|usb转串口/i, token: 'USB-UART' },
  { pattern: /usb[\s_-]*c|type[\s_-]*c/i, token: 'TYPE-C' },
  { pattern: /蓝牙|bluetooth|\bble\b/i, token: 'BLE' },
  { pattern: /稳压|\bldo\b|regulator/i, token: 'LDO' },
  { pattern: /单片机|微控制器|\bmcu\b/i, token: 'MCU' },
  { pattern: /\bwifi\b|wi-?fi/i, token: 'WIFI' },
  { pattern: /串口|\buart\b/i, token: 'UART' },
  { pattern: /晶振|crystal/i, token: 'CRYSTAL' },
  { pattern: /rs[\s_-]?485/i, token: 'RS485' },
  { pattern: /降压|buck/i, token: 'buck' },
  { pattern: /升压|boost/i, token: 'boost' },
  { pattern: /电流检测|ina219|shunt/i, token: 'shunt' },
];

/** Value / part-number tokens lifted from structured specs for fallback queries. */
function specValueQueryTokens(specs: BomRequirement['specs']): string[] {
  const tokens: string[] = [];
  if (typeof specs.ohms === 'number') {
    const ohms = specs.ohms;
    tokens.push(
      ohms >= 1_000_000
        ? `${ohms / 1_000_000}M`
        : ohms >= 1_000
          ? `${ohms / 1_000}k`
          : `${ohms}R`,
    );
  }
  if (typeof specs.capacitance === 'string') tokens.push(specs.capacitance);
  if (typeof specs.outputVoltageV === 'number') tokens.push(`${specs.outputVoltageV}V`);
  if (typeof specs.part === 'string') tokens.push(specs.part);
  if (typeof specs.mpn === 'string') tokens.push(specs.mpn);
  return tokens;
}

/**
 * DEF-05 fallback query sequence for live LCSC search (de-duplicated, first entry is
 * the primary query):
 * - the standard `buildSearchQueryForRequirement` query, supplemented with the global
 *   `preferredPassivePackage` when the requirement is a passive part without an
 *   explicit package (a `through_hole` preference is translated to `DIP` so the raw
 *   `through_hole` keyword never pollutes live keyword search);
 * - descriptive connector package words split into live-searchable forms
 *   (`"usb-c-16p-receptacle"` -> `"TYPE-C 16P"` / `"USB Type-C 16P"`);
 * - Chinese / mixed-language descriptions translated to English keywords plus value
 *   tokens (`"国产带蓝牙功能的mcu"` -> `"BLE MCU"`, `"LDO 3.3V"`);
 * - MPN/part packaging-suffix stems (`"SP3485EN-L/TR"` -> `"SP3485EN"` / `"SP3485"`);
 * - filler-stripped simplified queries.
 */
export function buildFallbackSearchQueries(
  req: BomRequirement,
  globalPrefs?: BomPreferences,
): string[] {
  const specs = req.specs ?? {};
  const queries: string[] = [];
  const push = (q: string) => {
    const trimmed = (q ?? '').trim();
    if (trimmed.length > 0 && !queries.includes(trimmed)) queries.push(trimmed);
  };

  const reqPkgRaw =
    typeof req.preferredPackage === 'string'
      ? req.preferredPackage
      : typeof specs.package === 'string'
        ? specs.package
        : undefined;
  const isPassiveReq = (PASSIVE_CATEGORIES as readonly string[]).includes(req.role) ||
    (req.category !== undefined && (PASSIVE_CATEGORIES as readonly string[]).includes(req.category));

  let primary = buildSearchQueryForRequirement(req);
  const wantsThroughHole =
    isPassiveReq &&
    !reqPkgRaw &&
    (globalPrefs?.preferredPassivePackage === 'through_hole' ||
      req.mounting === 'through_hole');
  if (isPassiveReq && !reqPkgRaw && globalPrefs?.preferredPassivePackage) {
    const preferredPkg = globalPrefs.preferredPassivePackage;
    if (preferredPkg === 'through_hole') {
      // Never emit the raw 'through_hole' keyword into live LCSC keyword search.
      primary = primary ? `${primary} DIP` : 'DIP';
    } else {
      primary = primary
        ? `${primary} ${preferredPkg}`
        : String(preferredPkg);
    }
  }
  if (wantsThroughHole && !primary.includes('DIP')) {
    primary = primary ? `${primary} DIP` : 'DIP';
  }
  push(primary);

  // Descriptive connector package words -> "TYPE-C 16P" / "USB Type-C 16P".
  if (reqPkgRaw && isDescriptiveConnectorPackage(reqPkgRaw)) {
    const pinMatch = reqPkgRaw.toUpperCase().match(/(\d+)\s*P\b/);
    const pinCount = pinMatch?.[1];
    const pinSuffix = pinCount ? ` ${pinCount}P` : '';
    // Split separators first, then fold "USB C" / "TYPE C" into "TYPE-C" so the
    // normalized dash survives; strip filler words and the duplicated pin token.
    const core = reqPkgRaw
      .toUpperCase()
      .replace(/[-_]+/g, ' ')
      .replace(/\b(USB\s+C|TYPE\s+C)\b/g, 'TYPE-C')
      .replace(/RECEPTACLE|CONNECTOR|HEADER/g, '')
      .replace(/\b\d+\s*P\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    push(`${core}${pinSuffix}`.trim());
    push(`USB Type-C${pinSuffix}`.trim());
  }

  // Chinese / mixed-language descriptions -> English keyword + value tokens.
  const translated: string[] = [];
  for (const { pattern, token } of QUERY_KEYWORD_TRANSLATIONS) {
    if (pattern.test(`${req.description} ${req.role}`)) translated.push(token);
  }
  const valueTokens = specValueQueryTokens(specs);
  if (translated.length > 0) {
    push([...translated, ...valueTokens].filter(Boolean).join(' '));
  }

  // MPN / part packaging-suffix stems broaden live search recall
  // ("SP3485EN-L/TR" -> "SP3485EN" / "SP3485").
  const strippedStems: string[] = [];
  for (const rawMpn of [specs.mpn, specs.part]) {
    if (typeof rawMpn !== 'string' || rawMpn.trim().length === 0) continue;
    for (const stem of stripMpnPackagingSuffix(rawMpn)) {
      if (stem !== rawMpn && !strippedStems.includes(stem)) strippedStems.push(stem);
    }
  }
  if (strippedStems.length > 0) {
    push(strippedStems.join(' '));
  }

  // Filler-stripped simplified query.
  const simplified = req.description
    .replace(/(我要|使用|带|的|功能|芯片|模块|易于焊接|好焊|手工焊|国产|国内)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (simplified.length >= 2) push(simplified);

  return queries.length > 0 ? queries : [buildSearchQueryForRequirement(req)];
}

/** Construct a `LockedPart` strictly from live device metadata and symbol/footprint geometry. */
export function buildLockedPart(input: {
  partKey: string;
  device: RawDeviceItem;
  symbolGeometry: SymbolGeometry;
  footprintGeometry: FootprintGeometry;
  fallbackValue?: string;
  fallbackPackage?: string;
  verifiedAt?: string;
  /** Golden-catalog DFM guardrail notes merged with evaluation warnings. */
  dfmWarnings?: string[];
  /** Golden-catalog recommended board-edge orientation per rotation key. */
  recommendedEdgeOrientationDeg?: Record<string, number>;
}): LockedPart {
  const { partKey, device, symbolGeometry, footprintGeometry } = input;
  const lcscId = extractLcscId(device);
  const sym = extractSymbolRef(device);
  const fp = extractFootprintRef(device);

  if (!lcscId || !device.uuid || !sym.uuid || !fp.uuid) {
    throw new CatalogError(
      'PART_MISSING_GEOMETRY',
      `Device "${partKey}" is missing required LCSC ID or UUIDs`,
      { partKey, lcscId, deviceUuid: device.uuid, symUuid: sym.uuid, fpUuid: fp.uuid },
    );
  }

  const pins: LockedPin[] = (symbolGeometry.pins ?? [])
    .map((p) => {
      const number = (p.pinNumber ?? p.number ?? '').trim();
      const name = (p.pinName ?? p.name ?? number).trim();
      if (!number) return null;
      return {
        number,
        name: name || number,
        electricalType: mapPinDirection(p.direction ?? p.electricalType),
        offsetSchUnits: { x: p.x, y: p.y },
    };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);

  if (pins.length === 0) {
    throw new CatalogError(
      'PART_MISSING_GEOMETRY',
      `Symbol "${sym.uuid}" for "${partKey}" (${lcscId}) returned zero pins`,
      { partKey, lcscId, symUuid: sym.uuid },
    );
  }

  const bbox =
    footprintGeometry.fullBBox ??
    footprintGeometry.overallBBox ??
    footprintGeometry.bodyBBox ??
    footprintGeometry.bbox;

  if (
    !bbox ||
    !Number.isFinite(bbox.minX) ||
    !Number.isFinite(bbox.minY) ||
    !Number.isFinite(bbox.maxX) ||
    !Number.isFinite(bbox.maxY) ||
    bbox.maxX < bbox.minX ||
    bbox.maxY < bbox.minY
  ) {
    throw new CatalogError(
      'PART_MISSING_GEOMETRY',
      `Footprint "${fp.uuid}" for "${partKey}" (${lcscId}) returned missing/invalid bounding box`,
      { partKey, lcscId, fpUuid: fp.uuid, bbox },
    );
  }

  const jlcTier: 'basic' | 'extended' = /basic/i.test(
    device.otherProperty?.['JLCPCB Part Class'] ?? '',
  )
    ? 'basic'
    : 'extended';

  const value =
    input.fallbackValue ??
    device.manufacturerId ??
    device.otherProperty?.['Manufacturer Part'] ??
    device.name ??
    lcscId;

  const pkg =
    device.footprintName ||
    device.footprint?.name ||
    device.otherProperty?.['Supplier Footprint'] ||
    input.fallbackPackage ||
    'UNKNOWN';

  const manufacturer =
    device.manufacturer || device.otherProperty?.['Manufacturer'];
  const mpn =
    device.manufacturerId ||
    device.otherProperty?.['Manufacturer Part'] ||
    device.name;

  return {
    partKey,
    lcscId,
    deviceUuid: device.uuid,
    symbolUuid: sym.uuid,
    footprintUuid: fp.uuid,
    jlcTier,
    value,
    package: pkg,
    ...(manufacturer ? { manufacturer } : {}),
    ...(mpn ? { mpn } : {}),
    pins,
    footprintBboxMil: {
      minX: bbox.minX,
      minY: bbox.minY,
      maxX: bbox.maxX,
      maxY: bbox.maxY,
    },
    verifiedAt: input.verifiedAt ?? new Date().toISOString(),
    ...(input.dfmWarnings && input.dfmWarnings.length > 0
      ? { dfmWarnings: [...new Set(input.dfmWarnings)] }
      : {}),
    ...(input.recommendedEdgeOrientationDeg
      ? { recommendedEdgeOrientationDeg: input.recommendedEdgeOrientationDeg }
      : {}),
  };
}

export interface ResolvePartOptions {
  partKey?: string;
  fallbackValue?: string;
  fallbackPackage?: string;
  allowDiscontinued?: boolean;
  systemLibraryUuid?: string;
  verifiedAt?: string;
  /** Golden-catalog DFM guardrail notes merged with evaluation warnings. */
  dfmWarnings?: string[];
  /** Golden-catalog recommended board-edge orientation per rotation key. */
  recommendedEdgeOrientationDeg?: Record<string, number>;
  /**
   * OPTIONAL batched geometry lock (from `LiveLibraryClient.resolvePartsBatch`).
   * A complete hit resolves the `LockedPart` fully in memory with ZERO extra
   * `getDeviceByLcscId` / `getSymbolGeometry` / `getFootprintGeometry` calls.
   */
  prefetchedBatch?: ReadonlyMap<string, BatchResolvedDevice>;
}

/** Resolve a single part by exact LCSC ID and fetch its live symbol/footprint geometry. */
export async function resolvePartByLcscId(
  client: LiveLibraryClient,
  lcscId: string,
  options?: ResolvePartOptions,
): Promise<LockedPart> {
  const partKey = options?.partKey ?? lcscId.toLowerCase();
  const normLcsc = lcscId.trim().toUpperCase();

  const prefetched = options?.prefetchedBatch?.get(normLcsc);
  if (
    prefetched?.device &&
    !isDiscontinuedDevice(prefetched.device) &&
    prefetched.symbolGeometry &&
    prefetched.footprintGeometry
  ) {
    return buildLockedPart({
      partKey,
      device: prefetched.device,
      symbolGeometry: prefetched.symbolGeometry,
      footprintGeometry: prefetched.footprintGeometry,
      fallbackValue: options?.fallbackValue,
      fallbackPackage: options?.fallbackPackage,
      verifiedAt: options?.verifiedAt,
      dfmWarnings: options?.dfmWarnings,
      recommendedEdgeOrientationDeg: options?.recommendedEdgeOrientationDeg,
    });
  }

  const device = await client.getDeviceByLcscId(lcscId);
  if (!device) {
    throw new CatalogError(
      'PART_NOT_FOUND',
      `LCSC part "${lcscId}" was not found for role "${partKey}"`,
      { partKey, lcscId },
    );
  }

  if (!options?.allowDiscontinued && isDiscontinuedDevice(device)) {
    throw new CatalogError(
      'PART_DISCONTINUED',
      `LCSC part "${lcscId}" (${device.name ?? 'unknown'}) is marked discontinued/obsolete`,
      { partKey, lcscId, name: device.name },
    );
  }

  const sym = extractSymbolRef(device);
  const fp = extractFootprintRef(device);
  if (!sym.uuid || !fp.uuid) {
    throw new CatalogError(
      'PART_MISSING_GEOMETRY',
      `Device "${lcscId}" (${partKey}) is missing symbolUuid or footprintUuid`,
      { partKey, lcscId, symUuid: sym.uuid, fpUuid: fp.uuid },
    );
  }

  let sysLibUuid = options?.systemLibraryUuid;
  const resolveLib = async (candidate?: string): Promise<string> => {
    if (candidate && candidate.length > 0) return candidate;
    if (!sysLibUuid) {
      sysLibUuid = await client.getSystemLibraryUuid();
    }
    return sysLibUuid;
  };

  const [symLib, fpLib] = await Promise.all([
    resolveLib(sym.libraryUuid),
    resolveLib(fp.libraryUuid),
  ]);

  const [symbolGeometry, footprintGeometry] = await Promise.all([
    client.getSymbolGeometry(sym.uuid, symLib),
    client.getFootprintGeometry(fp.uuid, fpLib),
  ]);

  if (!symbolGeometry || !footprintGeometry) {
    throw new CatalogError(
      'PART_MISSING_GEOMETRY',
      `Failed to fetch live symbol or footprint geometry for "${lcscId}" (${partKey})`,
      {
        partKey,
        lcscId,
        hasSymbolGeometry: Boolean(symbolGeometry),
        hasFootprintGeometry: Boolean(footprintGeometry),
      },
    );
  }

  return buildLockedPart({
    partKey,
    device,
    symbolGeometry,
    footprintGeometry,
    fallbackValue: options?.fallbackValue,
    fallbackPackage: options?.fallbackPackage,
    verifiedAt: options?.verifiedAt,
    dfmWarnings: options?.dfmWarnings,
    recommendedEdgeOrientationDeg: options?.recommendedEdgeOrientationDeg,
  });
}

export type ResolutionSource =
  | 'preferred_lcsc'
  | 'golden_catalog'
  | 'parametric_db'
  | 'live_search';

export interface RequirementResolution {
  role: string;
  count: number;
  source: ResolutionSource;
  part: LockedPart;
  /** Why this part was associated (role / alias / synonym / spec / category hits). */
  reasons?: string[];
  /** RF / solderability guardrail warnings produced during candidate evaluation. */
  warnings?: string[];
}

export interface ResolveBomResult {
  bomLock: BomLock;
  resolutions: RequirementResolution[];
  totalInstanceCount: number;
  /** Per-part guardrail warnings aggregated across all requirements. */
  warnings?: string[];
  /** Preference conflicts / tradeoffs detected by `analyzeBomNeeds` (3-tier arbitration). */
  conflicts?: string[];
  /** WP-E: deterministic cost summary across unique SKUs (B009). */
  costSummary?: BomCostSummary;
  /** WP-E: deterministic B001–B009 engineering lint report (advisory, never throws). */
  lintReport?: BomLintReport;
}

export interface ResolveRequirementOptions {
  allowDiscontinued?: boolean;
  systemLibraryUuid?: string;
  verifiedAt?: string;
  /** Global BOM preferences (tier-2 hard constraints + tier-3 goals) for this resolution. */
  bomPreferences?: BomPreferences;
  /**
   * Hard-constraint strictness. Defaults to `true` when explicit origin / requiredFeature
   * constraints or global hard constraints are present; package-only requirements keep the
   * legacy closest-candidate live-search semantics (an agent's guessed footprint text must
   * not silently discard a valid live hit such as "SS14 SMA").
   */
  strictHardConstraints?: boolean;
  /** OPTIONAL batched geometry lock shared across all requirements of one BOM resolution. */
  prefetchedBatch?: ReadonlyMap<string, BatchResolvedDevice>;
  /** WP-C2: local parametric SQLite database tried between the Golden Catalog and live search. */
  parametricDb?: ParametricPartsDb;
  /** WP-C2: open the default on-disk parametric DB read-only when `parametricDb` is absent. */
  parametricDbPath?: string;
}

/** Global tier-2 hard constraints that tighten resolution when present. */
function hasGlobalHardConstraints(globalPrefs?: BomPreferences): boolean {
  if (!globalPrefs) return false;
  return Boolean(
    globalPrefs.preferredPassivePackage ||
      (globalPrefs.allowedPassivePackages?.length ?? 0) > 0 ||
      (globalPrefs.origin && globalPrefs.origin !== 'any') ||
      (globalPrefs.avoidPackages?.length ?? 0) > 0,
  );
}

function defaultStrictHardConstraints(
  req: BomRequirement,
  globalPrefs?: BomPreferences,
): boolean {
  if (hasGlobalHardConstraints(globalPrefs)) return true;
  if (req.origin && req.origin !== 'any') return true;
  if ((req.requiredFeatures?.length ?? 0) > 0) return true;
  return false;
}

/** RF / solderability warnings for a pinned / golden part, via the shared evaluator. */
function goldenWarningsFor(
  catalog: GoldenCatalog,
  req: BomRequirement,
  globalPrefs: BomPreferences | undefined,
  lcscId: string,
): string[] {
  const entry = catalog.parts.find(
    (p) => p.lcscId.toUpperCase() === lcscId.toUpperCase(),
  );
  if (!entry) return [];
  return evaluateCandidate(entry, { req, globalPrefs }, associationReasons(entry, req))
    .warnings;
}

/** Golden-catalog DFM guardrail notes (high risk marker + dfmNotes), deduplicated. */
function goldenDfmWarnings(entry: GoldenPartEntry | undefined): string[] {
  if (!entry) return [];
  const warnings: string[] = [];
  if (entry.dfmRisk === 'high') {
    warnings.push(
      entry.dfmNotes
        ? `DFM risk high: ${entry.dfmNotes}`
        : 'DFM risk high — manual review recommended',
    );
  }
  if (entry.dfmNotes && entry.dfmRisk !== 'high') {
    warnings.push(entry.dfmNotes);
  }
  return [...new Set(warnings.filter((w) => w.trim().length > 0))];
}

/** Deduplicated union of two optional warning lists (returns undefined when empty). */
function mergeDfmWarnings(
  existing: readonly string[] | undefined,
  incoming: readonly string[] | undefined,
): string[] | undefined {
  const merged = [...(existing ?? []), ...(incoming ?? [])];
  const deduped = [
    ...new Set(merged.filter((w) => typeof w === 'string' && w.trim().length > 0)),
  ];
  return deduped.length > 0 ? deduped : undefined;
}

/** Sanitize a value/MPN/LCSC slug for deterministic `partKey` disambiguation. */
function sanitizePartKeySlug(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug.length > 0 ? slug : '';
}

/**
 * P0-1 fix: a role-derived `partKey` already taken by a DIFFERENT LCSC part must be
 * deterministically disambiguated (`${base}-${slug}` / `${base}-${counter}`) so BOM
 * parts are never silently dropped from `bomLock.parts`.
 */
function disambiguatePartKey(
  part: LockedPart,
  takenKeys: ReadonlyMap<string, LockedPart>,
  lcscId: string,
): LockedPart {
  const base = part.partKey;
  const slugSource = part.value.trim() || part.mpn?.trim() || lcscId;
  const slug = sanitizePartKeySlug(slugSource);
  let candidate = slug.length > 0 ? `${base}-${slug}` : '';
  let counter = 1;
  while (candidate.length === 0 || takenKeys.has(candidate)) {
    candidate = slug.length > 0 ? `${base}-${slug}-${counter}` : `${base}-${counter}`;
    counter += 1;
  }
  return { ...part, partKey: candidate };
}

/**
 * WP-C2: match one requirement against the local parametric SQLite database —
 * reuse `searchParametricCandidates` (strict SQL pass + relaxed fallback + the
 * shared hard-constraint + scoring pipeline), then return the highest-scoring
 * qualifying Golden-shaped entry (or `undefined` when nothing qualifies). This
 * gives `resolveRequirement` / `resolveBomFromSpec` the exact same relaxed SQL
 * fallback so FTS phrasing mismatches (e.g. "CAP 10uF 0805") never cause a
 * PART_NOT_FOUND.
 */
function matchParametricPart(
  db: ParametricPartsDb,
  req: BomRequirement,
  globalPrefs: BomPreferences | undefined,
): GoldenPartEntry | undefined {
  const evaluations = searchParametricCandidates(db, { req, globalPrefs, limit: 10 });
  let best: PartEvaluation | undefined;
  for (const evaluation of evaluations) {
    if (!evaluation.satisfiesHardConstraints) continue;
    if (best === undefined || evaluation.score > best.score) best = evaluation;
  }
  if (best === undefined) return undefined;
  // Rebuild the Golden-shaped entry for the winning evaluation: golden-overlay
  // records carry their curated entry, CDFER-only records are converted from
  // the parametric record.
  const record = db.getByLcscId(best.lcscId);
  if (record === null) return undefined;
  return parametricRecordToGoldenEntry(record);
}

/** Resolve one `BomRequirement` using preferred LCSC -> Golden Catalog -> parametric DB -> live search fallback. */
export async function resolveRequirement(
  client: LiveLibraryClient,
  catalog: GoldenCatalog,
  req: BomRequirement,
  options?: ResolveRequirementOptions,
): Promise<RequirementResolution> {
  const globalPrefs = options?.bomPreferences;
  const strictHardConstraints =
    options?.strictHardConstraints ?? defaultStrictHardConstraints(req, globalPrefs);

  if (req.preferredLcscId) {
    const preferredNorm = req.preferredLcscId.trim().toUpperCase();
    // Only a Golden entry for the SAME LCSC ID may contribute DFM metadata here
    // (never an unrelated role/specs match).
    const goldenEntry = catalog.parts.find(
      (p) => p.lcscId.trim().toUpperCase() === preferredNorm,
    );
    const evaluationWarnings = goldenWarningsFor(
      catalog,
      req,
      globalPrefs,
      req.preferredLcscId,
    );
    const part = await resolvePartByLcscId(client, req.preferredLcscId, {
      partKey: req.catalogId ?? req.role.replace(/_/g, '-'),
      allowDiscontinued: options?.allowDiscontinued,
      systemLibraryUuid: options?.systemLibraryUuid,
      verifiedAt: options?.verifiedAt,
      prefetchedBatch: options?.prefetchedBatch,
      dfmWarnings: mergeDfmWarnings(
        goldenDfmWarnings(goldenEntry),
        evaluationWarnings.length > 0 ? evaluationWarnings : undefined,
      ),
      recommendedEdgeOrientationDeg: goldenEntry?.recommendedEdgeOrientationDeg,
    });
    return {
      role: req.role,
      count: req.count,
      source: 'preferred_lcsc',
      part,
      ...(evaluationWarnings.length > 0 ? { warnings: evaluationWarnings } : {}),
    };
  }

  const golden = matchGoldenPart(catalog, req, globalPrefs);
  if (golden) {
    const reasons = associationReasons(golden, req);
    const evaluation = evaluateCandidate(golden, { req, globalPrefs }, reasons);
    const part = await resolvePartByLcscId(client, golden.lcscId, {
      partKey: golden.partKey,
      fallbackValue: golden.value,
      fallbackPackage: golden.package,
      allowDiscontinued: options?.allowDiscontinued,
      systemLibraryUuid: options?.systemLibraryUuid,
      verifiedAt: options?.verifiedAt,
      prefetchedBatch: options?.prefetchedBatch,
      dfmWarnings: mergeDfmWarnings(
        goldenDfmWarnings(golden),
        evaluation.warnings.length > 0 ? evaluation.warnings : undefined,
      ),
      recommendedEdgeOrientationDeg: golden.recommendedEdgeOrientationDeg,
    });
    return {
      role: req.role,
      count: req.count,
      source: 'golden_catalog',
      part,
      reasons,
      ...(evaluation.warnings.length > 0 ? { warnings: evaluation.warnings } : {}),
    };
  }

  // WP-C2: local parametric database match — the matched part still goes through
  // `resolvePartByLcscId` so authoritative live symbol/footprint geometry is locked.
  const parametric =
    options?.parametricDb !== undefined
      ? matchParametricPart(options.parametricDb, req, globalPrefs)
      : undefined;
  if (parametric) {
    const reasons = associationReasons(parametric, req);
    const evaluation = evaluateCandidate(parametric, { req, globalPrefs }, reasons, 'parametric_db');
    const part = await resolvePartByLcscId(client, parametric.lcscId, {
      partKey: parametric.partKey,
      fallbackValue: parametric.value,
      fallbackPackage: parametric.package,
      allowDiscontinued: options?.allowDiscontinued,
      systemLibraryUuid: options?.systemLibraryUuid,
      verifiedAt: options?.verifiedAt,
      prefetchedBatch: options?.prefetchedBatch,
      dfmWarnings: mergeDfmWarnings(
        goldenDfmWarnings(parametric),
        evaluation.warnings.length > 0 ? evaluation.warnings : undefined,
      ),
      recommendedEdgeOrientationDeg: parametric.recommendedEdgeOrientationDeg,
    });
    return {
      role: req.role,
      count: req.count,
      source: 'parametric_db',
      part,
      reasons,
      ...(evaluation.warnings.length > 0 ? { warnings: evaluation.warnings } : {}),
    };
  }

  // DEF-05 live fallback: iterate de-duplicated fallback queries, merging all candidates.
  // Early-stop: once a query yields a qualifying candidate we must not keep
  // searching the remaining fallback queries (each search is a live IPC round-trip).
  const queries = buildFallbackSearchQueries(req, globalPrefs);
  const triedQueries: string[] = [];
  const merged: RawDeviceItem[] = [];
  const seenUuids = new Set<string>();
  let chosen: RawDeviceItem | null = null;
  for (const query of queries) {
    triedQueries.push(query);
    const devices = await client.searchDevices(query, { itemsOfPage: 10, page: 1 });
    for (const dev of devices) {
      const uuid = dev.uuid ?? '';
      if (uuid !== '' && seenUuids.has(uuid)) continue;
      if (uuid !== '') seenUuids.add(uuid);
      merged.push(dev);
    }
    chosen = selectBestLiveCandidate(merged, req, {
      allowDiscontinued: options?.allowDiscontinued,
      bomPreferences: globalPrefs,
      strictHardConstraints,
    });
    if (chosen !== null) break;
  }

  if (!chosen) {
    const hasOnlyDiscontinued =
      merged.length > 0 &&
      merged.every(
        (d) =>
          !extractLcscId(d) ||
          isCommunityPseudoLcscId(extractLcscId(d) ?? '') ||
          isDiscontinuedDevice(d),
      ) &&
      merged.some((d) => isDiscontinuedDevice(d));

    if (hasOnlyDiscontinued) {
      throw new CatalogError(
        'PART_DISCONTINUED',
        `All live LCSC search candidates for "${req.role}" (${triedQueries[0] ?? ''}) are discontinued/obsolete`,
        { role: req.role, query: triedQueries[0], triedQueries, candidateCount: merged.length },
      );
    }

    // Found candidates that were all eliminated by hard constraints: never silently
    // degrade — surface the tried queries, unmet constraints and closest candidates.
    const closestCandidates: PartEvaluation[] = [];
    for (const dev of merged) {
      const evaluation = evaluateLiveDevice(dev, { req, globalPrefs });
      if (!evaluation || evaluation.satisfiesHardConstraints) continue;
      closestCandidates.push(evaluation);
    }
    closestCandidates.sort((a, b) => b.score - a.score);

    // Live search returned no usable candidate: also surface golden-catalog
    // candidates that match this role but were eliminated by hard constraints,
    // so PART_NOT_FOUND details still carry unmetConstraints / closestCandidates /
    // conflicts even when the live library answers with an empty list.
    if (closestCandidates.length === 0) {
      for (const evaluation of rankGoldenCandidates(catalog, req, globalPrefs)) {
        if (evaluation.satisfiesHardConstraints) continue;
        closestCandidates.push(evaluation);
      }
      closestCandidates.sort((a, b) => b.score - a.score);
    }

    if (closestCandidates.length > 0) {
      const unmetConstraints = [
        ...new Set(closestCandidates.flatMap((c) => c.unmetConstraints)),
      ];
      const conflicts = closestCandidates.flatMap((c) =>
        c.unmetConstraints.map((u) => `${c.lcscId}: ${u}`),
      );
      throw new CatalogError(
        'PART_NOT_FOUND',
        `No live LCSC candidate satisfies all hard constraints for requirement "${req.role}" (tried ${triedQueries.length} query variants)`,
        {
          role: req.role,
          query: triedQueries[0],
          triedQueries,
          unmetConstraints,
          closestCandidates: closestCandidates.slice(0, 3),
          conflicts,
        },
      );
    }

    throw new CatalogError(
      'PART_NOT_FOUND',
      `No valid LCSC component found for requirement "${req.role}" using query "${triedQueries[0] ?? buildSearchQueryForRequirement(req)}"`,
      { role: req.role, query: triedQueries[0], triedQueries, candidateCount: merged.length },
    );
  }

  const chosenEvaluation = evaluateLiveDevice(chosen, { req, globalPrefs });
  const chosenLcsc = extractLcscId(chosen)!;
  const part = await resolvePartByLcscId(client, chosenLcsc, {
    partKey: req.catalogId ?? req.role.replace(/_/g, '-'),
    allowDiscontinued: options?.allowDiscontinued,
    systemLibraryUuid: options?.systemLibraryUuid,
    verifiedAt: options?.verifiedAt,
    prefetchedBatch: options?.prefetchedBatch,
    dfmWarnings:
      chosenEvaluation && chosenEvaluation.warnings.length > 0
        ? [...new Set(chosenEvaluation.warnings)]
        : undefined,
  });

  return {
    role: req.role,
    count: req.count,
    source: 'live_search',
    part,
    reasons: chosenEvaluation?.matchedReasons ?? ['live_search'],
    ...(chosenEvaluation && chosenEvaluation.warnings.length > 0
      ? { warnings: chosenEvaluation.warnings }
      : {}),
  };
}

export interface ResolveBomOptions {
  catalog?: GoldenCatalog;
  catalogPath?: string;
  allowDiscontinued?: boolean;
  verifiedAt?: string;
  /** WP-C2: local parametric SQLite database tried between the Golden Catalog and live search. */
  parametricDb?: ParametricPartsDb;
  /** WP-C2: open the default on-disk parametric DB read-only when `parametricDb` is absent. */
  parametricDbPath?: string;
}

/**
 * Resolve all `bomRequirements` in a `HardwareSpec` against the Golden Catalog + live LCSC,
 * validating the resulting `BomLock` against `BomLockSchema` and binding `specSha256`.
 *
 * `spec.bomPreferences` is forwarded to every `resolveRequirement` (tier-2 global hard
 * constraints + tier-3 goals); `analyzeBomNeeds({ spec, prompt: spec.summary })` aggregates
 * preference conflicts and per-part guardrail warnings onto the result. The `BomLock`
 * file structure is unchanged.
 *
 * P0-1 hardening: resolved SKUs are tracked by normalized `lcscId` AND `partKey` — identical
 * LCSC parts share one SKU in `bomLock.parts`, while same-`partKey`/different-LCSC
 * collisions are deterministically disambiguated so no BOM part is ever silently dropped.
 * Every requirement is bound via `requirementBindings` (100% coverage invariant).
 */
export async function resolveBomFromSpec(
  client: LiveLibraryClient,
  spec: HardwareSpec,
  options?: ResolveBomOptions,
): Promise<ResolveBomResult> {
  const catalog = options?.catalog ?? loadGoldenCatalog(options?.catalogPath);
  const specSha256 = sha256CanonicalJson(spec);
  const verifiedAt = options?.verifiedAt ?? new Date().toISOString();
  const sysLibUuid = await client.getSystemLibraryUuid();

  const needs = analyzeBomNeeds({ spec, prompt: spec.summary });
  const globalPrefs = spec.bomPreferences;

  // WP-C2: open the parametric database ONCE for the whole BOM (owned only when this
  // call opened it itself) and share it across every `resolveRequirement`.
  const resolvedParametricDb = resolveParametricDbForCall({
    parametricDb: options?.parametricDb,
    parametricDbPath: options?.parametricDbPath,
  });

  try {
    // Prefetch all candidate LCSC IDs (preferred + golden + parametric matches) in ONE
    // batched geometry lock when the client supports it; misses fall back per-part.
    const prefetchLcscIds = new Set<string>();
    for (const req of spec.bomRequirements) {
      const preferred = req.preferredLcscId?.trim().toUpperCase();
      if (preferred && preferred.length > 0) {
        prefetchLcscIds.add(preferred);
        continue;
      }
      const golden = matchGoldenPart(catalog, req, globalPrefs);
      if (golden) {
        prefetchLcscIds.add(golden.lcscId.toUpperCase());
        continue;
      }
      const parametric = resolvedParametricDb.db
        ? matchParametricPart(resolvedParametricDb.db, req, globalPrefs)
        : undefined;
      if (parametric) prefetchLcscIds.add(parametric.lcscId.toUpperCase());
    }
    const prefetchIds = [...prefetchLcscIds];
    let prefetchedBatch: ReadonlyMap<string, BatchResolvedDevice> | undefined;
    if (prefetchIds.length > 0 && typeof client.resolvePartsBatch === 'function') {
      try {
        prefetchedBatch = await client.resolvePartsBatch(prefetchIds, sysLibUuid);
      } catch {
        // Non-fatal batch failure: per-part calls resolve the misses cleanly.
        prefetchedBatch = undefined;
      }
    }

    const resolutions: RequirementResolution[] = [];
    const requirementBindings: RequirementBinding[] = [];
    const partKeyByLcscId = new Map<string, string>();
    const partsByKey = new Map<string, LockedPart>();
    const warnings: string[] = [];
    let totalInstanceCount = 0;
    let reqIndex = 0;

    for (const req of spec.bomRequirements) {
      const reqId = req.id ?? `${req.role}#${reqIndex + 1}`;
      let res = await resolveRequirement(client, catalog, req, {
        allowDiscontinued: options?.allowDiscontinued,
        systemLibraryUuid: sysLibUuid,
        verifiedAt,
        bomPreferences: globalPrefs,
        prefetchedBatch,
        parametricDb: resolvedParametricDb.db,
      });
      const normLcsc = res.part.lcscId.trim().toUpperCase();

      if (partKeyByLcscId.has(normLcsc)) {
        // Identical LCSC part already resolved: reuse the single shared SKU so
        // `bomLock.parts` never carries duplicate entries for one physical part.
        const existingKey = partKeyByLcscId.get(normLcsc);
        if (existingKey === undefined) {
          throw new CatalogError(
            'BOM_LOCK_INVALID',
            `Missing partKey mapping for LCSC ${normLcsc}`,
            { lcscId: normLcsc },
          );
        }
        const existingPart = partsByKey.get(existingKey);
        if (existingPart === undefined) {
          throw new CatalogError(
            'BOM_LOCK_INVALID',
            `Missing locked part for partKey "${existingKey}"`,
            { partKey: existingKey },
          );
        }
        const mergedWarnings = mergeDfmWarnings(
          existingPart.dfmWarnings,
          res.part.dfmWarnings,
        );
        if (mergedWarnings) {
          const updatedPart: LockedPart = { ...existingPart, dfmWarnings: mergedWarnings };
          partsByKey.set(existingKey, updatedPart);
          res = { ...res, part: updatedPart };
        } else {
          res = { ...res, part: existingPart };
        }
      } else if (partsByKey.has(res.part.partKey)) {
        // Same role-derived `partKey` but a DIFFERENT LCSC part: deterministically
        // disambiguate instead of silently dropping this BOM part.
        const disambiguatedPart = disambiguatePartKey(
          res.part,
          partsByKey,
          normLcsc,
        );
        partKeyByLcscId.set(normLcsc, disambiguatedPart.partKey);
        partsByKey.set(disambiguatedPart.partKey, disambiguatedPart);
        res = { ...res, part: disambiguatedPart };
      } else {
        partKeyByLcscId.set(normLcsc, res.part.partKey);
        partsByKey.set(res.part.partKey, res.part);
      }

      requirementBindings.push({
        reqId,
        role: req.role,
        count: req.count,
        partKey: res.part.partKey,
        lcscId: normLcsc,
      });
      resolutions.push(res);
      totalInstanceCount += req.count;
      for (const warning of res.warnings ?? []) {
        warnings.push(`[${req.role}] ${warning}`);
      }
      reqIndex += 1;
    }

    // Invariants: 100% requirement binding coverage and every binding resolves to a
    // known partKey in `bomLock.parts`.
    if (requirementBindings.length !== spec.bomRequirements.length) {
      throw new CatalogError(
        'BOM_LOCK_INVALID',
        `Requirement binding coverage mismatch: ${requirementBindings.length}/${spec.bomRequirements.length} requirements bound`,
        { boundCount: requirementBindings.length, requirementCount: spec.bomRequirements.length },
      );
    }
    for (const binding of requirementBindings) {
      if (!partsByKey.has(binding.partKey)) {
        throw new CatalogError(
          'BOM_LOCK_INVALID',
          `Requirement binding "${binding.reqId}" references unknown partKey "${binding.partKey}"`,
          { reqId: binding.reqId, partKey: binding.partKey },
        );
      }
    }

    const candidateBom = {
      projectName: spec.projectName,
      specSha256,
      parts: [...partsByKey.values()],
      requirementBindings,
    };

    const validated = BomLockSchema.safeParse(candidateBom);
    if (!validated.success) {
      throw new CatalogError(
        'BOM_LOCK_INVALID',
        `Generated BomLock failed schema validation: ${validated.error.message}`,
        { projectName: spec.projectName, issues: validated.error.issues },
        validated.error,
      );
    }

    // WP-E: deterministic B001–B009 engineering lint on the LOCKED BOM. Advisory only —
    // lintReport warnings/errors must NEVER break a valid BOM resolution; a linting
    // failure is swallowed so `wish_resolve_bom` still returns the locked BOM.
    let lintReport: BomLintReport | undefined;
    let costSummary: BomCostSummary | undefined;
    try {
      const linted = lintLockedBom(spec, validated.data, {
        catalog,
        ...(resolvedParametricDb.db ? { parametricDb: resolvedParametricDb.db } : {}),
        resolutions,
      });
      lintReport = linted;
      costSummary = linted.costSummary;
    } catch {
      // Lint advisories are best-effort; the locked BOM itself stays authoritative.
    }

    return {
      bomLock: validated.data,
      resolutions,
      totalInstanceCount,
      warnings,
      conflicts: needs.conflicts,
      ...(lintReport ? { lintReport } : {}),
      ...(costSummary ? { costSummary } : {}),
    };
  } finally {
    if (resolvedParametricDb.owned) resolvedParametricDb.db?.close();
  }
}
