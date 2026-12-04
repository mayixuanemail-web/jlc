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
  type BomRequirement,
  type HardwareSpec,
  type LockedPart,
  type LockedPin,
  type PinElectricalType,
} from '@jlc/ir';
import {
  loadGoldenCatalog,
  matchGoldenPart,
  type GoldenCatalog,
} from './catalog.js';
import { CatalogError } from './errors.js';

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
}

/** Create a `LiveLibraryClient` backed by an active headless `@jlc/bridge` session. */
export function createBridgeLibraryClient(
  session: ManagedSession,
): LiveLibraryClient {
  return {
    getSystemLibraryUuid: () => getSystemLibraryUuid(session),
    getDeviceByLcscId: (lcscId, libraryUuid) =>
      getDeviceByLcscId(session, lcscId, libraryUuid),
    searchDevices: (keyword, options) => searchDevices(session, keyword, options),
    getSymbolGeometry: (symbolUuid, libraryUuid, subPartName) =>
      getSymbolGeometry(session, symbolUuid, libraryUuid, subPartName),
    getFootprintGeometry: (footprintUuid, libraryUuid) =>
      getFootprintGeometry(session, footprintUuid, libraryUuid),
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

/** Select the best live LCSC search candidate (rejecting `C99xxxxxxx` & discontinued parts, preferring Basic). */
export function selectBestLiveCandidate(
  devices: readonly RawDeviceItem[],
  req: BomRequirement,
  options?: { allowDiscontinued?: boolean },
): RawDeviceItem | null {
  const reqPkg =
    typeof req.specs?.package === 'string'
      ? req.specs.package.toLowerCase()
      : undefined;

  let best: RawDeviceItem | null = null;
  let bestScore = -Infinity;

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

    let score = 0;
    const jlcClass = dev.otherProperty?.['JLCPCB Part Class'] ?? '';
    if (/basic/i.test(jlcClass)) {
      score += 100;
    } else if (/extended/i.test(jlcClass)) {
      score += 20;
    }

    if (reqPkg) {
      const fpText = `${dev.footprintName ?? ''} ${dev.otherProperty?.['Supplier Footprint'] ?? ''} ${dev.name ?? ''}`.toLowerCase();
      if (fpText.includes(reqPkg)) {
        score += 30;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = dev;
    }
  }

  return best;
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
    tokens.push(`${specs.outputVoltageV}V LDO`);
  }
  if (typeof specs.color === 'string') tokens.push(`LED ${specs.color}`);
  if (typeof specs.package === 'string') tokens.push(specs.package);

  if (tokens.length > 0) {
    return tokens.join(' ');
  }
  return req.description.slice(0, 60);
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
  };
}

export interface ResolvePartOptions {
  partKey?: string;
  fallbackValue?: string;
  fallbackPackage?: string;
  allowDiscontinued?: boolean;
  systemLibraryUuid?: string;
  verifiedAt?: string;
}

/** Resolve a single part by exact LCSC ID and fetch its live symbol/footprint geometry. */
export async function resolvePartByLcscId(
  client: LiveLibraryClient,
  lcscId: string,
  options?: ResolvePartOptions,
): Promise<LockedPart> {
  const partKey = options?.partKey ?? lcscId.toLowerCase();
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
  });
}

export type ResolutionSource =
  | 'preferred_lcsc'
  | 'golden_catalog'
  | 'live_search';

export interface RequirementResolution {
  role: string;
  count: number;
  source: ResolutionSource;
  part: LockedPart;
}

export interface ResolveBomResult {
  bomLock: BomLock;
  resolutions: RequirementResolution[];
  totalInstanceCount: number;
}

/** Resolve one `BomRequirement` using preferred LCSC -> Golden Catalog -> live search fallback. */
export async function resolveRequirement(
  client: LiveLibraryClient,
  catalog: GoldenCatalog,
  req: BomRequirement,
  options?: { allowDiscontinued?: boolean; systemLibraryUuid?: string; verifiedAt?: string },
): Promise<RequirementResolution> {
  if (req.preferredLcscId) {
    const part = await resolvePartByLcscId(client, req.preferredLcscId, {
      partKey: req.catalogId ?? req.role.replace(/_/g, '-'),
      allowDiscontinued: options?.allowDiscontinued,
      systemLibraryUuid: options?.systemLibraryUuid,
      verifiedAt: options?.verifiedAt,
    });
    return { role: req.role, count: req.count, source: 'preferred_lcsc', part };
  }

  const golden = matchGoldenPart(catalog, req);
  if (golden) {
    const part = await resolvePartByLcscId(client, golden.lcscId, {
      partKey: golden.partKey,
      fallbackValue: golden.value,
      fallbackPackage: golden.package,
      allowDiscontinued: options?.allowDiscontinued,
      systemLibraryUuid: options?.systemLibraryUuid,
      verifiedAt: options?.verifiedAt,
    });
    return { role: req.role, count: req.count, source: 'golden_catalog', part };
  }

  const query = buildSearchQueryForRequirement(req);
  const candidates = await client.searchDevices(query, { itemsOfPage: 10, page: 1 });
  const chosen = selectBestLiveCandidate(candidates, req, {
    allowDiscontinued: options?.allowDiscontinued,
  });

  if (!chosen) {
    const hasOnlyDiscontinued =
      candidates.length > 0 &&
      candidates.every(
        (d) =>
          !extractLcscId(d) ||
          isCommunityPseudoLcscId(extractLcscId(d) ?? '') ||
          isDiscontinuedDevice(d),
      ) &&
      candidates.some((d) => isDiscontinuedDevice(d));

    if (hasOnlyDiscontinued) {
      throw new CatalogError(
        'PART_DISCONTINUED',
        `All live LCSC search candidates for "${req.role}" (${query}) are discontinued/obsolete`,
        { role: req.role, query, candidateCount: candidates.length },
      );
    }

    throw new CatalogError(
      'PART_NOT_FOUND',
      `No valid LCSC component found for requirement "${req.role}" using query "${query}"`,
      { role: req.role, query, candidateCount: candidates.length },
    );
  }

  const chosenLcsc = extractLcscId(chosen)!;
  const part = await resolvePartByLcscId(client, chosenLcsc, {
    partKey: req.catalogId ?? req.role.replace(/_/g, '-'),
    allowDiscontinued: options?.allowDiscontinued,
    systemLibraryUuid: options?.systemLibraryUuid,
    verifiedAt: options?.verifiedAt,
  });

  return { role: req.role, count: req.count, source: 'live_search', part };
}

/**
 * Resolve all `bomRequirements` in a `HardwareSpec` against the Golden Catalog + live LCSC,
 * validating the resulting `BomLock` against `BomLockSchema` and binding `specSha256`.
 */
export async function resolveBomFromSpec(
  client: LiveLibraryClient,
  spec: HardwareSpec,
  options?: {
    catalog?: GoldenCatalog;
    catalogPath?: string;
    allowDiscontinued?: boolean;
    verifiedAt?: string;
  },
): Promise<ResolveBomResult> {
  const catalog = options?.catalog ?? loadGoldenCatalog(options?.catalogPath);
  const specSha256 = sha256CanonicalJson(spec);
  const verifiedAt = options?.verifiedAt ?? new Date().toISOString();
  const sysLibUuid = await client.getSystemLibraryUuid();

  const resolutions: RequirementResolution[] = [];
  const partsByKey = new Map<string, LockedPart>();
  let totalInstanceCount = 0;

  for (const req of spec.bomRequirements) {
    const res = await resolveRequirement(client, catalog, req, {
      allowDiscontinued: options?.allowDiscontinued,
      systemLibraryUuid: sysLibUuid,
      verifiedAt,
    });
    resolutions.push(res);
    totalInstanceCount += req.count;
    if (!partsByKey.has(res.part.partKey)) {
      partsByKey.set(res.part.partKey, res.part);
    }
  }

  const candidateBom = {
    projectName: spec.projectName,
    specSha256,
    parts: [...partsByKey.values()],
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

  return {
    bomLock: validated.data,
    resolutions,
    totalInstanceCount,
  };
}
