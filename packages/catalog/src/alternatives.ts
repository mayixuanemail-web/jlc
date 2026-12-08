/**
 * Phase 2 BOM selection helpers:
 * - `findPartAlternatives`: same-spec / same-package substitutes prioritizing
 *   curated DFM replacements, JLCPCB Basic parts, and higher stock.
 * - `enrichBomProposal`: non-invasive wrapper that attaches `boardQty`-aware
 *   `assemblyCost`, `consolidationHints`, `needsReviewRoles`, and curated
 *   overlay DFM/blocklist warnings onto any `BomProposalResult`.
 * - `resolveRoleParametricQuery`: merges `role-rules.json` numeric constraints
 *   with `buildParametricSearchQueryForRequirement` (explicit specs always win).
 */
import type { BomPreferences, BomRequirement } from '@jlc/ir';
import { loadGoldenCatalog, type GoldenCatalog } from './catalog.js';
import {
  classifyMatchConfidence,
  consolidateBomHints,
  estimateAssemblyCost,
  getPartOverride,
  loadPartOverrides,
  loadRoleRules,
  matchRoleRule,
  type AssemblyCostEstimate,
  type BomConsolidationHint,
  type BomConsolidationItem,
  type BomCostLineInput,
  type BomMatchStatus,
  type PartOverridesFile,
  type RoleRulesFile,
} from './curated-overlay.js';
import type { ParametricPartsDb, ParametricSearchQuery } from './parametric-db.js';
import {
  buildParametricSearchQueryForRequirement,
  evaluateCandidate,
  isPassiveLike,
  parametricRecordToGoldenEntry,
  resolveParametricDbForCall,
  searchParts,
  type BomProposalResult,
  type PartEvaluation,
} from './preferences.js';

export interface FindPartAlternativesInput {
  lcscId: string;
  catalog?: GoldenCatalog;
  catalogPath?: string;
  overrides?: PartOverridesFile;
  parametricDb?: ParametricPartsDb;
  parametricDbPath?: string;
  limit?: number;
}

export interface FindPartAlternativesResult {
  sourceLcscId: string;
  overrideReplacementLcscId?: string;
  overrideNotes?: string;
  alternatives: PartEvaluation[];
}

/**
 * Find same-category, same-package, electrically compatible substitutes for an
 * existing LCSC part, prioritizing curated overlay replacements, JLCPCB Basic
 * parts, and higher stock.
 */
export async function findPartAlternatives(
  input: FindPartAlternativesInput,
): Promise<FindPartAlternativesResult> {
  const targetLcsc = input.lcscId.trim().toUpperCase();
  const limit = Math.max(1, Math.min(10, input.limit ?? 3));
  const loaded = input.catalog ?? loadGoldenCatalog(input.catalogPath);
  const overrides = input.overrides ?? loadPartOverrides();
  const override = getPartOverride(overrides, targetLcsc);

  const resolvedDb = resolveParametricDbForCall({
    parametricDb: input.parametricDb,
    parametricDbPath: input.parametricDbPath,
    source: 'local',
  });

  try {
    const goldenSource = loaded.parts.find(
      (p) => p.lcscId.toUpperCase() === targetLcsc,
    );
    const dbSource = resolvedDb.db?.getByLcscId(targetLcsc);
    const sourceEntry =
      goldenSource ?? (dbSource ? parametricRecordToGoldenEntry(dbSource) : undefined);

    const alternatives: PartEvaluation[] = [];
    const seen = new Set<string>([targetLcsc]);

    if (override?.preferredReplacementLcscId) {
      const repId = override.preferredReplacementLcscId.toUpperCase();
      const repGolden = loaded.parts.find((p) => p.lcscId.toUpperCase() === repId);
      const repDb = !repGolden ? resolvedDb.db?.getByLcscId(repId) : undefined;
      const repEntry = repGolden ?? (repDb ? parametricRecordToGoldenEntry(repDb) : undefined);
      if (repEntry && !seen.has(repId)) {
        seen.add(repId);
        const dummyReq: BomRequirement = {
          role: repEntry.roles[0] ?? 'replacement',
          description: repEntry.description,
          count: 1,
          specs: repEntry.specs,
        };
        const ev = evaluateCandidate(
          repEntry,
          { req: dummyReq },
          ['overlay:preferred_replacement'],
          repGolden ? 'golden_catalog' : 'parametric_db',
        );
        alternatives.push({ ...ev, score: ev.score + 100 });
      }
    }

    if (sourceEntry) {
      const altReq: BomRequirement = {
        role: sourceEntry.roles[0] ?? 'part',
        description: sourceEntry.description,
        count: 1,
        ...(sourceEntry.category ? { category: sourceEntry.category } : {}),
        ...(sourceEntry.package && sourceEntry.package !== 'UNKNOWN'
          ? { preferredPackage: sourceEntry.package }
          : {}),
        specs: { ...sourceEntry.specs },
      };

      const search = await searchParts({
        req: altReq,
        catalog: loaded,
        source: resolvedDb.db ? 'local' : 'catalog',
        limit: limit + 5,
        ...(resolvedDb.db ? { parametricDb: resolvedDb.db } : {}),
      });

      for (const cand of search.candidates) {
        const cid = cand.lcscId.toUpperCase();
        if (seen.has(cid)) continue;
        if (!cand.satisfiesHardConstraints) continue;
        seen.add(cid);
        alternatives.push(cand);
        if (alternatives.length >= limit) break;
      }
    }

    return {
      sourceLcscId: targetLcsc,
      ...(override?.preferredReplacementLcscId
        ? { overrideReplacementLcscId: override.preferredReplacementLcscId }
        : {}),
      ...(override?.dfmNotes ? { overrideNotes: override.dfmNotes } : {}),
      alternatives: alternatives.slice(0, limit),
    };
  } finally {
    if (resolvedDb.owned) resolvedDb.db?.close();
  }
}

/**
 * Merge declarative `role-rules.json` numeric constraints with
 * `buildParametricSearchQueryForRequirement` so semantic passive roles hit
 * numeric SQLite filters even when `req.specs` omits explicit ohmic/farad values.
 */
export function resolveRoleParametricQuery(input: {
  req: BomRequirement;
  globalPrefs?: BomPreferences;
  rulesFile?: RoleRulesFile;
  rawQuery?: string;
  limit?: number;
  basicOnly?: boolean;
  inStockOnly?: boolean;
}): ParametricSearchQuery {
  const base = buildParametricSearchQueryForRequirement(input);
  const rules = input.rulesFile ?? loadRoleRules();
  const specs = input.req.specs ?? {};
  const explicitPkg =
    input.req.preferredPackage ??
    (typeof specs.package === 'string' && specs.package.trim() !== ''
      ? specs.package
      : undefined);
  const hit = matchRoleRule(rules, input.req.role, {
    description: input.req.description,
    preferredPackage: explicitPkg ?? input.globalPrefs?.preferredPassivePackage,
    allowExtended: input.basicOnly === false,
  });
  if (!hit) return base;
  return {
    ...hit.query,
    ...base,
  };
}

export interface EnrichedBomProposalResult extends BomProposalResult {
  assemblyCost: AssemblyCostEstimate;
  consolidationHints: BomConsolidationHint[];
  needsReviewRoles: string[];
  slotConfidence: Array<{
    role: string;
    lcscId: string;
    status: BomMatchStatus;
    reason: string;
    preferredReplacementLcscId?: string;
  }>;
}

/**
 * Enrich a `BomProposalResult` with quantity-aware assembly cost estimation,
 * passive SKU consolidation hints, and curated overlay confidence/DFM review flags.
 */
export function enrichBomProposal(
  proposal: BomProposalResult,
  options?: {
    boardQty?: number;
    overrides?: PartOverridesFile;
  },
): EnrichedBomProposalResult {
  const boardQty = options?.boardQty ?? 5;
  const overrides = options?.overrides ?? loadPartOverrides();

  const costLines: BomCostLineInput[] = [];
  const consolidationItems: BomConsolidationItem[] = [];
  const needsReviewRoles: string[] = [];
  const slotConfidence: EnrichedBomProposalResult['slotConfidence'] = [];

  for (const item of proposal.proposals) {
    const top = item.candidates[0];
    if (!top) continue;

    const overlay = getPartOverride(overrides, top.lcscId);
    const passive = isPassiveLike({
      partKey: top.partKey ?? top.lcscId,
      lcscId: top.lcscId,
      roles: [item.role],
      description: top.description,
      value: top.value,
      package: top.package,
      jlcTierHint: top.jlcTier,
      specs: {},
      ...(top.formFactor ? { formFactor: top.formFactor } : {}),
    });
    const matchedByNumeric = top.matchedReasons.some(
      (r) => r.startsWith('spec:') || r.startsWith('role:') || r.startsWith('parametric_db:'),
    );
    const conf = classifyMatchConfidence({
      isPassive: passive,
      matchedByNumericSpec: matchedByNumeric,
      isBlocklisted: overlay?.kind === 'blocklist',
      dfmRisk: top.dfmRisk ?? overlay?.dfmRisk,
    });

    if (conf.status === 'needs_review') {
      needsReviewRoles.push(item.role);
    }

    slotConfidence.push({
      role: item.role,
      lcscId: top.lcscId,
      status: conf.status,
      reason: conf.reason,
      ...(overlay?.preferredReplacementLcscId
        ? { preferredReplacementLcscId: overlay.preferredReplacementLcscId }
        : {}),
    });

    costLines.push({
      lcscId: top.lcscId,
      refs: [item.role],
      qtyPerBoard: item.count,
      tier: top.jlcTier === 'basic' ? 'basic' : 'extended',
      unitPriceUsd: top.priceUsd,
      jlcAssemblyStock: top.stock ?? null,
    });

    const cat =
      top.electricalSpecs?.resistanceOhms !== undefined
        ? 'resistor'
        : top.electricalSpecs?.capacitanceF !== undefined
          ? 'capacitor'
          : top.electricalSpecs?.inductanceH !== undefined
            ? 'inductor'
            : 'ic';
    if (cat === 'resistor' || cat === 'capacitor' || cat === 'inductor') {
      consolidationItems.push({
        lcscId: top.lcscId,
        refs: [item.role],
        category: cat,
        valueKey: top.value,
        package: top.package,
        tier: top.jlcTier === 'basic' ? 'basic' : 'extended',
        voltageV: top.electricalSpecs?.voltageV,
      });
    }
  }

  return {
    ...proposal,
    assemblyCost: estimateAssemblyCost(costLines, boardQty),
    consolidationHints: consolidateBomHints(consolidationItems),
    needsReviewRoles,
    slotConfidence,
  };
}
