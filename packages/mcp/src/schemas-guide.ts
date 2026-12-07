/**
 * WP4 read-only schema discovery guide powering `wish_get_schema`.
 *
 * Pure, side-effect-free documentation of the exact Zod schemas behind the
 * hardware-wish IRs (`@jlc/ir`) plus a live summary of the Golden Catalog
 * (`packages/catalog/data/golden-basic-parts.json`). Never mutates workflow
 * state, never opens a bridge, and never writes to stdout (the MCP stdio
 * transport owns `stdout`).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BomPreferencesSchema,
  CircuitIRSchema,
  HardwareSpecSchema,
  PcbIRSchema,
  sha256CanonicalJson,
  WishInputSchema,
} from '@jlc/ir';

export const MCP_SCHEMA_GUIDE_VERSION = '1.0.0' as const;

export type SchemaTarget =
  | 'all'
  | 'wish'
  | 'spec'
  | 'bomPreferences'
  | 'circuit'
  | 'pcb'
  | 'bomCatalog';

export const SCHEMA_TARGETS = [
  'all',
  'wish',
  'spec',
  'bomPreferences',
  'circuit',
  'pcb',
  'bomCatalog',
] as const;

export interface SchemaGuideOptions {
  /** Restrict the guide to one schema section (default `'all'`). */
  target?: SchemaTarget;
  /** Include minimal valid examples (default `true`). */
  includeExamples?: boolean;
  /**
   * Include the compact Golden Catalog part index on `guide.bomCatalog`
   * (default `false` so existing calls keep compact payloads). Only honored
   * when `target` includes `'bomCatalog'`.
   */
  includeParts?: boolean;
  /** Explicit Golden Catalog JSON path (defaults to repo/package resolution). */
  catalogPath?: string;
}

export interface SchemaFieldDoc {
  name: string;
  type: string;
  required: boolean;
  description: string;
  default?: string;
  values?: readonly string[];
}

export interface GuardrailDoc {
  code: string;
  severity: 'error' | 'warning';
  field: string;
  rule: string;
}

export interface SchemaDoc {
  description: string;
  fields: readonly SchemaFieldDoc[];
  nested?: Readonly<Record<string, SchemaDoc>>;
  guardrails?: readonly GuardrailDoc[];
  notes?: readonly string[];
  example?: Record<string, unknown>;
  exampleValid?: boolean;
}

export interface BlePartSummary {
  partKey: string;
  lcscId: string;
  origin: string;
  package: string;
  formFactor?: string;
  requiresExternalRf: boolean;
  features: readonly string[];
}

/**
 * One compact Golden Catalog index item surfaced on `guide.bomCatalog.parts`
 * when `includeParts: true` — enough for an agent to inspect the curated
 * Golden Catalog without hunting on disk.
 */
export interface GoldenPartIndexItem {
  partKey: string;
  lcscId: string;
  roles: readonly string[];
  value: string;
  package: string;
  jlcTierHint: 'basic' | 'extended';
  origin: string;
  solderability?: 'easy' | 'medium' | 'hard';
  /** Connector gender classification when present. */
  gender?: string;
  /** DFM risk classification when present. */
  dfmRisk?: 'low' | 'medium' | 'high';
  /** Human-readable DFM guidance when present. */
  dfmNotes?: string;
  /** Capability map keys (values are string | number | boolean). */
  capabilities?: Readonly<Record<string, string | number | boolean>>;
}

export interface BomCatalogStats {
  /** Whether the Golden Catalog JSON file could be resolved from disk. */
  available: boolean;
  source: 'resolved' | 'fallback';
  schemaVersion?: string;
  updatedAt?: string;
  partCount: number;
  categories: Readonly<Record<string, number>>;
  roles: Readonly<Record<string, number>>;
  originCounts: Readonly<Record<string, number>>;
  bleParts: readonly BlePartSummary[];
  packages: Readonly<Record<string, number>>;
  note?: string;
}

export interface SchemaGuide {
  schemaVersion: string;
  generatedBy: string;
  target: SchemaTarget;
  targets: readonly SchemaTarget[];
  wish?: SchemaDoc;
  spec?: SchemaDoc;
  bomPreferences?: SchemaDoc;
  circuit?: SchemaDoc;
  pcb?: SchemaDoc;
  bomCatalog?: BomCatalogStats & {
    entrySchema: readonly SchemaFieldDoc[];
    /**
     * Compact Golden Catalog part index; only populated when
     * `includeParts: true` and `target` includes `'bomCatalog'`.
     */
    parts?: readonly GoldenPartIndexItem[];
  };
}

const GOLDEN_CATALOG_FILE_NAME = 'golden-basic-parts.json';

/** Candidate on-disk locations of the Golden Catalog JSON (first hit wins). */
function candidateCatalogPaths(catalogPath?: string): string[] {
  const paths: string[] = [];
  if (catalogPath !== undefined && catalogPath.trim().length > 0) {
    paths.push(resolve(catalogPath));
  }
  const here = dirname(fileURLToPath(import.meta.url));
  // Source layout:  packages/mcp/src/schemas-guide.ts
  paths.push(resolve(here, '..', '..', 'catalog', 'data', GOLDEN_CATALOG_FILE_NAME));
  // Compiled layout: packages/mcp/dist/schemas-guide.js
  paths.push(resolve(here, '..', '..', '..', 'catalog', 'data', GOLDEN_CATALOG_FILE_NAME));
  // Repo-rooted runs (e.g. vitest executed from the repository root)
  paths.push(
    resolve(process.cwd(), 'packages', 'catalog', 'data', GOLDEN_CATALOG_FILE_NAME),
  );
  return [...new Set(paths)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pushCount(bucket: Record<string, number>, key: string): void {
  const safeKey = key.length > 0 ? key : '<none>';
  bucket[safeKey] = (bucket[safeKey] ?? 0) + 1;
}

/**
 * Read the first resolvable Golden Catalog JSON file as a plain record.
 * Non-throwing: returns `undefined` when no candidate path hits.
 */
function loadGoldenCatalogRecord(catalogPath?: string): Record<string, unknown> | undefined {
  for (const path of candidateCatalogPaths(catalogPath)) {
    try {
      if (!existsSync(path) || !statSync(path).isFile()) {
        continue;
      }
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (isRecord(parsed) && Array.isArray(parsed.parts)) {
        return parsed;
      }
    } catch {
      // Try the next candidate path; never throw out of a read-only guide.
    }
  }
  return undefined;
}

/**
 * Compact Golden Catalog part index for `wish_get_schema(includeParts: true)`.
 * Non-throwing: returns an empty index when the catalog cannot be resolved.
 */
function readGoldenPartIndex(catalogPath?: string): readonly GoldenPartIndexItem[] {
  const record = loadGoldenCatalogRecord(catalogPath);
  if (record === undefined) {
    return [];
  }
  const rawParts = Array.isArray(record.parts) ? record.parts : [];
  const items: GoldenPartIndexItem[] = [];
  for (const raw of rawParts) {
    if (!isRecord(raw)) {
      continue;
    }
    const partKey = typeof raw.partKey === 'string' ? raw.partKey : '';
    const lcscId = typeof raw.lcscId === 'string' ? raw.lcscId : '';
    if (partKey.length === 0 || lcscId.length === 0) {
      continue;
    }
    const roles = Array.isArray(raw.roles)
      ? raw.roles.filter((role): role is string => typeof role === 'string')
      : [];
    const capabilities: Record<string, string | number | boolean> = {};
    if (isRecord(raw.capabilities)) {
      for (const [key, value] of Object.entries(raw.capabilities)) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          capabilities[key] = value;
        }
      }
    }
    items.push({
      partKey,
      lcscId,
      roles,
      value: typeof raw.value === 'string' ? raw.value : '',
      package: typeof raw.package === 'string' ? raw.package : '',
      jlcTierHint: raw.jlcTierHint === 'basic' || raw.jlcTierHint === 'extended'
        ? raw.jlcTierHint
        : 'basic',
      origin:
        typeof raw.origin === 'string' && raw.origin.length > 0 ? raw.origin : 'unknown',
      ...(raw.solderability === 'easy' ||
      raw.solderability === 'medium' ||
      raw.solderability === 'hard'
        ? { solderability: raw.solderability }
        : {}),
      ...(typeof raw.gender === 'string' && raw.gender.length > 0
        ? { gender: raw.gender }
        : {}),
      ...(raw.dfmRisk === 'low' || raw.dfmRisk === 'medium' || raw.dfmRisk === 'high'
        ? { dfmRisk: raw.dfmRisk }
        : {}),
      ...(typeof raw.dfmNotes === 'string' && raw.dfmNotes.length > 0
        ? { dfmNotes: raw.dfmNotes }
        : {}),
      ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    });
  }
  return items;
}

/** Non-throwing Golden Catalog summary; falls back to a static empty summary. */
function readBomCatalogStats(catalogPath?: string): BomCatalogStats {
  const record = loadGoldenCatalogRecord(catalogPath);
  if (record === undefined) {
    return {
      available: false,
      source: 'fallback',
      partCount: 0,
      categories: {},
      roles: {},
      originCounts: { domestic: 0, international: 0, unknown: 0 },
      bleParts: [],
      packages: {},
      note: `Golden Catalog file "${GOLDEN_CATALOG_FILE_NAME}" could not be resolved from disk; only static schema documentation is available. Pass catalogPath to point at an explicit JSON file.`,
    };
  }
  const rawParts = Array.isArray(record.parts) ? record.parts : [];
  const categories: Record<string, number> = {};
  const roles: Record<string, number> = {};
  const originCounts: Record<string, number> = {
    domestic: 0,
    international: 0,
    unknown: 0,
  };
  const packages: Record<string, number> = {};
  const bleParts: BlePartSummary[] = [];

  for (const part of rawParts) {
    if (!isRecord(part)) {
      continue;
    }
    pushCount(categories, typeof part.category === 'string' ? part.category : '');
    const partRoles = Array.isArray(part.roles) ? part.roles : [];
    for (const role of partRoles) {
      if (typeof role === 'string') {
        pushCount(roles, role);
      }
    }
    const origin = typeof part.origin === 'string' ? part.origin : 'unknown';
    originCounts[origin] = (originCounts[origin] ?? 0) + 1;
    const packageName = typeof part.package === 'string' ? part.package : '<none>';
    pushCount(packages, packageName);
    const features = Array.isArray(part.features) ? part.features : [];
    const isBle = features.some(
      (f) => f === 'ble' || f === 'bluetooth' || f === 'wifi',
    );
    if (isBle) {
      bleParts.push({
        partKey: typeof part.partKey === 'string' ? part.partKey : '',
        lcscId: typeof part.lcscId === 'string' ? part.lcscId : '',
        origin,
        package: packageName,
        ...(typeof part.formFactor === 'string' ? { formFactor: part.formFactor } : {}),
        requiresExternalRf: part.requiresExternalRf === true,
        features: features.filter((f): f is string => typeof f === 'string'),
      });
    }
  }

  return {
    available: true,
    source: 'resolved',
    ...(typeof record.schemaVersion === 'string'
      ? { schemaVersion: record.schemaVersion }
      : {}),
    ...(typeof record.updatedAt === 'string' ? { updatedAt: record.updatedAt } : {}),
    partCount: rawParts.length,
    categories,
    roles,
    originCounts,
    bleParts,
    packages,
  };
}

const V1_GUARDRAILS: readonly GuardrailDoc[] = [
  {
    code: 'G001',
    severity: 'error',
    field: 'board.layers',
    rule: 'V1 supports exactly 2-layer boards',
  },
  {
    code: 'G002',
    severity: 'error',
    field: 'estimatedComponentCount',
    rule: 'Total components <= 40 (estimatedComponentCount and BOM requirement sum)',
  },
  {
    code: 'G003',
    severity: 'error',
    field: 'isAcMains',
    rule: 'AC mains and high-voltage isolation designs are forbidden',
  },
  {
    code: 'G004',
    severity: 'error',
    field: 'maxVoltageV',
    rule: 'Operating voltage <= 48V DC (spec.maxVoltageV and every power rail)',
  },
  {
    code: 'G005',
    severity: 'error',
    field: 'featureTags',
    rule:
      'Forbidden feature tags are hard-blocked: ac_mains, high_voltage_isolation, rf_antenna, bga, high_speed_length_match, impedance_controlled_diff_pair. Bare rf_antenna auto-layout tuning is out of V1 scope; BLE/WiFi wishes default to pre-certified onboard-antenna modules (see rfPolicy below).',
  },
  {
    code: 'G006',
    severity: 'error',
    field: 'board',
    rule: 'Board dimensions must stay within 10-150 mm (width and height)',
  },
  {
    code: 'G007',
    severity: 'error',
    field: 'manufacturing',
    rule:
      'JLC 2-layer minimums: minTraceMil >= 5, minClearanceMil >= 5, minDrillMil >= 12, minAnnularRingMil >= 4, copperToEdgeMil >= 12',
  },
  {
    code: 'G008',
    severity: 'error',
    field: 'powerRails',
    rule: 'At least one power rail must be a ground rail (source="ground")',
  },
  {
    code: 'W001',
    severity: 'warning',
    field: 'bomRequirements',
    rule: 'bomRequirements total count should match estimatedComponentCount',
  },
];

const RF_POLICY_NOTES: readonly string[] = [
  'G005 keeps bare rf_antenna / external-antenna designs out of V1 auto-layout scope: pinning rf_antenna in featureTags fails spec validation outright.',
  'When a wish involves BLE/WiFi and bomPreferences.allowBareRfChip is not true, pre-certified onboard-antenna modules are preferred and score highest: ESP32-C3-MINI-1 (LCSC C2935306), ESP32-C3-WROOM-02 (LCSC C2980301), ESP32-S3-WROOM-1 (LCSC C2913199) — module MPN variants include ESP32-C3-MINI-1-H4, ESP32-C3-WROOM-02D-N4, and ESP32-S3-WROOM-1-N16.',
  'Bare BLE SoCs (ESP32-C3FH4 LCSC C2858491, CH582F LCSC C3001175, CH592F LCSC C39831287) are only eligible when allowBareRfChip is explicitly true, and every such candidate carries an explicit external RF matching / antenna clearance warning plus a G005 fence note.',
];

const WISH_DOC: SchemaDoc = {
  description:
    'wish.yaml — the natural-language origin of the workflow (WishInputSchema from @jlc/ir).',
  fields: [
    {
      name: 'schemaVersion',
      type: "literal '1.0.0'",
      required: false,
      description: 'IR schema version',
      default: '1.0.0',
    },
    {
      name: 'projectName',
      type: 'string matching ^[a-zA-Z0-9-]+$',
      required: true,
      description: 'Stable project identifier used across every IR artifact',
    },
    {
      name: 'title',
      type: 'string (min 1)',
      required: true,
      description: 'Human-readable wish title',
    },
    {
      name: 'prompt',
      type: 'string (min 1)',
      required: true,
      description:
        'Natural-language wish; free-form Chinese/English text drives BOM needs analysis',
    },
    {
      name: 'constraints',
      type: 'string[]',
      required: false,
      description: 'Extra hard constraints spelled out by the customer',
      default: '[]',
    },
    {
      name: 'targetApps',
      type: 'string[]',
      required: false,
      description: 'Target application contexts (desktop, gadget, ...)',
      default: '[]',
    },
    {
      name: 'notes',
      type: 'string',
      required: false,
      description: 'Optional free-form notes',
    },
  ],
};

const BOARD_DOC: SchemaDoc = {
  description: 'spec.board (BoardMechanicsSchema)',
  fields: [
    { name: 'layers', type: 'int > 0 (V1: exactly 2)', required: true, description: 'Copper layers' },
    { name: 'widthMm', type: 'number > 0', required: true, description: 'Board width in mm (V1: 10-150)' },
    { name: 'heightMm', type: 'number > 0', required: true, description: 'Board height in mm (V1: 10-150)' },
    { name: 'cornerRadiusMm', type: 'number >= 0', required: false, description: 'Corner rounding radius in mm', default: '1' },
    {
      name: 'mountingHoles',
      type: 'array of { xMm, yMm, drillMm > 0 }',
      required: false,
      description: 'Mounting hole positions (mm) and drill sizes',
      default: '[]',
    },
  ],
};

const MANUFACTURING_DOC: SchemaDoc = {
  description: 'spec.manufacturing (ManufacturingRulesSchema)',
  fields: [
    { name: 'fab', type: 'string', required: false, description: 'Fabrication profile', default: 'jlc_standard_2layer' },
    { name: 'minTraceMil', type: 'number > 0', required: false, description: 'Minimum trace width (mil)', default: '6' },
    { name: 'minClearanceMil', type: 'number > 0', required: false, description: 'Minimum clearance (mil)', default: '6' },
    { name: 'minDrillMil', type: 'number > 0', required: false, description: 'Minimum drill size (mil)', default: '12' },
    { name: 'minAnnularRingMil', type: 'number > 0', required: false, description: 'Minimum annular ring (mil)', default: '4' },
    { name: 'copperToEdgeMil', type: 'number > 0', required: false, description: 'Copper-to-board-edge spacing (mil)', default: '12' },
  ],
};

const POWER_RAIL_DOC: SchemaDoc = {
  description: 'spec.powerRails[] (PowerRailSchema, min 1 entry)',
  fields: [
    { name: 'name', type: 'string without whitespace', required: true, description: 'Rail / net name' },
    { name: 'nominalVoltageV', type: 'number (finite)', required: true, description: 'Nominal voltage in V' },
    { name: 'maxVoltageV', type: 'number >= 0', required: false, description: 'Absolute maximum voltage in V' },
    { name: 'maxCurrentMa', type: 'number >= 0', required: true, description: 'Maximum rail current in mA' },
    {
      name: 'source',
      type: "enum 'input' | 'regulated' | 'ground'",
      required: true,
      description: 'Rail origin; at least one rail must use source="ground" (G008)',
      values: ['input', 'regulated', 'ground'],
    },
    { name: 'description', type: 'string', required: false, description: 'Free-form rail description' },
  ],
};

const INTERFACE_DOC: SchemaDoc = {
  description: 'spec.interfaces[] (ExternalInterfaceSchema)',
  fields: [
    { name: 'id', type: 'string (min 1)', required: true, description: 'Interface identifier' },
    {
      name: 'kind',
      type: "enum 'usbc' | 'header' | 'jst' | 'terminal' | 'button' | 'led' | 'sensor' | 'other'",
      required: true,
      description: 'External interface kind',
      values: ['usbc', 'header', 'jst', 'terminal', 'button', 'led', 'sensor', 'other'],
    },
    {
      name: 'preferredEdge',
      type: "enum 'north' | 'south' | 'east' | 'west'",
      required: false,
      description: 'Preferred board edge for the connector',
      values: ['north', 'south', 'east', 'west'],
    },
    { name: 'signals', type: 'string[]', required: false, description: 'Connected net names', default: '[]' },
    { name: 'notes', type: 'string', required: false, description: 'Free-form notes' },
  ],
};

const REQUIREMENT_DOC: SchemaDoc = {
  description:
    'spec.bomRequirements[] (BomRequirementSchema) — Tier 1 per-requirement hard constraints.',
  fields: [
    { name: 'role', type: 'string (min 1)', required: true, description: 'Logical role, e.g. resistor, mcu, ldo' },
    { name: 'description', type: 'string (min 1)', required: true, description: 'Human description of the requirement' },
    {
      name: 'preferredLcscId',
      type: 'string matching ^C[0-9]+$',
      required: false,
      description: 'Exact LCSC part pin; never substitutes another part (Tier 1 wins)',
    },
    { name: 'catalogId', type: 'string (min 1)', required: false, description: 'Exact Golden Catalog partKey pin' },
    { name: 'count', type: 'int > 0', required: false, description: 'Instance count', default: '1' },
    {
      name: 'specs',
      type: "record<string, string | number | boolean>",
      required: false,
      description: 'Machine-readable specs (ohms, package, capacitance, ...)',
      default: '{}',
    },
    { name: 'category', type: 'string (min 1)', required: false, description: 'Golden Catalog category hint' },
    { name: 'preferredPackage', type: 'string (min 1)', required: false, description: 'Per-part package constraint (Tier 1)' },
    {
      name: 'origin',
      type: "enum 'domestic' | 'international' | 'any'",
      required: false,
      description: 'Per-part origin constraint (Tier 1)',
      values: ['domestic', 'international', 'any'],
    },
    {
      name: 'requiredFeatures',
      type: 'string[]',
      required: false,
      description: 'Mandatory Golden Catalog feature tags (Tier 1 hard constraint)',
    },
    {
      name: 'preferModule',
      type: 'boolean',
      required: false,
      description: 'Prefer module-form parts (e.g. onboard-antenna BLE modules)',
    },
    {
      name: 'goals',
      type: 'BomSelectionGoal[]',
      required: false,
      description: 'Per-requirement soft goals (Tier 3)',
      values: [
        'easy_solder',
        'high_integration',
        'low_cost',
        'compact',
        'jlc_basic_first',
        'domestic_first',
      ],
    },
    { name: 'strictConstraints', type: 'boolean', required: false, description: 'Enforce hard constraints strictly' },
    { name: 'id', type: 'string (min 1)', required: false, description: 'Stable requirement id referenced by bom.lock.json requirementBindings (V2)' },
    {
      name: 'gender',
      type: "enum 'male' | 'female' | 'any'",
      required: false,
      description: 'Connector gender constraint (V2 Tier 1)',
      values: ['male', 'female', 'any'],
    },
    {
      name: 'mounting',
      type: "enum 'smd' | 'through_hole' | 'any'",
      required: false,
      description: 'Mounting style constraint (V2 Tier 1)',
      values: ['smd', 'through_hole', 'any'],
    },
    {
      name: 'requiredCapabilities',
      type: 'record<string, string | number | boolean>',
      required: false,
      description: 'Mandatory capability map, e.g. { usb_c: true } (V2 Tier 1)',
      default: '{}',
    },
  ],
};

const SPEC_DOC: SchemaDoc = {
  description:
    'spec.yaml — the machine-readable design intent (HardwareSpecSchema from @jlc/ir).',
  fields: [
    { name: 'schemaVersion', type: "literal '1.0.0'", required: false, description: 'IR schema version', default: '1.0.0' },
    { name: 'projectName', type: 'string matching ^[a-zA-Z0-9-]+$', required: true, description: 'Must match wish.yaml projectName' },
    { name: 'title', type: 'string (min 1)', required: true, description: 'Design title' },
    { name: 'summary', type: 'string (min 1)', required: true, description: 'Design summary; also parsed for BOM preferences' },
    { name: 'estimatedComponentCount', type: 'int > 0', required: true, description: 'Expected total component count (V1 <= 40, G002)' },
    { name: 'maxVoltageV', type: 'number >= 0', required: true, description: 'System maximum voltage in V (V1 <= 48, G004)' },
    { name: 'isAcMains', type: 'boolean', required: false, description: 'AC mains design flag (forbidden by G003)', default: 'false' },
    { name: 'featureTags', type: 'string[]', required: false, description: 'Feature tags; forbidden tags trigger G005', default: '[]' },
    { name: 'board', type: 'object', required: true, description: 'Board mechanics (see nested board)' },
    { name: 'manufacturing', type: 'object', required: false, description: 'Manufacturing rules (see nested manufacturing)' },
    { name: 'powerRails', type: 'array (min 1)', required: true, description: 'Power rails (see nested powerRails)' },
    { name: 'interfaces', type: 'array', required: false, description: 'External interfaces (see nested interfaces)', default: '[]' },
    { name: 'bomRequirements', type: 'array', required: false, description: 'BOM requirements (see nested requirements)', default: '[]' },
    { name: 'bomPreferences', type: 'object', required: false, description: 'Global BOM preferences (see bomPreferences section)' },
    { name: 'acceptanceNotes', type: 'string[]', required: false, description: 'Customer acceptance notes', default: '[]' },
  ],
  nested: {
    board: BOARD_DOC,
    manufacturing: MANUFACTURING_DOC,
    powerRails: POWER_RAIL_DOC,
    interfaces: INTERFACE_DOC,
    requirements: REQUIREMENT_DOC,
  },
  guardrails: V1_GUARDRAILS,
  notes: RF_POLICY_NOTES,
};

const BOM_PREFERENCES_DOC: SchemaDoc = {
  description:
    'spec.bomPreferences / wish-extracted global BOM preferences (BomPreferencesSchema from @jlc/ir).',
  fields: [
    {
      name: 'goals',
      type: 'BomSelectionGoal[] (Tier 3 soft goals)',
      required: false,
      description:
        'easy_solder (hand-solder friendly), high_integration (modules / crystal-less), low_cost, compact, jlc_basic_first (JLC Basic parts first), domestic_first (domestic brands first)',
      values: [
        'easy_solder',
        'high_integration',
        'low_cost',
        'compact',
        'jlc_basic_first',
        'domestic_first',
      ],
    },
    {
      name: 'preferredPassivePackage',
      type: "enum '0402' | '0603' | '0805' | '1206' | 'through_hole'",
      required: false,
      description: 'Tier 2 global hard constraint for passive-like parts',
      values: ['0402', '0603', '0805', '1206', 'through_hole'],
    },
    {
      name: 'allowedPassivePackages',
      type: 'PassivePackage[]',
      required: false,
      description: 'Tier 2 allow-list for passive packages',
      values: ['0402', '0603', '0805', '1206', 'through_hole'],
    },
    {
      name: 'origin',
      type: "enum 'domestic' | 'international' | 'any'",
      required: false,
      description: 'Tier 2 global origin constraint',
      values: ['domestic', 'international', 'any'],
    },
    {
      name: 'preferBasicParts',
      type: 'boolean',
      required: false,
      description: 'Prefer JLCPCB Basic-tier parts',
    },
    {
      name: 'avoidPackages',
      type: 'string[]',
      required: false,
      description: 'Tier 2 global packages to avoid',
    },
    {
      name: 'allowBareRfChip',
      type: 'boolean',
      required: false,
      description:
        'Explicitly allow bare RF SoCs (ESP32-C3FH4 / CH582F / CH592F); keeps the G005 antenna fence and external RF matching warnings attached',
    },
    {
      name: 'naturalLanguageNotes',
      type: 'string[]',
      required: false,
      description: 'Original free-form phrases that produced these preferences',
    },
  ],
  notes: [
    'solderability is NOT a preference field: it is a derived per-part attribute classified from the package (easy | medium | hard). "易于焊接" maps to the easy_solder goal, which scores easy-solderability +40 and hard-solderability -40.',
    'preferModule is a per-requirement field on bomRequirements (Tier 1), not a global BomPreferences field.',
    'V2 per-requirement fields — id, gender (male/female/any), mounting (smd/through_hole/any), and requiredCapabilities — live on bomRequirements entries as Tier 1 hard constraints and are documented under spec.bomRequirements.',
    'Tier 1 (per-requirement hard constraints: preferredLcscId, catalogId, role, preferredPackage, origin, requiredFeatures, preferModule, gender, mounting, requiredCapabilities) always wins over Tier 2 and Tier 3.',
    'Tier 2 (global hard constraints: preferredPassivePackage, allowedPassivePackages, origin, avoidPackages, preferBasicParts) is enforced strictly whenever present.',
    'Tier 3 (soft goals: goals[]) is scored; ties break toward JLC Basic tier and catalog order.',
    'Conflict example — preferredPassivePackage "0603" plus goal easy_solder: the explicit 0603 lock (Tier 1/2) wins for passives, while ICs and connectors still follow easy_solder toward 0805/SOT-223/SOP/TO-92 style packages; the conflict is reported back to the agent instead of being silently resolved.',
  ],
};

const CIRCUIT_DOC: SchemaDoc = {
  description:
    'circuit.ir.json — schematic-level netlist IR (CircuitIRSchema from @jlc/ir) plus the linked bom.lock.json schema (see nested bomLock).',
  fields: [
    { name: 'schemaVersion', type: "literal '1.0.0'", required: false, description: 'IR schema version', default: '1.0.0' },
    { name: 'projectName', type: 'string matching ^[a-zA-Z0-9-]+$', required: true, description: 'Project identifier' },
    {
      name: 'bomSha256',
      type: 'SHA-256 hex of bom.lock.json',
      required: true,
      description: 'Canonical SHA-256 chain link: must equal sha256CanonicalJson(bom.lock.json)',
    },
    { name: 'blocks', type: 'array (min 1)', required: true, description: 'Functional blocks (see nested blocks)' },
    { name: 'components', type: 'array (min 1)', required: true, description: 'Component instances (see nested components)' },
    { name: 'nets', type: 'array (min 1)', required: true, description: 'Nets (see nested nets)' },
    { name: 'noConnect', type: 'array of { ref, pin }', required: false, description: 'Intentionally unconnected pins', default: '[]' },
    { name: 'intents', type: 'array', required: false, description: 'Design-intent rules (see nested intents)', default: '[]' },
  ],
  nested: {
    blocks: {
      description: 'circuit.blocks[] (CircuitBlockSchema)',
      fields: [
        { name: 'id', type: 'string (min 1)', required: true, description: 'Block id referenced by components' },
        { name: 'name', type: 'string (min 1)', required: true, description: 'Block display name' },
        { name: 'description', type: 'string', required: false, description: 'Optional block description' },
      ],
    },
    components: {
      description:
        'circuit.components[] (ComponentInstanceSchema) — ref must exist in bom.lock.json and partKey must be a locked partKey.',
      fields: [
        { name: 'ref', type: 'string matching ^[A-Z]+[0-9]+$', required: true, description: 'Reference designator (R1, C2, U3...)' },
        { name: 'partKey', type: 'string (min 1)', required: true, description: 'Locked partKey from bom.lock.json' },
        { name: 'blockId', type: 'string (min 1)', required: true, description: 'Owning block id' },
        { name: 'value', type: 'string', required: false, description: 'Component value text' },
        { name: 'role', type: 'string', required: false, description: 'Optional role annotation' },
        { name: 'attributes', type: "record<string, string>", required: false, description: 'Extra attributes', default: '{}' },
      ],
    },
    nets: {
      description: 'circuit.nets[] (CircuitNetSchema)',
      fields: [
        { name: 'name', type: 'string without whitespace', required: true, description: 'Net name' },
        {
          name: 'kind',
          type: "enum 'power' | 'ground' | 'signal'",
          required: false,
          description: 'Net kind',
          values: ['power', 'ground', 'signal'],
          default: 'signal',
        },
        {
          name: 'connections',
          type: 'array of { ref, pin } (min 1)',
          required: true,
          description: 'Pin endpoints; pin numbers must match bom.lock.json exactly',
        },
      ],
    },
    intents: {
      description:
        'circuit.intents[] (DesignIntentRuleSchema) — discriminated union on kind: polarity, decoupling, usbc_cc_pulldown, led_current_limit, voltage_divider.',
      fields: [
        { name: 'kind', type: 'union discriminator', required: true, description: 'polarity | decoupling | usbc_cc_pulldown | led_current_limit | voltage_divider' },
        { name: 'ref / targetRef / ledRef / topRef / connectorRef', type: 'string', required: true, description: 'Primary component reference for the rule' },
        { name: 'powerNet / groundNet / supplyNet / inputNet / midNet', type: 'string', required: true, description: 'Net names involved in the rule' },
        { name: 'capRefs / resistorRefs / ccPins', type: 'string[] (min 1)', required: true, description: 'Referenced designators / pins' },
        { name: 'targetOhms', type: 'number > 0', required: false, description: 'usbc_cc_pulldown pull-down value', default: '5100' },
        { name: 'expectedRatio', type: 'number 0 < x < 1', required: true, description: 'voltage_divider expected ratio' },
        { name: 'tolerancePct', type: 'number > 0', required: false, description: 'voltage_divider tolerance', default: '5' },
      ],
    },
    bomLock: {
      description:
        'bom.lock.json (BomLockSchema) — the locked BOM linked from circuit.ir.json via the SHA-256 chain.',
      fields: [
        { name: 'schemaVersion', type: "literal '1.0.0'", required: false, description: 'IR schema version', default: '1.0.0' },
        { name: 'projectName', type: 'string matching ^[a-zA-Z0-9-]+$', required: true, description: 'Must match wish.yaml projectName' },
        { name: 'specSha256', type: 'SHA-256 hex of spec.yaml', required: true, description: 'Canonical SHA-256 chain link: must equal sha256CanonicalJson(spec.yaml)' },
        { name: 'parts', type: 'array (min 1)', required: true, description: 'Locked physical parts (see nested lockedParts)' },
        {
          name: 'requirementBindings',
          type: 'RequirementBinding[] (V2)',
          required: false,
          description: '1:1 requirement -> partKey bindings; 100% coverage invariant',
        },
      ],
      nested: {
        lockedParts: {
          description: 'bom.lock.json.parts[] (LockedPartSchema)',
          fields: [
            { name: 'partKey', type: 'string (min 1)', required: true, description: 'Locked catalog partKey' },
            { name: 'lcscId', type: 'string matching ^C[0-9]+$', required: true, description: 'Real LCSC part number' },
            { name: 'deviceUuid', type: 'string (min 1)', required: true, description: 'Verified library device uuid' },
            { name: 'symbolUuid', type: 'string (min 1)', required: true, description: 'Verified symbol uuid' },
            { name: 'footprintUuid', type: 'string (min 1)', required: true, description: 'Verified footprint uuid' },
            { name: 'jlcTier', type: "enum 'basic' | 'extended'", required: true, description: 'JLCPCB stock tier' },
            { name: 'value', type: 'string (min 1)', required: true, description: 'Part value text' },
            { name: 'package', type: 'string (min 1)', required: true, description: 'Package / footprint name' },
            { name: 'manufacturer', type: 'string (min 1)', required: false, description: 'Manufacturer name' },
            { name: 'mpn', type: 'string (min 1)', required: false, description: 'Manufacturer part number' },
            { name: 'pins', type: 'array (min 1) of locked pins', required: true, description: 'Verified pin list' },
            { name: 'footprintBboxMil', type: '{ minX, minY, maxX, maxY }', required: true, description: 'Footprint bounding box in mil' },
            { name: 'verifiedAt', type: 'string (min 1)', required: true, description: 'Verification timestamp' },
            {
              name: 'dfmWarnings',
              type: 'string[] (V2)',
              required: false,
              description: 'Per-part DFM warnings surfaced by the resolver',
            },
            {
              name: 'recommendedEdgeOrientationDeg',
              type: "record<edge, deg> (V2)",
              required: false,
              description: 'Recommended board-edge orientation in degrees per edge (north/south/east/west)',
            },
          ],
        },
        requirementBindings: {
          description: 'bom.lock.json.requirementBindings[] (RequirementBindingSchema, V2)',
          fields: [
            { name: 'reqId', type: 'string (min 1)', required: true, description: 'Requirement id from spec.bomRequirements[].id' },
            { name: 'role', type: 'string (min 1)', required: true, description: 'Requirement role' },
            { name: 'count', type: 'int > 0', required: true, description: 'Resolved instance count' },
            { name: 'partKey', type: 'string (min 1)', required: true, description: 'Locked partKey bound to this requirement' },
            { name: 'lcscId', type: 'string matching ^C[0-9]+$', required: true, description: 'Locked LCSC part number' },
          ],
        },
      },
    },
  },
  notes: [
    'Units: net names and pin numbers are unit-less strings; pin geometry in bom.lock.json uses lceda schUnits, board geometry in spec/pcb uses mm, and manufacturing rules use mil.',
    'SHA-256 chain: spec.yaml (sha256CanonicalJson) -> bom.lock.json.specSha256 -> circuit.ir.json.bomSha256 -> pcb.ir.json.circuitSha256 -> state.json irHashes. Editing an upstream IR invalidates every downstream gate lock (UPSTREAM_HASH_INVALIDATED).',
  ],
};

const PCB_DOC: SchemaDoc = {
  description:
    'pcb.ir.json — layout-level IR (PcbIRSchema from @jlc/ir).',
  fields: [
    { name: 'schemaVersion', type: "literal '1.0.0'", required: false, description: 'IR schema version', default: '1.0.0' },
    { name: 'projectName', type: 'string matching ^[a-zA-Z0-9-]+$', required: true, description: 'Project identifier' },
    {
      name: 'circuitSha256',
      type: 'SHA-256 hex of circuit.ir.json',
      required: true,
      description: 'Canonical SHA-256 chain link: must equal sha256CanonicalJson(circuit.ir.json)',
    },
    { name: 'board', type: 'object', required: true, description: 'Board mechanics (same schema as spec.board)' },
    { name: 'placements', type: 'array (min 1)', required: true, description: 'Placement rules (see nested placements)' },
    { name: 'netClasses', type: 'array', required: false, description: 'Net class routing rules (see nested netClasses)', default: '[]' },
    { name: 'pours', type: 'array', required: false, description: 'Copper pours (see nested pours)', default: '[]' },
  ],
  nested: {
    placements: {
      description:
        'pcb.placements[] (PlacementRuleSchema) — discriminated union on strategy: edge_anchor | near_component | absolute.',
      fields: [
        { name: 'strategy', type: 'union discriminator', required: true, description: 'edge_anchor | near_component | absolute' },
        { name: 'ref', type: 'string matching ^[A-Z]+[0-9]+$', required: true, description: 'Component being placed' },
        { name: 'edge', type: "enum 'north' | 'south' | 'east' | 'west'", required: true, description: 'edge_anchor only: board edge', values: ['north', 'south', 'east', 'west'] },
        { name: 'anchorRef', type: 'string', required: true, description: 'near_component only: anchor component' },
        { name: 'xMm / yMm', type: 'number', required: true, description: 'absolute only: placement coordinates in mm' },
        { name: 'offsetMm', type: 'number', required: true, description: 'edge_anchor only: edge offset in mm' },
        { name: 'dxMm / dyMm', type: 'number', required: true, description: 'near_component only: offset from anchor in mm' },
        { name: 'insetMm', type: 'number >= 0', required: false, description: 'edge_anchor inset from edge', default: '0' },
        { name: 'rotationDeg', type: 'number', required: false, description: 'Placement rotation', default: '0' },
        { name: 'layer', type: "enum 'top' | 'bottom'", required: false, description: 'Target copper layer', default: 'top' },
      ],
    },
    netClasses: {
      description: 'pcb.netClasses[] (NetClassRuleSchema)',
      fields: [
        { name: 'name', type: 'string (min 1)', required: true, description: 'Net class name (e.g. PWR, SIG)' },
        { name: 'nets', type: 'string[] (min 1)', required: true, description: 'Member net names' },
        { name: 'traceWidthMil', type: 'number > 0', required: true, description: 'Trace width in mil' },
        { name: 'clearanceMil', type: 'number > 0', required: false, description: 'Clearance in mil' },
        { name: 'viaDiameterMil', type: 'number > 0', required: false, description: 'Via diameter in mil' },
        { name: 'viaHoleMil', type: 'number > 0', required: false, description: 'Via hole in mil' },
        { name: 'priority', type: 'int >= 0', required: false, description: 'Routing priority', default: '10' },
      ],
    },
    pours: {
      description: 'pcb.pours[] (CopperPourSpecSchema)',
      fields: [
        { name: 'net', type: 'string without whitespace', required: true, description: 'Pour net name' },
        { name: 'layer', type: "enum 'top' | 'bottom'", required: true, description: 'Pour layer' },
        { name: 'clearanceFromEdgeMil', type: 'number >= 0', required: false, description: 'Edge clearance in mil', default: '12' },
        { name: 'thermalRelief', type: 'boolean', required: false, description: 'Thermal relief on pour connections', default: 'true' },
      ],
    },
  },
  notes: [
    'Units: placement coordinates and board dimensions use mm; trace / clearance / via / edge-clearance rules use mil; spec voltages use V and currents use mA.',
    'SHA-256 chain: spec.yaml -> bom.lock.json.specSha256 -> circuit.ir.json.bomSha256 -> pcb.ir.json.circuitSha256 -> state.json irHashes. Any upstream edit invalidates downstream gates (UPSTREAM_HASH_INVALIDATED).',
  ],
};

const GOLDEN_ENTRY_DOC: readonly SchemaFieldDoc[] = [
  { name: 'partKey', type: 'string (min 1)', required: true, description: 'Stable catalog key referenced by circuit.ir.json partKey fields' },
  { name: 'lcscId', type: 'string matching ^C[0-9]+$', required: true, description: 'Real LCSC part number' },
  { name: 'roles', type: 'string[] (min 1)', required: true, description: 'Associated logical roles (Tier 1 association hits)' },
  { name: 'description', type: 'string (min 1)', required: true, description: 'Human-readable description' },
  { name: 'value', type: 'string (min 1)', required: true, description: 'Part value text' },
  { name: 'package', type: 'string (min 1)', required: true, description: 'Package / footprint name' },
  { name: 'jlcTierHint', type: "enum 'basic' | 'extended'", required: true, description: 'JLCPCB stock tier hint' },
  { name: 'specs', type: 'record<string, string | number | boolean>', required: true, description: 'Machine-readable specs' },
  { name: 'category', type: 'string (min 1)', required: false, description: 'Golden Catalog category' },
  { name: 'manufacturer', type: 'string (min 1)', required: false, description: 'Manufacturer name' },
  { name: 'origin', type: "enum 'domestic' | 'international'", required: false, description: 'Brand origin classification' },
  { name: 'solderability', type: "enum 'easy' | 'medium' | 'hard'", required: false, description: 'Derived hand-solderability classification' },
  { name: 'integrationLevel', type: "enum 'high' | 'medium' | 'low'", required: false, description: 'Integration level (module vs discrete)' },
  { name: 'formFactor', type: "enum 'smd_passive' | 'ic' | 'module' | 'connector' | 'electromechanical'", required: false, description: 'Form factor class' },
  { name: 'requiresExternalRf', type: 'boolean', required: false, description: 'Bare RF part needing external matching / antenna design (G005 fence)' },
  { name: 'features', type: 'string[]', required: false, description: 'Feature tags such as ble, bluetooth, wifi, onboard_antenna, pre_certified, crystal_less' },
  { name: 'aliases', type: 'string[]', required: false, description: 'Alternative association keys' },
  { name: 'capabilities', type: 'record<string, string | number | boolean>', required: false, description: 'Capability map, e.g. { usb_c: true, power_5v: true } (V2)' },
  { name: 'gender', type: "enum 'male' | 'female' | 'na'", required: false, description: 'Connector gender classification (V2)' },
  { name: 'powerW', type: 'number > 0', required: false, description: 'Power rating in watts (V2)' },
  { name: 'voltageV', type: 'number > 0', required: false, description: 'Voltage rating in volts (V2)' },
  { name: 'currentA', type: 'number > 0', required: false, description: 'Current rating in amps (V2)' },
  { name: 'dfmRisk', type: "enum 'low' | 'medium' | 'high'", required: false, description: 'DFM risk classification used by auto-layout (V2)' },
  { name: 'dfmNotes', type: 'string (min 1)', required: false, description: 'Human-readable DFM guidance for this part (V2)' },
  { name: 'recommendedEdgeOrientationDeg', type: 'record<edge, deg> (V2)', required: false, description: 'Recommended board-edge orientation in degrees per edge (V2)' },
];

/** Minimal valid examples, verified against the real Zod schemas at build time. */
function buildExamples(): {
  wish: Record<string, unknown>;
  spec: Record<string, unknown>;
  bomPreferences: Record<string, unknown>;
  circuit: Record<string, unknown>;
  pcb: Record<string, unknown>;
} {
  const bomSha256 = sha256CanonicalJson({
    schemaVersion: '1.0.0',
    projectName: 'demo-bom',
    specSha256: '0'.repeat(64),
    parts: [{ partKey: 'res-10k-0603', lcscId: 'C25804' }],
  });

  const circuitExample = {
    schemaVersion: '1.0.0',
    projectName: 'demo-circuit',
    bomSha256,
    blocks: [{ id: 'block-power', name: 'Power' }],
    components: [
      { ref: 'R1', partKey: 'res-10k-0603', blockId: 'block-power', value: '10k' },
      { ref: 'U1', partKey: 'mcu-esp32c3-mini1', blockId: 'block-power' },
    ],
    nets: [
      { name: 'VBUS', kind: 'power', connections: [{ ref: 'U1', pin: '1' }] },
      { name: 'GND', kind: 'ground', connections: [{ ref: 'R1', pin: '2' }] },
      { name: 'CC1', connections: [{ ref: 'R1', pin: '1' }] },
    ],
    noConnect: [],
    intents: [
      {
        kind: 'usbc_cc_pulldown',
        connectorRef: 'CN1',
        ccPins: ['CC1', 'CC2'],
        resistorRefs: ['R1'],
        targetOhms: 5100,
      },
    ],
  };

  const circuitSha256 = sha256CanonicalJson(circuitExample);

  const pcbExample = {
    schemaVersion: '1.0.0',
    projectName: 'demo-pcb',
    circuitSha256,
    board: { layers: 2, widthMm: 35, heightMm: 22 },
    placements: [
      { strategy: 'absolute', ref: 'U1', xMm: 18, yMm: 11, rotationDeg: 0, layer: 'top' },
      { strategy: 'near_component', ref: 'R1', anchorRef: 'U1', dxMm: -5, dyMm: 3 },
      { strategy: 'edge_anchor', ref: 'CN1', edge: 'west', offsetMm: 0, insetMm: 0 },
    ],
    netClasses: [{ name: 'PWR', nets: ['VBUS'], traceWidthMil: 20, clearanceMil: 8, priority: 5 }],
    pours: [{ net: 'GND', layer: 'bottom', clearanceFromEdgeMil: 12, thermalRelief: true }],
  };

  return {
    wish: {
      schemaVersion: '1.0.0',
      projectName: 'demo-wish',
      title: 'USB-C 蓝牙温湿度控制器',
      prompt: '2 层板，USB-C 输入，0603 阻容，易于焊接，国产带蓝牙功能的mcu',
      constraints: ['低成本', 'JLC基础库优先'],
      targetApps: ['desktop'],
      notes: '手工焊接优先',
    },
    spec: {
      schemaVersion: '1.0.0',
      projectName: 'demo-spec',
      title: 'Demo Board',
      summary: '0603 阻容 易焊 国产带蓝牙功能的mcu',
      estimatedComponentCount: 11,
      maxVoltageV: 5.5,
      isAcMains: false,
      featureTags: [],
      board: { layers: 2, widthMm: 35, heightMm: 22 },
      manufacturing: {},
      powerRails: [
        { name: 'VBUS', nominalVoltageV: 5.0, maxCurrentMa: 1000, source: 'input' },
        { name: 'GND', nominalVoltageV: 0, maxCurrentMa: 1000, source: 'ground' },
      ],
      interfaces: [],
      bomRequirements: [
        {
          role: 'resistor',
          description: '0603 5.1k CC pulldown',
          count: 2,
          category: 'resistor',
          specs: { ohms: 5100, package: '0603' },
          id: 'req-cc-pulldown',
          mounting: 'smd',
        },
        {
          role: 'mcu',
          description: '国产带蓝牙功能的mcu',
          count: 1,
          category: 'mcu',
          preferModule: true,
        },
      ],
      bomPreferences: {
        goals: ['easy_solder'],
        preferredPassivePackage: '0603',
        origin: 'domestic',
      },
      acceptanceNotes: ['全器件 JLC 可贴'],
    },
    bomPreferences: {
      goals: ['easy_solder', 'domestic_first'],
      preferredPassivePackage: '0603',
      origin: 'domestic',
      preferBasicParts: true,
      allowBareRfChip: false,
      avoidPackages: ['0402'],
      naturalLanguageNotes: ['0603 封装 易于焊接'],
    },
    circuit: circuitExample,
    pcb: pcbExample,
  };
}

function verifyExamples(): {
  wish: boolean;
  spec: boolean;
  bomPreferences: boolean;
  circuit: boolean;
  pcb: boolean;
} {
  const examples = buildExamples();
  return {
    wish: WishInputSchema.safeParse(examples.wish).success,
    spec: HardwareSpecSchema.safeParse(examples.spec).success,
    bomPreferences: BomPreferencesSchema.safeParse(examples.bomPreferences).success,
    circuit: CircuitIRSchema.safeParse(examples.circuit).success,
    pcb: PcbIRSchema.safeParse(examples.pcb).success,
  };
}

/**
 * Build the structured schema guide consumed by `wish_get_schema`.
 * Read-only: never mutates state, never requires `projectDir`, never throws.
 */
export function getMcpSchemaGuide(options: SchemaGuideOptions = {}): SchemaGuide {
  const target = options.target ?? 'all';
  const includeExamples = options.includeExamples !== false;
  const includeParts = options.includeParts === true;
  const exampleValidity = verifyExamples();
  const examples = buildExamples();

  const wishDoc: SchemaDoc = { ...WISH_DOC };
  const specDoc: SchemaDoc = { ...SPEC_DOC };
  const bomPreferencesDoc: SchemaDoc = { ...BOM_PREFERENCES_DOC };
  const circuitDoc: SchemaDoc = { ...CIRCUIT_DOC };
  const pcbDoc: SchemaDoc = { ...PCB_DOC };

  if (includeExamples) {
    wishDoc.example = examples.wish;
    wishDoc.exampleValid = exampleValidity.wish;
    specDoc.example = examples.spec;
    specDoc.exampleValid = exampleValidity.spec;
    bomPreferencesDoc.example = examples.bomPreferences;
    bomPreferencesDoc.exampleValid = exampleValidity.bomPreferences;
    circuitDoc.example = examples.circuit;
    circuitDoc.exampleValid = exampleValidity.circuit;
    pcbDoc.example = examples.pcb;
    pcbDoc.exampleValid = exampleValidity.pcb;
  }

  const guide: SchemaGuide = {
    schemaVersion: MCP_SCHEMA_GUIDE_VERSION,
    generatedBy: 'jlc-wish-mcp/wish_get_schema',
    target,
    targets: SCHEMA_TARGETS,
  };

  if (target === 'all' || target === 'wish') {
    guide.wish = wishDoc;
  }
  if (target === 'all' || target === 'spec') {
    guide.spec = specDoc;
  }
  if (target === 'all' || target === 'bomPreferences') {
    guide.bomPreferences = bomPreferencesDoc;
  }
  if (target === 'all' || target === 'circuit') {
    guide.circuit = circuitDoc;
  }
  if (target === 'all' || target === 'pcb') {
    guide.pcb = pcbDoc;
  }
  if (target === 'all' || target === 'bomCatalog') {
    guide.bomCatalog = {
      ...readBomCatalogStats(options.catalogPath),
      entrySchema: GOLDEN_ENTRY_DOC,
      ...(includeParts ? { parts: readGoldenPartIndex(options.catalogPath) } : {}),
    };
  }

  return guide;
}
