import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LcscIdSchema, type BomRequirement } from '@jlc/ir';
import { z } from 'zod';
import { CatalogError } from './errors.js';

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

function valuesEqual(
  a: string | number | boolean,
  b: string | number | boolean,
): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return a === b;
}

function isSpecsCompatible(
  entry: GoldenPartEntry,
  reqSpecs: Record<string, string | number | boolean>,
  requireAllKeysPresent: boolean,
): boolean {
  const entries = Object.entries(reqSpecs);
  for (const [key, expected] of entries) {
    const candidate =
      entry.specs[key] ?? (key === 'package' ? entry.package : undefined);
    if (candidate === undefined) {
      if (requireAllKeysPresent) return false;
      continue;
    }
    if (!valuesEqual(candidate, expected)) {
      return false;
    }
  }
  return entries.length > 0 || !requireAllKeysPresent;
}

/**
 * Match a `HardwareSpec` BOM requirement against the Golden Catalog,
 * prioritizing `preferredLcscId`, then explicit `catalogId`, then `role`, then exact specs
 * (preferring JLCPCB Basic Parts over Extended Parts).
 */
export function matchGoldenPart(
  catalog: GoldenCatalog,
  req: BomRequirement,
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

  const reqSpecs = req.specs ?? {};
  const byRole = catalog.parts
    .filter(
      (p) =>
        p.roles.includes(req.role) &&
        isSpecsCompatible(p, reqSpecs, false),
    )
    .sort((a, b) =>
      a.jlcTierHint === b.jlcTierHint
        ? 0
        : a.jlcTierHint === 'basic'
          ? -1
          : 1,
    );

  if (byRole.length > 0) {
    return byRole[0];
  }

  if (Object.keys(reqSpecs).length > 0) {
    const bySpecs = catalog.parts
      .filter((p) => isSpecsCompatible(p, reqSpecs, true))
      .sort((a, b) =>
        a.jlcTierHint === b.jlcTierHint
          ? 0
          : a.jlcTierHint === 'basic'
            ? -1
            : 1,
      );
    return bySpecs[0];
  }

  return undefined;
}
