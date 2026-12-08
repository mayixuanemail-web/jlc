/**
 * Thin curated engineering overlay + declarative role-to-query rules +
 * quantity-aware assembly cost estimation and BOM SKU consolidation hints.
 *
 * Design contract:
 * - Open-source parametric databases (CDFER / jlcparts SQLite) own all objective
 *   part facts (full passive/active catalog, stock, pricing tiers, specs).
 * - `role-rules.json` maps semantic circuit roles (e.g. `cc_pulldown_resistor`,
 *   `i2c_pullup`, `decoupling_cap`) to deterministic `ParametricSearchQuery`
 *   constraints rather than hardcoding static passive LCSC IDs.
 * - `part-overrides.json` stores only engineering knowledge absent from upstream
 *   databases: DFM risk warnings, known-bad blocklists, preferred replacements,
 *   and verified connector edge orientations.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LcscIdSchema } from '@jlc/ir';
import { z } from 'zod';
import { CatalogError } from './errors.js';
import type { ParametricSearchQuery } from './parametric-db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_ROLE_RULES_PATH = resolve(__dirname, '../data/role-rules.json');
export const DEFAULT_PART_OVERRIDES_PATH = resolve(__dirname, '../data/part-overrides.json');

/** Default JLCPCB SMT extended-part loading fee per unique extended SKU (USD). */
export const DEFAULT_EXTENDED_LOADING_FEE_USD = 3;

// ---------------------------------------------------------------------------
// 1. Role Rules Schema & Matcher
// ---------------------------------------------------------------------------

export const RoleQueryConstraintSchema = z
  .object({
    query: z.string().min(1).optional(),
    category: z.string().min(1).optional(),
    package: z.string().min(1).optional(),
    basicOnly: z.boolean().optional(),
    inStockOnly: z.boolean().optional(),
    minStock: z.number().int().nonnegative().optional(),
    ohms: z.number().finite().nonnegative().optional(),
    ohmsTolerancePct: z.number().finite().positive().optional(),
    ohmsMin: z.number().finite().nonnegative().optional(),
    ohmsMax: z.number().finite().nonnegative().optional(),
    farads: z.number().finite().positive().optional(),
    faradsTolerancePct: z.number().finite().positive().optional(),
    faradsMin: z.number().finite().positive().optional(),
    faradsMax: z.number().finite().positive().optional(),
    henrys: z.number().finite().positive().optional(),
    henrysMin: z.number().finite().positive().optional(),
    henrysMax: z.number().finite().positive().optional(),
    minPowerW: z.number().finite().positive().optional(),
    minVoltageV: z.number().finite().positive().optional(),
    minCurrentA: z.number().finite().positive().optional(),
    pinCount: z.number().int().positive().optional(),
    pitchMm: z.number().finite().positive().optional(),
  })
  .strict();

export const RoleRuleSchema = z
  .object({
    id: z.string().min(1),
    roles: z.array(z.string().min(1)).min(1),
    aliases: z.array(z.string().min(1)).optional(),
    description: z.string().min(1),
    query: RoleQueryConstraintSchema,
    defaultPackage: z.string().min(1).optional(),
  })
  .strict();

export const RoleRulesFileSchema = z
  .object({
    schemaVersion: z.string().min(1),
    updatedAt: z.string().min(1),
    rules: z.array(RoleRuleSchema).min(1),
  })
  .strict();

export type RoleRule = z.infer<typeof RoleRuleSchema>;
export type RoleRulesFile = z.infer<typeof RoleRulesFileSchema>;

export function loadRoleRules(filePath = DEFAULT_ROLE_RULES_PATH): RoleRulesFile {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Failed to read role rules file "${filePath}"`,
      { filePath },
      err,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Invalid JSON in role rules file "${filePath}"`,
      { filePath },
      err,
    );
  }
  const checked = RoleRulesFileSchema.safeParse(parsed);
  if (!checked.success) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Role rules file failed schema validation: ${checked.error.message}`,
      { filePath, issues: checked.error.issues },
      checked.error,
    );
  }
  return checked.data;
}

function normalizeToken(text: string): string {
  return text.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * Match a semantic role (and optional description) to a curated role rule and
 * return a ready-to-execute `ParametricSearchQuery` (optionally overriding package
 * and minimum stock for the target board quantity).
 */
export function matchRoleRule(
  rulesFile: RoleRulesFile,
  role: string,
  options?: {
    description?: string;
    preferredPackage?: string;
    minStock?: number;
    allowExtended?: boolean;
  },
): { rule: RoleRule; query: ParametricSearchQuery } | undefined {
  const normRole = normalizeToken(role);
  const descLower = (options?.description ?? '').trim().toLowerCase();

  let matched: RoleRule | undefined;
  for (const rule of rulesFile.rules) {
    if (rule.roles.some((r) => normalizeToken(r) === normRole)) {
      matched = rule;
      break;
    }
  }

  if (!matched && descLower.length > 0) {
    for (const rule of rulesFile.rules) {
      if (
        (rule.aliases ?? []).some((alias) => descLower.includes(alias.toLowerCase())) ||
        rule.roles.some((r) => descLower.includes(r.toLowerCase().replace(/_/g, ' ')))
      ) {
        matched = rule;
        break;
      }
    }
  }

  if (!matched) return undefined;

  const query: ParametricSearchQuery = {
    ...matched.query,
    package: options?.preferredPackage ?? matched.query.package ?? matched.defaultPackage,
    minStock: options?.minStock ?? matched.query.minStock,
    basicOnly: options?.allowExtended ? false : matched.query.basicOnly,
  };

  return { rule: matched, query };
}

// ---------------------------------------------------------------------------
// 2. Part Overrides (DFM Risk / Blocklist / Anchor Overlay)
// ---------------------------------------------------------------------------

export const PartOverrideSchema = z
  .object({
    lcscId: LcscIdSchema,
    kind: z.enum(['dfm_warning', 'blocklist', 'anchor']),
    dfmRisk: z.enum(['low', 'medium', 'high']).optional(),
    dfmNotes: z.string().min(1).optional(),
    preferredReplacementLcscId: LcscIdSchema.optional(),
    recommendedEdgeOrientationDeg: z.record(z.string(), z.number().finite()).optional(),
  })
  .strict();

export const PartOverridesFileSchema = z
  .object({
    schemaVersion: z.string().min(1),
    updatedAt: z.string().min(1),
    overrides: z.array(PartOverrideSchema),
  })
  .strict();

export type PartOverride = z.infer<typeof PartOverrideSchema>;
export type PartOverridesFile = z.infer<typeof PartOverridesFileSchema>;

export function loadPartOverrides(
  filePath = DEFAULT_PART_OVERRIDES_PATH,
): PartOverridesFile {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Failed to read part overrides file "${filePath}"`,
      { filePath },
      err,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Invalid JSON in part overrides file "${filePath}"`,
      { filePath },
      err,
    );
  }
  const checked = PartOverridesFileSchema.safeParse(parsed);
  if (!checked.success) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Part overrides file failed schema validation: ${checked.error.message}`,
      { filePath, issues: checked.error.issues },
      checked.error,
    );
  }
  return checked.data;
}

export function getPartOverride(
  overridesFile: PartOverridesFile,
  lcscId: string,
): PartOverride | undefined {
  const target = lcscId.trim().toUpperCase();
  return overridesFile.overrides.find((o) => o.lcscId.toUpperCase() === target);
}

// ---------------------------------------------------------------------------
// 3. Match Confidence Classification
// ---------------------------------------------------------------------------

export type BomMatchStatus = 'preassigned' | 'matched' | 'needs_review';

export function classifyMatchConfidence(input: {
  pinnedLcscId?: string;
  isPassive: boolean;
  matchedByNumericSpec: boolean;
  isBlocklisted?: boolean;
  dfmRisk?: 'low' | 'medium' | 'high';
}): { status: BomMatchStatus; reason: string } {
  if (input.isBlocklisted) {
    return {
      status: 'needs_review',
      reason: 'Part is blocklisted in curated engineering overlay',
    };
  }
  if (input.dfmRisk === 'high') {
    return {
      status: 'needs_review',
      reason: 'Part carries a high DFM risk warning in curated engineering overlay',
    };
  }
  if (input.pinnedLcscId) {
    return { status: 'preassigned', reason: 'Pinned explicitly by LCSC ID' };
  }
  if (input.isPassive && input.matchedByNumericSpec) {
    return { status: 'matched', reason: 'Exact parametric passive match' };
  }
  return {
    status: 'needs_review',
    reason: 'Non-passive or text-matched part — verify MPN, pinout, and datasheet',
  };
}

// ---------------------------------------------------------------------------
// 4. Quantity-Aware Assembly Cost Estimator (with deduplicated loading fees)
// ---------------------------------------------------------------------------

export interface PriceBreak {
  minQty: number;
  unitPriceUsd: number;
}

export interface BomCostLineInput {
  lcscId: string;
  refs: readonly string[];
  qtyPerBoard: number;
  tier: 'basic' | 'preferred' | 'extended';
  unitPriceUsd?: number;
  priceBreaks?: readonly PriceBreak[];
  attritionQty?: number;
  jlcAssemblyStock?: number | null;
}

export interface BomCostLineBreakdown {
  lcscId: string;
  refs: string[];
  totalNeededQty: number;
  orderQty: number;
  unitPriceUsd: number;
  componentCostUsd: number;
  loadingFeeUsd: number;
  tier: 'basic' | 'preferred' | 'extended';
  stockRisk: 'ok' | 'low' | 'insufficient' | 'unknown';
}

export interface AssemblyCostEstimate {
  boardQty: number;
  uniqueParts: number;
  basicSkuCount: number;
  preferredSkuCount: number;
  extendedSkuCount: number;
  componentsTotalUsd: number;
  loadingFeesTotalUsd: number;
  grandTotalUsd: number;
  perBoardUsd: number;
  lines: BomCostLineBreakdown[];
}

export function resolveUnitPriceForQty(
  orderQty: number,
  priceBreaks?: readonly PriceBreak[],
  fallbackUnitPriceUsd?: number,
): number {
  if (priceBreaks && priceBreaks.length > 0) {
    const sorted = [...priceBreaks].sort((a, b) => a.minQty - b.minQty);
    let chosen = sorted[0]?.unitPriceUsd ?? 0;
    for (const tier of sorted) {
      if (orderQty >= tier.minQty) {
        chosen = tier.unitPriceUsd;
      } else {
        break;
      }
    }
    return chosen;
  }
  return fallbackUnitPriceUsd ?? 0;
}

/**
 * Estimate PCBA component + extended loading fees for `boardQty` boards.
 * Consolidates identical LCSC IDs across multiple BOM lines so the $3 extended
 * loading fee is never double-charged for the same reel.
 */
export function estimateAssemblyCost(
  inputs: readonly BomCostLineInput[],
  boardQty: number,
  options?: {
    extendedFeeUsd?: number;
    waivePreferredFee?: boolean;
    stockSafetyMultiplier?: number;
  },
): AssemblyCostEstimate {
  const safeBoardQty = Math.max(1, Math.floor(boardQty));
  const extendedFeeUsd = options?.extendedFeeUsd ?? DEFAULT_EXTENDED_LOADING_FEE_USD;
  const waivePreferredFee = options?.waivePreferredFee ?? true;
  const safetyMult = options?.stockSafetyMultiplier ?? 5;

  const grouped = new Map<
    string,
    {
      lcscId: string;
      refs: string[];
      qtyPerBoard: number;
      tier: 'basic' | 'preferred' | 'extended';
      unitPriceUsd?: number;
      priceBreaks?: readonly PriceBreak[];
      attritionQty: number;
      jlcAssemblyStock?: number | null;
    }
  >();

  for (const item of inputs) {
    const key = item.lcscId.trim().toUpperCase();
    const existing = grouped.get(key);
    if (existing) {
      existing.refs.push(...item.refs);
      existing.qtyPerBoard += item.qtyPerBoard;
      existing.attritionQty = Math.max(existing.attritionQty, item.attritionQty ?? 0);
    } else {
      grouped.set(key, {
        lcscId: key,
        refs: [...item.refs],
        qtyPerBoard: item.qtyPerBoard,
        tier: item.tier,
        unitPriceUsd: item.unitPriceUsd,
        priceBreaks: item.priceBreaks,
        attritionQty: item.attritionQty ?? 0,
        jlcAssemblyStock: item.jlcAssemblyStock,
      });
    }
  }

  const lines: BomCostLineBreakdown[] = [];
  let basicSkuCount = 0;
  let preferredSkuCount = 0;
  let extendedSkuCount = 0;
  let componentsTotalUsd = 0;
  let loadingFeesTotalUsd = 0;

  for (const entry of grouped.values()) {
    const totalNeededQty = entry.qtyPerBoard * safeBoardQty;
    const orderQty = totalNeededQty + entry.attritionQty;
    const unitPriceUsd = resolveUnitPriceForQty(
      orderQty,
      entry.priceBreaks,
      entry.unitPriceUsd,
    );
    const componentCostUsd = Math.round(unitPriceUsd * orderQty * 10000) / 10000;

    let loadingFeeUsd = 0;
    if (entry.tier === 'basic') {
      basicSkuCount += 1;
    } else if (entry.tier === 'preferred') {
      preferredSkuCount += 1;
      loadingFeeUsd = waivePreferredFee ? 0 : extendedFeeUsd;
    } else {
      extendedSkuCount += 1;
      loadingFeeUsd = extendedFeeUsd;
    }

    let stockRisk: BomCostLineBreakdown['stockRisk'] = 'unknown';
    if (typeof entry.jlcAssemblyStock === 'number') {
      if (entry.jlcAssemblyStock < orderQty) {
        stockRisk = 'insufficient';
      } else if (entry.jlcAssemblyStock < orderQty * safetyMult) {
        stockRisk = 'low';
      } else {
        stockRisk = 'ok';
      }
    }

    componentsTotalUsd += componentCostUsd;
    loadingFeesTotalUsd += loadingFeeUsd;

    lines.push({
      lcscId: entry.lcscId,
      refs: entry.refs,
      totalNeededQty,
      orderQty,
      unitPriceUsd,
      componentCostUsd,
      loadingFeeUsd,
      tier: entry.tier,
      stockRisk,
    });
  }

  componentsTotalUsd = Math.round(componentsTotalUsd * 100) / 100;
  loadingFeesTotalUsd = Math.round(loadingFeesTotalUsd * 100) / 100;
  const grandTotalUsd = Math.round((componentsTotalUsd + loadingFeesTotalUsd) * 100) / 100;
  const perBoardUsd = Math.round((grandTotalUsd / safeBoardQty) * 10000) / 10000;

  return {
    boardQty: safeBoardQty,
    uniqueParts: lines.length,
    basicSkuCount,
    preferredSkuCount,
    extendedSkuCount,
    componentsTotalUsd,
    loadingFeesTotalUsd,
    grandTotalUsd,
    perBoardUsd,
    lines,
  };
}

// ---------------------------------------------------------------------------
// 5. BOM SKU Consolidation Hints (Reel & Package Convergence)
// ---------------------------------------------------------------------------

export interface BomConsolidationItem {
  lcscId: string;
  refs: readonly string[];
  category: string;
  valueKey: string;
  package: string;
  tier: 'basic' | 'preferred' | 'extended';
  voltageV?: number;
}

export interface BomConsolidationHint {
  kind: 'package_split' | 'voltage_upgrade_merge';
  affectedLcscIds: string[];
  affectedRefs: string[];
  recommendedTargetLcscId: string;
  estimatedFeeSavingUsd: number;
  message: string;
}

/**
 * Detect passive SKU fragmentation across a BOM:
 * - `package_split`: identical passive value scattered across multiple packages (e.g. 100nF in 0603 & 0805).
 * - `voltage_upgrade_merge`: identical capacitor value & package with multiple voltage ratings where
 *   the higher-voltage SKU can subsume the lower-voltage SKU to eliminate a reel / extended fee.
 */
export function consolidateBomHints(
  items: readonly BomConsolidationItem[],
  extendedFeeUsd = DEFAULT_EXTENDED_LOADING_FEE_USD,
): BomConsolidationHint[] {
  const hints: BomConsolidationHint[] = [];
  const passiveCats = new Set(['resistor', 'capacitor', 'inductor']);

  const byValue = new Map<string, BomConsolidationItem[]>();
  for (const item of items) {
    if (!passiveCats.has(item.category.toLowerCase())) continue;
    const key = `${item.category.toLowerCase()}::${item.valueKey.trim().toLowerCase()}`;
    const list = byValue.get(key) ?? [];
    list.push(item);
    byValue.set(key, list);
  }

  for (const [key, group] of byValue.entries()) {
    const distinctPkgs = new Set(group.map((g) => g.package.toUpperCase()));
    const distinctSkus = new Set(group.map((g) => g.lcscId.toUpperCase()));
    if (distinctPkgs.size < 2 || distinctSkus.size < 2) continue;

    const sorted = [...group].sort((a, b) => {
      const rank = (t: string) => (t === 'basic' ? 2 : t === 'preferred' ? 1 : 0);
      const diff = rank(b.tier) - rank(a.tier);
      if (diff !== 0) return diff;
      return b.refs.length - a.refs.length;
    });
    const target = sorted[0];
    if (!target) continue;

    const removableExtended = new Set(
      group
        .filter(
          (g) =>
            g.lcscId.toUpperCase() !== target.lcscId.toUpperCase() &&
            g.tier === 'extended',
        )
        .map((g) => g.lcscId.toUpperCase()),
    );

    hints.push({
      kind: 'package_split',
      affectedLcscIds: [...distinctSkus],
      affectedRefs: group.flatMap((g) => [...g.refs]),
      recommendedTargetLcscId: target.lcscId,
      estimatedFeeSavingUsd: removableExtended.size * extendedFeeUsd,
      message: `Passive "${key}" is split across packages [${[...distinctPkgs].join(', ')}]; consider consolidating onto ${target.lcscId} (${target.package}, ${target.tier}) to reduce reel count.`,
    });
  }

  const capByValPkg = new Map<string, BomConsolidationItem[]>();
  for (const item of items) {
    if (item.category.toLowerCase() !== 'capacitor') continue;
    if (typeof item.voltageV !== 'number') continue;
    const key = `${item.valueKey.trim().toLowerCase()}::${item.package.toUpperCase()}`;
    const list = capByValPkg.get(key) ?? [];
    list.push(item);
    capByValPkg.set(key, list);
  }

  for (const [key, group] of capByValPkg.entries()) {
    const distinctSkus = new Set(group.map((g) => g.lcscId.toUpperCase()));
    if (distinctSkus.size < 2) continue;
    const sorted = [...group].sort((a, b) => (b.voltageV ?? 0) - (a.voltageV ?? 0));
    const highest = sorted[0];
    const lowest = sorted[sorted.length - 1];
    if (!highest || !lowest || highest.voltageV === lowest.voltageV) continue;

    const removableExtended = new Set(
      group
        .filter(
          (g) =>
            g.lcscId.toUpperCase() !== highest.lcscId.toUpperCase() &&
            g.tier === 'extended',
        )
        .map((g) => g.lcscId.toUpperCase()),
    );

    hints.push({
      kind: 'voltage_upgrade_merge',
      affectedLcscIds: [...distinctSkus],
      affectedRefs: group.flatMap((g) => [...g.refs]),
      recommendedTargetLcscId: highest.lcscId,
      estimatedFeeSavingUsd: removableExtended.size * extendedFeeUsd,
      message: `Capacitor "${key}" uses multiple voltage ratings (${lowest.voltageV}V vs ${highest.voltageV}V); upgrading all to ${highest.lcscId} (${highest.voltageV}V, ${highest.tier}) eliminates duplicate reels.`,
    });
  }

  return hints;
}
