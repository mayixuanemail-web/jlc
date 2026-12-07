import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HardwareSpecSchema,
  parseYamlFile,
  type BomRequirement,
  type HardwareSpec,
} from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import {
  buildFallbackSearchQueries,
  buildSearchQueryForRequirement,
  DEFAULT_GOLDEN_CATALOG_PATH,
  isCommunityPseudoLcscId,
  isDiscontinuedDevice,
  loadGoldenCatalog,
  mapPinDirection,
  matchGoldenPart,
  resolveBomFromSpec,
  resolvePartByLcscId,
  resolveRequirement,
  selectBestLiveCandidate,
  stripMpnPackagingSuffix,
  type BatchResolvedDevice,
  type LiveLibraryClient,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_SPEC_PATH = resolve(
  __dirname,
  '../../../benchmarks/bench-01-usbc-ldo/spec.yaml',
);

function createMockLibraryClient(
  overrides?: Partial<LiveLibraryClient>,
): LiveLibraryClient {
  return {
    getSystemLibraryUuid: async () => 'sys-lib-uuid',
    getDeviceByLcscId: async (lcscId) => ({
      uuid: `dev-${lcscId}`,
      libraryUuid: 'sys-lib-uuid',
      name: `Part-${lcscId}`,
      manufacturer: 'UNI-ROYAL',
      manufacturerId: `MPN-${lcscId}`,
      supplierId: lcscId,
      symbolUuid: `sym-${lcscId}`,
      footprintUuid: `fp-${lcscId}`,
      otherProperty: {
        'Supplier Part': lcscId,
        'JLCPCB Part Class': 'Basic Part',
        'Supplier Footprint': '0603',
      },
    }),
    searchDevices: async (keyword) => [
      {
        uuid: 'dev-search-1',
        libraryUuid: 'sys-lib-uuid',
        name: `Live-${keyword}`,
        supplierId: 'C173473',
        symbolUuid: 'sym-search-1',
        footprintUuid: 'fp-search-1',
        otherProperty: {
          'Supplier Part': 'C173473',
          'JLCPCB Part Class': 'Basic Part',
          'Supplier Footprint': '0603',
        },
      },
    ],
    getSymbolGeometry: async (symbolUuid) => ({
      uuid: symbolUuid,
      pins: [
        { pinNumber: '1', pinName: '1', direction: 'IN', x: -20, y: 0 },
        { pinNumber: '2', pinName: '2', direction: 'OUT', x: 20, y: 0 },
      ],
    }),
    getFootprintGeometry: async (footprintUuid) => ({
      uuid: footprintUuid,
      bodyBBox: { minX: -50, minY: -30, maxX: 50, maxY: 30 },
      pads: [],
    }),
    ...overrides,
  };
}

/** Requirement fields a resolver unit test must supply; `count`/`specs` are schema-defaulted. */
type TestBomRequirement = Omit<Partial<BomRequirement>, 'role' | 'description'> & {
  role: string;
  description: string;
};

/** Minimal parsed HardwareSpec for resolver unit tests. */
function makeTestSpec(requirements: TestBomRequirement[]): HardwareSpec {
  return HardwareSpecSchema.parse({
    projectName: 'unit-test-bom',
    title: 'Unit test BOM',
    summary: 'catalog resolver unit tests',
    estimatedComponentCount: Math.max(requirements.length, 1),
    maxVoltageV: 24,
    isAcMains: false,
    powerRails: [
      { name: 'VCC', nominalVoltageV: 5, maxCurrentMa: 1000, source: 'regulated' },
      { name: 'GND', nominalVoltageV: 0, maxCurrentMa: 1000, source: 'ground' },
    ],
    board: { layers: 2, widthMm: 50, heightMm: 30 },
    bomRequirements: requirements,
  });
}

/** A complete batch-geometry-lock entry usable by `buildLockedPart` in memory. */
function batchHit(lcscId: string): BatchResolvedDevice {
  return {
    device: {
      uuid: `dev-batch-${lcscId}`,
      libraryUuid: 'sys-lib-uuid',
      name: `Batch-${lcscId}`,
      manufacturer: 'UNI-ROYAL',
      manufacturerId: `MPN-${lcscId}`,
      supplierId: lcscId,
      symbolUuid: `sym-batch-${lcscId}`,
      footprintUuid: `fp-batch-${lcscId}`,
      otherProperty: {
        'Supplier Part': lcscId,
        'JLCPCB Part Class': 'Basic Part',
        'Supplier Footprint': '0603',
      },
    },
    symbolGeometry: {
      uuid: `sym-batch-${lcscId}`,
      pins: [
        { pinNumber: '1', pinName: '1', direction: 'IN', x: -20, y: 0 },
        { pinNumber: '2', pinName: '2', direction: 'OUT', x: 20, y: 0 },
      ],
    },
    footprintGeometry: {
      uuid: `fp-batch-${lcscId}`,
      bodyBBox: { minX: -50, minY: -30, maxX: 50, maxY: 30 },
      pads: [],
    },
  };
}

describe('@jlc/catalog Golden Catalog and live resolver', () => {
  it('loads real golden-basic-parts.json without static pinouts and matches all 8 bench-01 roles', async () => {
    const catalog = loadGoldenCatalog(DEFAULT_GOLDEN_CATALOG_PATH);
    expect(catalog.parts.length).toBeGreaterThanOrEqual(8);
    for (const part of catalog.parts) {
      expect('pins' in part).toBe(false);
      expect('footprintBboxMil' in part).toBe(false);
    }

    const spec = await parseYamlFile(BENCH_SPEC_PATH, HardwareSpecSchema);
    for (const req of spec.bomRequirements) {
      const matched = matchGoldenPart(catalog, req);
      expect(matched).toBeDefined();
      expect(matched?.lcscId).toMatch(/^C[0-9]+$/);
    }

    // Preferred LCSC ID outside golden catalog must not return an unrelated golden entry
    const pinnedMatch = matchGoldenPart(catalog, {
      role: 'cc_pulldown_resistor',
      description: 'Specific pinned LCSC',
      preferredLcscId: 'C999999',
      count: 1,
      specs: { ohms: 5100, package: '0603' },
    });
    expect(pinnedMatch).toBeUndefined();

    // Unrelated live part must not false-match golden catalog
    expect(
      matchGoldenPart(catalog, {
        role: 'switching_diode',
        description: '1N4148WS fast switching diode',
        count: 1,
        specs: { part: '1N4148WS', package: 'SOD-323' },
      }),
    ).toBeUndefined();
  });

  it('rejects malformed catalog or static pinouts with CATALOG_INVALID_DATA', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlc-cat-test-'));
    try {
      const invalidPath = join(dir, 'bad-catalog.json');
      writeFileSync(
        invalidPath,
        JSON.stringify({
          schemaVersion: '1.0.0',
          updatedAt: '2026-12-04',
          parts: [
            {
              partKey: 'bad-res',
              lcscId: 'C23186',
              roles: ['resistor'],
              description: 'Has forbidden static pins',
              value: '5.1k',
              package: '0603',
              jlcTierHint: 'basic',
              specs: { ohms: 5100 },
              pins: [{ number: '1', name: '1' }],
            },
          ],
        }),
        'utf8',
      );
      expect(() => loadGoldenCatalog(invalidPath)).toThrowError(
        expect.objectContaining({ code: 'CATALOG_INVALID_DATA' }),
      );
      expect(() =>
        loadGoldenCatalog(join(dir, 'does-not-exist.json')),
      ).toThrowError(expect.objectContaining({ code: 'CATALOG_INVALID_DATA' }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers PART_NOT_FOUND, PART_MISSING_GEOMETRY, PART_DISCONTINUED, and BOM_LOCK_INVALID', async () => {
    const missingClient = createMockLibraryClient({
      getDeviceByLcscId: async () => null,
      searchDevices: async () => [],
    });
    await expect(
      resolvePartByLcscId(missingClient, 'C123456'),
    ).rejects.toMatchObject({ code: 'PART_NOT_FOUND' });

    const catalog = loadGoldenCatalog(DEFAULT_GOLDEN_CATALOG_PATH);
    await expect(
      resolveRequirement(missingClient, catalog, {
        role: 'custom_sensor',
        description: 'Unknown custom sensor IC',
        count: 1,
        specs: { part: 'NO_SUCH_PART_XYZ' },
      }),
    ).rejects.toMatchObject({ code: 'PART_NOT_FOUND' });

    const discontinuedClient = createMockLibraryClient({
      getDeviceByLcscId: async (id) => ({
        uuid: 'dev-old',
        name: '19-217/GHC-YR1S2/3T',
        supplierId: id,
        symbolUuid: 'sym-old',
        footprintUuid: 'fp-old',
        otherProperty: { 'LCSC Part Name': '翠绿 停产' },
      }),
      searchDevices: async () => [
        {
          uuid: 'dev-old',
          name: 'Obsolete diode',
          supplierId: 'C72043',
          symbolUuid: 'sym-old',
          footprintUuid: 'fp-old',
          otherProperty: { 'LCSC Part Name': '翠绿 停产' },
        },
      ],
    });
    await expect(
      resolvePartByLcscId(discontinuedClient, 'C72043'),
    ).rejects.toMatchObject({ code: 'PART_DISCONTINUED' });
    await expect(
      resolveRequirement(discontinuedClient, catalog, {
        role: 'custom_led',
        description: 'Discontinued LED only',
        count: 1,
        specs: { part: 'DISCONTINUED_LED' },
      }),
    ).rejects.toMatchObject({ code: 'PART_DISCONTINUED' });

    const missingGeomClient = createMockLibraryClient({
      getSymbolGeometry: async () => null,
    });
    await expect(
      resolvePartByLcscId(missingGeomClient, 'C23186'),
    ).rejects.toMatchObject({ code: 'PART_MISSING_GEOMETRY' });

    const emptyPinsClient = createMockLibraryClient({
      getSymbolGeometry: async (uuid) => ({ uuid, pins: [] }),
    });
    await expect(
      resolvePartByLcscId(emptyPinsClient, 'C23186'),
    ).rejects.toMatchObject({ code: 'PART_MISSING_GEOMETRY' });

    // Empty bomRequirements triggers BOM_LOCK_INVALID via BomLockSchema.min(1)
    const spec = await parseYamlFile(BENCH_SPEC_PATH, HardwareSpecSchema);
    await expect(
      resolveBomFromSpec(createMockLibraryClient(), {
        ...spec,
        bomRequirements: [],
      }),
    ).rejects.toMatchObject({ code: 'BOM_LOCK_INVALID' });
  });

  it('filters C99 community pseudo-parts, prefers Basic over Extended, and resolves all 3 sources', async () => {
    expect(isCommunityPseudoLcscId('C9900185859')).toBe(true);
    expect(isCommunityPseudoLcscId('C124378')).toBe(false);
    expect(
      isDiscontinuedDevice({
        uuid: 'x',
        otherProperty: { 'LCSC Part Name': '停产' },
      }),
    ).toBe(true);

    expect(mapPinDirection('IN')).toBe('input');
    expect(mapPinDirection('OUT')).toBe('output');
    expect(mapPinDirection('BI')).toBe('bidirectional');
    expect(mapPinDirection('POWER')).toBe('power');
    expect(mapPinDirection('PASSIVE')).toBe('passive');
    expect(mapPinDirection('NC')).toBe('nc');
    expect(mapPinDirection('Undefined')).toBe('unspecified');

    const picked = selectBestLiveCandidate(
      [
        {
          uuid: 'd-comm',
          supplierId: 'C9900012345',
          symbolUuid: 's',
          footprintUuid: 'f',
          otherProperty: { 'JLCPCB Part Class': 'Basic Part' },
        },
        {
          uuid: 'd-ext',
          supplierId: 'C80001',
          symbolUuid: 's',
          footprintUuid: 'f',
          otherProperty: {
            'JLCPCB Part Class': 'Extended Part',
            'Supplier Footprint': '0603',
          },
        },
        {
          uuid: 'd-basic',
          supplierId: 'C25804',
          symbolUuid: 's',
          footprintUuid: 'f',
          otherProperty: {
            'JLCPCB Part Class': 'Basic Part',
            'Supplier Footprint': '0603',
          },
        },
      ],
      {
        role: 'pullup',
        description: '10k 0603',
        count: 1,
        specs: { ohms: 10000, package: '0603' },
      },
    );
    expect(picked?.supplierId).toBe('C25804');

    const catalog = loadGoldenCatalog(DEFAULT_GOLDEN_CATALOG_PATH);
    const client = createMockLibraryClient();

    const rPreferred = await resolveRequirement(client, catalog, {
      role: 'custom',
      description: 'Pinned part',
      preferredLcscId: 'C55555',
      count: 1,
      specs: {},
    });
    expect(rPreferred.source).toBe('preferred_lcsc');

    const rGolden = await resolveRequirement(client, catalog, {
      role: 'ldo_3v3',
      description: '3.3V LDO',
      count: 1,
      specs: { outputVoltageV: 3.3 },
    });
    expect(rGolden.source).toBe('golden_catalog');
    expect(rGolden.part.lcscId).toBe('C6186');

    const rLive = await resolveRequirement(client, catalog, {
      role: 'schottky_diode',
      description: 'SS14 Schottky diode',
      count: 1,
      specs: { part: 'SS14', package: 'SMA' },
    });
    expect(rLive.source).toBe('live_search');
    expect(
      buildSearchQueryForRequirement({
        role: 'x',
        description: 'fallback',
        count: 1,
        specs: { part: 'SS14', package: 'SMA' },
      }),
    ).toBe('SS14 SMA');
  });
});

describe('WP-B2 P0-1 partKey collision hardening', () => {
  it('P10: 3 distinct same-role capacitor requirements resolve to 3 parts (zero dropped)', async () => {
    const client = createMockLibraryClient();
    const result = await resolveBomFromSpec(client, makeTestSpec([
      { role: 'capacitor', description: '10uF decoupling', count: 1, preferredLcscId: 'C19702' },
      { role: 'capacitor', description: '22uF bulk', count: 2, preferredLcscId: 'C45783' },
      { role: 'capacitor', description: '100nF bypass', count: 3, preferredLcscId: 'C14663' },
    ]));

    // ZERO dropped parts: every distinct LCSC part survives in bomLock.parts.
    expect(result.bomLock.parts).toHaveLength(3);
    const partKeys = result.bomLock.parts.map((p) => p.partKey);
    expect(new Set(partKeys).size).toBe(3);

    // 100% requirement binding coverage.
    const bindings = result.bomLock.requirementBindings ?? [];
    expect(bindings).toHaveLength(3);
    expect(bindings.map((b) => b.lcscId).sort()).toEqual(['C14663', 'C19702', 'C45783']);
    for (const binding of bindings) {
      expect(binding.reqId.length).toBeGreaterThan(0);
      expect(binding.role).toBe('capacitor');
      expect(result.bomLock.parts.some((p) => p.partKey === binding.partKey)).toBe(true);
    }
  });

  it('mixed 16 requirements: 100% binding coverage, shared SKUs for duplicate LCSC IDs', async () => {
    const client = createMockLibraryClient();
    const requirements: TestBomRequirement[] = [
      ...Array.from({ length: 3 }, (_, i) => ({
        role: 'resistor',
        description: `10k pull-up ${i + 1}`,
        count: 1,
        preferredLcscId: 'C10001',
      })),
      { role: 'resistor', description: '4.7k', count: 1, preferredLcscId: 'C10002' },
      { role: 'resistor', description: '1k', count: 1, preferredLcscId: 'C10003' },
      ...Array.from({ length: 2 }, (_, i) => ({
        role: 'capacitor',
        description: `10uF ${i + 1}`,
        count: 1,
        preferredLcscId: 'C20001',
      })),
      { role: 'capacitor', description: '100nF', count: 1, preferredLcscId: 'C20002' },
      { role: 'capacitor', description: '1uF', count: 1, preferredLcscId: 'C20003' },
      ...Array.from({ length: 2 }, (_, i) => ({
        role: 'terminal',
        description: `2p54 ${i + 1}`,
        count: 1,
        preferredLcscId: 'C30001',
      })),
      { role: 'terminal', description: '1p54', count: 1, preferredLcscId: 'C30002' },
      ...Array.from({ length: 2 }, (_, i) => ({
        role: 'led',
        description: `red ${i + 1}`,
        count: 1,
        preferredLcscId: 'C40001',
      })),
      { role: 'led', description: 'green', count: 1, preferredLcscId: 'C40002' },
      { role: 'switch', description: 'tact', count: 1, preferredLcscId: 'C50001' },
    ];
    expect(requirements).toHaveLength(16);

    const result = await resolveBomFromSpec(client, makeTestSpec(requirements));

    const bindings = result.bomLock.requirementBindings ?? [];
    expect(bindings).toHaveLength(16);

    // Duplicate LCSC IDs reuse ONE shared partKey (SKU), distinct parts never collide.
    const resistorBindings = bindings.filter((b) => b.role === 'resistor');
    expect(resistorBindings).toHaveLength(5);
    expect(new Set(resistorBindings.map((b) => b.lcscId))).toEqual(new Set(['C10001', 'C10002', 'C10003']));
    expect(new Set(resistorBindings.filter((b) => b.lcscId === 'C10001').map((b) => b.partKey)).size).toBe(1);
    expect(new Set(resistorBindings.map((b) => b.partKey)).size).toBe(3);

    const capacitorBindings = bindings.filter((b) => b.role === 'capacitor');
    expect(new Set(capacitorBindings.map((b) => b.partKey)).size).toBe(3);
    expect(
      new Set(capacitorBindings.filter((b) => b.lcscId === 'C20001').map((b) => b.partKey)).size,
    ).toBe(1);

    const terminalBindings = bindings.filter((b) => b.role === 'terminal');
    expect(new Set(terminalBindings.map((b) => b.partKey)).size).toBe(2);
    const ledBindings = bindings.filter((b) => b.role === 'led');
    expect(new Set(ledBindings.map((b) => b.partKey)).size).toBe(2);

    // 3 resistors + 3 capacitors + 2 terminals + 2 LEDs + 1 switch = 11 distinct SKUs.
    expect(result.bomLock.parts).toHaveLength(11);
    const partKeys = result.bomLock.parts.map((p) => p.partKey);
    expect(new Set(partKeys).size).toBe(11);
    for (const binding of bindings) {
      expect(partKeys).toContain(binding.partKey);
    }
  });
});

describe('WP-B2 resolvePartsBatch prefetch', () => {
  it('batch hit resolves with ZERO per-part calls; misses fall back to getDeviceByLcscId', async () => {
    const baseClient = createMockLibraryClient();
    const deviceCalls: string[] = [];
    const symCalls: string[] = [];
    const fpCalls: string[] = [];
    const batchCalls: string[][] = [];
    const client: LiveLibraryClient = {
      ...baseClient,
      getDeviceByLcscId: async (id) => {
        deviceCalls.push(id);
        return baseClient.getDeviceByLcscId(id);
      },
      getSymbolGeometry: async (uuid, libraryUuid, subPartName) => {
        symCalls.push(uuid);
        return baseClient.getSymbolGeometry(uuid, libraryUuid, subPartName);
      },
      getFootprintGeometry: async (uuid, libraryUuid) => {
        fpCalls.push(uuid);
        return baseClient.getFootprintGeometry(uuid, libraryUuid);
      },
      resolvePartsBatch: async (ids) => {
        batchCalls.push([...ids]);
        const map = new Map<string, BatchResolvedDevice>();
        for (const id of ids) {
          if (id === 'C19702' || id === 'C45783' || id === 'C14663') {
            map.set(id.toUpperCase(), batchHit(id));
          }
        }
        return map;
      },
    };

    const result = await resolveBomFromSpec(client, makeTestSpec([
      { role: 'capacitor', description: '10uF', count: 1, preferredLcscId: 'C19702' },
      { role: 'capacitor', description: '22uF', count: 1, preferredLcscId: 'C45783' },
      { role: 'capacitor', description: '100nF', count: 1, preferredLcscId: 'C14663' },
    ]));

    // ONE batch invoke for all 3 prefetched IDs; per-part calls stay at zero.
    expect(batchCalls).toHaveLength(1);
    expect([...(batchCalls[0] ?? [])].sort()).toEqual(['C14663', 'C19702', 'C45783']);
    expect(deviceCalls).toHaveLength(0);
    expect(symCalls).toHaveLength(0);
    expect(fpCalls).toHaveLength(0);
    expect(result.bomLock.parts.map((p) => p.lcscId).sort()).toEqual(['C14663', 'C19702', 'C45783']);

    // Cache miss falls back cleanly to the single-part path.
    const missResult = await resolveBomFromSpec(client, makeTestSpec([
      { role: 'capacitor', description: '1uF', count: 1, preferredLcscId: 'C99999' },
    ]));
    expect(deviceCalls).toHaveLength(1);
    expect(deviceCalls[0]).toBe('C99999');
    expect(missResult.bomLock.parts.map((p) => p.lcscId)).toEqual(['C99999']);
  });

  it('clients without resolvePartsBatch keep the per-part path', async () => {
    const client = createMockLibraryClient();
    const result = await resolveBomFromSpec(client, makeTestSpec([
      { role: 'capacitor', description: '10uF', count: 1, preferredLcscId: 'C19702' },
    ]));
    expect(result.bomLock.parts.map((p) => p.lcscId)).toEqual(['C19702']);
    expect(result.bomLock.requirementBindings).toHaveLength(1);
  });
});

describe('WP-B2 golden DFM metadata propagation', () => {
  it('dfmWarnings and recommendedEdgeOrientationDeg propagate onto LockedPart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlc-cat-dfm-'));
    try {
      const catalogPath = join(dir, 'golden.json');
      writeFileSync(
        catalogPath,
        JSON.stringify({
          schemaVersion: '1.0.0',
          updatedAt: '2026-12-06',
          parts: [
            {
              partKey: 'test-ldo',
              lcscId: 'C61861',
              roles: ['ldo_3v3'],
              description: '3.3V LDO for DFM propagation test',
              value: '3.3V',
              package: 'SOT-23-5',
              jlcTierHint: 'basic',
              specs: { outputVoltageV: 3.3 },
              dfmRisk: 'high',
              dfmNotes: 'thermal pad needs via stitching',
              recommendedEdgeOrientationDeg: { '0': 90 },
            },
          ],
        }),
        'utf8',
      );
      const catalog = loadGoldenCatalog(catalogPath);
      const client = createMockLibraryClient();

      const viaPreferred = await resolveRequirement(client, catalog, {
        role: 'ldo_3v3',
        description: '3.3V LDO',
        count: 1,
        preferredLcscId: 'C61861',
        specs: {},
      });
      expect(viaPreferred.source).toBe('preferred_lcsc');
      expect(viaPreferred.part.dfmWarnings?.length).toBeGreaterThan(0);
      expect(viaPreferred.part.dfmWarnings?.some((w) => w.includes('thermal pad'))).toBe(true);
      expect(viaPreferred.part.dfmWarnings?.some((w) => w.toLowerCase().includes('dfm risk high'))).toBe(true);
      expect(viaPreferred.part.recommendedEdgeOrientationDeg).toEqual({ '0': 90 });

      const viaGolden = await resolveRequirement(client, catalog, {
        role: 'ldo_3v3',
        description: '3.3V LDO',
        count: 1,
        specs: { outputVoltageV: 3.3 },
      });
      expect(viaGolden.source).toBe('golden_catalog');
      expect(viaGolden.part.lcscId).toBe('C61861');
      expect(viaGolden.part.dfmWarnings?.some((w) => w.includes('thermal pad'))).toBe(true);
      expect(viaGolden.part.recommendedEdgeOrientationDeg).toEqual({ '0': 90 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('WP-B2 query builder fixes', () => {
  it('24V buck never emits "24V LDO"; 3.3V LDO still works', () => {
    const buckQuery = buildSearchQueryForRequirement({
      role: 'buck_converter',
      description: '24V input buck converter',
      count: 1,
      category: 'buck_converter',
      specs: { outputVoltageV: 24 },
    });
    expect(buckQuery).not.toContain('LDO');
    expect(buckQuery).toContain('24V');
    expect(buckQuery).toContain('buck');

    const buckFallback = buildFallbackSearchQueries({
      role: 'buck_converter',
      description: '24V buck converter',
      count: 1,
      category: 'buck_converter',
      specs: { outputVoltageV: 24 },
    });
    expect(buckFallback.some((q) => q.includes('LDO'))).toBe(false);

    const ldoQuery = buildSearchQueryForRequirement({
      role: 'ldo_3v3',
      description: '3.3V LDO',
      count: 1,
      specs: { outputVoltageV: 3.3 },
    });
    expect(ldoQuery).toBe('3.3V LDO');
  });

  it('through_hole never leaks as a raw search keyword', () => {
    const throughHoleQueries = buildFallbackSearchQueries(
      {
        role: 'resistor',
        description: '10k',
        count: 1,
        specs: {},
        mounting: 'through_hole',
      },
      { preferredPassivePackage: 'through_hole' },
    );
    expect(throughHoleQueries.length).toBeGreaterThan(0);
    for (const q of throughHoleQueries) {
      expect(q).not.toContain('through_hole');
    }

    const globalOnlyQueries = buildFallbackSearchQueries(
      { role: 'capacitor', description: '100nF', count: 1, specs: {} },
      { preferredPassivePackage: 'through_hole' },
    );
    for (const q of globalOnlyQueries) {
      expect(q).not.toContain('through_hole');
    }
  });

  it('stripMpnPackagingSuffix stems appear in fallback queries', () => {
    expect(stripMpnPackagingSuffix('SP3485EN-L/TR')).toEqual([
      'SP3485EN-L/TR',
      'SP3485EN',
      'SP3485',
    ]);

    const queries = buildFallbackSearchQueries({
      role: 'rs485_transceiver',
      description: 'RS485 transceiver',
      count: 1,
      specs: { mpn: 'SP3485EN-L/TR', part: 'SP3485EN-L/TR' },
    });
    expect(queries.some((q) => q.split(' ').includes('SP3485EN'))).toBe(true);
    expect(queries.some((q) => q.split(' ').includes('SP3485'))).toBe(true);

    // Switching / industrial keyword translations.
    const rs485Queries = buildFallbackSearchQueries({
      role: 'rs485_transceiver',
      description: 'RS485 总线收发器',
      count: 1,
      specs: {},
    });
    expect(rs485Queries.some((q) => q.split(' ').includes('RS485'))).toBe(true);
  });
});
