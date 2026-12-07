import type { RawDeviceItem } from '@jlc/bridge';
import { HardwareSpecSchema, type BomRequirement, type HardwareSpec } from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import {
  analyzeBomNeeds,
  associationReasons,
  buildFallbackSearchQueries,
  classifyOrigin,
  evaluateHardConstraints,
  extractValueTokens,
  GoldenCatalogSchema,
  isDescriptiveConnectorPackage,
  loadGoldenCatalog,
  matchGoldenPart,
  parseBomPreferencesFromText,
  proposeBomForSpec,
  resolveBomFromSpec,
  resolveRequirement,
  searchPartsByQuery,
  selectBestLiveCandidate,
  DEFAULT_GOLDEN_CATALOG_PATH,
  type GoldenCatalog,
  type GoldenPartEntry,
  type LiveLibraryClient,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Mock live library client (no `lceda-pro` dependency)
// ---------------------------------------------------------------------------

interface MockDeviceInput {
  lcscId: string;
  name: string;
  manufacturer?: string;
  footprintName?: string;
  keywords?: string[];
  basic?: boolean;
  discontinued?: boolean;
}

interface MockClientOptions {
  devices?: MockDeviceInput[];
  /** Queries that return zero devices (simulating a first-hop miss). */
  emptyQueries?: string[];
}

const DEFAULT_MOCK_DEVICES: MockDeviceInput[] = [
  { lcscId: 'C2765186', name: 'TYPE-C-16P USB-C 16P receptacle', keywords: ['TYPE-C', '16P', 'USB Type-C 16P'], manufacturer: 'SHOU HAN' },
  { lcscId: 'C456012', name: 'TYPE-C-6P USB-C 6P', keywords: ['TYPE-C', '6P'] },
  { lcscId: 'C23186', name: '5.1k 0603 resistor', keywords: ['5.1k', '0603'] },
  { lcscId: 'C21190', name: '1k 0603 resistor', keywords: ['1k', '0603'] },
  { lcscId: 'C14663', name: '100nF 0603 capacitor', keywords: ['100nF', '0603'] },
  { lcscId: 'C25804', name: '10k 0603 resistor', keywords: ['10k', '0603'] },
  { lcscId: 'C6186', name: 'AMS1117-3.3 LDO', keywords: ['AMS1117', 'LDO'] },
  { lcscId: 'C73726', name: 'HT7333 LDO', keywords: ['HT7333', 'LDO'] },
  { lcscId: 'C82942', name: 'ME6211 LDO', keywords: ['ME6211', 'LDO'] },
  { lcscId: 'C2977777', name: 'CH340N USB to UART', keywords: ['CH340N', 'USB-UART'] },
  { lcscId: 'C2935306', name: 'ESP32-C3-MINI-1-H4 BLE module', keywords: ['ESP32', 'BLE'] },
  { lcscId: 'C2980301', name: 'ESP32-C3-WROOM-02D-N4 BLE module', keywords: ['ESP32', 'BLE'] },
  { lcscId: 'C2858491', name: 'ESP32-C3FH4 bare BLE SoC', keywords: ['ESP32', 'BLE'] },
  { lcscId: 'C3001175', name: 'CH582F bare BLE SoC', keywords: ['CH582F', 'BLE'] },
];

function toRawDevice(d: MockDeviceInput): RawDeviceItem {
  const otherProperty: Record<string, string | undefined> = {
    'Supplier Part': d.lcscId,
    'JLCPCB Part Class': d.basic === false ? 'Extended Part' : 'Basic Part',
    'Supplier Footprint': d.footprintName ?? 'SMD',
  };
  if (d.discontinued) otherProperty['LCSC Part Name'] = '停产';
  return {
    uuid: `dev-${d.lcscId.toLowerCase()}`,
    libraryUuid: 'sys-lib-uuid',
    name: d.name,
    ...(d.manufacturer ? { manufacturer: d.manufacturer } : {}),
    manufacturerId: `MPN-${d.lcscId}`,
    supplierId: d.lcscId,
    symbolUuid: `sym-${d.lcscId.toLowerCase()}`,
    footprintUuid: `fp-${d.lcscId.toLowerCase()}`,
    ...(d.footprintName ? { footprintName: d.footprintName } : {}),
    ...(d.keywords ? { description: d.keywords.join(' ') } : {}),
    otherProperty,
  };
}

function createMockLibraryClient(options: MockClientOptions = {}): LiveLibraryClient {
  const devices = options.devices ?? DEFAULT_MOCK_DEVICES;
  const emptyQueries = new Set(options.emptyQueries ?? []);
  const deviceByLcsc = new Map(devices.map((d) => [d.lcscId.toUpperCase(), d]));

  const searchText = (d: MockDeviceInput): string =>
    [d.name, d.footprintName ?? '', (d.keywords ?? []).join(' ')].join(' ').toLowerCase();

  return {
    getSystemLibraryUuid: async () => 'sys-lib-uuid',
    getDeviceByLcscId: async (lcscId) => {
      const match = deviceByLcsc.get(lcscId.toUpperCase());
      return match ? toRawDevice(match) : null;
    },
    searchDevices: async (keyword) => {
      if (emptyQueries.has(keyword)) return [];
      const tokens = keyword.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
      return devices
        .filter(
          (d) =>
            tokens.length === 0 ||
            tokens.some((t) => searchText(d).includes(t)),
        )
        .map(toRawDevice);
    },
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
  };
}

// ---------------------------------------------------------------------------
// Spec helpers
// ---------------------------------------------------------------------------

type SpecRequirementInput = { role: string; description: string } & Partial<
  Omit<BomRequirement, 'role' | 'description'>
>;

function makeSpec(summary: string, requirements: SpecRequirementInput[]): HardwareSpec {
  return HardwareSpecSchema.parse({
    schemaVersion: '1.0.0',
    projectName: 'wp2b-bom-test',
    title: 'WP2b BOM preferences test',
    summary,
    estimatedComponentCount: Math.max(
      1,
      requirements.reduce((sum, r) => sum + (r.count ?? 1), 0),
    ),
    maxVoltageV: 5,
    isAcMains: false,
    board: { layers: 2, widthMm: 35, heightMm: 22 },
    powerRails: [
      { name: 'VCC', nominalVoltageV: 5, maxCurrentMa: 1000, source: 'input' },
      { name: 'GND', nominalVoltageV: 0, maxCurrentMa: 1000, source: 'ground' },
    ],
    bomRequirements: requirements.map((r) => ({
      role: r.role,
      description: r.description,
      count: r.count ?? 1,
      specs: r.specs ?? {},
      ...(r.preferredLcscId ? { preferredLcscId: r.preferredLcscId } : {}),
      ...(r.catalogId ? { catalogId: r.catalogId } : {}),
      ...(r.category ? { category: r.category } : {}),
      ...(r.preferredPackage ? { preferredPackage: r.preferredPackage } : {}),
      ...(r.origin ? { origin: r.origin } : {}),
      ...(r.requiredFeatures ? { requiredFeatures: r.requiredFeatures } : {}),
      ...(r.preferModule !== undefined ? { preferModule: r.preferModule } : {}),
      ...(r.goals ? { goals: r.goals } : {}),
    })),
  });
}

function topCandidate(result: Awaited<ReturnType<typeof proposeBomForSpec>>, role: string) {
  const proposal = result.proposals.find((p) => p.role === role);
  expect(proposal).toBeDefined();
  expect(proposal?.candidates.length).toBeGreaterThan(0);
  return proposal!.candidates[0]!;
}

const CATALOG: GoldenCatalog = loadGoldenCatalog(DEFAULT_GOLDEN_CATALOG_PATH);

function catalogEntry(partKey: string) {
  const entry = CATALOG.parts.find((p) => p.partKey === partKey);
  expect(entry).toBeDefined();
  return entry!;
}

// ---------------------------------------------------------------------------
// 1. Four core customer needs: end-to-end proposal
// ---------------------------------------------------------------------------

describe('WP2b customer-core BOM needs (proposeBomForSpec)', () => {
  it('"我要0603封装" locks every passive to 0603 (C23186 / C21190 / C14663)', async () => {
    const result = await proposeBomForSpec({
      spec: makeSpec('我要0603封装', [
        { role: 'cc_pulldown_resistor', description: '5.1k CC pulldown', specs: { ohms: 5100 } },
        { role: 'resistor', description: '1k series resistor', specs: { ohms: 1000 } },
        { role: 'decouple_cap_100nf', description: '100nF decoupling cap', specs: { capacitance: '100nF' } },
      ]),
      source: 'catalog',
    });

    expect(topCandidate(result, 'cc_pulldown_resistor').lcscId).toBe('C23186');
    expect(topCandidate(result, 'resistor').lcscId).toBe('C21190');
    expect(topCandidate(result, 'decouple_cap_100nf').lcscId).toBe('C14663');
    for (const proposal of result.proposals) {
      expect(proposal.candidates[0]?.package).toBe('0603');
      for (const candidate of proposal.candidates.filter((c) => c.satisfiesHardConstraints)) {
        expect(candidate.package).toBe('0603');
      }
    }
  });

  it('"我要易于焊接" picks 0805 passives, AMS1117 LDO, easy BLE module and TYPE-C-6P', async () => {
    const result = await proposeBomForSpec({
      spec: makeSpec('我要易于焊接', [
        { role: 'resistor', description: '10k pull-up', specs: { ohms: 10000 } },
        { role: 'ldo_3v3', description: '3.3V LDO', specs: { outputVoltageV: 3.3 } },
        { role: 'ble_mcu', description: 'BLE MCU' },
        { role: 'usbc_receptacle', description: 'USB-C connector' },
      ]),
      source: 'catalog',
    });

    expect(topCandidate(result, 'resistor').lcscId).toBe('C17414'); // 0805 easy
    expect(topCandidate(result, 'ldo_3v3').lcscId).toBe('C6186'); // AMS1117 SOT-223
    expect(topCandidate(result, 'ble_mcu').lcscId).toBe('C2980301'); // ESP32-C3-WROOM-02D castellated
    expect(topCandidate(result, 'usbc_receptacle').lcscId).toBe('C456012'); // TYPE-C-6P easy
    for (const candidate of result.proposals.flatMap((p) => p.candidates)) {
      expect(candidate.solderability).not.toBe('hard');
    }
  });

  it('"我要高集成度" favors high-integration parts (ME6211 / CH340N / ESP32-C3-MINI-1)', async () => {
    const result = await proposeBomForSpec({
      spec: makeSpec('我要高集成度', [
        { role: 'ldo_3v3', description: '3.3V LDO', specs: { outputVoltageV: 3.3 } },
        { role: 'usb_uart', description: 'USB to UART converter' },
        { role: 'ble_mcu', description: 'BLE MCU' },
      ]),
      source: 'catalog',
    });

    expect(topCandidate(result, 'ldo_3v3').lcscId).toBe('C82942'); // ME6211 SOT-23-5
    expect(topCandidate(result, 'usb_uart').lcscId).toBe('C2977777'); // CH340N crystal-less SOP-8
    expect(topCandidate(result, 'ble_mcu').lcscId).toBe('C2935306'); // ESP32-C3-MINI-1 module
  });

  it('"我要使用国产带蓝牙功能的mcu" selects a domestic pre-certified BLE module', async () => {
    const result = await proposeBomForSpec({
      spec: makeSpec('我要使用国产带蓝牙功能的mcu', [
        { role: 'ble_mcu', description: 'domestic BLE MCU' },
      ]),
      source: 'catalog',
    });

    const best = topCandidate(result, 'ble_mcu');
    expect(['C2935306', 'C2980301']).toContain(best.lcscId);
    expect(best.origin).toBe('domestic');
    expect(best.features).toEqual(
      expect.arrayContaining(['ble', 'onboard_antenna', 'pre_certified']),
    );
    // Bare domestic RF chips must not win by default.
    expect(['C2858491', 'C3001175']).not.toContain(best.lcscId);
  });
});

// ---------------------------------------------------------------------------
// 2. Three-tier conflict arbitration
// ---------------------------------------------------------------------------

describe('WP2b three-tier conflict arbitration', () => {
  it('"0603封装" + "易于焊接": passives lock 0603 while ICs/modules follow easy_solder, with transparent conflicts', async () => {
    const result = await proposeBomForSpec({
      spec: makeSpec('我要0603封装且易于焊接', [
        { role: 'resistor', description: '10k pull-up', specs: { ohms: 10000 } },
        { role: 'ldo_3v3', description: '3.3V LDO', specs: { outputVoltageV: 3.3 } },
        { role: 'ble_mcu', description: 'BLE MCU' },
      ]),
      source: 'catalog',
    });

    // Tier 1: explicit 0603 passive package wins for passives.
    expect(topCandidate(result, 'resistor').lcscId).toBe('C25804'); // 10k 0603
    expect(topCandidate(result, 'resistor').package).toBe('0603');
    // Tier 3: easy_solder still steers ICs / modules to easy-solder packages.
    expect(topCandidate(result, 'ldo_3v3').lcscId).toBe('C6186'); // AMS1117
    expect(topCandidate(result, 'ble_mcu').lcscId).toBe('C2980301'); // castellated module

    expect(result.conflicts.length).toBeGreaterThan(0);
    expect(
      result.conflicts.some((c) => c.includes('0603') && c.includes('easy_solder')),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 3. BLE module vs bare chip guardrails
// ---------------------------------------------------------------------------

describe('WP2b BLE module vs bare RF chip', () => {
  it('prefers pre-certified onboard-antenna modules; bare chips score lower with G005 warnings', async () => {
    const result = await proposeBomForSpec({
      spec: makeSpec('BLE MCU', [{ role: 'ble_mcu', description: 'BLE MCU' }]),
      source: 'catalog',
      topK: 5,
    });

    const best = topCandidate(result, 'ble_mcu');
    expect(['C2935306', 'C2980301', 'C2913199']).toContain(best.lcscId);
    expect(best.features).toEqual(
      expect.arrayContaining(['onboard_antenna', 'pre_certified']),
    );

    const ch582f = result.proposals[0]?.candidates.find((c) => c.lcscId === 'C3001175');
    expect(ch582f).toBeDefined();
    expect(ch582f!.score).toBeLessThan(best.score);
    expect(ch582f!.warnings.some((w) => w.includes('RF guardrail') && w.includes('G005'))).toBe(true);

    const fh4 = result.proposals[0]?.candidates.find((c) => c.lcscId === 'C2858491');
    expect(fh4).toBeDefined();
    expect(fh4!.warnings.some((w) => w.includes('G005'))).toBe(true);
  });

  it('with allowBareRfChip the bare chips are still flagged with a clear RF/G005 warning', async () => {
    const baseSpec = makeSpec('BLE MCU', [{ role: 'ble_mcu', description: 'BLE MCU' }]);
    const spec = HardwareSpecSchema.parse({
      ...baseSpec,
      bomPreferences: { allowBareRfChip: true },
    });
    const result = await proposeBomForSpec({ spec, source: 'catalog', topK: 5 });

    const best = topCandidate(result, 'ble_mcu');
    // Modules still win on score, bare chips are no longer silently accepted either.
    expect(['C2935306', 'C2980301', 'C2913199']).toContain(best.lcscId);

    const ch582f = result.proposals[0]?.candidates.find((c) => c.lcscId === 'C3001175');
    expect(ch582f).toBeDefined();
    expect(
      ch582f!.warnings.some((w) => w.includes('allowBareRfChip') && w.includes('G005')),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. DEF-05 synonyms, descriptive packages and fallback queries
// ---------------------------------------------------------------------------

describe('WP2b DEF-05 synonyms and fallback retrieval', () => {
  it('isDescriptiveConnectorPackage classifies connector words vs real footprints', () => {
    expect(isDescriptiveConnectorPackage('usb-c-16p-receptacle')).toBe(true);
    expect(isDescriptiveConnectorPackage('TYPE-C-16P')).toBe(true);
    expect(isDescriptiveConnectorPackage('USB-C 母座')).toBe(true);
    expect(isDescriptiveConnectorPackage('SMD')).toBe(false);
    expect(isDescriptiveConnectorPackage('SOD-323')).toBe(false);
    expect(isDescriptiveConnectorPackage('0603')).toBe(false);
    expect(isDescriptiveConnectorPackage('HDR-2.54-1x4')).toBe(false);
    expect(isDescriptiveConnectorPackage(undefined)).toBe(false);
  });

  it('tolerates descriptive connector packages in hard constraints (pin-count cross-check)', () => {
    const usbc16p = catalogEntry('usbc-16p');
    const usbc6p = catalogEntry('usbc-6p');
    const resistor = catalogEntry('res-5k1-0603');

    // 16P descriptive word against the 16-pin receptacle: OK (no footprint-size mismatch).
    expect(
      evaluateHardConstraints(usbc16p, {
        req: { role: 'usbc_receptacle', description: 'USB-C', count: 1, specs: { package: 'usb-c-16p-receptacle' } },
      }).ok,
    ).toBe(true);

    // 6P descriptive word against the 16-pin receptacle: pin-count contradiction.
    expect(
      evaluateHardConstraints(usbc16p, {
        req: { role: 'usbc_receptacle', description: 'USB-C', count: 1, specs: { package: 'usb-c-6p-receptacle' } },
      }).ok,
    ).toBe(false);

    // 16P word against the 6-pin power-only receptacle also contradicts.
    expect(
      evaluateHardConstraints(usbc6p, {
        req: { role: 'usbc_receptacle', description: 'USB-C', count: 1, specs: { package: 'usb-c-16p-receptacle' } },
      }).ok,
    ).toBe(false);

    // Real footprint names keep strict rejection for non-connector parts.
    expect(
      evaluateHardConstraints(resistor, {
        req: { role: 'switching_diode', description: '1N4148WS', count: 1, specs: { package: 'SOD-323' } },
      }).ok,
    ).toBe(false);
  });

  it('associationReasons supports case-insensitive roles and Chinese/English synonyms', () => {
    const mini1 = catalogEntry('mcu-esp32c3-mini1');
    const usbc16p = catalogEntry('usbc-16p');
    const ch340n = catalogEntry('usb-uart-ch340n');

    expect(associationReasons(mini1, { role: '蓝牙mcu', description: 'BLE MCU', count: 1, specs: {} })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^synonym:蓝牙mcu->ble_mcu$/)]),
    );
    expect(associationReasons(usbc16p, { role: 'TYPE-C', description: 'USB-C', count: 1, specs: {} })).toEqual(
      expect.arrayContaining([expect.stringContaining('synonym')]),
    );
    expect(associationReasons(ch340n, { role: 'USB_UART', description: 'usb转串口', count: 1, specs: {} })).toEqual(
      expect.arrayContaining([expect.stringContaining('role')]),
    );
    // Unrelated part still never associates.
    expect(
      associationReasons(resistorEntry(), {
        role: 'switching_diode',
        description: '1N4148WS',
        count: 1,
        specs: { part: '1N4148WS', package: 'SOD-323' },
      }),
    ).toEqual([]);
  });

  it('"usbc_receptacle" + specs.package "usb-c-16p-receptacle" hits C2765186 directly', () => {
    expect(
      matchGoldenPart(CATALOG, {
        role: 'usbc_receptacle',
        description: 'USB-C 16P',
        count: 1,
        specs: { package: 'usb-c-16p-receptacle', pins: 16 },
      })?.lcscId,
    ).toBe('C2765186');

    expect(
      matchGoldenPart(CATALOG, {
        role: 'usbc_receptacle',
        description: 'USB-C 6P',
        count: 1,
        specs: { package: 'usb-c-6p-receptacle', pins: 6 },
      })?.lcscId,
    ).toBe('C456012');
  });

  it('searchPartsByQuery parses natural-language queries into high-score candidates', async () => {
    const domesticBle = await searchPartsByQuery({ query: '国产带蓝牙功能的mcu' });
    expect(domesticBle.candidates.length).toBeGreaterThan(0);
    expect(['C2935306', 'C2980301']).toContain(domesticBle.candidates[0]!.lcscId);
    expect(domesticBle.candidates[0]!.origin).toBe('domestic');
    expect(domesticBle.candidates[0]!.features).toEqual(
      expect.arrayContaining(['ble', 'onboard_antenna', 'pre_certified']),
    );

    const resistor = await searchPartsByQuery({ query: '0603 5.1k' });
    expect(resistor.candidates[0]!.lcscId).toBe('C23186');
    expect(resistor.candidates[0]!.satisfiesHardConstraints).toBe(true);
  });

  it('explicit parameters override values inferred from the query text', async () => {
    const result = await searchPartsByQuery({
      query: '0603 5.1k',
      preferredPackage: '0805',
    });
    expect(result.candidates[0]!.lcscId).toBe('C27834'); // 5.1k 0805
    expect(result.candidates[0]!.package).toBe('0805');
  });

  it('buildFallbackSearchQueries generates simplified fallbacks for descriptive package words', () => {
    const queries = buildFallbackSearchQueries({
      role: 'usbc_receptacle',
      description: 'USB-C connector',
      count: 1,
      specs: { package: 'usb-c-16p-receptacle' },
    });
    expect(queries[0]).toBe('usb-c-16p-receptacle');
    expect(queries).toContain('TYPE-C 16P');
    expect(queries).toContain('USB Type-C 16P');

    // Passive without explicit package: global preferredPassivePackage supplements query 1.
    const passiveQueries = buildFallbackSearchQueries(
      { role: 'resistor', description: '10k', count: 1, specs: {} },
      { preferredPassivePackage: '0805' },
    );
    expect(passiveQueries[0]).toBe('10k 0805');
  });

  it('first-hop zero-hit falls back to a second query and resolves the live part', async () => {
    const client = createMockLibraryClient({
      devices: [
        { lcscId: 'C2765186', name: 'TYPE-C-16P USB-C 16P receptacle', keywords: ['TYPE-C', '16P'] },
      ],
      emptyQueries: ['USB Type-C 16P receptacle'],
    });

    const resolution = await resolveRequirement(client, CATALOG, {
      role: 'custom_connector',
      description: 'USB Type-C 16P receptacle',
      count: 1,
      specs: {},
    });

    expect(resolution.source).toBe('live_search');
    expect(resolution.part.lcscId).toBe('C2765186');
    expect(resolution.reasons).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 5. Hard-constraint unsatisfiability must never silently degrade
// ---------------------------------------------------------------------------

describe('WP2b hard-constraint unsatisfiability', () => {
  it('resolveRequirement throws PART_NOT_FOUND with triedQueries / unmetConstraints / closestCandidates', async () => {
    const client = createMockLibraryClient({
      devices: [{ lcscId: 'C25804', name: '10k 0603 resistor', keywords: ['10k', '0603'] }],
    });

    await expect(
      resolveRequirement(
        client,
        CATALOG,
        {
          role: 'resistor',
          description: '10k resistor',
          count: 1,
          specs: { package: '0806', ohms: 10000 },
        },
        { strictHardConstraints: true },
      ),
    ).rejects.toMatchObject({ code: 'PART_NOT_FOUND' });

    try {
      await resolveRequirement(
        client,
        CATALOG,
        {
          role: 'resistor',
          description: '10k resistor',
          count: 1,
          specs: { package: '0806', ohms: 10000 },
        },
        { strictHardConstraints: true },
      );
      expect.unreachable('should have thrown PART_NOT_FOUND');
    } catch (err) {
      const details = (err as { details?: Record<string, unknown> }).details ?? {};
      expect((details.triedQueries as string[]).length).toBeGreaterThan(0);
      expect(Array.isArray(details.unmetConstraints)).toBe(true);
      expect((details.unmetConstraints as string[]).some((u) => u.includes('package'))).toBe(true);
      expect((details.closestCandidates as unknown[]).length).toBeGreaterThan(0);
      expect(Array.isArray(details.conflicts)).toBe(true);
    }
  });

  it('resolveBomFromSpec throws PART_NOT_FOUND when origin constraint cannot be met by live parts', async () => {
    const client = createMockLibraryClient({
      devices: [
        {
          lcscId: 'C999999',
          name: 'Generic sensor',
          manufacturer: 'Texas Instruments',
          keywords: ['sensor'],
        },
      ],
    });

    const spec = makeSpec('Generic sensor board', [
      { role: 'custom_sensor', description: 'Generic sensor', count: 1 },
    ]);
    const withDomesticOnly = HardwareSpecSchema.parse({
      ...spec,
      bomPreferences: { origin: 'domestic' },
    });

    await expect(resolveBomFromSpec(client, withDomesticOnly)).rejects.toMatchObject({
      code: 'PART_NOT_FOUND',
    });

    try {
      await resolveBomFromSpec(client, withDomesticOnly);
      expect.unreachable('should have thrown PART_NOT_FOUND');
    } catch (err) {
      const details = (err as { details?: Record<string, unknown> }).details ?? {};
      expect((details.triedQueries as string[]).length).toBeGreaterThan(0);
      expect(
        (details.conflicts as string[]).some((c) => c.includes('origin')),
      ).toBe(true);
      expect((details.closestCandidates as unknown[]).length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Golden catalog compliance sweep
// ---------------------------------------------------------------------------

describe('WP2b golden catalog compliance', () => {
  it('all records pass GoldenCatalogSchema with zero static pins / footprint bboxes', () => {
    const catalog = loadGoldenCatalog(DEFAULT_GOLDEN_CATALOG_PATH);
    expect(catalog.parts.length).toBeGreaterThanOrEqual(90);

    const parsed = GoldenCatalogSchema.parse(catalog);
    expect(parsed.parts.length).toBeGreaterThanOrEqual(90);
    expect(typeof parsed.schemaVersion).toBe('string');
    expect(typeof parsed.updatedAt).toBe('string');

    const partKeys = new Set<string>();
    for (const part of catalog.parts) {
      const keys = Object.keys(part);
      expect(keys).not.toContain('pins');
      expect(keys).not.toContain('footprintBboxMil');
      expect(part.lcscId).toMatch(/^C[0-9]+$/);
      expect(part.roles.length).toBeGreaterThan(0);
      expect(part.jlcTierHint === 'basic' || part.jlcTierHint === 'extended').toBe(true);
      expect(partKeys.has(part.partKey)).toBe(false);
      partKeys.add(part.partKey);
    }
  });
});

// ---------------------------------------------------------------------------
// 7. selectBestLiveCandidate option upgrades
// ---------------------------------------------------------------------------

describe('WP2b selectBestLiveCandidate options', () => {
  it('prefers Basic parts via the shared evaluator and honors strictHardConstraints', () => {
    const basic = {
      uuid: 'd-basic',
      supplierId: 'C25804',
      symbolUuid: 's',
      footprintUuid: 'f',
      otherProperty: { 'JLCPCB Part Class': 'Basic Part', 'Supplier Footprint': '0603' },
    };
    const extended = {
      uuid: 'd-ext',
      supplierId: 'C80001',
      symbolUuid: 's',
      footprintUuid: 'f',
      otherProperty: { 'JLCPCB Part Class': 'Extended Part', 'Supplier Footprint': '0603' },
    };

    const req = { role: 'resistor', description: '10k', count: 1, specs: { ohms: 10000, package: '0603' } };

    expect(
      selectBestLiveCandidate([extended, basic], req, {
        bomPreferences: { goals: ['jlc_basic_first'] },
      })?.supplierId,
    ).toBe('C25804');

    // Strict mode: the only candidate violates the package constraint -> nothing selected.
    const wrongPkg = {
      uuid: 'd-wrong',
      supplierId: 'C123457',
      symbolUuid: 's',
      footprintUuid: 'f',
      otherProperty: { 'JLCPCB Part Class': 'Basic Part', 'Supplier Footprint': '0402' },
    };
    expect(
      selectBestLiveCandidate([wrongPkg], req, { strictHardConstraints: true }),
    ).toBeNull();
    // Legacy (non-strict) mode still returns the closest candidate.
    expect(
      selectBestLiveCandidate([wrongPkg], req)?.supplierId,
    ).toBe('C123457');
  });
});

function resistorEntry() {
  return catalogEntry('res-5k1-0603');
}

// ---------------------------------------------------------------------------
// 8. V2 BOM preference & live-eval fixes (WP-B1)
// ---------------------------------------------------------------------------

function makeEntry(overrides: Partial<GoldenPartEntry>): GoldenPartEntry {
  return {
    partKey: 'test-part',
    lcscId: 'C123456',
    roles: ['ic'],
    description: 'test part',
    value: 'TEST',
    package: 'SMD',
    jlcTierHint: 'extended',
    specs: {},
    ...overrides,
  };
}

describe('V2 BOM preference & live-eval fixes', () => {
  it('negation-aware package parsing: negated mentions become avoidPackages, never preferences', () => {
    const negated = parseBomPreferencesFromText('严禁使用 0402 封装');
    expect(negated.avoidPackages).toContain('0402');
    expect(negated.preferredPassivePackage).toBeUndefined();

    const mixed = parseBomPreferencesFromText('不要 through_hole，我要 0603');
    expect(mixed.avoidPackages).toContain('through_hole');
    expect(mixed.preferredPassivePackage).toBe('0603');

    const plain = parseBomPreferencesFromText('我要0603封装');
    expect(plain.avoidPackages).toBeUndefined();
    expect(plain.preferredPassivePackage).toBe('0603');

    // Negated packages also flow through analyzeBomNeeds into effective preferences.
    const needs = analyzeBomNeeds({ wish: '严禁使用 0402 封装' });
    expect(needs.effectivePreferences.avoidPackages).toContain('0402');
  });

  it('extractValueTokens P08/P07: milli-ohm parsing and regulator-context-only output voltage', () => {
    // P08: "100mΩ" is 0.1 ohms, never 100_000_000.
    expect(extractValueTokens('100mΩ 2512').ohms).toBe(0.1);
    expect(extractValueTokens('100mΩ 2512').ohms).not.toBe(100_000_000);
    expect(extractValueTokens('5.1k').ohms).toBe(5100);

    // P07: input/rating voltages of bucks / TVS / diodes never become outputVoltageV.
    expect(extractValueTokens('MP1584 24V buck 3.3V').outputVoltageV).toBeUndefined();
    expect(extractValueTokens('24V TVS').outputVoltageV).toBeUndefined();
    expect(extractValueTokens('SS34 40V').outputVoltageV).toBeUndefined();
    expect(extractValueTokens('SMAJ24CA').outputVoltageV).toBeUndefined();

    // Genuine LDO / conversion contexts still extract correctly.
    expect(extractValueTokens('3.3V LDO').outputVoltageV).toBe(3.3);
    expect(extractValueTokens('24V转3.3V').outputVoltageV).toBe(3.3);
    expect(extractValueTokens('AMS1117 3.3V 稳压').outputVoltageV).toBe(3.3);

    expect(extractValueTokens('100nF').capacitance).toBe('100nf');
    expect(extractValueTokens('1x3').pins).toBe(3);
    expect(extractValueTokens('16P').pins).toBe(16);
  });

  it('searchPartsByQuery source live never leaks golden items and preserves rawQuery', async () => {
    const queries: string[] = [];
    const inner = createMockLibraryClient({
      devices: [
        { lcscId: 'C900001', name: 'MAX485ESA+T RS485 transceiver', keywords: ['MAX485'] },
        { lcscId: 'C900002', name: '0.1Ω 0805 resistor', keywords: ['0.1Ω', '0805'], footprintName: '0805' },
      ],
    });
    const client: LiveLibraryClient = {
      ...inner,
      searchDevices: async (keyword, options) => {
        queries.push(keyword);
        return inner.searchDevices(keyword, options);
      },
    };

    const byMpn = await searchPartsByQuery({ query: 'MAX485ESA+T', source: 'live', client });
    expect(queries[0]).toBe('MAX485ESA+T');
    expect(byMpn.source).toBe('live_search');
    expect(byMpn.candidates.length).toBeGreaterThan(0);
    expect(byMpn.candidates[0]!.lcscId).toBe('C900001');
    // No Golden Catalog item may leak into live results.
    for (const candidate of byMpn.candidates) {
      expect(CATALOG.parts.some((p) => p.lcscId === candidate.lcscId)).toBe(false);
    }

    const byValue = await searchPartsByQuery({ query: '0.1Ω 0805', source: 'live', client });
    expect(queries).toContain('0.1Ω 0805');
    expect(byValue.source).toBe('live_search');
    expect(byValue.candidates[0]!.lcscId).toBe('C900002');
    expect(byValue.candidates[0]!.satisfiesHardConstraints).toBe(true);
    expect(byValue.candidates[0]!.electricalSpecs?.ohms).toBe(0.1);
  });

  it('evaluateHardConstraints: V1 BGA ban, numeric parity, pins, gender and capabilities', () => {
    // v1.g005: BGA/WLCSP forbidden in V1 (skipped when the caller pins an LCSC id).
    const bga = makeEntry({ partKey: 'test-bga', lcscId: 'C777001', package: 'BGA-12' });
    expect(
      evaluateHardConstraints(bga, { req: { role: 'ic', description: 'bga', count: 1, specs: {} } }).ok,
    ).toBe(false);
    expect(
      evaluateHardConstraints(bga, {
        req: {
          role: 'ic',
          description: 'bga',
          count: 1,
          specs: {},
          preferredLcscId: 'C777001',
        },
      }).ok,
    ).toBe(true);
    const wlcsp = makeEntry({ partKey: 'test-wlcsp', package: 'WLCSP-0.4' });
    expect(
      evaluateHardConstraints(wlcsp, { req: { role: 'ic', description: 'wlcsp', count: 1, specs: {} } }).ok,
    ).toBe(false);

    // Numeric tolerance parity: 0.1Ω requirement vs 0.03Ω candidate drifts > 5%.
    const drift = makeEntry({ partKey: 'r-003', package: '2512', specs: { ohms: 0.03 } });
    expect(
      evaluateHardConstraints(drift, {
        req: { role: 'resistor', description: '0.1Ω', count: 1, specs: { ohms: 0.1 } },
      }).ok,
    ).toBe(false);
    const exact = makeEntry({ partKey: 'r-01', package: '2512', specs: { ohms: 0.1 } });
    expect(
      evaluateHardConstraints(exact, {
        req: { role: 'resistor', description: '0.1Ω', count: 1, specs: { ohms: 0.1 } },
      }).ok,
    ).toBe(true);

    // Pin-count parity: HDR-2.54-1x3 implies 3 pins; a 4-pin header is rejected.
    const header4 = makeEntry({ partKey: 'hdr-4', package: 'HDR-2.54-1x4', specs: { pins: 4 } });
    expect(
      evaluateHardConstraints(header4, {
        req: {
          role: 'connector',
          description: 'pin header',
          count: 1,
          specs: {},
          preferredPackage: 'HDR-2.54-1x3',
        },
      }).ok,
    ).toBe(false);
    const header3 = makeEntry({ partKey: 'hdr-3', package: 'HDR-2.54-1x3', specs: { pins: 3 } });
    expect(
      evaluateHardConstraints(header3, {
        req: {
          role: 'connector',
          description: 'pin header',
          count: 1,
          specs: {},
          preferredPackage: 'HDR-2.54-1x3',
        },
      }).ok,
    ).toBe(true);

    // Gender enforcement.
    const female = makeEntry({ partKey: 'hdr-f', package: 'HDR-2.54-1x3', gender: 'female' });
    expect(
      evaluateHardConstraints(female, {
        req: { role: 'connector', description: 'male header', count: 1, specs: {}, gender: 'male' },
      }).ok,
    ).toBe(false);
    expect(
      evaluateHardConstraints(female, {
        req: { role: 'connector', description: 'female header', count: 1, specs: {}, gender: 'female' },
      }).ok,
    ).toBe(true);

    // Required capabilities: declared mismatches fail; legacy entries are tolerated.
    const capable = makeEntry({ partKey: 'rf-part', capabilities: { rf: true, dsp: false } });
    expect(
      evaluateHardConstraints(capable, {
        req: { role: 'ic', description: 'rf', count: 1, specs: {}, requiredCapabilities: { rf: true } },
      }).ok,
    ).toBe(true);
    expect(
      evaluateHardConstraints(capable, {
        req: {
          role: 'ic',
          description: 'rf',
          count: 1,
          specs: {},
          requiredCapabilities: { rf: false },
        },
      }).ok,
    ).toBe(false);
    expect(
      evaluateHardConstraints(capable, {
        req: {
          role: 'ic',
          description: 'dsp',
          count: 1,
          specs: {},
          requiredCapabilities: { dsp: true },
        },
      }).ok,
    ).toBe(false);
    const legacy = makeEntry({ partKey: 'legacy', specs: { pins: 3 } });
    expect(
      evaluateHardConstraints(legacy, {
        req: { role: 'ic', description: 'legacy', count: 1, specs: {}, requiredCapabilities: { rf: true } },
      }).ok,
    ).toBe(true);

    // usb / usb_c are compatible feature families.
    const usbc = catalogEntry('usbc-16p');
    expect(
      evaluateHardConstraints(usbc, {
        req: {
          role: 'usbc_receptacle',
          description: 'USB-C',
          count: 1,
          specs: {},
          requiredFeatures: ['usb'],
        },
      }).ok,
    ).toBe(true);
  });

  it('classifyOrigin: domestic Chinese vendors vs international brands', () => {
    expect(classifyOrigin('TOPPOWER(南京拓微)', '南京拓微 TOPPOWER MOSFET')).toBe('domestic');
    expect(classifyOrigin('WCH(沁恒)', '沁恒 WCH MCU')).toBe('domestic');
    expect(classifyOrigin('3PEAK(思瑞浦)', '思瑞浦 3PEAK amplifier')).toBe('domestic');
    expect(classifyOrigin('TI(德州仪器)', '德州仪器 TI LDO')).toBe('international');
    expect(classifyOrigin('Texas Instruments', 'TPS5430 buck')).toBe('international');
    // YAGEO/国巨 stays domestic (Greater China), KEMET wins as international.
    expect(classifyOrigin('YAGEO(国巨)', '国巨电容')).toBe('domestic');
    expect(classifyOrigin('KEMET(基美)', '国巨 YAGEO 电容')).toBe('international');
    expect(classifyOrigin(undefined, undefined)).toBe('unknown');
  });
});
