/**
 * WP-C1 Plane A — local parametric SQLite (FTS5) parts database with CDFER sync.
 *
 * Design contract:
 * - Zero new npm dependencies: only Node's built-in `node:sqlite` (`DatabaseSync`).
 * - `buildFromSources` merges the CDFER basic-parts CSV (`source = 'cdfer'`) with the
 *   curated Golden Catalog overlay (`source = 'cdfer+golden'` / `'golden'`), keeping
 *   live commerce data (stock / price / tier flags / datasheet) from CDFER while
 *   enriching curated roles / capabilities / DFM metadata from Golden entries.
 * - `stock` is NULLABLE: NULL means "stock not verified" (Golden-only rows), an
 *   integer means a CDFER snapshot. `inStockOnly` therefore checks
 *   `(stock > 0 OR source = 'golden')` so offline Golden parts are never falsely
 *   rejected, while `minStock` filters on verified stock only.
 * - Every value that reaches SQL is a bound parameter; FTS text goes through
 *   `sanitizeFtsQuery` which wraps each surviving token in double quotes, so FTS5
 *   NEVER sees raw syntax characters (`-`, `.`, `+`, `/`, `*`, `:`, `"`...).
 * - Bindings are strictly `string | number | bigint | Uint8Array | null`:
 *   booleans are converted to `1 | 0` integers and `undefined` to `null`.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { CatalogError } from './errors.js';
import {
  DEFAULT_GOLDEN_CATALOG_PATH,
  loadGoldenCatalog,
  type GoldenCatalog,
  type GoldenPartEntry,
} from './catalog.js';
import { classifyOrigin, inferFeaturesFromText } from './preferences.js';
import {
  parseCapacitanceFarads,
  parseDeviceDescriptionSpecs,
  parseResistanceOhms,
} from './units-parser.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PartSource = 'cdfer' | 'golden' | 'cdfer+golden';
export type PartMounting = 'through_hole' | 'smd' | null;
export type PartGender = 'male' | 'female' | null;
export type ParametricPartOrigin = 'domestic' | 'international' | 'unknown' | null;

/** One normalized row of the CDFER `jlcpcb-components-basic-preferred.csv`. */
export interface CdferCsvRow {
  lcsc: string;
  fetchedAt: string;
  present: string;
  syncSeen: string;
  category: string;
  subcategory: string;
  mfr: string;
  package: string;
  joints: string;
  manufacturer: string;
  libraryType: string;
  preferred: string;
  lastOnStock: string;
  description: string;
  datasheet: string;
  stock: string;
  price: string;
  attributes: string;
  rohs: string;
  eccn: string;
  assembly: string;
  assemblyProcess: string;
  assemblyMode: string;
  websiteComponentId: string;
  attrition: string;
  basic: string;
  minOrderQty: string;
  attritionQty: string;
}

/** CDFER header name (lowercased) -> CdferCsvRow field. */
const CDFER_HEADER_FIELDS: Record<string, string> = {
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

/** Raw (pre-normalization) row: every known field present, missing columns ''. */
type RawCdferRow = Record<string, string>;

/** Full row shape used for INSERT/UPDATE statements. */
interface PartsRowInput {
  lcscId: string;
  source: PartSource;
  mpn: string | null;
  manufacturer: string | null;
  category: string | null;
  subcategory: string | null;
  role: string | null;
  roles: string[];
  package: string | null;
  mounting: PartMounting;
  basic: 0 | 1;
  preferred: 0 | 1;
  stock: number | null;
  priceUsd: number | null;
  ohms: number | null;
  farads: number | null;
  henrys: number | null;
  powerW: number | null;
  voltageV: number | null;
  currentA: number | null;
  tolerancePct: number | null;
  pinCount: number | null;
  pitchMm: number | null;
  gender: PartGender;
  origin: ParametricPartOrigin;
  capabilities: string[];
  description: string | null;
  datasheetUrl: string | null;
  dfmRisk: string | null;
  dfmNotes: string | null;
  recommendedEdgeOrientationDeg: Record<string, number> | null;
  rawJson: string | null;
}

export interface ParametricSearchQuery {
  query?: string;
  role?: string;
  category?: string;
  package?: string;
  avoidPackages?: string[];
  mounting?: 'smd' | 'through_hole' | 'any';
  gender?: 'male' | 'female' | 'any';
  origin?: 'domestic' | 'international' | 'any';
  basicOnly?: boolean;
  inStockOnly?: boolean;
  minStock?: number;
  ohms?: number;
  ohmsTolerancePct?: number;
  ohmsMin?: number;
  ohmsMax?: number;
  farads?: number;
  faradsTolerancePct?: number;
  faradsMin?: number;
  faradsMax?: number;
  henrys?: number;
  henrysMin?: number;
  henrysMax?: number;
  minPowerW?: number;
  minVoltageV?: number;
  minCurrentA?: number;
  pinCount?: number;
  pitchMm?: number;
  requiredCapabilities?: string[];
  limit?: number;
}

export interface ParametricPartRecord {
  lcscId: string;
  source: PartSource;
  mpn: string | null;
  manufacturer: string | null;
  category: string | null;
  subcategory: string | null;
  role: string | null;
  roles: string[];
  package: string | null;
  mounting: PartMounting;
  basic: number;
  preferred: number;
  stock: number | null;
  priceUsd: number | null;
  ohms: number | null;
  farads: number | null;
  henrys: number | null;
  powerW: number | null;
  voltageV: number | null;
  currentA: number | null;
  tolerancePct: number | null;
  pinCount: number | null;
  pitchMm: number | null;
  gender: PartGender;
  origin: ParametricPartOrigin;
  capabilities: string[];
  description: string | null;
  datasheetUrl: string | null;
  dfmRisk: string | null;
  dfmNotes: string | null;
  recommendedEdgeOrientationDeg: Record<string, number> | null;
  /** Full serialized GoldenPartEntry when the row carries a Golden overlay. */
  goldenEntry: GoldenPartEntry | null;
}

export interface ParametricDbStats {
  totalParts: number;
  cdferParts: number;
  goldenParts: number;
  basicParts: number;
  preferredParts: number;
  builtAt: string | undefined;
  dbPath: string;
}

export interface BuildFromSourcesOptions {
  dbPath?: string;
  cdferCsvPath?: string;
  goldenCatalogPath?: string;
  goldenCatalog?: GoldenCatalog;
}

// ---------------------------------------------------------------------------
// CSV parsing (RFC-4180)
// ---------------------------------------------------------------------------

/**
 * Normalize an LCSC id: `'18199188'` or `'c18199188'` -> `'C18199188'`.
 * Returns `null` for anything that is not `C` + digits (invalid rows are skipped).
 */
export function normalizeLcscId(raw: string): string | null {
  const s = (raw ?? '').trim();
  if (s === '') return null;
  const normalized = /^\d+$/.test(s) ? `C${s}` : s.toUpperCase();
  return /^C\d+$/.test(normalized) ? normalized : null;
}

/** Split RFC-4180 CSV text into records of raw fields (handles quotes, `""`, CRLF). */
function splitCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? ' ';
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      record.push(field);
      field = '';
      records.push(record);
      record = [];
    } else if (ch === '\n') {
      record.push(field);
      field = '';
      records.push(record);
      record = [];
    } else {
      field += ch;
    }
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

/** Build `field -> column index` from the header row (first occurrence wins). */
function buildHeaderIndex(header: string[]): Map<string, number> {
  const index = new Map<string, number>();
  for (let i = 0; i < header.length; i++) {
    const name = (header[i] ?? '').trim().toLowerCase();
    if (name === '') continue;
    const field = CDFER_HEADER_FIELDS[name];
    if (field === undefined) continue;
    if (!index.has(field)) index.set(field, i);
  }
  return index;
}

/** Map a data row onto the known fields; missing trailing columns stay ''. */
function rawRowFromFields(fields: string[], headerIndex: Map<string, number>): RawCdferRow {
  const raw: RawCdferRow = {};
  for (const field of Object.values(CDFER_HEADER_FIELDS)) {
    raw[field] = '';
  }
  for (const [field, idx] of headerIndex) {
    raw[field] = idx < fields.length ? (fields[idx] ?? '') : '';
  }
  return raw;
}

function isBlankRow(raw: RawCdferRow): boolean {
  for (const value of Object.values(raw)) {
    if (value.trim() !== '') return false;
  }
  return true;
}

/**
 * Parse CDFER CSV text (RFC-4180: quoted fields, embedded commas, escaped `""`,
 * `\r\n` and `\n`). Empty rows are skipped, missing trailing columns are
 * tolerated, and rows whose LCSC id cannot be normalized to `C<digits>` are skipped.
 */
export function parseCdferCsv(csvText: string): CdferCsvRow[] {
  if (typeof csvText !== 'string' || csvText === '') return [];
  const records = splitCsvRecords(csvText);
  if (records.length === 0) return [];
  const headerIndex = buildHeaderIndex(records[0] ?? []);
  if (headerIndex.size === 0) return [];

  const rows: CdferCsvRow[] = [];
  for (let i = 1; i < records.length; i++) {
    const fields = records[i] ?? [];
    const raw = rawRowFromFields(fields, headerIndex);
    if (isBlankRow(raw)) continue;
    const lcsc = normalizeLcscId(raw['lcsc'] ?? '');
    if (lcsc === null) continue;
    rows.push({ ...raw, lcsc } as CdferCsvRow);
  }
  return rows;
}

/** Read + parse a CDFER CSV file; missing files are skipped (returns []). */
function loadCdferCsvRows(csvPath: string): CdferCsvRow[] {
  if (!existsSync(csvPath)) return [];
  let text: string;
  try {
    text = readFileSync(csvPath, 'utf8');
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Failed to read CDFER CSV file "${csvPath}"`,
      { csvPath },
      err,
    );
  }
  return parseCdferCsv(text);
}

// ---------------------------------------------------------------------------
// CDFER value parsing
// ---------------------------------------------------------------------------

/**
 * Parse the lowest-tier unit price out of a CDFER price string such as
 * `'1-49:0.0887,50-149:0.0707,...'` -> `0.0887`. CDFER prices are USD per piece.
 * Malformed strings return `null`.
 */
export function parseLowestTierPriceUsd(priceStr: string): number | null {
  if (typeof priceStr !== 'string' || priceStr.trim() === '') return null;
  for (const segment of priceStr.split(',')) {
    const parts = segment.split(':');
    if (parts.length < 2) continue;
    const pricePart = (parts[parts.length - 1] ?? '').trim();
    const value = Number.parseFloat(pricePart);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  const direct = Number.parseFloat(priceStr.trim());
  if (Number.isFinite(direct) && direct >= 0) return direct;
  return null;
}

/** Parse the `attributes` column: JSON object first, `key: value` text fallback. */
export function parseAttributesToRecord(attributes: string): Record<string, unknown> {
  const text = (attributes ?? '').trim();
  if (text === '') return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Malformed attributes JSON falls back to key:value text parsing.
  }
  const record: Record<string, unknown> = {};
  for (const segment of text.split(/[;\n]/)) {
    const separatorIndex = segment.indexOf(':');
    if (separatorIndex <= 0) continue;
    const key = segment.slice(0, separatorIndex).trim();
    const value = segment.slice(separatorIndex + 1).trim();
    if (key === '') continue;
    record[key] = value;
  }
  return record;
}

/** Parse a bare integer pin count (the CDFER "Number of Pins"/joints value). */
function parsePlainJoints(text: string): number | null {
  const trimmed = (text ?? '').trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1) return null;
  return value;
}

/** Parse the CDFER stock column: integer, or 0 when absent/malformed. */
function parseCdferStock(text: string): number {
  const trimmed = (text ?? '').trim();
  if (trimmed === '') return 0;
  const value = Number.parseInt(trimmed, 10);
  return Number.isFinite(value) ? value : 0;
}

/**
 * Rank a candidate CDFER row against an already-kept duplicate for the same
 * LCSC id: the row with the higher verified `stock` wins; on a stock tie the
 * `basic === '1'` tier flag breaks the tie; otherwise the first-seen row wins.
 */
function cdferRowPreferred(candidate: CdferCsvRow, existing: CdferCsvRow): boolean {
  const candidateStock = parseCdferStock(candidate.stock);
  const existingStock = parseCdferStock(existing.stock);
  if (candidateStock !== existingStock) return candidateStock > existingStock;
  return candidate.basic === '1' && existing.basic !== '1';
}

/**
 * Deduplicate CDFER rows by normalized LCSC id. The upstream CDFER CSV can
 * carry duplicate `lcsc` rows (e.g. 1588 rows for 1562 unique ids); inserting
 * them verbatim would trip `UNIQUE constraint failed: parts.lcsc_id`. When
 * duplicates appear the row with the higher verified `stock` (then `basic`)
 * wins, so the surviving row keeps the best commerce snapshot.
 */
function dedupeCdferRows(rows: CdferCsvRow[]): CdferCsvRow[] {
  const byLcsc = new Map<string, CdferCsvRow>();
  for (const row of rows) {
    const existing = byLcsc.get(row.lcsc);
    if (existing === undefined || cdferRowPreferred(row, existing)) {
      byLcsc.set(row.lcsc, row);
    }
  }
  return [...byLcsc.values()];
}

// ---------------------------------------------------------------------------
// Inference helpers (role / mounting / gender / origin / capabilities)
// ---------------------------------------------------------------------------

const CATEGORY_ROLE_RULES: Array<{ pattern: RegExp; role: string }> = [
  // `i` flag: the CDFER CSV capitalizes categories ('Resistor', 'Capacitor',
  // 'Connector', 'Regulator', ...) so every rule must match regardless of case.
  { pattern: /resist/i, role: 'resistor' },
  { pattern: /capacit/i, role: 'capacitor' },
  { pattern: /induct/i, role: 'inductor' },
  { pattern: /connect/i, role: 'connector' },
  { pattern: /\bled\b/i, role: 'led' },
  { pattern: /switch|button|tact/i, role: 'tactile_switch' },
  { pattern: /oscillat|xtal|crystal/i, role: 'oscillator' },
  { pattern: /relay/i, role: 'relay' },
  { pattern: /transist/i, role: 'transistor' },
  { pattern: /\bdiode\b/i, role: 'diode' },
  { pattern: /\bmosfet\b/i, role: 'mosfet' },
  { pattern: /integrated|\bic\b|chip/i, role: 'ic' },
  { pattern: /regulat|\bldo\b/i, role: 'ldo' },
  { pattern: /converter|canbus|can bus/i, role: 'can_transceiver' },
  { pattern: /485|uart|serial/i, role: 'usb_uart' },
  { pattern: /memory/i, role: 'memory' },
  { pattern: /sensor/i, role: 'sensor' },
];

/** Infer the primary role from rule matches on free text (no first-word fallback). */
function inferRoleFromRules(text: string): string | null {
  if (text.trim() === '') return null;
  const lower = text.toLowerCase();
  for (const rule of CATEGORY_ROLE_RULES) {
    if (rule.pattern.test(lower)) return rule.role;
  }
  return null;
}

/** Infer the primary role from category/subcategory/description free text. */
function inferRoleFromText(text: string): string | null {
  const ruleRole = inferRoleFromRules(text);
  if (ruleRole !== null) return ruleRole;
  if (text.trim() === '') return null;
  const categoryWord = text.toLowerCase().split(/[\s,;（(]/)[0] ?? '';
  return categoryWord !== '' ? categoryWord : null;
}

/** Infer mounting from the assembly column first, then the package name. */
function inferMounting(pkg: string, assembly: string): PartMounting {
  const a = (assembly ?? '').trim();
  if (a !== '') {
    if (/tht|through/i.test(a)) return 'through_hole';
    if (/smt|smd/i.test(a)) return 'smd';
  }
  const p = (pkg ?? '').trim();
  if (p === '') return null;
  if (/^(TH|THROUGH|DIP|PDIP|TO-92|THT|HDR|2\.54MM|A-405|DO-41|DO-27|插件|直插|弯插)/i.test(p)) {
    return 'through_hole';
  }
  return 'smd';
}

/** Infer connector gender from free text (排母/母座/female/socket vs 排针/公头/male). */
function inferGender(text: string): PartGender {
  if (/排母|母座|female|socket|receptacle|jack/i.test(text)) return 'female';
  if (/排针|公头|\bmale\b|pin header|plug/i.test(text)) return 'male';
  return null;
}

/** Capability tags: text-inferred features + snake_case JSON attribute values. */
function inferCapabilities(text: string, attrRecord: Record<string, unknown>): string[] {
  const caps = new Set<string>(inferFeaturesFromText(text));
  for (const value of Object.values(attrRecord)) {
    if (typeof value === 'string' && /^[a-z][a-z0-9_]{2,}$/.test(value)) caps.add(value);
  }
  return [...caps];
}

/** Golden-side capability tags: features + capability-map keys + RF flag. */
function goldenCapabilities(entry: GoldenPartEntry): string[] {
  const caps = new Set<string>();
  for (const feature of entry.features ?? []) caps.add(feature);
  for (const key of Object.keys(entry.capabilities ?? {})) caps.add(key);
  if (entry.requiresExternalRf === true) caps.add('requires_external_rf');
  return [...caps];
}

/** Numeric electrical specs from a Golden entry (specs record + entry-level fields). */
function goldenElectricalNumbers(entry: GoldenPartEntry): {
  ohms: number | null;
  farads: number | null;
  henrys: number | null;
  powerW: number | null;
  voltageV: number | null;
  currentA: number | null;
  tolerancePct: number | null;
  pinCount: number | null;
  pitchMm: number | null;
} {
  const specs = entry.specs ?? {};
  const asNum = (key: string): number | null => {
    const value = specs[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const ohms =
    asNum('ohms') ??
    (typeof specs['ohms'] === 'string'
      ? parseResistanceOhms(specs['ohms'] as string)
      : null) ??
    null;
  const farads =
    asNum('capacitanceF') ??
    (typeof specs['capacitance'] === 'string'
      ? parseCapacitanceFarads(specs['capacitance'] as string)
      : null) ?? null;
  const henrys = asNum('inductanceH');
  const powerW = asNum('powerW') ?? entry.powerW ?? null;
  const voltageV = asNum('voltageV') ?? entry.voltageV ?? null;
  const currentA = asNum('currentA') ?? entry.currentA ?? null;
  const tolerancePct = asNum('tolerancePct');
  const pinCount = asNum('pins');
  const pitchMm = asNum('pitchMm');
  return { ohms, farads, henrys, powerW, voltageV, currentA, tolerancePct, pinCount, pitchMm };
}

/** Build the parts-row payload for one CDFER CSV row. */
function buildCdferPartRecord(row: CdferCsvRow): PartsRowInput {
  const attrRecord = parseAttributesToRecord(row.attributes);
  const haystack = [row.description, row.category, row.subcategory, row.mfr, row.package]
    .filter((v) => v.trim() !== '')
    .join(' ');
  // CDFER categories are capitalized ('Resistor', 'Capacitor', 'Connector', ...):
  // infer the role from category + subcategory FIRST so the structured role
  // column always carries the canonical role, and only fall back to the free-text
  // haystack (description / mfr / package) when the category yields no rule match.
  const categoryText = [row.category, row.subcategory]
    .filter((v) => v.trim() !== '')
    .join(' ');
  const specs = parseDeviceDescriptionSpecs(row.description, attrRecord);
  const joints = parsePlainJoints(row.joints);
  const manufacturer = row.manufacturer.trim() !== '' ? row.manufacturer.trim() : row.mfr.trim();
  const datasheet =
    row.datasheet.trim() !== '' && /^https?:\/\//i.test(row.datasheet.trim())
      ? row.datasheet.trim()
      : null;
  const role = inferRoleFromRules(categoryText) ?? inferRoleFromText(haystack);
  return {
    lcscId: row.lcsc,
    source: 'cdfer',
    mpn: null,
    manufacturer: manufacturer !== '' ? manufacturer : null,
    category: row.category.trim() !== '' ? row.category.trim() : null,
    subcategory: row.subcategory.trim() !== '' ? row.subcategory.trim() : null,
    role,
    roles: role === null ? [] : [role],
    package: row.package.trim() !== '' ? row.package.trim() : null,
    mounting: inferMounting(row.package, row.assembly),
    basic: row.basic === '1' || /basic/i.test(row.libraryType) ? 1 : 0,
    preferred: row.preferred === '1' ? 1 : 0,
    stock: parseCdferStock(row.stock),
    priceUsd: parseLowestTierPriceUsd(row.price),
    ohms: specs.ohms ?? null,
    farads: specs.capacitanceF ?? null,
    henrys: specs.inductanceH ?? null,
    powerW: specs.powerW ?? null,
    voltageV: specs.voltageV ?? null,
    currentA: specs.currentA ?? null,
    tolerancePct: specs.tolerancePct ?? null,
    pinCount: joints ?? specs.pins ?? null,
    pitchMm: specs.pitchMm ?? null,
    gender: inferGender(haystack),
    origin: classifyOrigin(manufacturer !== '' ? manufacturer : undefined, haystack),
    capabilities: inferCapabilities(haystack, attrRecord),
    description: row.description.trim() !== '' ? row.description.trim() : null,
    datasheetUrl: datasheet,
    dfmRisk: null,
    dfmNotes: null,
    recommendedEdgeOrientationDeg: null,
    rawJson: JSON.stringify(row),
  };
}

/** Build the parts-row payload for a Golden-only insert (no CDFER commerce data). */
function buildGoldenPartRecord(
  entry: GoldenPartEntry,
  source: PartSource,
  commerce: { stock: number | null; priceUsd: number | null; basic: 0 | 1 },
): PartsRowInput {
  const nums = goldenElectricalNumbers(entry);
  const roles = [...(entry.roles ?? [])];
  const role = roles[0] ?? null;
  const text = [entry.description, entry.value, entry.manufacturer ?? '']
    .filter((v) => v.trim() !== '')
    .join(' ');
  const origin = entry.origin ?? classifyOrigin(entry.manufacturer, text);
  return {
    lcscId: entry.lcscId,
    source,
    mpn: null,
    manufacturer: entry.manufacturer ?? null,
    category: entry.category ?? null,
    subcategory: null,
    role,
    roles,
    package: entry.package,
    mounting: inferMounting(entry.package, ''),
    basic: commerce.basic,
    preferred: 0,
    stock: commerce.stock,
    priceUsd: commerce.priceUsd,
    ohms: nums.ohms,
    farads: nums.farads,
    henrys: nums.henrys,
    powerW: nums.powerW,
    voltageV: nums.voltageV,
    currentA: nums.currentA,
    tolerancePct: nums.tolerancePct,
    pinCount: nums.pinCount,
    pitchMm: nums.pitchMm,
    gender: entry.gender === 'na' ? null : entry.gender ?? null,
    origin,
    capabilities: goldenCapabilities(entry),
    description: entry.description,
    datasheetUrl: null,
    dfmRisk: entry.dfmRisk ?? null,
    dfmNotes: entry.dfmNotes ?? null,
    recommendedEdgeOrientationDeg: entry.recommendedEdgeOrientationDeg ?? null,
    rawJson: JSON.stringify(entry),
  };
}

// ---------------------------------------------------------------------------
// FTS5 query sanitization
// ---------------------------------------------------------------------------

/**
 * Turn a raw user query into a safe FTS5 MATCH expression.
 *
 * FTS delimiters, quotes and operators (`"`, `'`, `*`, `^`, `(`, `)`, `:`, NEAR)
 * are stripped, the remainder is split on everything that is not
 * `[A-Za-z0-9_\u4e00-\u9fff.Ωμ]`, and EVERY surviving token is wrapped in
 * double quotes. Because a quoted phrase accepts any content, FTS5 never sees
 * a bare `-`, `.`, `+`, `/` ... and therefore never throws a syntax error:
 * `'TYPE-C-16P'` -> `"TYPE" "C" "16P"`, `'0.1Ω'` -> `"0.1Ω"`, `'1*4'` -> `"1" "4"`.
 * Returns `''` when nothing searchable survives.
 */
export function sanitizeFtsQuery(raw: string): string {
  if (typeof raw !== 'string' || raw === '') return '';
  const stripped = raw
    .replace(/\bNEAR\b/gi, ' ')
    .replace(/["'^()*:]/g, ' ');
  const tokens = stripped
    .split(/[^a-zA-Z0-9_\u4e00-\u9fff.Ωμ]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && /[\w\u4e00-\u9fff]/.test(t));
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"`).join(' ');
}

// ---------------------------------------------------------------------------
// SQLite schema
// ---------------------------------------------------------------------------

const CREATE_PARTS_TABLE = `
CREATE TABLE parts (
  lcsc_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  mpn TEXT,
  manufacturer TEXT,
  category TEXT,
  subcategory TEXT,
  role TEXT,
  roles_json TEXT NOT NULL DEFAULT '[]',
  package TEXT,
  mounting TEXT,
  basic INTEGER NOT NULL DEFAULT 0,
  preferred INTEGER NOT NULL DEFAULT 0,
  stock INTEGER DEFAULT 0,
  price_usd REAL,
  ohms REAL,
  farads REAL,
  henrys REAL,
  power_w REAL,
  voltage_v REAL,
  current_a REAL,
  tolerance_pct REAL,
  pin_count INTEGER,
  pitch_mm REAL,
  gender TEXT,
  origin TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  description TEXT,
  datasheet_url TEXT,
  dfm_risk TEXT,
  dfm_notes TEXT,
  recommended_edge_orientation_json TEXT,
  raw_json TEXT
)`;

const CREATE_PARTS_FTS = `
CREATE VIRTUAL TABLE parts_fts USING fts5(
  lcsc_id UNINDEXED,
  mpn,
  manufacturer,
  category,
  subcategory,
  role,
  package,
  capabilities,
  description
)`;

const CREATE_META_TABLE = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`;

const CREATE_INDEXES = `
CREATE INDEX idx_parts_role ON parts (role);
CREATE INDEX idx_parts_category ON parts (category);
CREATE INDEX idx_parts_package ON parts (package);
CREATE INDEX idx_parts_mounting ON parts (mounting);
CREATE INDEX idx_parts_ohms ON parts (ohms);
CREATE INDEX idx_parts_farads ON parts (farads);
CREATE INDEX idx_parts_basic_stock ON parts (basic, stock);
`;

const INSERT_PART_SQL = `
INSERT OR REPLACE INTO parts (
  lcsc_id, source, mpn, manufacturer, category, subcategory, role, roles_json,
  package, mounting, basic, preferred, stock, price_usd, ohms, farads, henrys,
  power_w, voltage_v, current_a, tolerance_pct, pin_count, pitch_mm, gender,
  origin, capabilities_json, description, datasheet_url, dfm_risk, dfm_notes,
  recommended_edge_orientation_json, raw_json
) VALUES (
  ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
  ?, ?, ?, ?, ?, ?, ?, ?
)`;

const UPDATE_PART_GOLDEN_SQL = `
UPDATE parts SET
  source = ?, role = ?, roles_json = ?, package = ?, mounting = COALESCE(?, mounting),
  origin = ?, capabilities_json = ?, ohms = COALESCE(?, ohms), farads = COALESCE(?, farads),
  henrys = COALESCE(?, henrys), power_w = COALESCE(?, power_w),
  voltage_v = COALESCE(?, voltage_v), current_a = COALESCE(?, current_a),
  tolerance_pct = COALESCE(?, tolerance_pct), pin_count = COALESCE(?, pin_count),
  pitch_mm = COALESCE(?, pitch_mm), gender = COALESCE(?, gender),
  dfm_risk = COALESCE(?, dfm_risk), dfm_notes = COALESCE(?, dfm_notes),
  recommended_edge_orientation_json = COALESCE(?, recommended_edge_orientation_json),
  manufacturer = ?, category = ?, subcategory = ?, description = ?, raw_json = ?
WHERE lcsc_id = ?`;

const REBUILD_FTS_SQL = `
INSERT INTO parts_fts (
  lcsc_id, mpn, manufacturer, category, subcategory, role, package, capabilities, description
)
SELECT
  lcsc_id, COALESCE(mpn, ''), COALESCE(manufacturer, ''), COALESCE(category, ''),
  COALESCE(subcategory, ''), COALESCE(role, ''), COALESCE(package, ''),
  COALESCE(capabilities_json, ''), COALESCE(description, '')
FROM parts`;

const SELECT_PART_BY_ID_SQL = `SELECT * FROM parts WHERE lcsc_id = ?`;

// ---------------------------------------------------------------------------
// Row conversion helpers
// ---------------------------------------------------------------------------

function sqlText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return null;
}

function sqlNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function sqlInt(value: unknown): number | null {
  const n = sqlNumber(value);
  return n === null ? null : Math.trunc(n);
}

function parseJsonArray(value: unknown): string[] {
  if (typeof value !== 'string' || value === '') return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

function parseJsonObject(value: unknown): Record<string, number> | null {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const out: Record<string, number> = {};
    for (const [key, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

function parseGoldenEntry(value: unknown): GoldenPartEntry | null {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      typeof (parsed as Record<string, unknown>)['partKey'] !== 'string' ||
      typeof (parsed as Record<string, unknown>)['lcscId'] !== 'string'
    ) {
      return null;
    }
    return parsed as GoldenPartEntry;
  } catch {
    return null;
  }
}

function recordFromDbRow(row: Record<string, unknown> | undefined): ParametricPartRecord {
  const r = row ?? {};
  const sourceText = sqlText(r['source']);
  const source =
    sourceText === 'cdfer' || sourceText === 'golden' || sourceText === 'cdfer+golden'
      ? sourceText
      : 'cdfer';
  const hasGolden = source === 'golden' || source === 'cdfer+golden';
  const roles = parseJsonArray(sqlText(r['roles_json']));
  const capabilities = parseJsonArray(sqlText(r['capabilities_json']));
  const goldenRaw = sqlText(r['raw_json']);
  return {
    lcscId: sqlText(r['lcsc_id']) ?? '',
    source,
    mpn: sqlText(r['mpn']),
    manufacturer: sqlText(r['manufacturer']),
    category: sqlText(r['category']),
    subcategory: sqlText(r['subcategory']),
    role: sqlText(r['role']),
    roles,
    package: sqlText(r['package']),
    mounting: (sqlText(r['mounting']) as PartMounting) ?? null,
    basic: sqlInt(r['basic']) ?? 0,
    preferred: sqlInt(r['preferred']) ?? 0,
    stock: sqlInt(r['stock']),
    priceUsd: sqlNumber(r['price_usd']),
    ohms: sqlNumber(r['ohms']),
    farads: sqlNumber(r['farads']),
    henrys: sqlNumber(r['henrys']),
    powerW: sqlNumber(r['power_w']),
    voltageV: sqlNumber(r['voltage_v']),
    currentA: sqlNumber(r['current_a']),
    tolerancePct: sqlNumber(r['tolerance_pct']),
    pinCount: sqlInt(r['pin_count']),
    pitchMm: sqlNumber(r['pitch_mm']),
    gender: (sqlText(r['gender']) as PartGender) ?? null,
    origin: (sqlText(r['origin']) as ParametricPartOrigin) ?? null,
    capabilities,
    description: sqlText(r['description']),
    datasheetUrl: sqlText(r['datasheet_url']),
    dfmRisk: sqlText(r['dfm_risk']),
    dfmNotes: sqlText(r['dfm_notes']),
    recommendedEdgeOrientationDeg: parseJsonObject(sqlText(r['recommended_edge_orientation_json'])),
    goldenEntry: hasGolden ? parseGoldenEntry(goldenRaw) : null,
  };
}

// ---------------------------------------------------------------------------
// ParametricPartsDb
// ---------------------------------------------------------------------------

/** Default tolerance bands for parametric value filters (percent). */
const DEFAULT_OHMS_TOLERANCE_PCT = 5;
const DEFAULT_FARADS_TOLERANCE_PCT = 15;
const HENRYS_TOLERANCE_PCT = 10;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 100;

function clampTolerancePct(pct: number | undefined, fallback: number): number {
  const value = typeof pct === 'number' && Number.isFinite(pct) ? pct : fallback;
  return Math.max(0, Math.min(50, value));
}

function clampSearchLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_SEARCH_LIMIT;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.trunc(limit)));
}

/** Escape `%` and `_` for use inside a SQL LIKE pattern. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (m) => '\\' + m);
}

export class ParametricPartsDb {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private closed = false;

  private constructor(db: DatabaseSync, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
  }

  /** Open an existing database file (optionally read-only). */
  static open(dbPath: string, options?: { readonly?: boolean }): ParametricPartsDb {
    const db = new DatabaseSync(
      dbPath,
      options?.readonly === true ? { readOnly: true } : undefined,
    );
    return new ParametricPartsDb(db, dbPath);
  }

  /**
   * Build the parametric database from source data.
   *
   * - `dbPath` defaults to `':memory:'` so unit tests need zero temp files.
   * - File databases are rebuilt atomically: tables are dropped and recreated
   *   inside a single transaction, so repeated builds are idempotent.
   * - CDFER rows are loaded first; Golden entries are merged on top, keeping
   *   CDFER commerce data while enriching curated metadata.
   * - Duplicate CDFER rows sharing one LCSC id are deduplicated (higher stock,
   *   then basic) before insertion, and `INSERT OR REPLACE` keeps the table
   *   deterministic even if a duplicate ever slips through.
   */
  static buildFromSources(options: BuildFromSourcesOptions = {}): ParametricPartsDb {
    const dbPath = options.dbPath ?? ':memory:';
    if (dbPath !== ':memory:') {
      const parent = dirname(dbPath);
      if (parent !== '' && parent !== '.') mkdirSync(parent, { recursive: true });
    }

    const cdferRows = options.cdferCsvPath
      ? dedupeCdferRows(loadCdferCsvRows(options.cdferCsvPath))
      : [];
    const golden =
      options.goldenCatalog ?? loadGoldenCatalog(options.goldenCatalogPath ?? DEFAULT_GOLDEN_CATALOG_PATH);

    const db = new DatabaseSync(dbPath);
    try {
      db.exec('BEGIN IMMEDIATE');
      db.exec('DROP TABLE IF EXISTS parts_fts');
      db.exec('DROP TABLE IF EXISTS parts');
      db.exec('DROP TABLE IF EXISTS meta');
      db.exec(CREATE_PARTS_TABLE);
      db.exec(CREATE_PARTS_FTS);
      db.exec(CREATE_META_TABLE);
      db.exec(CREATE_INDEXES);

      const insertPart = db.prepare(INSERT_PART_SQL);
      const selectPart = db.prepare(SELECT_PART_BY_ID_SQL);
      const updatePartGolden = db.prepare(UPDATE_PART_GOLDEN_SQL);

      for (const csvRow of cdferRows) {
        insertPart.run(...partsRowParams(buildCdferPartRecord(csvRow)));
      }

      const goldenEntries = golden.parts;
      let goldenOnlyCount = 0;
      for (const entry of goldenEntries) {
        const key = normalizeLcscId(entry.lcscId) ?? entry.lcscId;
        const existing = selectPart.get(key) as Record<string, unknown> | undefined;
        const existingDescription = sqlText((existing ?? {})['description']);
        if (existing !== undefined) {
          updatePartGolden.run(
            ...goldenOverlayParams(entry, key, existingDescription),
          );
          continue;
        }
        insertPart.run(
          ...partsRowParams(
            buildGoldenPartRecord(entry, 'golden', {
              stock: null,
              priceUsd: null,
              basic: entry.jlcTierHint === 'basic' ? 1 : 0,
            }),
          ),
        );
        goldenOnlyCount += 1;
      }

      db.exec('DELETE FROM parts_fts');
      db.exec(REBUILD_FTS_SQL);

      const metaUp = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
      metaUp.run('built_at', new Date().toISOString());
      metaUp.run('schema_version', '1');
      metaUp.run('cdfer_csv_path', options.cdferCsvPath ?? '');
      metaUp.run('golden_catalog_path', options.goldenCatalogPath ?? DEFAULT_GOLDEN_CATALOG_PATH);
      metaUp.run('cdfer_rows', String(cdferRows.length));
      // Deduplicated row count actually inserted (unique LCSC ids from the CSV).
      metaUp.run('golden_only_rows', String(goldenOnlyCount));

      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Transaction already gone; nothing to roll back.
      }
      db.close();
      throw err;
    }
    return new ParametricPartsDb(db, dbPath);
  }

  /** Parametric search with safe FTS5 text matching + structured SQL filters. */
  search(q: ParametricSearchQuery): ParametricPartRecord[] {
    this.assertOpen();
    const where: string[] = [];
    const params: Array<string | number | null> = [];

    const ftsQuery = sanitizeFtsQuery(q.query ?? '');
    if (ftsQuery !== '') {
      where.push('p.lcsc_id IN (SELECT lcsc_id FROM parts_fts WHERE parts_fts MATCH ?)');
      params.push(ftsQuery);
    }
    if (q.role !== undefined && q.role.trim() !== '') {
      // Golden-overlay parts carry multiple roles in JSON (e.g.
      // `["resistor_0r1", "resistor"]`): match the primary role column OR any
      // listed role, case-insensitively, so `role: 'resistor'` still finds them.
      const role = q.role.trim();
      where.push(
        "(LOWER(TRIM(p.role)) = LOWER(TRIM(?)) OR LOWER(p.roles_json) LIKE ? ESCAPE '\\')",
      );
      params.push(role, `%"${escapeLike(role.toLowerCase())}"%`);
    }
    if (q.category !== undefined && q.category.trim() !== '') {
      // CDFER stores capitalized categories ('Resistor') while callers often
      // pass lowercase ones ('resistor'): compare case-insensitively.
      where.push('LOWER(TRIM(p.category)) = LOWER(TRIM(?))');
      params.push(q.category.trim());
    }
    if (q.package !== undefined && q.package.trim() !== '') {
      where.push('LOWER(TRIM(p.package)) = LOWER(TRIM(?))');
      params.push(q.package.trim());
    }
    if (q.avoidPackages !== undefined && q.avoidPackages.length > 0) {
      const avoided = q.avoidPackages
        .map((pkg) => (typeof pkg === 'string' ? pkg.trim() : ''))
        .filter((pkg) => pkg !== '');
      if (avoided.length > 0) {
        const marks = avoided.map(() => '?').join(', ');
        where.push(`LOWER(TRIM(p.package)) NOT IN (${marks})`);
        for (const pkg of avoided) params.push(pkg);
      }
    }
    if (q.mounting !== undefined && q.mounting !== 'any') {
      where.push('p.mounting = ?');
      params.push(q.mounting);
    }
    if (q.gender !== undefined && q.gender !== 'any') {
      where.push('p.gender = ?');
      params.push(q.gender);
    }
    if (q.origin !== undefined && q.origin !== 'any') {
      where.push('p.origin = ?');
      params.push(q.origin);
    }
    if (q.basicOnly === true) {
      where.push('p.basic = 1');
    }
    if (q.inStockOnly === true) {
      where.push("(p.stock > 0 OR p.source = 'golden')");
    }
    if (typeof q.minStock === 'number' && Number.isFinite(q.minStock)) {
      where.push('p.stock >= ?');
      params.push(q.minStock);
    }

    applyValueBand(where, params, 'p.ohms', {
      value: q.ohms,
      tolerancePct: clampTolerancePct(q.ohmsTolerancePct, DEFAULT_OHMS_TOLERANCE_PCT),
      min: q.ohmsMin,
      max: q.ohmsMax,
    });
    applyValueBand(where, params, 'p.farads', {
      value: q.farads,
      tolerancePct: clampTolerancePct(q.faradsTolerancePct, DEFAULT_FARADS_TOLERANCE_PCT),
      min: q.faradsMin,
      max: q.faradsMax,
    });
    applyValueBand(where, params, 'p.henrys', {
      value: q.henrys,
      tolerancePct: HENRYS_TOLERANCE_PCT,
      min: q.henrysMin,
      max: q.henrysMax,
    });

    if (typeof q.minPowerW === 'number' && Number.isFinite(q.minPowerW)) {
      where.push('p.power_w >= ?');
      params.push(q.minPowerW);
    }
    if (typeof q.minVoltageV === 'number' && Number.isFinite(q.minVoltageV)) {
      where.push('p.voltage_v >= ?');
      params.push(q.minVoltageV);
    }
    if (typeof q.minCurrentA === 'number' && Number.isFinite(q.minCurrentA)) {
      where.push('p.current_a >= ?');
      params.push(q.minCurrentA);
    }
    if (typeof q.pinCount === 'number' && Number.isFinite(q.pinCount)) {
      where.push('p.pin_count = ?');
      params.push(Math.trunc(q.pinCount));
    }
    if (typeof q.pitchMm === 'number' && Number.isFinite(q.pitchMm)) {
      where.push('p.pitch_mm = ?');
      params.push(q.pitchMm);
    }
    if (q.requiredCapabilities !== undefined && q.requiredCapabilities.length > 0) {
      for (const cap of q.requiredCapabilities) {
        if (typeof cap !== 'string' || cap.trim() === '') continue;
        where.push("p.capabilities_json LIKE ? ESCAPE '\\'");
        params.push(`%${escapeLike(cap.trim())}%`);
      }
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const limit = clampSearchLimit(q.limit);
    const sql = `
SELECT p.*
FROM parts p
${whereSql}
ORDER BY
  p.basic DESC,
  p.preferred DESC,
  p.stock IS NULL ASC,
  p.stock DESC,
  p.price_usd IS NULL ASC,
  p.price_usd ASC,
  p.lcsc_id ASC
LIMIT ?`;
    params.push(limit);
    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...params) as Array<Record<string, unknown>>;
    return rows.map((row) => recordFromDbRow(row));
  }

  /** Fetch one part by LCSC id (normalized input tolerated). */
  getByLcscId(lcscId: string): ParametricPartRecord | null {
    this.assertOpen();
    const key = normalizeLcscId(lcscId) ?? (lcscId ?? '').trim();
    if (key === '') return null;
    const stmt = this.db.prepare(SELECT_PART_BY_ID_SQL);
    const row = stmt.get(key) as Record<string, unknown> | undefined;
    return row === undefined ? null : recordFromDbRow(row);
  }

  /** Build/usage statistics for the database. */
  getStats(): ParametricDbStats {
    this.assertOpen();
    const count = (whereSql: string, params: Array<string | number | null>): number => {
      const sql = whereSql === '' ? 'SELECT COUNT(*) AS total FROM parts' : whereSql;
      const stmt = this.db.prepare(sql);
      const row = stmt.get(...params) as Record<string, unknown> | undefined;
      return sqlNumber((row ?? {})['total']) ?? 0;
    };
    const total = count('', []);
    const cdferParts = count(
      "SELECT COUNT(*) AS total FROM parts WHERE source IN ('cdfer', 'cdfer+golden')",
      [],
    );
    const goldenParts = count(
      "SELECT COUNT(*) AS total FROM parts WHERE source IN ('golden', 'cdfer+golden')",
      [],
    );
    const basicParts = count('SELECT COUNT(*) AS total FROM parts WHERE basic = 1', []);
    const preferredParts = count('SELECT COUNT(*) AS total FROM parts WHERE preferred = 1', []);
    const metaStmt = this.db.prepare('SELECT value FROM meta WHERE key = ?');
    const builtRow = metaStmt.get('built_at') as Record<string, unknown> | undefined;
    const builtAt = sqlText((builtRow ?? {})['value']) ?? undefined;
    return {
      totalParts: total,
      cdferParts,
      goldenParts,
      basicParts,
      preferredParts,
      builtAt,
      dbPath: this.dbPath,
    };
  }

  /** Close the database; idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('ParametricPartsDb is closed');
    }
  }
}

/** SQL params for a full INSERT of a parts row. */
function partsRowParams(input: PartsRowInput): Array<string | number | null> {
  return [
    input.lcscId,
    input.source,
    input.mpn,
    input.manufacturer,
    input.category,
    input.subcategory,
    input.role,
    JSON.stringify(input.roles),
    input.package,
    input.mounting,
    input.basic,
    input.preferred,
    input.stock,
    input.priceUsd,
    input.ohms,
    input.farads,
    input.henrys,
    input.powerW,
    input.voltageV,
    input.currentA,
    input.tolerancePct,
    input.pinCount,
    input.pitchMm,
    input.gender,
    input.origin,
    JSON.stringify(input.capabilities),
    input.description,
    input.datasheetUrl,
    input.dfmRisk,
    input.dfmNotes,
    input.recommendedEdgeOrientationDeg === null ? null : JSON.stringify(input.recommendedEdgeOrientationDeg),
    input.rawJson,
  ];
}

/** Params for the Golden-overlay UPDATE (keeps CDFER commerce columns intact). */
function goldenOverlayParams(
  entry: GoldenPartEntry,
  key: string,
  existingDescription: string | null,
): Array<string | number | null> {
  const nums = goldenElectricalNumbers(entry);
  const roles = [...(entry.roles ?? [])];
  const caps = goldenCapabilities(entry);
  const recommended = entry.recommendedEdgeOrientationDeg;
  // Keep BOTH the Golden English description AND the CDFER text tokens
  // (e.g. "0.1Ω", "100mΩ", Chinese datasheet attributes) searchable in
  // parts_fts: concatenate when they differ instead of overwriting.
  const entryDescription = entry.description ?? null;
  const mergedDescription =
    entryDescription !== null &&
    existingDescription !== null &&
    entryDescription !== existingDescription &&
    !existingDescription.includes(entryDescription)
      ? `${entryDescription}; ${existingDescription}`
      : entryDescription || existingDescription || null;
  return [
    'cdfer+golden',
    roles[0] ?? null,
    JSON.stringify(roles),
    entry.package,
    inferMounting(entry.package, ''),
    entry.origin ?? classifyOrigin(entry.manufacturer, entry.description),
    JSON.stringify(caps),
    nums.ohms,
    nums.farads,
    nums.henrys,
    nums.powerW,
    nums.voltageV,
    nums.currentA,
    nums.tolerancePct,
    nums.pinCount,
    nums.pitchMm,
    entry.gender === 'na' ? null : entry.gender ?? null,
    entry.dfmRisk ?? null,
    entry.dfmNotes ?? null,
    recommended === undefined ? null : JSON.stringify(recommended),
    entry.manufacturer ?? null,
    entry.category ?? null,
    null,
    mergedDescription,
    JSON.stringify(entry),
    key,
  ];
}

/**
 * Apply an exact +/- tolerance band (`value * (1 ± tol)`) or explicit min/max
 * bounds to one REAL column. Explicit min/max always win over the band.
 */
function applyValueBand(
  where: string[],
  params: Array<string | number | null>,
  column: string,
  band: {
    value: number | undefined;
    tolerancePct: number;
    min: number | undefined;
    max: number | undefined;
  },
): void {
  if (typeof band.min === 'number' && Number.isFinite(band.min)) {
    where.push(`${column} >= ?`);
    params.push(band.min);
  }
  if (typeof band.max === 'number' && Number.isFinite(band.max)) {
    where.push(`${column} <= ?`);
    params.push(band.max);
  }
  if (typeof band.value === 'number' && Number.isFinite(band.value)) {
    if (
      (typeof band.min === 'number' && Number.isFinite(band.min)) &&
      (typeof band.max === 'number' && Number.isFinite(band.max))
    ) {
      return; // explicit bounds already applied
    }
    const tolerance = Math.max(0, Math.min(0.5, band.tolerancePct / 100));
    const lo = band.value * (1 - tolerance);
    const hi = band.value * (1 + tolerance);
    where.push(`${column} BETWEEN ? AND ?`);
    params.push(lo, hi);
  }
}

/** Resolve the default on-disk database path (env override -> .jlc-cache fallback). */
export function resolveDefaultParametricDbPath(cwd?: string): string | undefined {
  const envPath = process.env.JLC_PARTS_DB_PATH;
  if (typeof envPath === 'string' && envPath.trim() !== '') {
    return envPath.trim();
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, '..', '..', '..');
  const candidates = [
    cwd !== undefined && cwd !== '' ? resolve(cwd, '.jlc-cache', 'parts-parametric.sqlite3') : '',
    resolve(repoRoot, '.jlc-cache', 'parts-parametric.sqlite3'),
  ];
  for (const candidate of candidates) {
    if (candidate !== '' && existsSync(candidate)) return candidate;
  }
  return undefined;
}
