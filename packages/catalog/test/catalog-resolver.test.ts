import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HardwareSpecSchema, parseYamlFile } from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import {
  buildSearchQueryForRequirement,
  CatalogError,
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
