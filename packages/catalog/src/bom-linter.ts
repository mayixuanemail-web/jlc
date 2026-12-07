/**
 * WP-E Gate-1 deterministic BOM engineering linter (rules B001–B009) + cost summary.
 *
 * Both entry points normalize their input into ONE internal representation
 * (`NormalizedLintItem[]`) so rules B001–B009 have ZERO duplicated logic:
 *
 * - `lintBomProposal` maps each `spec.bomRequirements` item to its proposal's
 *   top candidate (or marks the slot unresolved when no proposal / no
 *   candidate satisfies hard constraints).
 * - `lintLockedBom` maps each requirement to its `RequirementBinding` ->
 *   `LockedPart`, enriched with Golden Catalog / parametric DB metadata.
 *
 * The linter is TOTAL on advisory data: it never throws for malformed-but-usable
 * BOM shapes — every rule emits structured `BomLintIssue` records surfaced
 * through `BomProposalResult.lintReport` / `ResolveBomResult.lintReport` so
 * `wish_resolve_bom` and human Gate 1 inspection stay clean.
 */
import type {
  BomLock,
  BomPreferences,
  BomRequirement,
  HardwareSpec,
  LockedPart,
} from '@jlc/ir';
import type { GoldenCatalog } from './catalog.js';
import type { ParametricPartsDb } from './parametric-db.js';
import type { BomProposalItem } from './preferences.js';
import type { RequirementResolution } from './resolver.js';
import { normalizePackageName } from './preferences.js';
import {
  parseCapacitanceFarads,
  parsePinCount,
  parsePowerWatts,
  parseResistanceOhms,
  parseVoltageVolts,
  type ParsedElectricalSpecs,
} from './units-parser.js';

export type BomLintSeverity = 'error' | 'warning';

export type BomLintRuleCode =
  | 'B001'
  | 'B002'
  | 'B003'
  | 'B004'
  | 'B005'
  | 'B006'
  | 'B007'
  | 'B008'
  | 'B009';

export interface BomLintIssue {
  code: BomLintRuleCode;
  severity: BomLintSeverity;
  role?: string;
  reqId?: string;
  partKey?: string;
  lcscId?: string;
  message: string;
  suggestion?: string;
}

export interface BomCostSummary {
  uniqueParts: number;
  totalInstances: number;
  basicCount: number;
  preferredCount: number;
  extendedCount: number;
  estimatedExtendedFeeUsd: number;
  unitPartsCostUsd: number;
  lowStockPartKeys: string[];
}

export interface BomLintReport {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  issues: BomLintIssue[];
  unresolvedSlots: number;
  costSummary: BomCostSummary;
  checkedAt: string;
}

export interface LintBomOptions {
  catalog?: GoldenCatalog;
  parametricDb?: ParametricPartsDb;
  resolutions?: readonly RequirementResolution[];
  globalPrefs?: BomPreferences;
}

// ---------------------------------------------------------------------------
// Normalized internal representation (shared by both entry points)
// ---------------------------------------------------------------------------

/**
 * One requirement resolved to (at most) one physical part. Unresolved slots
 * carry `resolved: false` with no part identity — rules that need part data
 * skip them, and B001 reports the gap.
 */
interface NormalizedLintItem {
  req: BomRequirement;
  reqIndex: number;
  reqId: string;
  role: string;
  resolved: boolean;
  partKey?: string;
  lcscId?: string;
  jlcTier: 'basic' | 'extended';
  count: number;
  packageName?: string;
  gender?: 'male' | 'female' | 'na';
  mounting?: 'smd' | 'through_hole';
  pinCount?: number;
  specs: Record<string, string | number | boolean>;
  capabilities?: Record<string, string | number | boolean>;
  features: string[];
  description: string;
  value?: string;
  dfmRisk?: 'low' | 'medium' | 'high';
  dfmWarnings: string[];
  stock?: number;
  priceUsd?: number;
  preferred: boolean;
  hardConstraintsSatisfied: boolean;
}

/** Requirement id generator mirroring `resolveBomFromSpec` (id ?? role#index). */
function requirementId(req: BomRequirement, reqIndex: number): string {
  return req.id ?? `${req.role}#${reqIndex + 1}`;
}

/** Numeric value of one spec key, or undefined when absent / non-numeric. */
function numericSpec(
  specs: Record<string, string | number | boolean> | undefined,
  key: string,
): number | undefined {
  const value = specs?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** String value of one spec key, or undefined when absent / non-string. */
function stringSpec(
  specs: Record<string, string | number | boolean> | undefined,
  key: string,
): string | undefined {
  const value = specs?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** Free-text haystack used by the role/keyword heuristics of every rule. */
function itemText(item: NormalizedLintItem): string {
  return [
    item.role,
    item.description,
    item.value ?? '',
    item.features.join(' '),
    item.packageName ?? '',
  ]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join(' ');
}

/** Infer through-hole vs smd mounting from a package name (TH/HDR/DIP -> TH). */
function inferMountingFromPackage(pkg?: string): 'smd' | 'through_hole' | undefined {
  if (typeof pkg !== 'string' || pkg.trim().length === 0) return undefined;
  if (normalizePackageName(pkg) === 'TH') return 'through_hole';
  if (/插件|直插|弯插|DIP|PDIP|TO-92|A-405|DO-41|DO-27|THT|HDR|2\.54MM/i.test(pkg)) {
    return 'through_hole';
  }
  return 'smd';
}

function unresolvedItem(req: BomRequirement, reqIndex: number): NormalizedLintItem {
  return {
    req,
    reqIndex,
    reqId: requirementId(req, reqIndex),
    role: req.role,
    resolved: false,
    jlcTier: 'extended',
    count: req.count,
    specs: {},
    features: [],
    description: req.description,
    dfmWarnings: [],
    preferred: false,
    hardConstraintsSatisfied: false,
  };
}

/** Electrical spec record lifted from a `PartEvaluation.electricalSpecs`. */
function specsFromElectrical(
  electrical: ParsedElectricalSpecs | undefined,
): Record<string, string | number | boolean> {
  const specs: Record<string, string | number | boolean> = {};
  if (electrical === undefined) return specs;
  const keys = [
    'ohms',
    'capacitanceF',
    'inductanceH',
    'powerW',
    'voltageV',
    'currentA',
    'tolerancePct',
    'pins',
    'pitchMm',
  ] as const;
  for (const key of keys) {
    const value = electrical[key];
    if (typeof value === 'number' && Number.isFinite(value)) specs[key] = value;
  }
  return specs;
}

/** Resolve one requirement's pin count expectation (specs / package word). */
function expectedPinCount(req: BomRequirement): number | undefined {
  return (
    numericSpec(req.specs, 'pins') ??
    parsePinCount(stringSpec(req.specs, 'package') ?? '') ??
    parsePinCount(req.preferredPackage ?? '') ??
    parsePinCount(req.description)
  );
}

/** Enrich one normalized item with Golden Catalog + parametric DB metadata. */
function enrichFromSources(
  item: NormalizedLintItem,
  options: LintBomOptions,
): void {
  const lcsc = item.lcscId;
  if (lcsc === undefined) return;

  const entry = options.catalog?.parts.find(
    (p) => p.lcscId.toUpperCase() === lcsc.toUpperCase(),
  );
  if (entry !== undefined) {
    if (item.gender === undefined && entry.gender !== undefined) {
      item.gender = entry.gender;
    }
    if (item.capabilities === undefined && entry.capabilities !== undefined) {
      item.capabilities = entry.capabilities;
    }
    if (item.features.length === 0 && entry.features !== undefined) {
      item.features = entry.features;
    }
    for (const [key, value] of Object.entries(entry.specs ?? {})) {
      if (item.specs[key] === undefined) item.specs[key] = value;
    }
    if (item.dfmRisk === undefined && entry.dfmRisk !== undefined) {
      item.dfmRisk = entry.dfmRisk;
    }
    if (entry.dfmNotes !== undefined && entry.dfmNotes.trim().length > 0) {
      if (!item.dfmWarnings.includes(entry.dfmNotes)) {
        item.dfmWarnings.push(entry.dfmNotes);
      }
    }
  }

  const record = options.parametricDb?.getByLcscId(lcsc);
  if (record !== null && record !== undefined) {
    item.preferred = record.preferred === 1;
    if (item.stock === undefined && record.stock !== null) item.stock = record.stock;
    if (item.priceUsd === undefined && record.priceUsd !== null) {
      item.priceUsd = record.priceUsd;
    }
    if (item.gender === undefined && record.gender) item.gender = record.gender;
    if (item.mounting === undefined && record.mounting) item.mounting = record.mounting;
    if (item.capabilities === undefined && record.capabilities.length > 0) {
      const caps: Record<string, string | number | boolean> = {};
      for (const cap of record.capabilities) caps[cap] = true;
      item.capabilities = caps;
    }
    if (item.pinCount === undefined && record.pinCount) item.pinCount = record.pinCount;
    if (record.dfmRisk === 'high' && item.dfmRisk !== 'high') {
      item.dfmRisk = 'high';
    }
  }
}

/** Normalize proposal-stage items: requirement -> proposal top candidate. */
function normalizeProposalItems(
  spec: HardwareSpec,
  proposals: readonly BomProposalItem[],
  options: LintBomOptions,
): NormalizedLintItem[] {
  const byRole = new Map<string, BomProposalItem>();
  for (const proposal of proposals) {
    const key = proposal.role.trim().toLowerCase();
    if (!byRole.has(key)) byRole.set(key, proposal);
  }

  const items: NormalizedLintItem[] = [];
  spec.bomRequirements.forEach((req, reqIndex) => {
    const proposal = byRole.get(req.role.trim().toLowerCase());
    if (proposal === undefined || proposal.candidates.length === 0) {
      items.push(unresolvedItem(req, reqIndex));
      return;
    }
    const best = proposal.candidates[0] as (typeof proposal.candidates)[number];
    const anySatisfying = proposal.candidates.some((c) => c.satisfiesHardConstraints);
    const item: NormalizedLintItem = {
      req,
      reqIndex,
      reqId: requirementId(req, reqIndex),
      role: req.role,
      resolved: true,
      partKey: best.partKey,
      lcscId: best.lcscId,
      jlcTier: best.jlcTier,
      count: req.count,
      packageName: best.package,
      gender: best.gender,
      mounting: inferMountingFromPackage(best.package),
      pinCount:
        numericSpec(specsFromElectrical(best.electricalSpecs), 'pins') ??
        parsePinCount(best.description) ??
        parsePinCount(best.package) ??
        undefined,
      specs: specsFromElectrical(best.electricalSpecs),
      capabilities: best.capabilities,
      features: best.features,
      description: best.description,
      value: best.value,
      dfmRisk: best.dfmRisk,
      dfmWarnings:
        best.dfmNotes !== undefined && best.dfmNotes.trim().length > 0
          ? [best.dfmNotes]
          : [],
      stock: best.stock,
      priceUsd: best.priceUsd,
      preferred: false,
      hardConstraintsSatisfied: anySatisfying,
    };
    enrichFromSources(item, options);
    items.push(item);
  });
  return items;
}

/** Normalize locked-BOM items: requirement -> RequirementBinding -> LockedPart. */
function normalizeLockedItems(
  spec: HardwareSpec,
  bomLock: BomLock,
  resolutions: readonly RequirementResolution[] | undefined,
  options: LintBomOptions,
): { items: NormalizedLintItem[]; strayBindings: Array<{ reqId: string; partKey: string }> } {
  const partsByKey = new Map<string, LockedPart>();
  for (const part of bomLock.parts) partsByKey.set(part.partKey, part);

  const bindings = bomLock.requirementBindings ?? [];
  const bindingByReqId = new Map<string, (typeof bindings)[number]>();
  for (const binding of bindings) bindingByReqId.set(binding.reqId, binding);

  const resolutionByRole = new Map<string, RequirementResolution>();
  for (const resolution of resolutions ?? []) {
    if (!resolutionByRole.has(resolution.role)) resolutionByRole.set(resolution.role, resolution);
  }

  const items: NormalizedLintItem[] = [];
  const strayBindings: Array<{ reqId: string; partKey: string }> = [];

  spec.bomRequirements.forEach((req, reqIndex) => {
    const reqId = requirementId(req, reqIndex);
    const binding = bindingByReqId.get(reqId);
    const part = binding !== undefined ? partsByKey.get(binding.partKey) : undefined;
    if (binding === undefined || part === undefined) {
      items.push(unresolvedItem(req, reqIndex));
      return;
    }
    const resolution = resolutionByRole.get(req.role);
    const item: NormalizedLintItem = {
      req,
      reqIndex,
      reqId,
      role: req.role,
      resolved: true,
      partKey: part.partKey,
      lcscId: part.lcscId,
      jlcTier: part.jlcTier,
      count: binding.count,
      packageName: part.package,
      gender: undefined,
      mounting: inferMountingFromPackage(part.package),
      pinCount: part.pins.length > 0 ? part.pins.length : undefined,
      specs: {},
      capabilities: undefined,
      features: [],
      description: part.value,
      value: part.value,
      dfmRisk: undefined,
      dfmWarnings: part.dfmWarnings ?? [],
      stock: undefined,
      priceUsd: undefined,
      preferred: false,
      hardConstraintsSatisfied: true,
    };
    if (resolution !== undefined && resolution.warnings !== undefined) {
      for (const warning of resolution.warnings) {
        if (!item.dfmWarnings.includes(warning)) item.dfmWarnings.push(warning);
      }
    }
    enrichFromSources(item, options);
    items.push(item);
  });

  for (const binding of bindings) {
    const known = spec.bomRequirements.some(
      (req, idx) => requirementId(req, idx) === binding.reqId,
    );
    if (!known || !partsByKey.has(binding.partKey)) {
      strayBindings.push({ reqId: binding.reqId, partKey: binding.partKey });
    }
  }

  return { items, strayBindings };
}

// ---------------------------------------------------------------------------
// Shared keyword heuristics
// ---------------------------------------------------------------------------

function isCapacitorLike(item: NormalizedLintItem): boolean {
  return /capacitor|电容|\bcap\b/i.test(itemText(item));
}

function isResistorLike(item: NormalizedLintItem): boolean {
  return /resistor|电阻/i.test(itemText(item));
}

function isConnectorLike(item: NormalizedLintItem): boolean {
  return /connector|header|排针|排母|插座/i.test(itemText(item));
}

function isUsbCReceptacle(item: NormalizedLintItem): boolean {
  if (isResistorLike(item)) return false;
  return (
    item.features.some((f) => f === 'usb_c' || f === 'usb') ||
    /usb[\s_-]*c|type[\s_-]*c/i.test(itemText(item))
  );
}

function isLdoLike(item: NormalizedLintItem): boolean {
  const text = itemText(item);
  return (
    /\bldo\b|linear.?reg|ams1117|稳压/i.test(text) &&
    !/buck|boost|dc[-_]?dc|step[-_]?down|step[-_]?up|switch|降压|升压/i.test(text)
  );
}

function isBuckOrSwitchingLike(item: NormalizedLintItem): boolean {
  return /buck|mp1584|xl1509|tps5430|mt3608|降压|step[-_]?down|dc[-_]?dc|switching/i.test(
    itemText(item),
  );
}

function isTvsLike(item: NormalizedLintItem): boolean {
  return /tvs|sm[a-b]j|surge|浪涌|防浪涌/i.test(itemText(item));
}

function isInductorLike(item: NormalizedLintItem): boolean {
  return (
    /inductor|电感/i.test(itemText(item)) ||
    numericSpec(item.specs, 'inductanceH') !== undefined
  );
}

function isMcuLike(item: NormalizedLintItem): boolean {
  return /\bmcu\b|单片机|微控制器|microcontroller/i.test(itemText(item));
}

function isRs485Like(item: NormalizedLintItem): boolean {
  return /rs[\s_-]?485|sp3485|sit3485|tp8485|max485/i.test(itemText(item));
}

function isI2cLike(item: NormalizedLintItem): boolean {
  return /aht20|ina219|\bi2c\b|i²c/i.test(itemText(item));
}

/** Truthy capability keys of a `requiredCapabilities` record. */
function truthyCapabilityKeys(
  record: Record<string, string | number | boolean> | undefined,
): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(record ?? {})) {
    if (key.trim() === '') continue;
    if (typeof value === 'string' && value.trim().toLowerCase() === 'true') {
      keys.push(key);
      continue;
    }
    if (value !== undefined && value !== null && value !== '' && value !== false) {
      keys.push(key);
    }
  }
  return keys;
}

/** Whether a part advertises one required capability (map / feature / token). */
function partHasCapability(item: NormalizedLintItem, key: string): boolean {
  const cap = item.capabilities?.[key];
  if (cap !== undefined) return !(cap === false || cap === '' || cap === 0);
  if (item.features.some((f) => f.toLowerCase() === key.toLowerCase())) return true;
  const tokens = itemText(item).toLowerCase().split(/[^a-z0-9_]+/);
  return tokens.includes(key.toLowerCase());
}

// ---------------------------------------------------------------------------
// Rules B001–B009 (single implementation, fed by the normalized items)
// ---------------------------------------------------------------------------

/** B001: 100% requirement coverage — every requirement must resolve to a part. */
function ruleB001Coverage(
  items: readonly NormalizedLintItem[],
  issues: BomLintIssue[],
  mode: 'proposal' | 'locked',
  strayBindings: ReadonlyArray<{ reqId: string; partKey: string }>,
  partsEmpty: boolean,
  bindingsMissing: boolean,
): void {
  for (const item of items) {
    if (!item.resolved) {
      if (mode === 'proposal') {
        issues.push({
          code: 'B001',
          severity: 'error',
          role: item.role,
          reqId: item.reqId,
          message: `Requirement "${item.role}" has no proposal candidate (unresolved slot)`,
          suggestion: `Add a proposal with at least one candidate satisfying the hard constraints for requirement "${item.role}"`,
        });
      } else {
        issues.push({
          code: 'B001',
          severity: 'error',
          role: item.role,
          reqId: item.reqId,
          message: `Requirement "${item.reqId}" (${item.role}) is not bound to an existing LockedPart in the locked BOM (unresolved slot)`,
          suggestion: `Bind requirement "${item.reqId}" to a LockedPart via requirementBindings`,
        });
      }
      continue;
    }
    if (mode === 'proposal' && !item.hardConstraintsSatisfied) {
      issues.push({
        code: 'B001',
        severity: 'error',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Requirement "${item.role}" (reqId "${item.reqId}") has proposal candidates but none satisfies all hard constraints`,
        suggestion: `Replace the candidates with at least one part satisfying the hard constraints for requirement "${item.role}"`,
      });
    }
  }
  for (const stray of strayBindings) {
    issues.push({
      code: 'B001',
      severity: 'error',
      reqId: stray.reqId,
      partKey: stray.partKey,
      message: `Requirement binding "${stray.reqId}" references unknown partKey "${stray.partKey}" or an unknown requirement`,
      suggestion: `Remove or repair the stale requirement binding "${stray.reqId}"`,
    });
  }
  if (bindingsMissing) {
    issues.push({
      code: 'B001',
      severity: 'error',
      message: 'Locked BOM has no requirementBindings; 100% requirement coverage cannot be verified',
      suggestion: 'Regenerate the locked BOM so every requirement is bound to a LockedPart',
    });
  }
  if (partsEmpty) {
    issues.push({
      code: 'B001',
      severity: 'error',
      message: 'Locked BOM has zero parts; requirements cannot be covered',
      suggestion: 'Resolve every requirement against the live library before locking the BOM',
    });
  }
}

/** B002: voltage derating & industrial-rail safety (cap ratings, LDO heat, TVS). */
function ruleB002VoltageDerating(
  items: readonly NormalizedLintItem[],
  spec: HardwareSpec,
  issues: BomLintIssue[],
): void {
  const maxRailV = Math.max(
    spec.maxVoltageV,
    ...spec.powerRails.map((rail) => rail.maxVoltageV ?? rail.nominalVoltageV),
    0,
  );

  for (const item of items) {
    if (!item.resolved || !isCapacitorLike(item)) continue;
    const capVoltageV =
      numericSpec(item.specs, 'voltageV') ?? parseVoltageVolts(itemText(item));
    if (capVoltageV === undefined || capVoltageV <= 0) continue;
    const capF =
      numericSpec(item.specs, 'capacitanceF') ??
      parseCapacitanceFarads(itemText(item));
    const isBulkLike =
      (capF !== undefined && capF >= 1e-6) ||
      /bulk|vin|vbus|24v|input|filter/i.test(itemText(item));
    if (!isBulkLike && maxRailV < 12) continue;
    if (capVoltageV < maxRailV) {
      issues.push({
        code: 'B002',
        severity: 'error',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Capacitor "${item.partKey ?? item.lcscId ?? item.role}" rated ${capVoltageV}V is below the ${maxRailV}V rail (no voltage derating margin)`,
        suggestion: `Use a capacitor rated >= ${Math.ceil(maxRailV * 1.5)}V on the ${maxRailV}V rail`,
      });
    } else if (capVoltageV < maxRailV * 1.5) {
      issues.push({
        code: 'B002',
        severity: 'warning',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Capacitor "${item.partKey ?? item.lcscId ?? item.role}" rated ${capVoltageV}V gives less than 1.5x derating on the ${maxRailV}V rail`,
        suggestion: `Prefer a capacitor rated >= ${Math.ceil(maxRailV * 1.5)}V on the ${maxRailV}V rail`,
      });
    }
  }

  if (maxRailV >= 15) {
    const hasLdo = items.some((item) => item.resolved && isLdoLike(item));
    const hasBuck = items.some((item) => item.resolved && isBuckOrSwitchingLike(item));
    if (hasLdo && !hasBuck) {
      issues.push({
        code: 'B002',
        severity: 'warning',
        message: `BOM uses an LDO on a ${maxRailV}V rail without a buck/switching converter; linear regulation dissipates excessive heat`,
        suggestion: 'Prefer a buck converter such as XL1509 / MP1584 / TPS5430 for high-voltage rails',
      });
    }
    if (maxRailV >= 18) {
      const hasTvs = items.some((item) => item.resolved && isTvsLike(item));
      if (!hasTvs) {
        issues.push({
          code: 'B002',
          severity: 'warning',
          message: `High-voltage rail ${maxRailV}V lacks TVS / surge protection (SMAJ/SMBJ input clamp)`,
          suggestion: 'Add a TVS diode such as SMAJ24CA / SMBJ24CA on the input rail',
        });
      }
    }
  }
}

/** B003: current-sense / shunt power rating (0402/0603 low-ohmic shunts overheat). */
function ruleB003ShuntPower(items: readonly NormalizedLintItem[], issues: BomLintIssue[]): void {
  for (const item of items) {
    if (!item.resolved || !isResistorLike(item)) continue;
    const ohms =
      numericSpec(item.specs, 'ohms') ?? parseResistanceOhms(itemText(item));
    const isShunt =
      (ohms !== undefined && ohms <= 0.5) ||
      /shunt|current.?sense|采样|检流|分流/i.test(itemText(item));
    if (!isShunt) continue;
    const powerW =
      numericSpec(item.specs, 'powerW') ?? parsePowerWatts(itemText(item));
    const pkgNorm = normalizePackageName(item.packageName);
    const smallPackage = pkgNorm === '0402' || pkgNorm === '0603';
    const underrated =
      (powerW !== undefined && powerW < 0.25) ||
      (smallPackage && (powerW === undefined || powerW < 0.25));
    if (!underrated) continue;
    issues.push({
      code: 'B003',
      severity: 'error',
      role: item.role,
      reqId: item.reqId,
      partKey: item.partKey,
      lcscId: item.lcscId,
      message: `Shunt "${item.partKey ?? item.lcscId ?? item.role}" (${item.packageName ?? 'unknown package'}) is underrated for current sensing`,
      suggestion: 'Use a >= 0.25W 0805/1206 shunt such as C25334 or C2929805',
    });
  }
}

/** B004: connector gender, mounting & pin-count parity. */
function ruleB004ConnectorParity(items: readonly NormalizedLintItem[], issues: BomLintIssue[]): void {
  for (const item of items) {
    if (!item.resolved) continue;
    if (
      (item.req.gender === 'male' || item.req.gender === 'female') &&
      item.gender !== undefined &&
      item.gender !== 'na' &&
      item.gender !== item.req.gender
    ) {
      issues.push({
        code: 'B004',
        severity: 'error',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Connector "${item.partKey ?? item.lcscId ?? item.role}" is ${item.gender}, requirement "${item.role}" requires ${item.req.gender}`,
        suggestion: `Select a ${item.req.gender} connector matching requirement "${item.role}"`,
      });
    }
    if (
      (item.req.mounting === 'through_hole' || item.req.mounting === 'smd') &&
      item.mounting !== undefined &&
      item.mounting !== item.req.mounting
    ) {
      issues.push({
        code: 'B004',
        severity: 'error',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Connector "${item.partKey ?? item.lcscId ?? item.role}" is ${item.mounting}, requirement "${item.role}" requires ${item.req.mounting}`,
        suggestion: `Select a ${item.req.mounting} connector matching requirement "${item.role}"`,
      });
    }
    const expectedPins = expectedPinCount(item.req);
    const partPins = item.pinCount;
    if (expectedPins !== undefined && partPins !== undefined && expectedPins !== partPins) {
      issues.push({
        code: 'B004',
        severity: 'error',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Connector "${item.partKey ?? item.lcscId ?? item.role}" has ${partPins} pins, requirement "${item.role}" expects ${expectedPins}`,
        suggestion: `Select a connector with ${expectedPins} pins for requirement "${item.role}"`,
      });
    }
  }
}

/** B005: required capability gap against part capabilities / features / tokens. */
function ruleB005CapabilityGap(items: readonly NormalizedLintItem[], issues: BomLintIssue[]): void {
  for (const item of items) {
    if (!item.resolved) continue;
    const required = truthyCapabilityKeys(item.req.requiredCapabilities);
    if (required.length === 0) continue;
    const missing = required.filter((key) => !partHasCapability(item, key));
    if (missing.length === 0) continue;
    issues.push({
      code: 'B005',
      severity: 'error',
      role: item.role,
      reqId: item.reqId,
      partKey: item.partKey,
      lcscId: item.lcscId,
      message: `Part "${item.partKey ?? item.lcscId ?? item.role}" is missing required capabilities: ${missing.join(', ')}`,
      suggestion: `Select a part declaring capabilities ${missing.map((k) => `"${k}"`).join(', ')} for requirement "${item.role}"`,
    });
  }
}

/** B006: USB-C 5.1k CC pulldowns (error on 16P, warning on generic Type-C). */
function ruleB006UsbCcPulldowns(items: readonly NormalizedLintItem[], issues: BomLintIssue[]): void {
  const usbCItems = items.filter((item) => item.resolved && isUsbCReceptacle(item));
  if (usbCItems.length === 0) return;
  const is16P = usbCItems.some(
    (item) => item.pinCount === 16 || /16\s*p\b/i.test(itemText(item)),
  );
  const ccOhms = (item: NormalizedLintItem): number | undefined =>
    numericSpec(item.specs, 'ohms') ?? parseResistanceOhms(itemText(item));
  const ccResistors = items.filter(
    (item) =>
      item.resolved &&
      isResistorLike(item) &&
      ccOhms(item) !== undefined &&
      ccOhms(item)! >= 4800 &&
      ccOhms(item)! <= 5400,
  );
  const ccCount = ccResistors.reduce((sum, item) => sum + item.count, 0);
  if (ccCount === 0) {
    issues.push({
      code: 'B006',
      severity: is16P ? 'error' : 'warning',
      message: is16P
        ? 'USB-C 16P receptacle has no ~5.1kΩ CC pulldown resistor; USB-C detection will fail'
        : 'USB-C receptacle has no ~5.1kΩ CC pulldown resistor',
      suggestion: 'Add 5.1kΩ CC pulldown resistors (>= 2 for standalone resistor BOMs)',
    });
  } else if (ccCount < 2) {
    issues.push({
      code: 'B006',
      severity: 'warning',
      message: `Only ${ccCount} x ~5.1kΩ CC pulldown resistor present; USB-C CC detection wants 2`,
      suggestion: 'Add a second 5.1kΩ CC pulldown resistor',
    });
  }
}

/** B007: critical companion passives (decoupling / termination / pull-ups / inductor). */
function ruleB007CompanionPassives(items: readonly NormalizedLintItem[], issues: BomLintIssue[]): void {
  const resolved = items.filter((item) => item.resolved);
  const capF = (item: NormalizedLintItem): number | undefined =>
    numericSpec(item.specs, 'capacitanceF') ??
    parseCapacitanceFarads(itemText(item));
  const ohms = (item: NormalizedLintItem): number | undefined =>
    numericSpec(item.specs, 'ohms') ?? parseResistanceOhms(itemText(item));

  const hasMcu = resolved.some((item) => isMcuLike(item));
  const hasDecoupling = resolved.some(
    (item) =>
      isCapacitorLike(item) &&
      capF(item) !== undefined &&
      capF(item)! >= 9e-8 &&
      capF(item)! <= 1.1e-7,
  );
  if (hasMcu && !hasDecoupling) {
    issues.push({
      code: 'B007',
      severity: 'warning',
      message: 'MCU present without any ~100nF decoupling capacitor',
      suggestion: 'Add a 100nF decoupling capacitor near the MCU supply pins',
    });
  }

  const hasRs485 = resolved.some((item) => isRs485Like(item));
  const hasTermination = resolved.some(
    (item) =>
      isResistorLike(item) &&
      ohms(item) !== undefined &&
      ohms(item)! >= 110 &&
      ohms(item)! <= 130,
  );
  if (hasRs485 && !hasTermination) {
    issues.push({
      code: 'B007',
      severity: 'warning',
      message: 'RS485 transceiver present without a 120Ω termination resistor',
      suggestion: 'Add a 120Ω termination resistor on the RS485 bus differential pair',
    });
  }

  const hasI2c = resolved.some((item) => isI2cLike(item));
  const hasPullup = resolved.some(
    (item) =>
      isResistorLike(item) &&
      ohms(item) !== undefined &&
      ohms(item)! >= 2000 &&
      ohms(item)! <= 10000,
  );
  if (hasI2c && !hasPullup) {
    issues.push({
      code: 'B007',
      severity: 'warning',
      message: 'I2C device/sensor present without a 2k–10k pull-up resistor',
      suggestion: 'Add 4.7k–10k pull-up resistors on the I2C SDA/SCL lines',
    });
  }

  const hasConverter = resolved.some(
    (item) =>
      isBuckOrSwitchingLike(item) ||
      item.features.some((f) => f === 'buck_converter' || f === 'boost'),
  );
  const hasInductor = resolved.some((item) => isInductorLike(item));
  if (hasConverter && !hasInductor) {
    issues.push({
      code: 'B007',
      severity: 'warning',
      message: 'Buck/boost converter present without a power inductor',
      suggestion: 'Add a power inductor (e.g. 10uH shielded SMD inductor) for the converter',
    });
  }
}

/** B008: V1 DFM & package risk (fine-pitch leadless ban, avoid list, high DFM risk). */
function ruleB008DfmPackageRisk(
  items: readonly NormalizedLintItem[],
  globalPrefs: BomPreferences | undefined,
  issues: BomLintIssue[],
): void {
  const avoided = (globalPrefs?.avoidPackages ?? [])
    .map((pkg) => normalizePackageName(pkg))
    .filter((pkg): pkg is string => pkg !== undefined && pkg.length > 0);

  for (const item of items) {
    if (!item.resolved) continue;
    const pkgNorm = normalizePackageName(item.packageName) ?? item.packageName ?? '';
    if (/\b(BGA|WLCSP|CSP|FBGA|VFBGA|TFBGA|UFBGA)\b/i.test(pkgNorm)) {
      issues.push({
        code: 'B008',
        severity: 'error',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Package "${item.packageName}" is a fine-pitch leadless package prohibited in V1`,
        suggestion: 'Replace with an SOP/TSSOP/QFN-visible V1-compatible package',
      });
    }
    if (avoided.includes(pkgNorm)) {
      issues.push({
        code: 'B008',
        severity: 'error',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Package "${item.packageName}" violates avoidPackages [${avoided.join(', ')}]`,
        suggestion: `Select a part in an allowed package for requirement "${item.role}"`,
      });
    }
    const highDfm =
      item.dfmRisk === 'high' ||
      /dfm risk high|layer-12 slot|slot region/i.test(item.dfmWarnings.join(' '));
    if (highDfm) {
      issues.push({
        code: 'B008',
        severity: 'warning',
        role: item.role,
        reqId: item.reqId,
        partKey: item.partKey,
        lcscId: item.lcscId,
        message: `Part "${item.partKey ?? item.lcscId ?? item.role}" carries high DFM risk`,
        suggestion: 'Prefer C2765186 (16P) or C456012 (6P power-only) USB-C variants',
      });
    }
  }
}

/** Build the deterministic cost summary across unique SKUs. */
function buildCostSummary(items: readonly NormalizedLintItem[]): BomCostSummary {
  interface Sku {
    partKey: string;
    jlcTier: 'basic' | 'extended';
    preferred: boolean;
    stock: number | null;
    priceUsd: number | null;
    neededCount: number;
  }
  const skus = new Map<string, Sku>();
  for (const item of items) {
    if (!item.resolved || item.lcscId === undefined) continue;
    const key = item.lcscId.toUpperCase();
    const existing = skus.get(key);
    if (existing === undefined) {
      skus.set(key, {
        partKey: item.partKey ?? item.lcscId,
        jlcTier: item.jlcTier,
        preferred: item.preferred,
        stock: item.stock ?? null,
        priceUsd: item.priceUsd ?? null,
        neededCount: item.count,
      });
      continue;
    }
    existing.neededCount += item.count;
    if (existing.stock === null && item.stock !== undefined) existing.stock = item.stock;
    if (existing.priceUsd === null && item.priceUsd !== undefined) {
      existing.priceUsd = item.priceUsd;
    }
    if (item.preferred) existing.preferred = true;
  }

  let basicCount = 0;
  let preferredCount = 0;
  let extendedCount = 0;
  let totalInstances = 0;
  let unitCost = 0;
  const lowStockPartKeys: string[] = [];
  for (const sku of skus.values()) {
    totalInstances += sku.neededCount;
    unitCost += (sku.priceUsd ?? 0) * sku.neededCount;
    if (sku.jlcTier === 'basic') basicCount += 1;
    else if (sku.preferred) preferredCount += 1;
    else extendedCount += 1;
    if (sku.stock !== null && sku.stock < sku.neededCount * 10) {
      lowStockPartKeys.push(sku.partKey);
    }
  }
  return {
    uniqueParts: skus.size,
    totalInstances,
    basicCount,
    preferredCount,
    extendedCount,
    estimatedExtendedFeeUsd: extendedCount * 3,
    unitPartsCostUsd: Math.round(unitCost * 10000) / 10000,
    lowStockPartKeys,
  };
}

/** B009: extended-fee & stock sanity — consumes the prebuilt cost summary. */
function ruleB009CostStock(
  items: readonly NormalizedLintItem[],
  issues: BomLintIssue[],
  costSummary: BomCostSummary,
): void {
  if (costSummary.uniqueParts === 0) return;
  if (costSummary.extendedCount > 0) {
    issues.push({
      code: 'B009',
      severity: 'warning',
      message: `Extended JIT fee: $${costSummary.estimatedExtendedFeeUsd} USD across ${costSummary.extendedCount} extended SKU(s)`,
      suggestion: 'Prefer JLCPCB Basic parts where coverage allows to avoid the extended fee',
    });
  }
  for (const partKey of costSummary.lowStockPartKeys) {
    issues.push({
      code: 'B009',
      severity: 'warning',
      partKey,
      message: `Low stock for "${partKey}": verified stock is below 10x the BOM need`,
      suggestion: 'Consider an alternate SKU or restock before ordering',
    });
  }
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/** Assemble the report: run rules B001–B009 in deterministic order. */
function assembleReport(
  spec: HardwareSpec,
  items: readonly NormalizedLintItem[],
  mode: 'proposal' | 'locked',
  strayBindings: ReadonlyArray<{ reqId: string; partKey: string }>,
  options: LintBomOptions | undefined,
  partsEmpty = false,
  bindingsMissing = false,
): BomLintReport {
  const issues: BomLintIssue[] = [];
  const globalPrefs = options?.globalPrefs;

  ruleB001Coverage(items, issues, mode, strayBindings, partsEmpty, bindingsMissing);
  ruleB002VoltageDerating(items, spec, issues);
  ruleB003ShuntPower(items, issues);
  ruleB004ConnectorParity(items, issues);
  ruleB005CapabilityGap(items, issues);
  ruleB006UsbCcPulldowns(items, issues);
  ruleB007CompanionPassives(items, issues);
  ruleB008DfmPackageRisk(items, globalPrefs, issues);

  const costSummary = buildCostSummary(items);
  ruleB009CostStock(items, issues, costSummary);

  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const warningCount = issues.filter((issue) => issue.severity === 'warning').length;
  const unresolvedSlots =
    items.filter((item) => !item.resolved || (mode === 'proposal' && !item.hardConstraintsSatisfied)).length;

  return {
    ok: errorCount === 0,
    errorCount,
    warningCount,
    issues,
    unresolvedSlots,
    costSummary,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Lint a proposal-stage BOM (`proposeBomForSpec` output) against the spec:
 * requirement coverage (B001), engineering rules B002–B009 and the cost
 * summary. Never throws on advisory data.
 */
export function lintBomProposal(
  spec: HardwareSpec,
  proposals: readonly BomProposalItem[],
  options?: LintBomOptions,
): BomLintReport {
  const items = normalizeProposalItems(spec, proposals, options ?? {});
  return assembleReport(spec, items, 'proposal', [], options);
}

/**
 * Lint a locked BOM (`resolveBomFromSpec` output) against the spec: binding
 * coverage (B001), engineering rules B002–B009 and the cost summary. Never
 * throws on advisory data.
 */
export function lintLockedBom(
  spec: HardwareSpec,
  bomLock: BomLock,
  options?: LintBomOptions,
): BomLintReport {
  const { items, strayBindings } = normalizeLockedItems(
    spec,
    bomLock,
    options?.resolutions,
    options ?? {},
  );
  return assembleReport(
    spec,
    items,
    'locked',
    strayBindings,
    options,
    bomLock.parts.length === 0,
    (bomLock.requirementBindings ?? []).length === 0 && spec.bomRequirements.length > 0,
  );
}
