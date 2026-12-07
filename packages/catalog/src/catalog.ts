import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LcscIdSchema,
  type BomPreferences,
  type BomRequirement,
} from '@jlc/ir';
import { z } from 'zod';
import { CatalogError } from './errors.js';
import { findBestGoldenEntry } from './preferences.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_GOLDEN_CATALOG_PATH = resolve(
  __dirname,
  '../data/golden-basic-parts.json',
);

/**
 * Strictly disallows hardcoded pinouts or footprint bounding boxes in the catalog:
 * geometric truth MUST come live from `lceda-pro`.
 */
export const GoldenPartEntrySchema = z
  .object({
    partKey: z.string().min(1),
    lcscId: LcscIdSchema,
    roles: z.array(z.string().min(1)).min(1),
    description: z.string().min(1),
    value: z.string().min(1),
    package: z.string().min(1),
    jlcTierHint: z.enum(['basic', 'extended']),
    specs: z.record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean()]),
    ),
    category: z.string().min(1).optional(),
    manufacturer: z.string().min(1).optional(),
    origin: z.enum(['domestic', 'international']).optional(),
    solderability: z.enum(['easy', 'medium', 'hard']).optional(),
    integrationLevel: z.enum(['high', 'medium', 'low']).optional(),
    formFactor: z
      .enum([
        'smd_passive',
        'ic',
        'module',
        'connector',
        'electromechanical',
      ])
      .optional(),
    requiresExternalRf: z.boolean().optional(),
    features: z.array(z.string().min(1)).optional(),
    aliases: z.array(z.string().min(1)).optional(),
    capabilities: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    gender: z.enum(['male', 'female', 'na']).optional(),
    powerW: z.number().finite().positive().optional(),
    voltageV: z.number().finite().positive().optional(),
    currentA: z.number().finite().positive().optional(),
    dfmRisk: z.enum(['low', 'medium', 'high']).optional(),
    dfmNotes: z.string().min(1).optional(),
    recommendedEdgeOrientationDeg: z.record(z.string(), z.number().finite()).optional(),
  })
  .strict();

export const GoldenCatalogSchema = z
  .object({
    schemaVersion: z.string().min(1),
    updatedAt: z.string().min(1),
    parts: z.array(GoldenPartEntrySchema).min(1),
  })
  .strict();

export type GoldenPartEntry = z.infer<typeof GoldenPartEntrySchema>;
export type GoldenCatalog = z.infer<typeof GoldenCatalogSchema>;

/** Load and strictly validate the Golden Catalog JSON file. */
export function loadGoldenCatalog(
  catalogPath = DEFAULT_GOLDEN_CATALOG_PATH,
): GoldenCatalog {
  let rawText: string;
  try {
    rawText = readFileSync(catalogPath, 'utf8');
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Failed to read Golden Catalog file "${catalogPath}"`,
      { catalogPath },
      err,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Invalid JSON in Golden Catalog file "${catalogPath}"`,
      { catalogPath },
      err,
    );
  }

  const checked = GoldenCatalogSchema.safeParse(parsedJson);
  if (!checked.success) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Golden Catalog failed schema validation: ${checked.error.message}`,
      { catalogPath, issues: checked.error.issues },
      checked.error,
    );
  }

  return checked.data;
}

/**
 * Match a `HardwareSpec` BOM requirement against the Golden Catalog.
 *
 * Resolution order:
 * 1. `preferredLcscId` — exact LCSC ID only; never substitutes another part.
 * 2. `catalogId` — exact `partKey` only.
 * 3. Otherwise the 3-tier arbitration engine in `preferences.ts`:
 *    only candidates with an association hit (role/alias/category/specs — unrelated
 *    parts such as `1N4148WS`/`SOD-323` never match) that satisfy all hard
 *    constraints (tier 1 per-part + tier 2 global) are eligible; the highest
 *    tier-3 soft-goal score wins, tie-broken by JLCPCB Basic tier and catalog order.
 *
 * Without `globalPrefs` the behavior is identical to the legacy role/specs matching
 * (Basic-first), so `bench-01-usbc-ldo` keeps its original 8-part default hits.
 */
export function matchGoldenPart(
  catalog: GoldenCatalog,
  req: BomRequirement,
  globalPrefs?: BomPreferences,
): GoldenPartEntry | undefined {
  if (req.preferredLcscId) {
    const byLcsc = catalog.parts.find(
      (p) => p.lcscId.toUpperCase() === req.preferredLcscId?.toUpperCase(),
    );
    if (byLcsc) return byLcsc;
    // Do not substitute another part when caller explicitly pinned an LCSC ID
    return undefined;
  }

  if (req.catalogId) {
    return catalog.parts.find((p) => p.partKey === req.catalogId);
  }

  return findBestGoldenEntry(catalog, req, globalPrefs);
}
