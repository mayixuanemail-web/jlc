import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LcscIdSchema } from '@jlc/ir';
import { z } from 'zod';
import { CatalogError } from './errors.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Resolved path of the curated 16-block reference circuit library. */
export const DEFAULT_REFERENCE_BLOCKS_PATH = resolve(
  __dirname,
  '../data/reference-blocks.json',
);

const MountingSchema = z.enum(['smd', 'through_hole', 'any']);
const GenderSchema = z.enum(['male', 'female', 'any']);
const CategorySchema = z.enum([
  'power',
  'mcu',
  'interface',
  'sensor',
  'actuator',
  'audio',
  'indicator',
  'connector',
]);
const SpecValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const SpecRecordSchema = z.record(z.string(), SpecValueSchema);

/**
 * One interchangeable part position inside a reference block
 * (e.g. "rs485-transceiver" inside the RS-485 block).
 */
export const ReferenceBlockSlotSchema = z
  .object({
    role: z.string().min(1),
    description: z.string().min(1),
    count: z.number().int().positive(),
    mandatory: z.boolean(),
    recommendedLcscId: LcscIdSchema,
    alternatives: z.array(LcscIdSchema).optional(),
    specs: SpecRecordSchema.optional(),
    mounting: MountingSchema.optional(),
    gender: GenderSchema.optional(),
    requiredCapabilities: SpecRecordSchema.optional(),
    rationale: z.string().min(1),
  })
  .strict();

/** A curated reference circuit block (power rail, MCU core, bus, ...). */
export const ReferenceBlockSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be kebab-case'),
    name: z.string().min(1),
    titleZh: z.string().min(1),
    category: CategorySchema,
    tags: z.array(z.string().min(1)).min(1),
    summary: z.string().min(1),
    voltageRangeV: z
      .object({
        min: z.number().finite(),
        max: z.number().finite(),
      })
      .refine((range) => range.min <= range.max, 'min must be <= max'),
    slots: z.array(ReferenceBlockSlotSchema).min(1),
    keyRules: z.array(z.string().min(1)).min(1),
    dfmNotes: z.array(z.string().min(1)).optional(),
  })
  .strict();

/** The whole curated library: schemaVersion + updatedAt + blocks. */
export const ReferenceBlockLibrarySchema = z
  .object({
    schemaVersion: z.string().min(1),
    updatedAt: z.string().min(1),
    blocks: z.array(ReferenceBlockSchema).min(1),
  })
  .strict()
  .refine(
    (library) =>
      new Set(library.blocks.map((block) => block.id)).size ===
      library.blocks.length,
    { message: 'Duplicate reference block ids' },
  );

export type ReferenceBlockSlot = z.infer<typeof ReferenceBlockSlotSchema>;
export type ReferenceBlock = z.infer<typeof ReferenceBlockSchema>;
export type ReferenceBlockLibrary = z.infer<typeof ReferenceBlockLibrarySchema>;

export interface MatchReferenceBlocksOptions {
  /** Free-form query (English or Chinese), e.g. "RS485" or "24V 降压 buck". */
  query?: string;
  /** Tag filter, case-insensitive; a block must carry every tag. */
  tags?: string[];
  /** Category filter, case-insensitive. */
  category?: string;
  /** Result cap; defaults to 6, hard-capped at 16. */
  maxResults?: number;
  /** Override the library file (mainly for tests). */
  blocksPath?: string;
}

export interface MatchReferenceBlocksResult {
  /** Best-first hits after scoring, capped at maxResults. */
  blocks: ReferenceBlock[];
  /** Total number of blocks in the loaded library. */
  totalBlocks: number;
  /** Number of blocks that matched before applying the result cap. */
  matched: number;
}

const DEFAULT_MATCH_RESULTS = 6;
const MAX_MATCH_RESULTS = 16;
const MIN_TOKEN_LENGTH = 2;
const ID_PREFIX_BONUS = 2;

/** Strip every non-alphanumeric/non-CJK character and lowercase. */
function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
}

/** Split a query into lowercase alphanumeric/CJK tokens, dropping 1-char noise. */
function tokenize(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((token) => token.length >= MIN_TOKEN_LENGTH);
}

function scoreBlock(block: ReferenceBlock, tokens: string[]): number {
  let score = 0;
  const idText = normalizeText(block.id);
  const nameText = normalizeText(block.name);
  const titleText = normalizeText(block.titleZh);
  const summaryText = normalizeText(block.summary);
  const categoryText = normalizeText(block.category);
  const tagTexts = block.tags.map(normalizeText);
  for (const token of tokens) {
    if (idText.startsWith(token)) score += 4 + ID_PREFIX_BONUS;
    else if (idText.includes(token)) score += 4;
    if (nameText.includes(token)) score += 3;
    if (titleText.includes(token)) score += 3;
    if (tagTexts.some((tag) => tag === token)) score += 3;
    if (categoryText.includes(token)) score += 2;
    if (summaryText.includes(token)) score += 1;
  }
  return score;
}

/** Load and strictly validate the reference block library JSON file. */
export function loadReferenceBlocks(
  filePath: string = DEFAULT_REFERENCE_BLOCKS_PATH,
): ReferenceBlockLibrary {
  let rawText: string;
  try {
    rawText = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Failed to read reference blocks file "${filePath}"`,
      { filePath },
      err,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Invalid JSON in reference blocks file "${filePath}"`,
      { filePath },
      err,
    );
  }

  const checked = ReferenceBlockLibrarySchema.safeParse(parsedJson);
  if (!checked.success) {
    throw new CatalogError(
      'CATALOG_INVALID_DATA',
      `Reference blocks failed schema validation: ${checked.error.message}`,
      { filePath, issues: checked.error.issues },
      checked.error,
    );
  }

  return checked.data;
}

/**
 * Score and rank reference blocks for a natural-language or structured query.
 *
 * Scoring per query token: id prefix +6 / id containment +4, name +3,
 * Chinese title +3, exact tag +3, category +2, summary +1. `tags` filters
 * require every tag (case-insensitive), `category` filters by category, and
 * results are returned best-first up to `maxResults` (default 6, hard cap 16).
 */
export function matchReferenceBlocks(
  options?: MatchReferenceBlocksOptions,
): MatchReferenceBlocksResult {
  const library = loadReferenceBlocks(options?.blocksPath);
  const tokens = options?.query ? tokenize(options.query) : [];
  const wantedTags = (options?.tags ?? []).map(normalizeText);
  const wantedCategory = options?.category?.trim().toLowerCase();

  const hits: Array<{ block: ReferenceBlock; score: number }> = [];
  for (const block of library.blocks) {
    if (wantedCategory && normalizeText(block.category) !== wantedCategory) {
      continue;
    }
    if (
      wantedTags.length > 0 &&
      !wantedTags.every((tag) =>
        block.tags
          .map(normalizeText)
          .some((blockTag) => blockTag === tag),
      )
    ) {
      continue;
    }
    const score = tokens.length > 0 ? scoreBlock(block, tokens) : 0;
    if (tokens.length > 0 && score <= 0) {
      continue;
    }
    hits.push({ block, score });
  }

  hits.sort((a, b) => b.score - a.score || a.block.id.localeCompare(b.block.id));

  const requested = options?.maxResults ?? DEFAULT_MATCH_RESULTS;
  const cap = requested <= 0 ? 0 : Math.min(requested, MAX_MATCH_RESULTS);
  return {
    blocks: hits.slice(0, cap).map((hit) => hit.block),
    totalBlocks: library.blocks.length,
    matched: hits.length,
  };
}
