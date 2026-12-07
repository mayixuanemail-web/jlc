import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HardwareSpecSchema, type HardwareSpec } from '@jlc/ir';
import {
  DEFAULT_GOLDEN_CATALOG_PATH,
  ParametricPartsDb,
  normalizeLcscId,
  parseAttributesToRecord,
  parseCdferCsv,
  parseLowestTierPriceUsd,
  proposeBomForSpec,
  resolveBomFromSpec,
  resolveDefaultParametricDbPath,
  sanitizeFtsQuery,
  searchParts,
  searchPartsByQuery,
  type BatchResolvedDevice,
  type GoldenCatalog,
  type LiveLibraryClient,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Sample CDFER CSV fixtures
// ---------------------------------------------------------------------------

const CDFER_HEADER =
  'lcsc,fetched_at,present,sync_seen,category,subcategory,mfr,package,joints,' +
  'manufacturer,library_type,preferred,last_on_stock,description,datasheet,stock,' +
  'price,attributes,rohs,eccn,assembly,assembly_process,assembly_mode,' +
  'website_component_id,attrition,basic,Assembly Process,Min Order Qty,Attrition Qty';

const HEADER_COLUMNS = CDFER_HEADER.split(',');

const HEADER_FIELD: Record<string, string> = {
  lcsc: 'lcsc',
  fetched_at: 'fetchedAt',
  present: 'present',
  sync_seen: 'syncSeen',
  category: 'category',
  subcategory: 'subcategory',
  mfr: 'mfr',
  package: 'package',
  joints: 'joints',
  manufacturer: 'manufacturer',
  library_type: 'libraryType',
  preferred: 'preferred',
  last_on_stock: 'lastOnStock',
  description: 'description',
  datasheet: 'datasheet',
  stock: 'stock',
  price: 'price',
  attributes: 'attributes',
  rohs: 'rohs',
  eccn: 'eccn',
  assembly: 'assembly',
  assembly_process: 'assemblyProcess',
  assembly_mode: 'assemblyMode',
  website_component_id: 'websiteComponentId',
  attrition: 'attrition',
  basic: 'basic',
  'assembly process': 'assemblyProcess',
  'min order qty': 'minOrderQty',
  'attrition qty': 'attritionQty',
};

function csvEscape(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function makeRow(overrides: Record<string, string>): string {
  const merged: Record<string, string> = {};
  for (const col of HEADER_COLUMNS) {
    const field = HEADER_FIELD[col] ?? col;
    merged[field] = Object.prototype.hasOwnProperty.call(overrides, field)
      ? (overrides[field] ?? '')
      : '';
  }
  return HEADER_COLUMNS.map((col) => {
    const field = HEADER_FIELD[col] ?? col;
    return csvEscape(merged[field] ?? '');
  }).join(',');
}

function makeCsv(rows: string[], newline = '\n'): string {
  return [CDFER_HEADER, ...rows].join(newline);
}

/** The full sample CDFER CSV used by the build/filter tests. */
function sampleCsvRows(): string[] {
  return [
    makeRow({
      lcsc: '18199188',
      fetchedAt: '2026-12-06',
      category: 'Resistor',
      package: '0603',
      joints: '2',
      manufacturer: 'UNI-ROYAL(厚声)',
      libraryType: 'Basic',
      basic: '1',
      description: 'RES 0.1Ω, 1%, 0603 thick film',
      stock: '500',
      price: '1-49:0.0887,50-149:0.0707,150-499:0.0622',
      attributes: '{"Resistance": "0.1Ω", "Power(Watts)": "0.25W", "Tolerance": "1%"}',
    }),
    makeRow({
      lcsc: '12345678',
      fetchedAt: '2026-12-06',
      category: 'Capacitor',
      package: '0805',
      joints: '2',
      manufacturer: 'SAMSUNG(三星)',
      libraryType: 'Basic',
      basic: '1',
      description: 'CAP 10uF 0805',
      stock: '100',
      price: '1-99:0.0520',
      attributes: '{"Capacitance": "10uF", "Voltage Rating": "25V"}',
    }),
    makeRow({
      lcsc: '87654321',
      fetchedAt: '2026-12-06',
      category: 'Connector',
      subcategory: 'USB',
      package: 'SMD',
      joints: '16',
      manufacturer: 'SHOU HAN(首韩)',
      libraryType: 'Extended',
      basic: '0',
      description: 'USB Type-C 16P SMD receptacle 母座',
      stock: '42',
      price: '1-9:0.35',
      attributes: '{"Number of Pins": "16", "Feature": "usb_c"}',
    }),
    makeRow({
      lcsc: '11111111',
      fetchedAt: '2026-12-06',
      category: 'Resistor',
      package: '0402',
      joints: '2',
      manufacturer: 'UNI-ROYAL(厚声)',
      libraryType: 'Basic',
      basic: '1',
      description: 'RES 10k 1% 0402',
      stock: '0',
      price: '1-99:0.0100',
      attributes: '{"Resistance": "10kΩ"}',
    }),
    makeRow({
      lcsc: '22222222',
      fetchedAt: '2026-12-06',
      category: 'Resistor',
      package: 'TH-4P',
      joints: '2',
      manufacturer: 'UNI-ROYAL(厚声)',
      libraryType: 'Extended',
      basic: '0',
      description: 'RES 1k 5% 插件 axial',
      stock: '17',
      price: '1-99:0.0200',
    }),
    makeRow({
      lcsc: '33333333',
      fetchedAt: '2026-12-06',
      category: 'Connector',
      package: 'HDR-2.54-1x3',
      joints: '3',
      manufacturer: 'XKB Connection(中国星坤)',
      libraryType: 'Extended',
      basic: '0',
      description: 'Pin header 1x3 公头 male',
      stock: '200',
      price: '1-99:0.0500',
    }),
    makeRow({
      lcsc: '44444444',
      fetchedAt: '2026-12-06',
      category: 'Connector',
      package: 'HDR-2.54-1x3',
      joints: '3',
      manufacturer: 'XKB Connection(中国星坤)',
      libraryType: 'Extended',
      basic: '0',
      description: 'Female header 1x3 母座 排母',
      stock: '200',
      price: '1-99:0.0500',
    }),
    makeRow({
      lcsc: '55555555',
      fetchedAt: '2026-12-06',
      category: 'Resistor',
      package: '0603',
      joints: '2',
      manufacturer: 'UNI-ROYAL(厚声)',
      libraryType: 'Basic',
      basic: '1',
      description: 'RES 10k 1% 0603',
      stock: '50',
      price: '1-99:0.0100',
      attributes: '{"Resistance": "10kΩ"}',
    }),
    makeRow({
      lcsc: '66666666',
      fetchedAt: '2026-12-06',
      category: 'Resistor',
      package: '0603',
      joints: '2',
      manufacturer: 'UNI-ROYAL(厚声)',
      libraryType: 'Basic',
      basic: '1',
      description: 'SIZE "0603" RES 100k, 1%',
      stock: '5',
      price: '1-99:0.0300',
      attributes: '{"Resistance": "100kΩ"}',
    }),
  ];
}

/** A Golden Catalog overlapping the sample CSV on C18199188 plus one golden-only part. */
function syntheticGoldenCatalog(): GoldenCatalog {
  return {
    schemaVersion: '1.0.0',
    updatedAt: '2026-12-06',
    parts: [
      {
        partKey: 'res-0r1-0603',
        lcscId: 'C18199188',
        roles: ['resistor_0r1', 'resistor'],
        description: '0.1 ohm 1% 0603 current-sense resistor',
        value: '0.1R',
        package: '0603',
        jlcTierHint: 'basic',
        specs: { ohms: 0.1, package: '0603' },
        category: 'resistor',
        manufacturer: 'UNI-ROYAL(厚声)',
        origin: 'domestic',
        features: ['low_resistance'],
        capabilities: { current_sense: true },
        dfmRisk: 'low',
        dfmNotes: 'Kelvin sense routing preferred',
        recommendedEdgeOrientationDeg: { top: 90, bottom: 270 },
      },
      {
        partKey: 'led-golden-only',
        lcscId: 'C99999999',
        roles: ['led'],
        description: 'Green LED 0603 discrete indicator lamp',
        value: 'LED-GREEN',
        package: '0603',
        jlcTierHint: 'extended',
        specs: {},
        category: 'led',
        manufacturer: 'XINGLIGHT(成兴光)',
        origin: 'domestic',
        features: [],
      },
    ],
  };
}

/** Build an `:memory:` database from the sample CSV + synthetic Golden Catalog. */
function buildSampleDb(goldenCatalog: GoldenCatalog = syntheticGoldenCatalog()): ParametricPartsDb {
  const csvPath = join(mkdtempSync(join(tmpdir(), 'jlc-parametric-csv-')), 'cdfer.csv');
  writeFileSync(csvPath, makeCsv(sampleCsvRows()), 'utf8');
  return ParametricPartsDb.buildFromSources({
    dbPath: ':memory:',
    cdferCsvPath: csvPath,
    goldenCatalog,
  });
}

// ---------------------------------------------------------------------------
// parseCdferCsv — RFC-4180 handling
// ---------------------------------------------------------------------------

describe('parseCdferCsv', () => {
  it('parses quoted fields with embedded commas and escaped ""', () => {
    const csv = makeCsv([
      makeRow({
        lcsc: '66666666',
        description: 'SIZE "0603" RES 100k, 1%',
        attributes: '{"Resistance": "100kΩ"}',
      }),
    ]);
    const rows = parseCdferCsv(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.description).toBe('SIZE "0603" RES 100k, 1%');
    expect(rows[0]?.attributes).toBe('{"Resistance": "100kΩ"}');
  });

  it('normalizes numeric LCSC ids to C<digits>', () => {
    const rows = parseCdferCsv(
      makeCsv([
        makeRow({ lcsc: '18199188', description: 'RES 0.1Ω 0603' }),
        makeRow({ lcsc: 'c12345678', description: 'CAP 10uF' }),
      ]),
    );
    expect(rows.map((r) => r.lcsc)).toEqual(['C18199188', 'C12345678']);
  });

  it('skips invalid LCSC ids and blank rows', () => {
    const csv =
      makeCsv([
        makeRow({ lcsc: '18199188', description: 'RES 0.1Ω 0603' }),
        makeRow({ lcsc: 'C99X', description: 'BAD' }),
        makeRow({ lcsc: 'not-an-id', description: 'BAD' }),
        makeRow({}),
      ]) + '\n\n';
    const rows = parseCdferCsv(csv);
    expect(rows.map((r) => r.lcsc)).toEqual(['C18199188']);
  });

  it('tolerates missing trailing columns', () => {
    const csv = `${CDFER_HEADER}\n18199188,2026-12-06,present,yes,Resistor`;
    const rows = parseCdferCsv(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.lcsc).toBe('C18199188');
    expect(rows[0]?.stock).toBe('');
    expect(rows[0]?.price).toBe('');
  });

  it('parses CRLF and LF line endings identically', () => {
    const rows = makeCsv(
      [makeRow({ lcsc: '18199188', description: 'RES 0.1Ω 0603' })],
      '\r\n',
    );
    expect(parseCdferCsv(rows)).toEqual(parseCdferCsv(makeCsv([makeRow({ lcsc: '18199188', description: 'RES 0.1Ω 0603' })])));
  });
});

describe('normalizeLcscId', () => {
  it('maps bare digits and mixed case to C<digits>', () => {
    expect(normalizeLcscId('18199188')).toBe('C18199188');
    expect(normalizeLcscId('c12345678')).toBe('C12345678');
    expect(normalizeLcscId(' C18199188 ')).toBe('C18199188');
  });

  it('rejects anything that is not C + digits', () => {
    expect(normalizeLcscId('C99X')).toBeNull();
    expect(normalizeLcscId('abc')).toBeNull();
    expect(normalizeLcscId('')).toBeNull();
  });
});

describe('parseLowestTierPriceUsd', () => {
  it('takes the first numeric tier price (USD per piece)', () => {
    expect(parseLowestTierPriceUsd('1-49:0.0887,50-149:0.0707,150-499:0.0622')).toBeCloseTo(0.0887);
    expect(parseLowestTierPriceUsd('1-99:0.0520')).toBeCloseTo(0.052);
    expect(parseLowestTierPriceUsd('0.35')).toBeCloseTo(0.35);
  });

  it('returns null for malformed prices', () => {
    expect(parseLowestTierPriceUsd('')).toBeNull();
    expect(parseLowestTierPriceUsd('n/a')).toBeNull();
    expect(parseLowestTierPriceUsd('1-49:-,50-149:0.0707')).toBeCloseTo(0.0707);
  });
});

describe('parseAttributesToRecord', () => {
  it('parses JSON objects and key: value text', () => {
    expect(parseAttributesToRecord('{"Resistance": "0.1Ω"}')).toEqual({ Resistance: '0.1Ω' });
    expect(parseAttributesToRecord('Resistance: 0.1Ω; Power(Watts): 0.25W')).toEqual({
      Resistance: '0.1Ω',
      'Power(Watts)': '0.25W',
    });
    expect(parseAttributesToRecord('')).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// sanitizeFtsQuery + FTS5 safety
// ---------------------------------------------------------------------------

describe('sanitizeFtsQuery', () => {
  it('wraps every surviving token in double quotes', () => {
    expect(sanitizeFtsQuery('TYPE-C-16P')).toBe('"TYPE" "C" "16P"');
    expect(sanitizeFtsQuery('TYPE-C 16P')).toBe('"TYPE" "C" "16P"');
    expect(sanitizeFtsQuery('0.1Ω')).toBe('"0.1Ω"');
    expect(sanitizeFtsQuery('100mΩ')).toBe('"100mΩ"');
    expect(sanitizeFtsQuery('5.1k')).toBe('"5.1k"');
    expect(sanitizeFtsQuery('RS-485')).toBe('"RS" "485"');
    expect(sanitizeFtsQuery('MAX485ESA+T')).toBe('"MAX485ESA" "T"');
    expect(sanitizeFtsQuery('1*4')).toBe('"1" "4"');
  });

  it('strips FTS operators and returns empty for pure noise', () => {
    expect(sanitizeFtsQuery('')).toBe('');
    expect(sanitizeFtsQuery('***')).toBe('');
    expect(sanitizeFtsQuery('"quoted" * ^ (col) : NEAR')).toBe('"quoted" "col"');
    expect(sanitizeFtsQuery('阻值 0.1Ω')).toBe('"阻值" "0.1Ω"');
  });
});

describe('FTS5 search safety (WP-C1)', () => {
  it('never throws SQLite syntax errors on problematic symbols', () => {
    const db = buildSampleDb(syntheticGoldenCatalog());
    try {
      const problematic = ['TYPE-C-16P', '0.1Ω', '100mΩ', '5.1k', 'RS-485', 'MAX485ESA+T', '1*4'];
      for (const query of problematic) {
        expect(() => db.search({ query })).not.toThrow();
      }
    } finally {
      db.close();
    }
  });

  it('matches FTS tokens with hyphens, dots and CJK text', () => {
    const db = buildSampleDb();
    try {
      const usbC = db.search({ query: 'TYPE-C-16P' });
      expect(usbC.map((r) => r.lcscId)).toContain('C87654321');
      const shunt = db.search({ query: '0.1Ω' });
      expect(shunt.map((r) => r.lcscId)).toContain('C18199188');
      const chinese = db.search({ query: '母座' });
      expect(chinese.map((r) => r.lcscId)).toContain('C87654321');
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// buildFromSources — Golden overlay merge
// ---------------------------------------------------------------------------

describe('buildFromSources Golden overlay', () => {
  it('merges the DEFAULT_GOLDEN_CATALOG_PATH onto matching CDFER rows', () => {
    const csvPath = join(mkdtempSync(join(tmpdir(), 'jlc-parametric-csv-')), 'cdfer.csv');
    writeFileSync(
      csvPath,
      makeCsv([
        makeRow({
          lcsc: '23186',
          category: 'Resistor',
          package: '0603',
          joints: '2',
          manufacturer: 'UNI-ROYAL(厚声)',
          libraryType: 'Basic',
          basic: '1',
          description: '5.1k ohm 1% 0603',
          stock: '800',
          price: '1-99:0.0210',
          attributes: '{"Resistance": "5.1kΩ", "Power(Watts)": "0.25W"}',
        }),
      ]),
      'utf8',
    );
    const db = ParametricPartsDb.buildFromSources({
      dbPath: ':memory:',
      cdferCsvPath: csvPath,
      goldenCatalogPath: DEFAULT_GOLDEN_CATALOG_PATH,
    });
    try {
      const hit = db.getByLcscId('C23186');
      expect(hit).not.toBeNull();
      expect(hit?.source).toBe('cdfer+golden');
      expect(hit?.stock).toBe(800);
      expect(hit?.priceUsd).toBeCloseTo(0.021);
      expect(hit?.basic).toBe(1);
      expect(hit?.role).toBe('cc_pulldown_resistor');
      expect(hit?.roles).toContain('resistor_5k1');
      expect(hit?.package).toBe('0603');
      expect(hit?.origin).toBe('domestic');
      expect(hit?.ohms).toBeCloseTo(5100);
      expect(hit?.powerW).toBeCloseTo(0.1);
      expect(hit?.goldenEntry?.partKey).toBe('res-5k1-0603');

      const stats = db.getStats();
      expect(stats.cdferParts).toBe(1);
      expect(stats.goldenParts).toBeGreaterThan(1);
      expect(stats.totalParts).toBe(stats.goldenParts);

      const goldenOnly = db.getByLcscId('C6186');
      expect(goldenOnly?.source).toBe('golden');
      expect(goldenOnly?.stock).toBeNull();
      expect(goldenOnly?.basic).toBe(1);
    } finally {
      db.close();
    }
  });

  it('enriches CDFER rows with Golden roles/capabilities/dfm metadata', () => {
    const db = buildSampleDb(syntheticGoldenCatalog());
    try {
      const hit = db.getByLcscId('C18199188');
      expect(hit?.source).toBe('cdfer+golden');
      expect(hit?.stock).toBe(500);
      expect(hit?.priceUsd).toBeCloseTo(0.0887);
      expect(hit?.basic).toBe(1);
      expect(hit?.role).toBe('resistor_0r1');
      expect(hit?.roles).toEqual(['resistor_0r1', 'resistor']);
      expect(hit?.capabilities).toContain('low_resistance');
      expect(hit?.capabilities).toContain('current_sense');
      expect(hit?.dfmRisk).toBe('low');
      expect(hit?.dfmNotes).toContain('Kelvin sense routing');
      expect(hit?.recommendedEdgeOrientationDeg).toEqual({ top: 90, bottom: 270 });
      expect(hit?.goldenEntry?.partKey).toBe('res-0r1-0603');

      const goldenOnly = db.getByLcscId('C99999999');
      expect(goldenOnly?.source).toBe('golden');
      expect(goldenOnly?.stock).toBeNull();
      expect(goldenOnly?.basic).toBe(0);
      expect(goldenOnly?.role).toBe('led');
    } finally {
      db.close();
    }
  });

  it('keeps CDFER commerce data when the Golden entry lacks it', () => {
    const csvPath = join(mkdtempSync(join(tmpdir(), 'jlc-parametric-csv-')), 'cdfer.csv');
    writeFileSync(
      csvPath,
      makeCsv([
        makeRow({
          lcsc: '23186',
          category: 'Resistor',
          package: '0603',
          description: '5.1k ohm 1% 0603',
          stock: '123',
          price: '1-99:0.0210',
          datasheet: 'https://www.lcsc.com/datasheet/example.pdf',
          basic: '1',
        }),
      ]),
      'utf8',
    );
    const db = ParametricPartsDb.buildFromSources({
      dbPath: ':memory:',
      cdferCsvPath: csvPath,
      goldenCatalogPath: DEFAULT_GOLDEN_CATALOG_PATH,
    });
    try {
      const hit = db.getByLcscId('C23186');
      expect(hit?.stock).toBe(123);
      expect(hit?.priceUsd).toBeCloseTo(0.021);
      expect(hit?.basic).toBe(1);
      expect(hit?.datasheetUrl).toBe('https://www.lcsc.com/datasheet/example.pdf');
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// buildFromSources — duplicate CDFER lcsc rows
// ---------------------------------------------------------------------------

describe('buildFromSources duplicate CDFER lcsc rows', () => {
  it('keeps one normalized row per LCSC id without a UNIQUE constraint failure', () => {
    // Upstream CDFER CSVs carry duplicate `lcsc` rows (1588 rows / 1562
    // unique ids in production); the build must deduplicate them cleanly.
    const csvPath = join(mkdtempSync(join(tmpdir(), 'jlc-parametric-csv-')), 'cdfer.csv');
    writeFileSync(
      csvPath,
      makeCsv([
        makeRow({
          lcsc: '18199188',
          category: 'Resistor',
          package: '0603',
          joints: '2',
          manufacturer: 'UNI-ROYAL(厚声)',
          libraryType: 'Basic',
          basic: '1',
          description: 'RES 0.1Ω, 1%, 0603 thick film',
          stock: '500',
          price: '1-49:0.0887',
          attributes: '{"Resistance": "0.1Ω"}',
        }),
        makeRow({
          lcsc: '18199188',
          category: 'Resistor',
          package: '0603',
          joints: '2',
          manufacturer: 'UNI-ROYAL(厚声)',
          libraryType: 'Extended',
          basic: '0',
          description: 'RES 0.1Ω, 1%, 0603 thick film (stale snapshot)',
          stock: '120',
          price: '1-49:0.0910',
          attributes: '{"Resistance": "0.1Ω"}',
        }),
        makeRow({
          lcsc: '12345678',
          category: 'Capacitor',
          package: '0805',
          joints: '2',
          manufacturer: 'SAMSUNG(三星)',
          libraryType: 'Extended',
          basic: '0',
          description: 'CAP 10uF 0805',
          stock: '100',
          price: '1-99:0.0520',
        }),
        makeRow({
          lcsc: '12345678',
          category: 'Capacitor',
          package: '0805',
          joints: '2',
          manufacturer: 'SAMSUNG(三星)',
          libraryType: 'Basic',
          basic: '1',
          description: 'CAP 10uF 0805',
          stock: '100',
          price: '1-99:0.0520',
        }),
      ]),
      'utf8',
    );

    const buildDb = (): ParametricPartsDb =>
      ParametricPartsDb.buildFromSources({
        dbPath: ':memory:',
        cdferCsvPath: csvPath,
        goldenCatalog: syntheticGoldenCatalog(),
      });
    expect(buildDb).not.toThrow();

    const db = buildDb();
    try {
      // Higher verified stock wins for the duplicated C18199188 pair.
      const winner = db.getByLcscId('C18199188');
      expect(winner).not.toBeNull();
      expect(winner?.stock).toBe(500);
      expect(winner?.basic).toBe(1);
      expect(winner?.priceUsd).toBeCloseTo(0.0887);
      expect(winner?.source).toBe('cdfer+golden');

      // On a stock tie the basic === '1' row wins for the duplicated C12345678 pair.
      const basicWinner = db.getByLcscId('C12345678');
      expect(basicWinner?.stock).toBe(100);
      expect(basicWinner?.basic).toBe(1);
      expect(basicWinner?.source).toBe('cdfer');

      const stats = db.getStats();
      expect(stats.totalParts).toBe(3); // 2 deduplicated CDFER parts + 1 golden-only
      expect(stats.cdferParts).toBe(2);
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// SQL parametric filters
// ---------------------------------------------------------------------------

describe('parametric SQL filters', () => {
  it('filters ohms with a tolerance band plus min power', () => {
    const db = buildSampleDb();
    try {
      const hits = db.search({ ohms: 0.1, minPowerW: 0.25 });
      expect(hits.map((r) => r.lcscId)).toEqual(['C18199188']);
    } finally {
      db.close();
    }
  });

  it('filters ohms 10000 with package 0603 only', () => {
    const db = buildSampleDb();
    try {
      const hits = db.search({ ohms: 10000, package: '0603' });
      expect(hits.map((r) => r.lcscId)).toEqual(['C55555555']);
      const all10k = db.search({ ohms: 10000 });
      expect(all10k.map((r) => r.lcscId).sort()).toEqual(['C11111111', 'C55555555']);
    } finally {
      db.close();
    }
  });

  it('filters farads 10uF with min voltage 25V', () => {
    const db = buildSampleDb();
    try {
      const hits = db.search({ farads: 10e-6, minVoltageV: 25 });
      expect(hits.map((r) => r.lcscId)).toEqual(['C12345678']);
    } finally {
      db.close();
    }
  });

  it('filters through-hole mounting', () => {
    const db = buildSampleDb();
    try {
      const hits = db.search({ mounting: 'through_hole' });
      // TH-4P axial resistor + 2.54mm HDR pin headers are all through-hole.
      expect(hits.map((r) => r.lcscId).sort()).toEqual([
        'C22222222',
        'C33333333',
        'C44444444',
      ]);
      const smd = db.search({ mounting: 'smd' });
      expect(smd.map((r) => r.lcscId)).not.toContain('C22222222');
      expect(smd.map((r) => r.lcscId)).toContain('C18199188');
    } finally {
      db.close();
    }
  });

  it('filters female gender with pin count 3', () => {
    const db = buildSampleDb();
    try {
      const hits = db.search({ gender: 'female', pinCount: 3 });
      expect(hits.map((r) => r.lcscId)).toEqual(['C44444444']);
      const males = db.search({ gender: 'male', pinCount: 3 });
      expect(males.map((r) => r.lcscId)).toEqual(['C33333333']);
    } finally {
      db.close();
    }
  });

  it('excludes avoided packages', () => {
    const db = buildSampleDb();
    try {
      const hits = db.search({ query: '10k', avoidPackages: ['0402'] });
      expect(hits.map((r) => r.lcscId)).toEqual(['C55555555']);
    } finally {
      db.close();
    }
  });

  it('filters required capabilities', () => {
    const db = buildSampleDb();
    try {
      const hits = db.search({ requiredCapabilities: ['usb_c'] });
      expect(hits.map((r) => r.lcscId)).toEqual(['C87654321']);
    } finally {
      db.close();
    }
  });

  it('filters basic-only parts by category', () => {
    const db = buildSampleDb();
    try {
      const hits = db.search({ basicOnly: true, category: 'Resistor' });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.every((r) => r.basic === 1 && r.category?.toLowerCase() === 'resistor')).toBe(true);
      expect(hits.map((r) => r.lcscId)).not.toContain('C22222222');
    } finally {
      db.close();
    }
  });

  it('inStockOnly keeps golden parts and verified stock, drops zero stock', () => {
    const db = buildSampleDb(syntheticGoldenCatalog());
    try {
      const hits = db.search({ inStockOnly: true });
      expect(hits.map((r) => r.lcscId)).toContain('C99999999');
      expect(hits.map((r) => r.lcscId)).toContain('C18199188');
      expect(hits.map((r) => r.lcscId)).not.toContain('C11111111');
    } finally {
      db.close();
    }
  });

  it('minStock filters on verified CDFER stock only', () => {
    const db = buildSampleDb(syntheticGoldenCatalog());
    try {
      const hits = db.search({ minStock: 100 });
      const ids = hits.map((r) => r.lcscId);
      expect(ids).toContain('C18199188');
      expect(ids).toContain('C33333333');
      expect(ids).not.toContain('C87654321');
      expect(ids).not.toContain('C99999999');
      expect(ids).not.toContain('C55555555');
    } finally {
      db.close();
    }
  });

  it('clamps limit to 1..100 and orders basic-first', () => {
    const db = buildSampleDb();
    try {
      const limited = db.search({ limit: 2 });
      expect(limited).toHaveLength(2);
      const basics = limited.filter((r) => r.basic === 1);
      expect(basics.length).toBe(2);
      // 9 CDFER rows + 1 golden-only row = 10 total; limit is clamped to 100.
      const big = db.search({ limit: 500 });
      expect(big).toHaveLength(10);
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// open / close lifecycle
// ---------------------------------------------------------------------------

describe('open / close lifecycle', () => {
  it('opens a built file read-only and closes idempotently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlc-parametric-db-'));
    const dbPath = join(dir, 'parts.sqlite3');
    const csvPath = join(dir, 'cdfer.csv');
    writeFileSync(csvPath, makeCsv(sampleCsvRows()), 'utf8');
    try {
      const built = ParametricPartsDb.buildFromSources({
        dbPath,
        cdferCsvPath: csvPath,
        goldenCatalog: syntheticGoldenCatalog(),
      });
      built.close();
      expect(existsSync(dbPath)).toBe(true);

      const ro = ParametricPartsDb.open(dbPath, { readonly: true });
      expect(ro.getByLcscId('C18199188')?.source).toBe('cdfer+golden');
      expect(ro.getStats().totalParts).toBeGreaterThan(0);
      ro.close();
      expect(() => ro.close()).not.toThrow();
      expect(() => built.close()).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rebuilds a file database idempotently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlc-parametric-db-'));
    const dbPath = join(dir, 'parts.sqlite3');
    const csvPath = join(dir, 'cdfer.csv');
    writeFileSync(csvPath, makeCsv(sampleCsvRows()), 'utf8');
    try {
      const first = ParametricPartsDb.buildFromSources({
        dbPath,
        cdferCsvPath: csvPath,
        goldenCatalog: syntheticGoldenCatalog(),
      });
      const firstStats = first.getStats();
      first.close();

      const second = ParametricPartsDb.buildFromSources({
        dbPath,
        cdferCsvPath: csvPath,
        goldenCatalog: syntheticGoldenCatalog(),
      });
      const secondStats = second.getStats();
      expect(secondStats.totalParts).toBe(firstStats.totalParts);
      expect(secondStats.cdferParts).toBe(firstStats.cdferParts);
      expect(second.getByLcscId('C18199188')?.source).toBe('cdfer+golden');
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// resolveDefaultParametricDbPath
// ---------------------------------------------------------------------------

describe('resolveDefaultParametricDbPath', () => {
  it('prefers JLC_PARTS_DB_PATH when set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlc-parametric-env-'));
    const envPath = join(dir, 'env.sqlite3');
    mkdirSync(dir, { recursive: true });
    writeFileSync(envPath, '');
    process.env.JLC_PARTS_DB_PATH = envPath;
    try {
      expect(resolveDefaultParametricDbPath()).toBe(envPath);
    } finally {
      delete process.env.JLC_PARTS_DB_PATH;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('falls back to .jlc-cache/parts-parametric.sqlite3 under cwd', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlc-parametric-cache-'));
    const cacheDir = join(dir, '.jlc-cache');
    mkdirSync(cacheDir, { recursive: true });
    const cachePath = join(cacheDir, 'parts-parametric.sqlite3');
    writeFileSync(cachePath, '');
    try {
      expect(resolveDefaultParametricDbPath(dir)).toBe(cachePath);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// WP-C2: ParametricPartsDb integration (searchParts / searchPartsByQuery /
// proposeBomForSpec / resolveBomFromSpec)
// ---------------------------------------------------------------------------

/** CDFER rows for the WP-C2 integration fixtures (sample CSV + extra rows). */
function wpC2CsvRows(): string[] {
  return [
    ...sampleCsvRows(),
    makeRow({
      lcsc: '11223344',
      fetchedAt: '2026-12-06',
      category: 'Resistor',
      package: '0603',
      joints: '2',
      manufacturer: 'YAGEO(国巨)',
      libraryType: 'Basic',
      basic: '1',
      description: 'RES 0.1Ω 1% 0603 thick film',
      stock: '400',
      price: '1-99:0.0900',
      attributes: '{"Resistance": "0.1Ω", "Power(Watts)": "0.25W"}',
    }),
    makeRow({
      lcsc: '77777777',
      fetchedAt: '2026-12-06',
      category: 'Connector',
      package: 'HDR-2.54-1x3',
      joints: '3',
      manufacturer: 'XKB Connection(中国星坤)',
      libraryType: 'Basic',
      basic: '1',
      description: 'Female header 1x3 母座 排母 basic TH',
      stock: '300',
      price: '1-99:0.0600',
      attributes: '{"Number of Pins": "3"}',
    }),
    makeRow({
      lcsc: '88888888',
      fetchedAt: '2026-12-06',
      category: 'Resistor',
      package: '0603',
      joints: '2',
      manufacturer: 'UNI-ROYAL(厚声)',
      libraryType: 'Basic',
      basic: '1',
      description: 'RES 10k 1% 0603',
      stock: '40',
      price: '1-99:0.0110',
      attributes: '{"Resistance": "10kΩ"}',
    }),
    makeRow({
      lcsc: '99887766',
      fetchedAt: '2026-12-06',
      category: 'Resistor',
      package: '0603',
      joints: '2',
      manufacturer: 'YAGEO(国巨)',
      libraryType: 'Basic',
      basic: '1',
      description: 'RES 10k 1% 0603',
      stock: '30',
      price: '1-99:0.0120',
      attributes: '{"Resistance": "10kΩ"}',
    }),
  ];
}

/** Build the WP-C2 `:memory:` database from the sample CSV + synthetic Golden Catalog. */
function buildWpC2Db(): ParametricPartsDb {
  const csvPath = join(mkdtempSync(join(tmpdir(), 'jlc-wp-c2-csv-')), 'cdfer.csv');
  writeFileSync(csvPath, makeCsv(wpC2CsvRows()), 'utf8');
  return ParametricPartsDb.buildFromSources({
    dbPath: ':memory:',
    cdferCsvPath: csvPath,
    goldenCatalog: syntheticGoldenCatalog(),
  });
}

/** A live-library client mock whose `searchDevices` calls are counted (spy). */
function createSpyLibraryClient(): LiveLibraryClient & { searchDevicesCalls: { count: number } } {
  const calls = { count: 0 };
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
    searchDevices: async () => {
      calls.count += 1;
      return [];
    },
    getSymbolGeometry: async (symbolUuid) => ({
      uuid: symbolUuid,
      pins: [{ pinNumber: '1', pinName: '1', direction: 'PASSIVE', x: -20, y: 0 }],
    }),
    getFootprintGeometry: async (footprintUuid) => ({
      uuid: footprintUuid,
      bodyBBox: { minX: -50, minY: -30, maxX: 50, maxY: 30 },
      pads: [],
    }),
    searchDevicesCalls: calls,
  };
}

/** Minimal parsed HardwareSpec for the WP-C2 resolver test. */
function makeWpC2Spec(requirements: Array<{ role: string; description: string; specs?: Record<string, string | number | boolean> }>): HardwareSpec {
  return HardwareSpecSchema.parse({
    projectName: 'wp-c2-bom',
    title: 'WP-C2 BOM',
    summary: 'parametric db integration test',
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

/** A complete batch-geometry-lock entry for one LCSC id (usable by `buildLockedPart`). */
function wpC2BatchHit(lcscId: string) {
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
        { pinNumber: '1', pinName: '1', direction: 'PASSIVE', x: -20, y: 0 },
        { pinNumber: '2', pinName: '2', direction: 'PASSIVE', x: 20, y: 0 },
      ],
    },
    footprintGeometry: {
      uuid: `fp-batch-${lcscId}`,
      bodyBBox: { minX: -50, minY: -30, maxX: 50, maxY: 30 },
      pads: [],
    },
  };
}

describe('WP-C2 parametric DB integration', () => {
  it('searchPartsByQuery source local + structured filters returns CDFER hits with commerce metadata and zero client calls', async () => {
    const db = buildWpC2Db();
    const client = createSpyLibraryClient();
    try {
      // Plane A numeric filters: 0.1Ω + >=0.25W + smd + 2 pins, 0402 avoided, basic only.
      const byValue = await searchPartsByQuery({
        query: '0.1Ω 0603',
        role: 'resistor',
        source: 'local',
        parametricDb: db,
        client,
        catalog: syntheticGoldenCatalog(),
        ohms: 0.1,
        minPowerW: 0.25,
        mounting: 'smd',
        pinCount: 2,
        avoidPackages: ['0402'],
        basicOnly: true,
        limit: 5,
      });
      expect(byValue.candidates.map((c) => c.lcscId)).toContain('C11223344');
      const shunt = byValue.candidates.find((c) => c.lcscId === 'C11223344');
      expect(shunt).toBeDefined();
      expect(shunt?.stock).toBe(400);
      expect(shunt?.priceUsd).toBeCloseTo(0.09);
      expect(shunt?.electricalSpecs?.ohms).toBeCloseTo(0.1);
      expect(shunt?.electricalSpecs?.powerW).toBeCloseTo(0.25);
      expect(shunt?.satisfiesHardConstraints).toBe(true);
      expect(byValue.source).not.toBe('live_search');

      // Plane A structural filters: through-hole + female + 3 pins + basic only.
      const byGender = await searchPartsByQuery({
        query: '母座 排母 female header',
        role: 'connector',
        source: 'local',
        parametricDb: db,
        catalog: syntheticGoldenCatalog(),
        gender: 'female',
        pinCount: 3,
        mounting: 'through_hole',
        avoidPackages: ['0402'],
        basicOnly: true,
        limit: 5,
      });
      const female = byGender.candidates.find((c) => c.lcscId === 'C77777777');
      expect(female).toBeDefined();
      expect(female?.stock).toBe(300);
      expect(female?.priceUsd).toBeCloseTo(0.06);
      expect(female?.electricalSpecs?.pins).toBe(3);
      expect(female?.gender).toBe('female');

      // ZERO live client calls even though a client was passed.
      expect(client.searchDevicesCalls.count).toBe(0);
      expect(byValue.warnings.filter((w) => w.includes('without a library client'))).toEqual([]);
      expect(byGender.warnings.filter((w) => w.includes('without a library client'))).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('searchParts source auto skips live search when the parametric DB already supplies 3 passing candidates', async () => {
    const db = buildWpC2Db();
    const client = createSpyLibraryClient();
    try {
      const result = await searchParts({
        req: {
          role: 'resistor',
          description: '10k 1% 0603 resistor',
          count: 1,
          specs: { ohms: 10000 },
        },
        source: 'auto',
        parametricDb: db,
        client,
        catalog: syntheticGoldenCatalog(),
        limit: 10,
      });
      const ids = result.candidates.map((c) => c.lcscId);
      expect(ids).toContain('C55555555');
      expect(ids).toContain('C88888888');
      expect(ids).toContain('C99887766');
      expect(ids).not.toContain('C11111111'); // zero-stock row filtered by inStockOnly
      // >= 3 local qualifying candidates -> live searchDevices is NEVER called.
      expect(client.searchDevicesCalls.count).toBe(0);
    } finally {
      db.close();
    }
  });

  it('proposeBomForSpec source local resolves multi-part specs without any live client', async () => {
    const db = buildWpC2Db();
    const client = createSpyLibraryClient();
    try {
      const proposal = await proposeBomForSpec({
        spec: makeWpC2Spec([
          { role: 'resistor', description: '10k 1% 0603 resistor', specs: { ohms: 10000 } },
          { role: 'capacitor', description: '10uF 0805 capacitor', specs: { capacitanceF: 10e-6 } },
          { role: 'led', description: 'green LED 0603' },
        ]),
        source: 'local',
        parametricDb: db,
        client,
        catalog: syntheticGoldenCatalog(),
        topK: 3,
      });
      expect(proposal.proposals.map((p) => p.role).sort()).toEqual(['capacitor', 'led', 'resistor']);
      for (const item of proposal.proposals) {
        expect(item.candidates.length).toBeGreaterThan(0);
      }
      const resistor = proposal.proposals.find((p) => p.role === 'resistor');
      expect(resistor?.candidates.map((c) => c.lcscId)).toContain('C55555555');
      const capacitor = proposal.proposals.find((p) => p.role === 'capacitor');
      expect(capacitor?.candidates.map((c) => c.lcscId)).toContain('C12345678');
      expect(capacitor?.candidates[0]?.stock).toBe(100);
      expect(capacitor?.candidates[0]?.priceUsd).toBeCloseTo(0.052);
      // The parametric DB was the only source; no live client call happened.
      expect(client.searchDevicesCalls.count).toBe(0);
    } finally {
      db.close();
    }
  });

  it('resolveBomFromSpec resolves parametric-DB matches via source parametric_db with batch prefetch and zero searchDevices', async () => {
    const db = buildWpC2Db();
    const searchDevicesCalls = { count: 0 };
    const batchCalls: string[][] = [];
    const client: LiveLibraryClient = {
      getSystemLibraryUuid: async () => 'sys-lib-uuid',
      getDeviceByLcscId: async (lcscId) => ({
        uuid: `dev-${lcscId}`,
        libraryUuid: 'sys-lib-uuid',
        name: `Part-${lcscId}`,
        supplierId: lcscId,
        symbolUuid: `sym-${lcscId}`,
        footprintUuid: `fp-${lcscId}`,
        otherProperty: { 'Supplier Part': lcscId },
      }),
      searchDevices: async () => {
        searchDevicesCalls.count += 1;
        return [];
      },
      getSymbolGeometry: async (symbolUuid) => ({
        uuid: symbolUuid,
        pins: [{ pinNumber: '1', pinName: '1', direction: 'PASSIVE', x: -20, y: 0 }],
      }),
      getFootprintGeometry: async (footprintUuid) => ({
        uuid: footprintUuid,
        bodyBBox: { minX: -50, minY: -30, maxX: 50, maxY: 30 },
        pads: [],
      }),
      resolvePartsBatch: async (ids) => {
        batchCalls.push([...ids]);
        const map = new Map<string, BatchResolvedDevice>();
        for (const id of ids) map.set(id.toUpperCase(), wpC2BatchHit(id));
        return map;
      },
    };
    try {
      const result = await resolveBomFromSpec(client, makeWpC2Spec([
        { role: 'capacitor', description: 'CAP 10uF 0805', specs: { capacitanceF: 10e-6 } },
        { role: 'resistor', description: 'RES 10k 0603', specs: { ohms: 10000 } },
      ]), { catalog: syntheticGoldenCatalog(), parametricDb: db });

      // Both requirements resolved from the parametric DB (no Golden hit available).
      expect(result.resolutions.map((r) => r.source).sort()).toEqual(['parametric_db', 'parametric_db']);
      expect(result.bomLock.parts.map((p) => p.lcscId).sort()).toEqual(['C12345678', 'C55555555']);
      expect(result.bomLock.requirementBindings).toHaveLength(2);

      // ONE batched geometry lock for BOTH parametric-matched LCSC ids.
      expect(batchCalls).toHaveLength(1);
      expect(batchCalls[0]?.sort()).toEqual(['C12345678', 'C55555555']);

      // Live searchDevices was never needed.
      expect(searchDevicesCalls.count).toBe(0);
    } finally {
      db.close();
    }
  });

  it('source catalog NEVER returns CDFER-only parts even when a parametric DB is passed', async () => {
    const db = buildWpC2Db();
    try {
      const result = await searchParts({
        req: { role: 'resistor', description: 'resistor', count: 1, specs: {} },
        source: 'catalog',
        parametricDb: db,
        catalog: syntheticGoldenCatalog(),
        limit: 10,
      });
      const goldenIds = new Set(syntheticGoldenCatalog().parts.map((p) => p.lcscId));
      expect(result.source).toBe('golden_catalog');
      expect(result.candidates.length).toBeGreaterThan(0);
      for (const candidate of result.candidates) {
        expect(goldenIds.has(candidate.lcscId)).toBe(true);
      }
      expect(result.candidates.map((c) => c.lcscId)).not.toContain('C12345678');
      expect(result.candidates.map((c) => c.lcscId)).not.toContain('C77777777');

      // The caller-owned DB stays open after a 'catalog' call (not closed internally).
      expect(() => db.getByLcscId('C12345678')).not.toThrow();

      const byQuery = await searchPartsByQuery({
        query: 'resistor',
        source: 'catalog',
        parametricDb: db,
        catalog: syntheticGoldenCatalog(),
      });
      expect(byQuery.source).toBe('golden_catalog');
      for (const candidate of byQuery.candidates) {
        expect(goldenIds.has(candidate.lcscId)).toBe(true);
      }
    } finally {
      db.close();
    }
  });
});
